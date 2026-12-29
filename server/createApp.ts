import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AuthSessionUser, FinanceReportType } from '../packages/types';
import { AuthService, AuthServiceError, SESSION_TTL_MS } from './authService';
import { createEnvSmsProvider, type SmsOtpProvider } from './smsProvider';
import type { AuthDataStore } from './authStore';
import type { AuthRepository } from './authRepository';
import { InMemoryAuthRepository } from './inMemoryAuthRepository';
import { FirestoreAuthRepository } from './firestoreAuthRepository';
import type { AuthStorageBackend } from './firebaseAdmin';
import { MAX_IMPORT_BYTES, parseStudentImportFile } from './importParser';
import {
  FirestoreFinanceRepository,
  InMemoryFinanceRepository,
  type FinanceRepository,
} from './financeRepository';
import { FinanceService } from './financeService';
import { createPaymentGatewayFromEnv, type PaymentGatewayAdapter } from './paymentGateway';

/**
 * VDA Connect — Phase 2C Express API Factory
 * Mounts /api/auth/*, /api/parent/*, /api/student/*, and /api/admin/*
 * with async persistent repository backing, HttpOnly; Secure; SameSite=None; Partitioned
 * session cookies + CSRF validation (Origin / X-Requested-With), Bearer token support,
 * strict server-derived tenant isolation, and security headers.
 */

export const SESSION_COOKIE_NAME = 'vda_session';
const SESSION_MAX_AGE_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface AuthedRequest extends Request {
  authUser?: AuthSessionUser;
  rawToken?: string;
  authSource?: 'bearer' | 'cookie';
  rawBody?: string;
}

export interface CreateAppOptions {
  repository?: AuthRepository;
  store?: AuthDataStore;
  smsProvider?: SmsOtpProvider;
  clock?: () => number;
  storageBackend?: AuthStorageBackend;
  financeRepository?: FinanceRepository;
  paymentGateway?: PaymentGatewayAdapter;
}

function getBearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const segments = cookieHeader.split(';');
  for (const seg of segments) {
    const idx = seg.indexOf('=');
    if (idx === -1) continue;
    const key = seg.slice(0, idx).trim();
    if (key === name) {
      const raw = seg.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

function resolveRequestToken(req: Request): { token: string | null; source: 'bearer' | 'cookie' | null } {
  const bearer = getBearerToken(req);
  if (bearer) return { token: bearer, source: 'bearer' };
  const cookieToken = parseCookieValue(req.header('cookie'), SESSION_COOKIE_NAME);
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  return { token: null, source: null };
}

function isCsrfSafeForCookieMutation(req: Request): boolean {
  if (req.header('x-requested-with') === 'VDA-Connect') {
    return true;
  }
  const origin = req.header('origin');
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = (
      req.header('x-forwarded-host')?.split(',')[0].trim() ||
      req.header('host') ||
      ''
    ).toLowerCase();
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}

function setSessionCookie(res: Response, rawToken: string): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`
  );
}

function clearSessionCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0`
  );
}

function getClientKey(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createApiRouter(options?: CreateAppOptions) {
  const service = new AuthService({
    repository: options?.repository,
    store: options?.store,
    smsProvider: options?.smsProvider ?? createEnvSmsProvider(),
    clock: options?.clock,
    storageBackend: options?.storageBackend,
  });

  const resolvedFinanceRepo: FinanceRepository =
    options?.financeRepository ??
    (service.repo instanceof FirestoreAuthRepository
      ? new FirestoreFinanceRepository(service.repo.db)
      : new InMemoryFinanceRepository((service.repo as InMemoryAuthRepository).store));

  const paymentGateway: PaymentGatewayAdapter =
    options?.paymentGateway ?? createPaymentGatewayFromEnv();

  const financeService = new FinanceService({
    authRepo: service.repo,
    financeRepo: resolvedFinanceRepo,
    gateway: paymentGateway,
    clock: options?.clock,
  });

  const router = express.Router();

  // Baseline security headers & no-cache on authenticated endpoints
  router.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const requireAuth = async (req: AuthedRequest, _res: Response, next: NextFunction) => {
    try {
      const { token, source } = resolveRequestToken(req);
      if (source === 'cookie' && MUTATING_METHODS.has(req.method.toUpperCase())) {
        if (!isCsrfSafeForCookieMutation(req)) {
          throw new AuthServiceError(
            403,
            'CSRF_REJECTED',
            'Cross-site state-changing request rejected.'
          );
        }
      }
      const user = await service.authenticateToken(token);
      req.authUser = user;
      req.rawToken = token || undefined;
      req.authSource = source || undefined;
      next();
    } catch (err) {
      next(err);
    }
  };

  // Public auth status & integration readiness (no secrets returned)
  router.get('/auth/status', async (req, res, next) => {
    try {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : 'vda-krishnapur-demo';
      res.json(await service.getPublicStatus(schoolId));
    } catch (err) {
      next(err);
    }
  });

  // One-time initial administrator setup (locks atomically once claimed or env-configured)
  router.post('/auth/bootstrap-admin', async (req, res, next) => {
    try {
      const result = await service.bootstrapInitialAdmin(req.body);
      setSessionCookie(res, result.accessToken);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Parent registration OTP lifecycle (enumeration-safe)
  router.post('/auth/parent/register/initiate', async (req, res, next) => {
    try {
      const result = await service.initiateParentOtpChallenge(
        req.body,
        'parent_registration',
        getClientKey(req)
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/parent/register/resend', async (req, res, next) => {
    try {
      const challengeId = typeof req.body?.challengeId === 'string' ? req.body.challengeId : '';
      const result = await service.resendParentOtpChallenge(challengeId, getClientKey(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/otp/verify', async (req, res, next) => {
    try {
      const result = await service.verifyOtpChallenge(req.body, getClientKey(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/parent/register/complete', async (req, res, next) => {
    try {
      const result = await service.completeParentRegistration(req.body);
      setSessionCookie(res, result.accessToken);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Forgot password (parent mobile OTP flow)
  router.post('/auth/forgot-password/initiate', async (req, res, next) => {
    try {
      const result = await service.initiateParentOtpChallenge(
        req.body,
        'password_reset',
        getClientKey(req)
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/forgot-password/complete', async (req, res, next) => {
    try {
      const result = await service.completeParentPasswordReset(req.body);
      clearSessionCookie(res);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Role-specific sign-in endpoints
  router.post('/auth/login/parent', async (req, res, next) => {
    try {
      const result = await service.loginParent(req.body);
      setSessionCookie(res, result.accessToken);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login/student', async (req, res, next) => {
    try {
      const result = await service.loginStudent(req.body);
      setSessionCookie(res, result.accessToken);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login/staff', async (req, res, next) => {
    try {
      const result = await service.loginStaff(req.body);
      setSessionCookie(res, result.accessToken);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', (req: AuthedRequest, res, next) => {
    void requireAuth(req, res, (err) => {
      if (err) return next(err);
      res.json({ user: req.authUser });
    });
  });

  router.post('/auth/logout', async (req, res, next) => {
    try {
      const { token, source } = resolveRequestToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        throw new AuthServiceError(
          403,
          'CSRF_REJECTED',
          'Cross-site state-changing request rejected.'
        );
      }
      await service.logout(token);
      clearSessionCookie(res);
      res.json({ signedOut: true });
    } catch (err) {
      next(err);
    }
  });

  const withAuth =
    (handler: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void> | void) =>
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      void requireAuth(req, res, (err) => {
        if (err) return next(err);
        Promise.resolve(handler(req, res, next)).catch(next);
      });
    };

  // Student read-only official self profile
  router.get(
    '/student/profile',
    withAuth(async (req, res) => {
      res.json({ profile: await service.getStudentSelfProfile(req.authUser!) });
    })
  );

  // Student self-password-change is strictly blocked by policy
  router.post(
    '/student/password/change',
    withAuth((req) => {
      service.rejectStudentSelfPasswordChange(req.authUser!);
    })
  );

  // Parent linked children & parent-only student password reset
  router.get(
    '/parent/children',
    withAuth(async (req, res) => {
      res.json({ children: await service.listLinkedChildrenForParent(req.authUser!) });
    })
  );

  router.post(
    '/parent/students/:studentId/reset-password',
    withAuth(async (req, res) => {
      const credential = await service.resetStudentPasswordByParent(
        req.authUser!,
        String(req.params.studentId)
      );
      res.status(200).json(credential);
    })
  );

  // Helper: read optional schoolId hint for super_admin cross-school ops; never trusted for non-super_admin
  const requestedSchoolFromQuery = (req: Request): string | undefined =>
    typeof req.query.schoolId === 'string' && req.query.schoolId.trim()
      ? req.query.schoolId.trim()
      : undefined;
  const requestedSchoolFromBody = (req: Request): string | undefined =>
    typeof req.body?.schoolId === 'string' && req.body.schoolId.trim()
      ? req.body.schoolId.trim()
      : undefined;

  // Phase 2C: School profile & settings
  router.get(
    '/admin/school',
    withAuth(async (req, res) => {
      const school = await service.getSchoolProfile(req.authUser!, requestedSchoolFromQuery(req));
      res.json({ school });
    })
  );

  router.patch(
    '/admin/school',
    withAuth(async (req, res) => {
      const school = await service.updateSchoolProfile(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.json({ school });
    })
  );

  // Phase 2C: Academic years
  router.get(
    '/admin/academic-years',
    withAuth(async (req, res) => {
      const academicYears = await service.listAcademicYears(
        req.authUser!,
        requestedSchoolFromQuery(req)
      );
      res.json({ academicYears });
    })
  );

  router.post(
    '/admin/academic-years',
    withAuth(async (req, res) => {
      const academicYear = await service.createAcademicYear(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ academicYear });
    })
  );

  router.patch(
    '/admin/academic-years/:yearId',
    withAuth(async (req, res) => {
      const academicYear = await service.updateAcademicYear(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.yearId),
        req.body
      );
      res.json({ academicYear });
    })
  );

  // Phase 2C: Classes & sections (hotspot-free active student counts)
  router.get(
    '/admin/classes',
    withAuth(async (req, res) => {
      const academicYearId =
        typeof req.query.academicYearId === 'string' && req.query.academicYearId.trim()
          ? req.query.academicYearId.trim()
          : undefined;
      const classes = await service.listClasses(
        req.authUser!,
        requestedSchoolFromQuery(req),
        academicYearId
      );
      res.json({ classes });
    })
  );

  router.post(
    '/admin/classes',
    withAuth(async (req, res) => {
      const classSection = await service.createClass(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ classSection });
    })
  );

  router.patch(
    '/admin/classes/:classId',
    withAuth(async (req, res) => {
      const classSection = await service.updateClass(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.classId),
        req.body
      );
      res.json({ classSection });
    })
  );

  // Phase 2C: Subjects catalog
  router.get(
    '/admin/subjects',
    withAuth(async (req, res) => {
      const subjects = await service.listSubjects(req.authUser!, requestedSchoolFromQuery(req));
      res.json({ subjects });
    })
  );

  router.post(
    '/admin/subjects',
    withAuth(async (req, res) => {
      const subject = await service.createSubject(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ subject });
    })
  );

  router.patch(
    '/admin/subjects/:subjectId',
    withAuth(async (req, res) => {
      const subject = await service.updateSubject(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.subjectId),
        req.body
      );
      res.json({ subject });
    })
  );

  // Phase 2C: Read-only RBAC permission matrix
  router.get(
    '/admin/roles/permissions',
    withAuth((req, res) => {
      res.json(service.getRolePermissionsMatrix(req.authUser!));
    })
  );

  // Admin staff account management (strictly schoolId-scoped, cursor-paginated)
  router.get(
    '/admin/staff',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromQuery(req) ?? req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : undefined;
      const roleParam = typeof req.query.role === 'string' && req.query.role.trim() ? req.query.role.trim() : undefined;
      const accountStatusParam =
        typeof req.query.accountStatus === 'string' && req.query.accountStatus.trim()
          ? req.query.accountStatus.trim()
          : undefined;
      const isActiveParam =
        req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined;

      const page = await service.listStaffAccountsPaginated(req.authUser!, {
        schoolId,
        role: roleParam as Parameters<typeof service.listStaffAccountsPaginated>[1]['role'],
        accountStatus: accountStatusParam as Parameters<typeof service.listStaffAccountsPaginated>[1]['accountStatus'],
        isActive: isActiveParam,
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
        cursor,
      });
      res.json({ staff: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    })
  );

  // Admin student directory (strictly schoolId-scoped, cursor-paginated for 5,000+ rosters)
  router.get(
    '/admin/students',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromQuery(req) ?? req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : undefined;
      const classId = typeof req.query.classId === 'string' && req.query.classId.trim() ? req.query.classId.trim() : undefined;
      const sectionName = typeof req.query.sectionName === 'string' && req.query.sectionName.trim() ? req.query.sectionName.trim() : undefined;
      const academicYear = typeof req.query.academicYear === 'string' && req.query.academicYear.trim() ? req.query.academicYear.trim() : undefined;
      const enrollmentStatus =
        typeof req.query.enrollmentStatus === 'string' && req.query.enrollmentStatus.trim()
          ? (req.query.enrollmentStatus.trim() as Parameters<typeof service.listStudentsPaginated>[1]['enrollmentStatus'])
          : undefined;
      const search = typeof req.query.search === 'string' && req.query.search.trim() ? req.query.search.trim() : undefined;
      const searchField = req.query.searchField === 'admissionCode' ? 'admissionCode' : 'name';

      const page = await service.listStudentsPaginated(req.authUser!, {
        schoolId,
        classId,
        sectionName,
        academicYear,
        enrollmentStatus,
        search,
        searchField,
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
        cursor,
      });
      res.json({ students: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    })
  );

  // Phase 2C: Bulk student class reassignment (must be registered before /:studentId routes)
  router.post(
    '/admin/students/reassign-class',
    withAuth(async (req, res) => {
      const result = await service.reassignStudentsClass(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(200).json(result);
    })
  );

  // Admin CSV/XLSX import dry-run validation, commit, inspect & resume (registered before /:studentId)
  const handleImport = async (
    req: AuthedRequest,
    res: Response,
    mode: 'validate' | 'commit' | 'resume'
  ) => {
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : '';
    const fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64 : '';
    const academicYear = typeof req.body?.academicYear === 'string' ? req.body.academicYear : '';
    const schoolId = requestedSchoolFromBody(req) ?? req.authUser!.schoolId;
    const paramImportId =
      mode === 'resume' && typeof req.params.importId === 'string'
        ? req.params.importId.trim()
        : undefined;
    const bodyImportId =
      typeof req.body?.importId === 'string' && req.body.importId.trim()
        ? req.body.importId.trim()
        : undefined;
    const importId = paramImportId || bodyImportId;

    if (!fileName || !fileBase64) {
      throw new AuthServiceError(400, 'MISSING_FILE', 'Upload a .csv or .xlsx student roster file.');
    }

    const buffer = Buffer.from(fileBase64, 'base64');
    if (buffer.length > MAX_IMPORT_BYTES) {
      throw new AuthServiceError(413, 'FILE_TOO_LARGE', 'Import file exceeds the 5 MB safety limit.');
    }

    const contentFingerprint = crypto.createHash('sha256').update(buffer).digest('hex');

    let parsed;
    try {
      parsed = await parseStudentImportFile({ fileName, buffer });
    } catch (err) {
      throw new AuthServiceError(
        400,
        'PARSE_ERROR',
        err instanceof Error ? err.message : 'Unable to parse the uploaded roster file.'
      );
    }

    if (parsed.missingHeaders.length > 0) {
      throw new AuthServiceError(
        400,
        'MISSING_HEADERS',
        `Missing required column header(s): ${parsed.missingHeaders.join(', ')}.`
      );
    }

    if (mode === 'resume') {
      if (!importId) {
        throw new AuthServiceError(400, 'VALIDATION_ERROR', 'importId is required to resume an import.');
      }
      const result = await service.resumeStudentImport({
        actor: req.authUser!,
        schoolId,
        importId,
        academicYear,
        fileName,
        contentFingerprint,
        records: parsed.records,
      });
      res.status(200).json(result);
      return;
    }

    if (mode === 'commit') {
      const result = await service.commitStudentImport({
        actor: req.authUser!,
        schoolId,
        academicYear,
        fileName,
        importId,
        contentFingerprint,
        records: parsed.records,
      });
      res.status(201).json(result);
      return;
    }

    const report = await service.validateStudentImport({
      actor: req.authUser!,
      schoolId,
      academicYear,
      fileName,
      records: parsed.records,
    });
    res.status(200).json(report);
  };

  router.get(
    '/admin/students/imports',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromQuery(req) ?? req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const imports = await service.listImportJobs(
        req.authUser!,
        schoolId,
        Number.isFinite(limitRaw) ? limitRaw : undefined
      );
      res.json({ imports });
    })
  );

  router.get(
    '/admin/students/imports/:importId',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromQuery(req) ?? req.authUser!.schoolId;
      const importJob = await service.getImportJob(
        req.authUser!,
        schoolId,
        String(req.params.importId)
      );
      res.json({ importJob });
    })
  );

  router.post(
    '/admin/students/import/validate',
    withAuth(async (req, res) => {
      await handleImport(req, res, 'validate');
    })
  );

  router.post(
    '/admin/students/import/commit',
    withAuth(async (req, res) => {
      await handleImport(req, res, 'commit');
    })
  );

  router.post(
    '/admin/students/import/:importId/resume',
    withAuth(async (req, res) => {
      await handleImport(req, res, 'resume');
    })
  );

  // Phase 2C: Official student create, detail, audited correction, lifecycle & history
  router.post(
    '/admin/students',
    withAuth(async (req, res) => {
      const student = await service.createStudent(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ student });
    })
  );

  router.get(
    '/admin/students/:studentId',
    withAuth(async (req, res) => {
      const student = await service.getStudentDetail(
        req.authUser!,
        requestedSchoolFromQuery(req),
        String(req.params.studentId)
      );
      res.json({ student });
    })
  );

  router.patch(
    '/admin/students/:studentId',
    withAuth(async (req, res) => {
      const result = await service.updateStudentOfficial(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.studentId),
        req.body
      );
      res.json(result);
    })
  );

  router.post(
    '/admin/students/:studentId/lifecycle',
    withAuth(async (req, res) => {
      const result = await service.transitionStudentLifecycle(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.studentId),
        req.body
      );
      res.json(result);
    })
  );

  router.get(
    '/admin/students/:studentId/history',
    withAuth(async (req, res) => {
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : undefined;
      const page = await service.listStudentHistoryPaginated(
        req.authUser!,
        requestedSchoolFromQuery(req),
        String(req.params.studentId),
        Number.isFinite(limitRaw) ? limitRaw : undefined,
        cursor
      );
      res.json({ events: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    })
  );

  // Admin multi-parent link management (supports multiple verified parents per student + revocation)
  router.get(
    '/admin/students/:studentId/parents',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromQuery(req) ?? req.authUser!.schoolId;
      const parents = await service.listApprovedParentsForStudent(
        req.authUser!,
        schoolId,
        String(req.params.studentId)
      );
      res.json({ parents });
    })
  );

  router.post(
    '/admin/parent-links',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromBody(req) ?? req.authUser!.schoolId;
      const link = await service.linkApprovedParentToStudent(req.authUser!, {
        schoolId,
        parentUid: typeof req.body?.parentUid === 'string' ? req.body.parentUid : '',
        studentId: typeof req.body?.studentId === 'string' ? req.body.studentId : '',
        relationship: req.body?.relationship,
      });
      res.status(201).json({ link });
    })
  );

  router.patch(
    '/admin/parent-links/:linkId/revoke',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req) ?? req.authUser!.schoolId;
      const link = await service.revokeParentLink(
        req.authUser!,
        schoolId,
        String(req.params.linkId),
        req.body
      );
      res.json({ link });
    })
  );

  // Phase 2C-2 Stage 3: Admin Parent Directory, Status Lifecycle & Link Approval
  router.get(
    '/admin/parents',
    withAuth(async (req, res) => {
      const accountStatus =
        req.query.accountStatus === 'active' ||
        req.query.accountStatus === 'suspended' ||
        req.query.accountStatus === 'deactivated'
          ? req.query.accountStatus
          : undefined;
      const isActive =
        req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor =
        typeof req.query.cursor === 'string' && req.query.cursor.trim()
          ? req.query.cursor.trim()
          : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const page = await service.listParentsPaginated(
        req.authUser!,
        requestedSchoolFromQuery(req),
        {
          accountStatus,
          isActive,
          search,
          limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
          cursor,
        }
      );
      res.json({ parents: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    })
  );

  router.get(
    '/admin/parents/:parentUid',
    withAuth(async (req, res) => {
      const detail = await service.getParentDetail(
        req.authUser!,
        requestedSchoolFromQuery(req),
        String(req.params.parentUid)
      );
      res.json(detail);
    })
  );

  router.patch(
    '/admin/parents/:parentUid',
    withAuth(async (req, res) => {
      const parent = await service.updateParentAccountStatus(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.parentUid),
        req.body
      );
      res.json({ parent });
    })
  );

  router.patch(
    '/admin/parent-links/:linkId/approve',
    withAuth(async (req, res) => {
      const link = await service.approveParentLink(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.linkId),
        req.body
      );
      res.json({ link });
    })
  );

  router.post(
    '/admin/staff',
    withAuth(async (req, res) => {
      const created = await service.createStaffAccount(req.authUser!, req.body);
      res.status(201).json({ staff: created });
    })
  );

  router.patch(
    '/admin/staff/:uid',
    withAuth(async (req, res) => {
      const updated = await service.updateStaffAccount(
        req.authUser!,
        String(req.params.uid),
        req.body
      );
      res.json({ staff: updated });
    })
  );

  router.post(
    '/admin/staff/:uid/revoke-sessions',
    withAuth(async (req, res) => {
      const schoolId = requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req) ?? req.authUser!.schoolId;
      const result = await service.revokeStaffSessions(
        req.authUser!,
        schoolId,
        String(req.params.uid)
      );
      res.json(result);
    })
  );

  // Phase 2C: Teacher class/subject assignments
  router.get(
    '/admin/teachers/:uid/assignments',
    withAuth(async (req, res) => {
      const assignments = await service.listTeacherAssignments(
        req.authUser!,
        requestedSchoolFromQuery(req),
        String(req.params.uid)
      );
      res.json({ assignments });
    })
  );

  router.put(
    '/admin/teachers/:uid/assignments',
    withAuth(async (req, res) => {
      const assignments = await service.replaceTeacherAssignments(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.uid),
        req.body
      );
      res.json({ assignments });
    })
  );

  // Phase 2C-2 Stage 4: Read-only teacher workspace endpoints (strictly scoped to verified session)
  router.get(
    '/teacher/me/profile',
    withAuth(async (req, res) => {
      const profile = await service.getTeacherWorkspaceProfile(req.authUser!);
      res.json({ profile });
    })
  );

  router.get(
    '/teacher/me/assignments',
    withAuth(async (req, res) => {
      const assignments = await service.listTeacherWorkspaceAssignments(req.authUser!);
      res.json({ assignments });
    })
  );

  router.get(
    '/teacher/classes/:classId',
    withAuth(async (req, res) => {
      const classDetail = await service.getTeacherAssignedClassDetail(
        req.authUser!,
        String(req.params.classId)
      );
      res.json({ classDetail });
    })
  );

  router.get(
    '/teacher/classes/:classId/students',
    withAuth(async (req, res) => {
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor =
        typeof req.query.cursor === 'string' && req.query.cursor.trim()
          ? req.query.cursor.trim()
          : undefined;
      const page = await service.listTeacherAssignedClassStudents(
        req.authUser!,
        String(req.params.classId),
        Number.isFinite(limitRaw) ? limitRaw : undefined,
        cursor
      );
      res.json({
        students: page.items,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      });
    })
  );



  router.get(
    '/admin/audit-logs',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : undefined;
      const entityType =
        typeof req.query.entityType === 'string' && req.query.entityType.trim()
          ? (req.query.entityType.trim() as Parameters<typeof service.listAuditLogsPaginated>[1]['entityType'])
          : undefined;
      const page = await service.listAuditLogsPaginated(req.authUser!, {
        schoolId,
        entityType,
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
        cursor,
      });
      res.json({ logs: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    })
  );

  // --- Phase 3A: Schedule Config, Timetables, Academic Calendar & Notifications ---

  router.get(
    '/admin/schedule-config',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const academicYearId =
        typeof req.query.academicYearId === 'string' && req.query.academicYearId.trim()
          ? req.query.academicYearId.trim()
          : undefined;
      const scheduleConfig = await service.getScheduleConfig(
        req.authUser!,
        schoolId,
        academicYearId
      );
      res.json({ scheduleConfig });
    })
  );

  router.put(
    '/admin/schedule-config',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const scheduleConfig = await service.upsertScheduleConfig(
        req.authUser!,
        schoolId,
        req.body
      );
      res.json({ scheduleConfig });
    })
  );

  router.get(
    '/admin/timetables',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const academicYearId =
        typeof req.query.academicYearId === 'string' && req.query.academicYearId.trim()
          ? req.query.academicYearId.trim()
          : undefined;
      const timetables = await service.listAdminTimetables(
        req.authUser!,
        schoolId,
        academicYearId
      );
      res.json({ timetables });
    })
  );

  router.get(
    '/admin/timetables/:classId',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.getAdminTimetable(
        req.authUser!,
        schoolId,
        String(req.params.classId)
      );
      res.json(result);
    })
  );

  router.put(
    '/admin/timetables/:classId',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const timetable = await service.saveTimetableDraft(
        req.authUser!,
        schoolId,
        String(req.params.classId),
        req.body
      );
      res.json({ timetable });
    })
  );

  router.post(
    '/admin/timetables/:classId/publish',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.publishTimetable(
        req.authUser!,
        schoolId,
        String(req.params.classId),
        req.body
      );
      res.json(result);
    })
  );

  router.get(
    '/admin/timetables/:classId/history',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const history = await service.listTimetableHistory(
        req.authUser!,
        schoolId,
        String(req.params.classId),
        Number.isFinite(limitRaw) ? limitRaw : undefined
      );
      res.json({ history });
    })
  );

  router.get(
    '/admin/calendar-events',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const academicYearId =
        typeof req.query.academicYearId === 'string' && req.query.academicYearId.trim()
          ? req.query.academicYearId.trim()
          : undefined;
      const status =
        req.query.status === 'draft' || req.query.status === 'published'
          ? req.query.status
          : undefined;
      const eventType =
        req.query.eventType === 'holiday' ||
        req.query.eventType === 'exam' ||
        req.query.eventType === 'event' ||
        req.query.eventType === 'important_date'
          ? req.query.eventType
          : undefined;
      const events = await service.listAdminCalendarEvents(req.authUser!, schoolId, {
        academicYearId,
        status,
        eventType,
      });
      res.json({ events });
    })
  );

  router.post(
    '/admin/calendar-events',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.createCalendarEvent(req.authUser!, schoolId, req.body);
      res.status(201).json(result);
    })
  );

  router.patch(
    '/admin/calendar-events/:eventId',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const event = await service.updateCalendarEvent(
        req.authUser!,
        schoolId,
        String(req.params.eventId),
        req.body
      );
      res.json({ event });
    })
  );

  router.post(
    '/admin/calendar-events/:eventId/publish',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.publishCalendarEvent(
        req.authUser!,
        schoolId,
        String(req.params.eventId),
        req.body
      );
      res.json(result);
    })
  );

  router.delete(
    '/admin/calendar-events/:eventId',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.deleteCalendarEvent(
        req.authUser!,
        schoolId,
        String(req.params.eventId)
      );
      res.json(result);
    })
  );

  // Parent read-only timetable & academic calendar
  router.get(
    '/parent/children/:studentId/timetable',
    withAuth(async (req, res) => {
      const dayRaw = typeof req.query.day === 'string' ? req.query.day.trim() : '';
      const validDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
      const day = (validDays as readonly string[]).includes(dayRaw)
        ? (dayRaw as (typeof validDays)[number])
        : undefined;
      const result = await service.getParentChildTimetable(
        req.authUser!,
        String(req.params.studentId),
        day
      );
      res.json(result);
    })
  );

  router.get(
    '/parent/calendar-events',
    withAuth(async (req, res) => {
      const studentId =
        typeof req.query.studentId === 'string' && req.query.studentId.trim()
          ? req.query.studentId.trim()
          : undefined;
      const eventType =
        req.query.eventType === 'holiday' ||
        req.query.eventType === 'exam' ||
        req.query.eventType === 'event' ||
        req.query.eventType === 'important_date'
          ? req.query.eventType
          : undefined;
      const events = await service.listParentCalendarEvents(req.authUser!, {
        studentId,
        eventType,
      });
      res.json({ events });
    })
  );

  // Teacher read-only assigned-class timetable & academic calendar
  router.get(
    '/teacher/classes/:classId/timetable',
    withAuth(async (req, res) => {
      const result = await service.getTeacherClassTimetable(
        req.authUser!,
        String(req.params.classId)
      );
      res.json(result);
    })
  );

  router.get(
    '/teacher/calendar-events',
    withAuth(async (req, res) => {
      const eventType =
        req.query.eventType === 'holiday' ||
        req.query.eventType === 'exam' ||
        req.query.eventType === 'event' ||
        req.query.eventType === 'important_date'
          ? req.query.eventType
          : undefined;
      const events = await service.listTeacherCalendarEvents(req.authUser!, eventType);
      res.json({ events });
    })
  );

  // Persisted notifications & user notification preferences
  router.get(
    '/notifications',
    withAuth(async (req, res) => {
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const notifications = await service.listMyNotifications(
        req.authUser!,
        Number.isFinite(limitRaw) ? limitRaw : undefined
      );
      res.json({ notifications });
    })
  );

  router.patch(
    '/notifications/:notificationId/read',
    withAuth(async (req, res) => {
      const notification = await service.markMyNotificationRead(
        req.authUser!,
        String(req.params.notificationId)
      );
      res.json({ notification });
    })
  );

  router.get(
    '/notifications/preferences',
    withAuth(async (req, res) => {
      const preferences = await service.getMyNotificationPreferences(req.authUser!);
      res.json({ preferences });
    })
  );

  router.put(
    '/notifications/preferences',
    withAuth(async (req, res) => {
      const preferences = await service.updateMyNotificationPreferences(
        req.authUser!,
        req.body
      );
      res.json({ preferences });
    })
  );

  // ===========================================================================
  // Phase 3B — Homework & Assignments (Teacher, Admin, Parent & Attachments)
  // ===========================================================================

  const validHomeworkStatuses = new Set(['draft', 'published', 'closed', 'archived']);
  const parseHomeworkStatus = (raw: unknown) =>
    typeof raw === 'string' && validHomeworkStatuses.has(raw)
      ? (raw as 'draft' | 'published' | 'closed' | 'archived')
      : undefined;

  // Teacher homework management (strictly assigned class & subject)
  router.get(
    '/teacher/homework',
    withAuth(async (req, res) => {
      const classId =
        typeof req.query.classId === 'string' && req.query.classId.trim()
          ? req.query.classId.trim()
          : undefined;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const homework = await service.listTeacherHomework(req.authUser!, {
        classId,
        status: parseHomeworkStatus(req.query.status),
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
      });
      res.json({ homework });
    })
  );

  router.post(
    '/teacher/homework',
    withAuth(async (req, res) => {
      const result = await service.createHomework(req.authUser!, req.authUser!.schoolId, req.body);
      res.status(201).json(result);
    })
  );

  router.get(
    '/teacher/homework/:homeworkId',
    withAuth(async (req, res) => {
      const homework = await service.getHomeworkDetailForStaff(
        req.authUser!,
        req.authUser!.schoolId,
        String(req.params.homeworkId)
      );
      res.json({ homework });
    })
  );

  router.patch(
    '/teacher/homework/:homeworkId',
    withAuth(async (req, res) => {
      const homework = await service.updateHomework(
        req.authUser!,
        req.authUser!.schoolId,
        String(req.params.homeworkId),
        req.body
      );
      res.json({ homework });
    })
  );

  router.post(
    '/teacher/homework/:homeworkId/publish',
    withAuth(async (req, res) => {
      const result = await service.publishHomework(
        req.authUser!,
        req.authUser!.schoolId,
        String(req.params.homeworkId),
        req.body
      );
      res.json(result);
    })
  );

  router.post(
    '/teacher/homework/:homeworkId/close',
    withAuth(async (req, res) => {
      const homework = await service.transitionHomeworkStatus(
        req.authUser!,
        req.authUser!.schoolId,
        String(req.params.homeworkId),
        'closed'
      );
      res.json({ homework });
    })
  );

  router.get(
    '/teacher/homework/:homeworkId/history',
    withAuth(async (req, res) => {
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const history = await service.listHomeworkHistoryForStaff(
        req.authUser!,
        req.authUser!.schoolId,
        String(req.params.homeworkId),
        Number.isFinite(limitRaw) ? limitRaw : undefined
      );
      res.json({ history });
    })
  );

  // Admin homework oversight, history, archiving & deduplicated deadline reminders
  router.get(
    '/admin/homework',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const classId =
        typeof req.query.classId === 'string' && req.query.classId.trim()
          ? req.query.classId.trim()
          : undefined;
      const subjectId =
        typeof req.query.subjectId === 'string' && req.query.subjectId.trim()
          ? req.query.subjectId.trim()
          : undefined;
      const teacherUid =
        typeof req.query.teacherUid === 'string' && req.query.teacherUid.trim()
          ? req.query.teacherUid.trim()
          : undefined;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const homework = await service.listAdminHomework(req.authUser!, schoolId, {
        classId,
        subjectId,
        teacherUid,
        status: parseHomeworkStatus(req.query.status),
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
      });
      res.json({ homework });
    })
  );

  router.post(
    '/admin/homework',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.createHomework(req.authUser!, schoolId, req.body);
      res.status(201).json(result);
    })
  );

  router.patch(
    '/admin/homework/:homeworkId',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const homework = await service.updateHomework(
        req.authUser!,
        schoolId,
        String(req.params.homeworkId),
        req.body
      );
      res.json({ homework });
    })
  );

  router.post(
    '/admin/homework/:homeworkId/publish',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.publishHomework(
        req.authUser!,
        schoolId,
        String(req.params.homeworkId),
        req.body
      );
      res.json(result);
    })
  );

  router.post(
    '/admin/homework/:homeworkId/archive',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const homework = await service.transitionHomeworkStatus(
        req.authUser!,
        schoolId,
        String(req.params.homeworkId),
        'archived'
      );
      res.json({ homework });
    })
  );

  router.get(
    '/admin/homework/:homeworkId/history',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const history = await service.listHomeworkHistoryForStaff(
        req.authUser!,
        schoolId,
        String(req.params.homeworkId),
        Number.isFinite(limitRaw) ? limitRaw : undefined
      );
      res.json({ history });
    })
  );

  router.post(
    '/admin/homework/send-reminders',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.sendHomeworkDeadlineReminders(req.authUser!, schoolId, req.body);
      res.json(result);
    })
  );

  // Secure server-mediated homework attachments
  router.post(
    '/homework/:homeworkId/attachments',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.uploadHomeworkAttachment(
        req.authUser!,
        schoolId,
        String(req.params.homeworkId),
        req.body
      );
      res.status(201).json(result);
    })
  );

  router.delete(
    '/homework/:homeworkId/attachments/:attachmentId',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const homework = await service.deleteHomeworkAttachment(
        req.authUser!,
        schoolId,
        String(req.params.homeworkId),
        String(req.params.attachmentId)
      );
      res.json({ homework });
    })
  );

  router.get(
    '/homework/:homeworkId/attachments/:attachmentId/download',
    withAuth(async (req, res) => {
      const file = await service.downloadHomeworkAttachment(
        req.authUser!,
        String(req.params.homeworkId),
        String(req.params.attachmentId)
      );
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${file.fileName.replace(/["\\\r\n]/g, '_')}"`
      );
      res.send(file.bytes);
    })
  );

  // Parent multi-child homework feed & tracking
  router.get(
    '/parent/homework',
    withAuth(async (req, res) => {
      const studentId =
        typeof req.query.studentId === 'string' && req.query.studentId.trim()
          ? req.query.studentId.trim()
          : undefined;
      const statusRaw = req.query.status;
      const status =
        statusRaw === 'pending' || statusRaw === 'in_progress' || statusRaw === 'completed'
          ? statusRaw
          : undefined;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const feed = await service.listParentHomeworkFeed(req.authUser!, {
        studentId,
        status,
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
      });
      res.json({ feed });
    })
  );

  router.put(
    '/parent/homework/:homeworkId/tracking',
    withAuth(async (req, res) => {
      const tracking = await service.updateParentHomeworkTracking(
        req.authUser!,
        String(req.params.homeworkId),
        req.body
      );
      res.json({ tracking });
    })
  );

  // ===========================================================================
  // Phase 3C — Academic Progress, Assessment Management & Report Cards
  // ===========================================================================

  const validTerms = new Set(['term_1', 'term_2', 'term_3', 'final']);
  const parseTerm = (raw: unknown) =>
    typeof raw === 'string' && validTerms.has(raw)
      ? (raw as 'term_1' | 'term_2' | 'term_3' | 'final')
      : undefined;

  const validAssessmentStatuses = new Set(['draft', 'submitted', 'reviewed', 'published']);
  const parseAssessmentStatus = (raw: unknown) =>
    typeof raw === 'string' && validAssessmentStatuses.has(raw)
      ? (raw as 'draft' | 'submitted' | 'reviewed' | 'published')
      : undefined;

  const validCorrectionStatuses = new Set(['pending', 'approved', 'rejected']);
  const parseCorrectionStatus = (raw: unknown) =>
    typeof raw === 'string' && validCorrectionStatuses.has(raw)
      ? (raw as 'pending' | 'approved' | 'rejected')
      : undefined;

  const validReportCardStatuses = new Set(['draft', 'published', 'superseded']);
  const parseReportCardStatus = (raw: unknown) =>
    typeof raw === 'string' && validReportCardStatuses.has(raw)
      ? (raw as 'draft' | 'published' | 'superseded')
      : undefined;

  // Grading configuration (admin)
  router.get(
    '/admin/grading-config',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const academicYearId =
        typeof req.query.academicYearId === 'string' && req.query.academicYearId.trim()
          ? req.query.academicYearId.trim()
          : 'ay-2026-27';
      const gradingConfig = await service.getGradingConfig(req.authUser!, schoolId, academicYearId);
      res.json({ gradingConfig });
    })
  );

  router.put(
    '/admin/grading-config',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const gradingConfig = await service.upsertGradingConfig(req.authUser!, schoolId, req.body);
      res.json({ gradingConfig });
    })
  );

  // Teacher assessment management & marks entry
  router.get(
    '/teacher/assessments',
    withAuth(async (req, res) => {
      const classId =
        typeof req.query.classId === 'string' && req.query.classId.trim()
          ? req.query.classId.trim()
          : undefined;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const assessments = await service.listTeacherAssessments(req.authUser!, {
        classId,
        termId: parseTerm(req.query.termId),
        status: parseAssessmentStatus(req.query.status),
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
      });
      res.json({ assessments });
    })
  );

  router.post(
    '/teacher/assessments',
    withAuth(async (req, res) => {
      const assessment = await service.createAssessment(req.authUser!, req.body);
      res.status(201).json({ assessment });
    })
  );

  router.get(
    '/teacher/assessments/:assessmentId',
    withAuth(async (req, res) => {
      const detail = await service.getAssessmentDetailForStaff(
        req.authUser!,
        req.authUser!.schoolId,
        String(req.params.assessmentId)
      );
      res.json(detail);
    })
  );

  router.patch(
    '/teacher/assessments/:assessmentId',
    withAuth(async (req, res) => {
      const assessment = await service.updateAssessment(
        req.authUser!,
        String(req.params.assessmentId),
        req.body
      );
      res.json({ assessment });
    })
  );

  router.put(
    '/teacher/assessments/:assessmentId/marks',
    withAuth(async (req, res) => {
      const assessment = await service.saveAssessmentMarks(
        req.authUser!,
        String(req.params.assessmentId),
        req.body
      );
      res.json({ assessment });
    })
  );

  router.post(
    '/teacher/assessments/:assessmentId/submit',
    withAuth(async (req, res) => {
      const assessment = await service.submitAssessment(
        req.authUser!,
        String(req.params.assessmentId)
      );
      res.json({ assessment });
    })
  );

  router.get(
    '/teacher/assessments/:assessmentId/history',
    withAuth(async (req, res) => {
      const history = await service.listAssessmentHistoryForStaff(
        req.authUser!,
        req.authUser!.schoolId,
        String(req.params.assessmentId)
      );
      res.json({ history });
    })
  );

  router.post(
    '/teacher/assessments/:assessmentId/correction-requests',
    withAuth(async (req, res) => {
      const correction = await service.createResultCorrectionRequest(
        req.authUser!,
        String(req.params.assessmentId),
        req.body
      );
      res.status(201).json({ correction });
    })
  );

  router.get(
    '/teacher/correction-requests',
    withAuth(async (req, res) => {
      const corrections = await service.listCorrectionRequests(
        req.authUser!,
        req.authUser!.schoolId,
        parseCorrectionStatus(req.query.status)
      );
      res.json({ corrections });
    })
  );

  // Admin assessment oversight, review, publication & correction approvals
  router.get(
    '/admin/assessments',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const academicYearId =
        typeof req.query.academicYearId === 'string' && req.query.academicYearId.trim()
          ? req.query.academicYearId.trim()
          : undefined;
      const classId =
        typeof req.query.classId === 'string' && req.query.classId.trim()
          ? req.query.classId.trim()
          : undefined;
      const subjectId =
        typeof req.query.subjectId === 'string' && req.query.subjectId.trim()
          ? req.query.subjectId.trim()
          : undefined;
      const assessments = await service.listAdminAssessments(req.authUser!, schoolId, {
        academicYearId,
        termId: parseTerm(req.query.termId),
        classId,
        subjectId,
        status: parseAssessmentStatus(req.query.status),
      });
      res.json({ assessments });
    })
  );

  router.get(
    '/admin/assessments/:assessmentId',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const detail = await service.getAssessmentDetailForStaff(
        req.authUser!,
        schoolId,
        String(req.params.assessmentId)
      );
      res.json(detail);
    })
  );

  router.post(
    '/admin/assessments/:assessmentId/review',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const assessment = await service.reviewAssessment(
        req.authUser!,
        schoolId,
        String(req.params.assessmentId),
        req.body
      );
      res.json({ assessment });
    })
  );

  router.post(
    '/admin/assessments/:assessmentId/publish',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const notifyParents = req.body?.notifyParents !== false;
      const result = await service.publishAssessment(
        req.authUser!,
        schoolId,
        String(req.params.assessmentId),
        notifyParents
      );
      res.json(result);
    })
  );

  router.get(
    '/admin/assessments/:assessmentId/history',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const history = await service.listAssessmentHistoryForStaff(
        req.authUser!,
        schoolId,
        String(req.params.assessmentId)
      );
      res.json({ history });
    })
  );

  router.get(
    '/admin/correction-requests',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const corrections = await service.listCorrectionRequests(
        req.authUser!,
        schoolId,
        parseCorrectionStatus(req.query.status)
      );
      res.json({ corrections });
    })
  );

  router.post(
    '/admin/correction-requests/:requestId/review',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const correction = await service.reviewResultCorrectionRequest(
        req.authUser!,
        schoolId,
        String(req.params.requestId),
        req.body
      );
      res.json({ correction });
    })
  );

  // Report cards (admin generation/publishing + server-mediated PDF stream)
  router.get(
    '/admin/report-cards',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const classId =
        typeof req.query.classId === 'string' && req.query.classId.trim()
          ? req.query.classId.trim()
          : undefined;
      const reportCards = await service.listAdminReportCards(req.authUser!, schoolId, {
        classId,
        termId: parseTerm(req.query.termId),
        status: parseReportCardStatus(req.query.status),
      });
      res.json({ reportCards });
    })
  );

  router.post(
    '/admin/report-cards/generate',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.generateReportCards(req.authUser!, schoolId, req.body);
      res.status(201).json(result);
    })
  );

  router.post(
    '/admin/report-cards/:reportCardId/publish',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const result = await service.publishReportCard(
        req.authUser!,
        schoolId,
        String(req.params.reportCardId),
        req.body
      );
      res.json(result);
    })
  );

  router.get(
    '/report-cards/:reportCardId/download',
    withAuth(async (req, res) => {
      const file = await service.downloadReportCardPdf(
        req.authUser!,
        String(req.params.reportCardId)
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${file.fileName.replace(/["\\\r\n]/g, '_')}"`
      );
      res.send(file.bytes);
    })
  );

  // Parent academic progress & published report cards
  router.get(
    '/parent/children/:studentId/progress',
    withAuth(async (req, res) => {
      const progress = await service.getParentChildAcademicProgress(
        req.authUser!,
        String(req.params.studentId)
      );
      res.json({ progress });
    })
  );

  router.get(
    '/parent/report-cards',
    withAuth(async (req, res) => {
      const studentId =
        typeof req.query.studentId === 'string' && req.query.studentId.trim()
          ? req.query.studentId.trim()
          : undefined;
      const reportCards = await service.listParentReportCards(req.authUser!, studentId);
      res.json({ reportCards });
    })
  );

  // ===========================================================================
  // Phase 3D — Fee Management, Online Payments, Digital Receipts & Finance Admin
  // ===========================================================================

  const validReportTypes = new Set<FinanceReportType>([
    'daily_collection',
    'monthly_collection',
    'class_wise_collection',
    'student_outstanding',
    'fee_category',
    'overdue',
    'concessions',
    'refunds',
    'reconciliation',
  ]);

  // Public raw-body webhook endpoint (protected strictly by HMAC-SHA256 timing-safe signature)
  router.post('/finance/webhooks/payment', async (req: AuthedRequest, res, next) => {
    try {
      const signature =
        req.header('x-vda-signature') ||
        req.header('x-razorpay-signature') ||
        req.header('x-webhook-signature') ||
        '';
      const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
      const result = await financeService.handlePaymentWebhook({
        rawBody,
        signatureHeader: signature,
        clientKey: getClientKey(req),
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Minimal non-PII receipt authenticity verification (rate-limited, school-scoped)
  router.get('/finance/receipts/verify', async (req, res, next) => {
    try {
      const schoolId =
        typeof req.query.schoolId === 'string' && req.query.schoolId.trim()
          ? req.query.schoolId.trim()
          : 'vda-krishnapur-demo';
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const result = await financeService.verifyReceiptByCode(
        schoolId,
        code,
        getClientKey(req)
      );
      res.status(result.verified ? 200 : 404).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Binary PDF downloads (Bearer/Cookie auth, server-mediated, no public URLs)
  router.get(
    '/finance/invoices/:invoiceId/download',
    withAuth(async (req, res) => {
      const file = await financeService.downloadInvoicePdf(
        req.authUser!,
        String(req.params.invoiceId)
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${file.fileName.replace(/["\\\r\n]/g, '_')}"`
      );
      res.send(file.bytes);
    })
  );

  router.get(
    '/finance/receipts/:receiptId/download',
    withAuth(async (req, res) => {
      const file = await financeService.downloadReceiptPdf(
        req.authUser!,
        String(req.params.receiptId)
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${file.fileName.replace(/["\\\r\n]/g, '_')}"`
      );
      res.send(file.bytes);
    })
  );

  // Parent Fee Centre & online payment checkout endpoints
  router.get(
    '/parent/children/:studentId/fees',
    withAuth(async (req, res) => {
      const summary = await financeService.getParentChildFeeSummary(
        req.authUser!,
        String(req.params.studentId)
      );
      res.json(summary);
    })
  );

  router.post(
    '/parent/fees/orders',
    withAuth(async (req, res) => {
      const result = await financeService.createPaymentOrder(req.authUser!, req.body);
      res.status(201).json(result);
    })
  );

  router.post(
    '/parent/fees/verify',
    withAuth(async (req, res) => {
      const result = await financeService.verifyCheckoutPayment(req.authUser!, req.body);
      res.json(result);
    })
  );

  // Admin & Accountant finance endpoints
  router.get(
    '/finance/settings',
    withAuth(async (req, res) => {
      const settings = await financeService.getSettings(req.authUser!, requestedSchoolFromQuery(req));
      res.json({ settings });
    })
  );

  router.put(
    '/finance/settings',
    withAuth(async (req, res) => {
      const settings = await financeService.updateSettings(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.json({ settings });
    })
  );

  router.get(
    '/finance/overview',
    withAuth(async (req, res) => {
      const overview = await financeService.getAdminOverview(
        req.authUser!,
        requestedSchoolFromQuery(req)
      );
      res.json({ overview });
    })
  );

  router.get(
    '/finance/categories',
    withAuth(async (req, res) => {
      const categories = await financeService.listCategories(
        req.authUser!,
        requestedSchoolFromQuery(req)
      );
      res.json({ categories });
    })
  );

  router.post(
    '/finance/categories',
    withAuth(async (req, res) => {
      const category = await financeService.createCategory(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ category });
    })
  );

  router.patch(
    '/finance/categories/:categoryId',
    withAuth(async (req, res) => {
      const category = await financeService.toggleCategory(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.categoryId),
        Boolean(req.body?.isActive)
      );
      res.json({ category });
    })
  );

  router.get(
    '/finance/structures',
    withAuth(async (req, res) => {
      const structures = await financeService.listStructures(
        req.authUser!,
        requestedSchoolFromQuery(req)
      );
      res.json({ structures });
    })
  );

  router.post(
    '/finance/structures',
    withAuth(async (req, res) => {
      const structure = await financeService.createStructure(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ structure });
    })
  );

  router.patch(
    '/finance/structures/:structureId',
    withAuth(async (req, res) => {
      const structure = await financeService.updateStructure(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.structureId),
        req.body
      );
      res.json({ structure });
    })
  );

  router.post(
    '/finance/structures/:structureId/status',
    withAuth(async (req, res) => {
      const nextStatus = req.body?.status === 'inactive' ? 'inactive' : 'active';
      const structure = await financeService.setStructureStatus(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.structureId),
        nextStatus
      );
      res.json({ structure });
    })
  );

  router.post(
    '/finance/assignments',
    withAuth(async (req, res) => {
      const result = await financeService.assignFeeStructure(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json(result);
    })
  );

  router.post(
    '/finance/charges',
    withAuth(async (req, res) => {
      const result = await financeService.createIndividualCharge(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json(result);
    })
  );

  router.get(
    '/finance/invoices',
    withAuth(async (req, res) => {
      const studentId =
        typeof req.query.studentId === 'string' && req.query.studentId.trim()
          ? req.query.studentId.trim()
          : undefined;
      const classId =
        typeof req.query.classId === 'string' && req.query.classId.trim()
          ? req.query.classId.trim()
          : undefined;
      const status =
        typeof req.query.status === 'string' && req.query.status.trim()
          ? req.query.status.trim()
          : undefined;
      const invoices = await financeService.listAdminInvoices(
        req.authUser!,
        requestedSchoolFromQuery(req),
        { studentId, classId, status }
      );
      res.json({ invoices });
    })
  );

  router.get(
    '/finance/invoices/:invoiceId',
    withAuth(async (req, res) => {
      const detail = await financeService.getInvoiceDetail(
        req.authUser!,
        requestedSchoolFromQuery(req),
        String(req.params.invoiceId)
      );
      res.json(detail);
    })
  );

  router.post(
    '/finance/invoices/:invoiceId/adjust',
    withAuth(async (req, res) => {
      const invoice = await financeService.adjustInvoice(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.invoiceId),
        req.body
      );
      res.json({ invoice });
    })
  );

  router.post(
    '/finance/invoices/:invoiceId/cancel',
    withAuth(async (req, res) => {
      const invoice = await financeService.cancelInvoice(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.invoiceId),
        req.body
      );
      res.json({ invoice });
    })
  );

  router.post(
    '/finance/late-fees/apply',
    withAuth(async (req, res) => {
      const asOfDateIso = typeof req.body?.asOfDateIso === 'string' ? req.body.asOfDateIso : undefined;
      const result = await financeService.evaluateAndApplyLateFees(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        asOfDateIso
      );
      res.json(result);
    })
  );

  router.post(
    '/finance/invoices/:invoiceId/waive-late-fee',
    withAuth(async (req, res) => {
      const invoice = await financeService.waiveLateFee(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.invoiceId),
        req.body
      );
      res.json({ invoice });
    })
  );

  router.get(
    '/finance/concessions',
    withAuth(async (req, res) => {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const concessions = await financeService.listConcessions(
        req.authUser!,
        requestedSchoolFromQuery(req),
        status
      );
      res.json({ concessions });
    })
  );

  router.post(
    '/finance/concessions',
    withAuth(async (req, res) => {
      const concession = await financeService.createConcession(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ concession });
    })
  );

  router.post(
    '/finance/concessions/:concessionId/review',
    withAuth(async (req, res) => {
      const concession = await financeService.reviewConcession(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.concessionId),
        req.body
      );
      res.json({ concession });
    })
  );

  router.get(
    '/finance/payments',
    withAuth(async (req, res) => {
      const status =
        typeof req.query.status === 'string' && req.query.status.trim()
          ? (req.query.status.trim() as NonNullable<Parameters<typeof financeService.listAdminPayments>[2]>['status'])
          : undefined;
      const invoiceId =
        typeof req.query.invoiceId === 'string' && req.query.invoiceId.trim()
          ? req.query.invoiceId.trim()
          : undefined;
      const payments = await financeService.listAdminPayments(
        req.authUser!,
        requestedSchoolFromQuery(req),
        { status, invoiceId }
      );
      res.json({ payments });
    })
  );

  router.post(
    '/finance/payments/offline',
    withAuth(async (req, res) => {
      const result = await financeService.recordOfflinePayment(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json(result);
    })
  );

  router.get(
    '/finance/receipts',
    withAuth(async (req, res) => {
      const receipts = await financeService.listAdminReceipts(
        req.authUser!,
        requestedSchoolFromQuery(req)
      );
      res.json({ receipts });
    })
  );

  router.get(
    '/finance/refunds',
    withAuth(async (req, res) => {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const refunds = await financeService.listRefunds(
        req.authUser!,
        requestedSchoolFromQuery(req),
        status
      );
      res.json({ refunds });
    })
  );

  router.post(
    '/finance/refunds',
    withAuth(async (req, res) => {
      const refund = await financeService.createRefundRequest(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        req.body
      );
      res.status(201).json({ refund });
    })
  );

  router.post(
    '/finance/refunds/:refundId/review',
    withAuth(async (req, res) => {
      const refund = await financeService.reviewRefundRequest(
        req.authUser!,
        requestedSchoolFromBody(req) ?? requestedSchoolFromQuery(req),
        String(req.params.refundId),
        req.body
      );
      res.json({ refund });
    })
  );

  router.get(
    '/finance/reports/:reportType',
    withAuth(async (req, res) => {
      const rt = String(req.params.reportType) as FinanceReportType;
      if (!validReportTypes.has(rt)) {
        throw new AuthServiceError(400, 'INVALID_REPORT_TYPE', `Unsupported report type "${rt}".`);
      }
      if (req.query.format === 'csv') {
        const exported = await financeService.exportReportCsv(
          req.authUser!,
          requestedSchoolFromQuery(req),
          rt
        );
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${exported.fileName.replace(/["\\\r\n]/g, '_')}"`
        );
        res.send(exported.csv);
        return;
      }
      const report = await financeService.generateReport(
        req.authUser!,
        requestedSchoolFromQuery(req),
        rt
      );
      res.json({ report });
    })
  );

  // Centralized error responder (never leaks stack traces or secrets)
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AuthServiceError) {
      const body: Record<string, unknown> = {
        error: err.message,
        code: err.code,
      };
      if (err.details !== undefined) {
        body.details = err.details;
      }
      res.status(err.statusCode).json(body);
      return;
    }
    res.status(500).json({
      error: 'An unexpected authentication service error occurred.',
      code: 'INTERNAL_ERROR',
    });
  });

  return { router, service, financeService, paymentGateway };
}

export function createExpressApp(options?: CreateAppOptions) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  // Bounded payload size + rawBody capture for HMAC-SHA256 payment webhook verification
  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        (req as AuthedRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  const { router, service, financeService, paymentGateway } = createApiRouter(options);
  app.use('/api', router);

  return { app, service, financeService, paymentGateway };
}
