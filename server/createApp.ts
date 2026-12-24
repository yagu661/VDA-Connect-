import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AuthSessionUser } from '../packages/types';
import { AuthService, AuthServiceError, SESSION_TTL_MS } from './authService';
import { createEnvSmsProvider, type SmsOtpProvider } from './smsProvider';
import type { AuthDataStore } from './authStore';
import type { AuthRepository } from './authRepository';
import type { AuthStorageBackend } from './firebaseAdmin';
import { MAX_IMPORT_BYTES, parseStudentImportFile } from './importParser';

/**
 * VDA Connect — Phase 2B Express API Factory
 * Mounts /api/auth/*, /api/parent/*, /api/student/*, and /api/admin/*
 * with async persistent repository backing, HttpOnly; Secure; SameSite=None; Partitioned
 * session cookies + CSRF validation (Origin / X-Requested-With), Bearer token support,
 * strict tenant isolation, and security headers.
 */

export const SESSION_COOKIE_NAME = 'vda_session';
const SESSION_MAX_AGE_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface AuthedRequest extends Request {
  authUser?: AuthSessionUser;
  rawToken?: string;
  authSource?: 'bearer' | 'cookie';
}

export interface CreateAppOptions {
  repository?: AuthRepository;
  store?: AuthDataStore;
  smsProvider?: SmsOtpProvider;
  clock?: () => number;
  storageBackend?: AuthStorageBackend;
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

  // Admin staff account management (strictly schoolId-scoped, cursor-paginated)
  router.get(
    '/admin/staff',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : undefined;
      const roleParam = typeof req.query.role === 'string' && req.query.role.trim() ? req.query.role.trim() : undefined;
      const isActiveParam =
        req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined;

      const page = await service.listStaffAccountsPaginated(req.authUser!, {
        schoolId,
        role: roleParam as Parameters<typeof service.listStaffAccountsPaginated>[1]['role'],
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
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : undefined;
      const classId = typeof req.query.classId === 'string' && req.query.classId.trim() ? req.query.classId.trim() : undefined;
      const sectionName = typeof req.query.sectionName === 'string' && req.query.sectionName.trim() ? req.query.sectionName.trim() : undefined;
      const academicYear = typeof req.query.academicYear === 'string' && req.query.academicYear.trim() ? req.query.academicYear.trim() : undefined;
      const search = typeof req.query.search === 'string' && req.query.search.trim() ? req.query.search.trim() : undefined;
      const searchField = req.query.searchField === 'admissionCode' ? 'admissionCode' : 'name';

      const page = await service.listStudentsPaginated(req.authUser!, {
        schoolId,
        classId,
        sectionName,
        academicYear,
        search,
        searchField,
        limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
        cursor,
      });
      res.json({ students: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore });
    })
  );

  // Admin multi-parent link management (supports multiple verified parents per student)
  router.get(
    '/admin/students/:studentId/parents',
    withAuth(async (req, res) => {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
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
      const schoolId =
        typeof req.body?.schoolId === 'string' && req.body.schoolId.trim()
          ? req.body.schoolId.trim()
          : req.authUser!.schoolId;
      const link = await service.linkApprovedParentToStudent(req.authUser!, {
        schoolId,
        parentUid: typeof req.body?.parentUid === 'string' ? req.body.parentUid : '',
        studentId: typeof req.body?.studentId === 'string' ? req.body.studentId : '',
        relationship: req.body?.relationship,
      });
      res.status(201).json({ link });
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

  // Admin CSV/XLSX import dry-run validation, commit, inspect & resume
  const handleImport = async (
    req: AuthedRequest,
    res: Response,
    mode: 'validate' | 'commit' | 'resume'
  ) => {
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : '';
    const fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64 : '';
    const academicYear = typeof req.body?.academicYear === 'string' ? req.body.academicYear : '';
    const schoolId =
      typeof req.body?.schoolId === 'string' && req.body.schoolId.trim()
        ? req.body.schoolId.trim()
        : req.authUser!.schoolId;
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
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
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
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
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

  return { router, service };
}

export function createExpressApp(options?: CreateAppOptions) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  // Bounded payload size (accommodates up to 5 MB base64-encoded CSV/XLSX roster files)
  app.use(express.json({ limit: '8mb' }));

  const { router, service } = createApiRouter(options);
  app.use('/api', router);

  return { app, service };
}
