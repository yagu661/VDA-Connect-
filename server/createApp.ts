import express, { type NextFunction, type Request, type Response } from 'express';
import type { AuthSessionUser } from '../packages/types';
import { AuthService, AuthServiceError } from './authService';
import { createEnvSmsProvider, type SmsOtpProvider } from './smsProvider';
import type { AuthDataStore } from './authStore';
import { MAX_IMPORT_BYTES, parseStudentImportFile } from './importParser';

/**
 * VDA Connect — Phase 2A Express API Factory
 * Mounts /api/auth/*, /api/parent/*, /api/student/*, and /api/admin/*
 * with strict input validation, Bearer token auth, tenant isolation, and security headers.
 */

interface AuthedRequest extends Request {
  authUser?: AuthSessionUser;
  rawToken?: string;
}

export interface CreateAppOptions {
  store?: AuthDataStore;
  smsProvider?: SmsOtpProvider;
  clock?: () => number;
}

function getBearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function getClientKey(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createApiRouter(options?: CreateAppOptions) {
  const service = new AuthService({
    store: options?.store,
    smsProvider: options?.smsProvider ?? createEnvSmsProvider(),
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

  const requireAuth = (req: AuthedRequest, _res: Response, next: NextFunction) => {
    try {
      const token = getBearerToken(req);
      const user = service.authenticateToken(token);
      req.authUser = user;
      req.rawToken = token || undefined;
      next();
    } catch (err) {
      next(err);
    }
  };

  // Public auth status & integration readiness (no secrets returned)
  router.get('/auth/status', (req, res) => {
    const schoolId = typeof req.query.schoolId === 'string' ? req.query.schoolId : 'vda-krishnapur-demo';
    res.json(service.getPublicStatus(schoolId));
  });

  // One-time initial administrator setup (locks immediately once claimed or env-configured)
  router.post('/auth/bootstrap-admin', (req, res, next) => {
    try {
      const result = service.bootstrapInitialAdmin(req.body);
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

  router.post('/auth/otp/verify', (req, res, next) => {
    try {
      const result = service.verifyOtpChallenge(req.body, getClientKey(req));
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/parent/register/complete', (req, res, next) => {
    try {
      const result = service.completeParentRegistration(req.body);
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

  router.post('/auth/forgot-password/complete', (req, res, next) => {
    try {
      const result = service.completeParentPasswordReset(req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Role-specific sign-in endpoints
  router.post('/auth/login/parent', (req, res, next) => {
    try {
      res.json(service.loginParent(req.body));
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login/student', (req, res, next) => {
    try {
      res.json(service.loginStudent(req.body));
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login/staff', (req, res, next) => {
    try {
      res.json(service.loginStaff(req.body));
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.authUser });
  });

  router.post('/auth/logout', (req, res) => {
    service.logout(getBearerToken(req));
    res.json({ signedOut: true });
  });

  // Student self-password-change is strictly blocked by policy
  router.post('/student/password/change', requireAuth, (req: AuthedRequest, _res, next) => {
    try {
      service.rejectStudentSelfPasswordChange(req.authUser!);
    } catch (err) {
      next(err);
    }
  });

  // Parent linked children & parent-only student password reset
  router.get('/parent/children', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      res.json({ children: service.listLinkedChildrenForParent(req.authUser!) });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/parent/students/:studentId/reset-password',
    requireAuth,
    (req: AuthedRequest, res, next) => {
      try {
        const credential = service.resetStudentPasswordByParent(req.authUser!, req.params.studentId);
        res.status(200).json(credential);
      } catch (err) {
        next(err);
      }
    }
  );

  // Admin staff account management (strictly schoolId-scoped)
  router.get('/admin/staff', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      res.json({ staff: service.listStaffAccounts(req.authUser!, schoolId) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/admin/staff', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const created = service.createStaffAccount(req.authUser!, req.body);
      res.status(201).json({ staff: created });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/admin/staff/:uid', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const updated = service.updateStaffAccount(req.authUser!, req.params.uid, req.body);
      res.json({ staff: updated });
    } catch (err) {
      next(err);
    }
  });

  // Admin CSV/XLSX import dry-run validation & commit
  const handleImport = async (req: AuthedRequest, res: Response, next: NextFunction, commit: boolean) => {
    try {
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : '';
      const fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64 : '';
      const academicYear = typeof req.body?.academicYear === 'string' ? req.body.academicYear : '';
      const schoolId =
        typeof req.body?.schoolId === 'string' && req.body.schoolId.trim()
          ? req.body.schoolId.trim()
          : req.authUser!.schoolId;

      if (!fileName || !fileBase64) {
        throw new AuthServiceError(400, 'MISSING_FILE', 'Upload a .csv or .xlsx student roster file.');
      }

      const buffer = Buffer.from(fileBase64, 'base64');
      if (buffer.length > MAX_IMPORT_BYTES) {
        throw new AuthServiceError(413, 'FILE_TOO_LARGE', 'Import file exceeds the 5 MB safety limit.');
      }

      const parsed = await parseStudentImportFile({ fileName, buffer });
      if (parsed.missingHeaders.length > 0) {
        throw new AuthServiceError(
          400,
          'MISSING_HEADERS',
          `Missing required column header(s): ${parsed.missingHeaders.join(', ')}.`
        );
      }

      if (commit) {
        const result = service.commitStudentImport({
          actor: req.authUser!,
          schoolId,
          academicYear,
          fileName,
          records: parsed.records,
        });
        res.status(201).json(result);
        return;
      }

      const report = service.validateStudentImport({
        actor: req.authUser!,
        schoolId,
        academicYear,
        fileName,
        records: parsed.records,
      });
      res.status(200).json(report);
    } catch (err) {
      if (err instanceof AuthServiceError) {
        next(err);
        return;
      }
      next(
        new AuthServiceError(
          400,
          'PARSE_ERROR',
          err instanceof Error ? err.message : 'Unable to parse the uploaded roster file.'
        )
      );
    }
  };

  router.post('/admin/students/import/validate', requireAuth, (req: AuthedRequest, res, next) => {
    void handleImport(req, res, next, false);
  });

  router.post('/admin/students/import/commit', requireAuth, (req: AuthedRequest, res, next) => {
    void handleImport(req, res, next, true);
  });

  router.get('/admin/audit-logs', requireAuth, (req: AuthedRequest, res, next) => {
    try {
      const schoolId =
        typeof req.query.schoolId === 'string' ? req.query.schoolId : req.authUser!.schoolId;
      res.json({ logs: service.listAuditLogs(req.authUser!, schoolId) });
    } catch (err) {
      next(err);
    }
  });

  // Centralized error responder (never leaks stack traces or secrets)
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AuthServiceError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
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
