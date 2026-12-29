import crypto from 'crypto';
import {
  aggregateEvaluatedResults,
  ASSESSMENT_TERM_LABELS,
  canAssignRole,
  canInitiateStudentPasswordReset,
  canManageAccount,
  canTransitionAssessmentStatus,
  computeAssessmentAggregates,
  createDefaultGradingConfig,
  createNotificationDedupeKey,
  DEFAULT_NOTIFICATION_PREFERENCES,
  detectTimetableConflicts,
  evaluateHomeworkDueState,
  evaluateNotificationDispatch,
  evaluateSingleAssessmentResult,
  formatStudentUsernameForDisplay,
  getRolePermissionMatrix,
  INDEPENDENT_STUDENT_LOGIN_ENABLED,
  isInactiveStudentEnrollmentStatus,
  isSameSchoolScope,
  maskIndianMobile,
  normalizeIndianMobile,
  resolveGradeFromPercentage,
  roundTwoDecimals,
  toIndianE164,
  validateHomeworkAttachment,
  validateMarkAgainstAssessment,
} from '../packages/business-logic';
import {
  academicYearCreateSchema,
  academicYearSchema,
  academicYearUpdateSchema,
  assessmentCorrectionRequestCreateSchema,
  assessmentCorrectionReviewSchema,
  assessmentCreateSchema,
  assessmentReviewSchema,
  assessmentUpdateSchema,
  bootstrapAdminSchema,
  calendarEventCreateSchema,
  calendarEventPublishSchema,
  calendarEventUpdateSchema,
  classCreateSchema,
  classUpdateSchema,
  forgotPasswordRequestSchema,
  forgotPasswordResetSchema,
  gradingConfigUpsertSchema,
  homeworkAttachmentUploadSchema,
  homeworkCreateSchema,
  homeworkPublishSchema,
  homeworkReminderRunSchema,
  homeworkTrackingUpdateSchema,
  homeworkUpdateSchema,
  marksEntryBulkSchema,
  notificationPreferencesUpdateSchema,
  otpVerifyRequestSchema,
  parentAccountStatusUpdateSchema,
  parentLinkApproveSchema,
  parentLinkRevokeSchema,
  parentLoginSchema,
  parentMobileLookupSchema,
  parentRegistrationCompleteSchema,
  reportCardGenerateSchema,
  reportCardPublishSchema,
  scheduleConfigUpsertSchema,
  schoolProfileUpdateSchema,
  staffAccountCreateSchema,
  staffAccountUpdateSchema,
  staffLoginSchema,
  studentClassReassignSchema,
  studentCreateSchema,
  studentImportRowSchema,
  studentLifecycleSchema,
  studentLoginSchema,
  studentOfficialUpdateSchema,
  subjectCreateSchema,
  subjectUpdateSchema,
  teacherAssignmentsUpdateSchema,
  timetablePublishSchema,
  timetableUpsertSchema,
} from '../packages/validation';
import type {
  AcademicYearDTO,
  AssessmentDTO,
  AssessmentHistoryAction,
  AssessmentHistoryEntryDTO,
  AssessmentMarkEntryDTO,
  AssessmentStatus,
  AssessmentTermId,
  AuditLogEntry,
  AuthSessionUser,
  CalendarEventDTO,
  CalendarEventType,
  ClassSectionDTO,
  CorrectionRequestStatus,
  DayOfWeek,
  GradingConfigDTO,
  HomeworkAttachmentDTO,
  HomeworkDTO,
  HomeworkFeedItemDTO,
  HomeworkHistoryAction,
  HomeworkHistoryEntryDTO,
  HomeworkReminderRunResult,
  HomeworkStatus,
  NotificationPreferences,
  SubjectResultStatus,
  OneTimeStudentCredential,
  OtpChallengePurpose,
  OtpVerifyResponse,
  ParentChildTimetableResponse,
  ParentHomeworkTrackingDTO,
  ParentDetailDTO,
  ParentDirectoryItemDTO,
  ParentRegistrationCompleteResponse,
  ParentRegistrationInitResponse,
  PersistedNotificationDTO,
  ProgressAssessmentPointDTO,
  ProgressSubjectSummaryDTO,
  ProgressTermSummaryDTO,
  ReportCardDTO,
  ReportCardStatus,
  ReportCardSubjectRowDTO,
  ResultCorrectionRequestDTO,
  ScheduleConfigDTO,
  SchoolProfileDTO,
  StaffAccountSummary,
  StudentAcademicProgressDTO,
  StudentHistoryEventDTO,
  StudentImportCommitResult,
  StudentImportIssue,
  StudentImportJobSummary,
  StudentImportValidationReport,
  StudentParentLinkDTO,
  StudentSelfProfileDTO,
  StudentSummaryDTO,
  SubjectDTO,
  TeacherAssignmentDTO,
  TeacherClassDetailDTO,
  TeacherClassStudentRowDTO,
  TeacherWorkspaceAssignmentDTO,
  TeacherWorkspaceProfileDTO,
  TimetableConflictDTO,
  TimetableDTO,
  TimetableHistoryEntryDTO,
} from '../packages/types';
import { generateReportCardPdf } from './reportCardPdf';
import {
  assertTeacherAssignedToClass,
  assertTeacherRole,
  sanitizeTeacherStudentRow,
} from './authorization';
import {
  computeMobileBlindIndex,
  decryptOtpDestination,
  encryptOtpDestination,
  generateOpaqueToken,
  generateRandomId,
  generateSecureStudentPassword,
  generateSixDigitOtp,
  generateVdaStudentUsername,
  hashOpaqueToken,
  hashSecret,
  isUsingEphemeralAuthSecrets,
  verifySecret,
} from './crypto';
import type { SmsOtpProvider } from './smsProvider';
import type {
  AuthDataStore,
  StoredImportBatch,
  StoredOtpChallenge,
  StoredStudentAdmission,
  StoredUserAccount,
} from './authStore';
import {
  DEFAULT_PAGE_SIZE,
  IMPORT_CHUNK_SIZE,
  MAX_PAGE_SIZE,
  type AuditLogPageQuery,
  type AuthRepository,
  type ExistingAdmissionLockSummary,
  type PageResult,
  type ParentChildLinkRecord,
  type StaffPageQuery,
  type StudentPageQuery,
} from './authRepository';
import { InMemoryAuthRepository } from './inMemoryAuthRepository';
import type { AuthStorageBackend } from './firebaseAdmin';
import type { RawImportRecord } from './importParser';

/**
 * VDA Connect — Phase 2B Secure Authentication & Account Service (Server Only)
 *
 * All persistence operations go through the async atomic `AuthRepository` contract.
 * Production uses `FirestoreAuthRepository` (Firebase Admin SDK); in-memory preview
 * fallback is strictly forbidden when `NODE_ENV === 'production'`.
 */

export const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_RESENDS = 3;
export const REGISTRATION_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
export const LOGIN_MAX_FAILED = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_MAX_PER_WINDOW = 10;

const GENERIC_OTP_INIT_MESSAGE =
  'If this mobile number is registered in the school’s official records, a verification code step has been initiated.';
const GENERIC_LOGIN_ERROR = 'Invalid credentials or inactive account.';

export class AuthServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface AuthServiceOptions {
  repository?: AuthRepository;
  /** Legacy test convenience (non-production ONLY). */
  store?: AuthDataStore;
  smsProvider: SmsOtpProvider;
  clock?: () => number;
  storageBackend?: AuthStorageBackend;
}

function deriveFirstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName.trim();
}

function deriveClassId(className: string, sectionName: string): string {
  const cls = className.toLowerCase().replace(/^class\s+/i, '').replace(/[^a-z0-9]/g, '');
  const sec = sectionName.toLowerCase().replace(/^section\s+/i, '').replace(/[^a-z0-9]/g, '');
  return `cls-${cls}${sec}`;
}

function formatShortTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' · ').slice(0, 19);
}

function hasEnvAdminOverride(): boolean {
  const pass = process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim();
  return Boolean(pass && pass.length >= 10);
}

const CLASS_COUNT_CACHE_TTL_MS = 30 * 1000;
const PHASE3A_CACHE_TTL_MS = 30 * 1000;

export class AuthService {
  readonly repo: AuthRepository;
  readonly smsProvider: SmsOtpProvider;
  readonly storageBackend: AuthStorageBackend;
  readonly independentStudentLoginEnabled: boolean = INDEPENDENT_STUDENT_LOGIN_ENABLED;
  private readonly now: () => number;
  private readonly classCountCache = new Map<string, { count: number; expiresAtMs: number }>();
  private readonly scheduleConfigCache = new Map<
    string,
    { value: ScheduleConfigDTO | null; expiresAtMs: number }
  >();
  private readonly publishedTimetableCache = new Map<
    string,
    { value: TimetableDTO | null; expiresAtMs: number }
  >();
  private readonly publishedCalendarCache = new Map<
    string,
    { value: CalendarEventDTO[]; expiresAtMs: number }
  >();
  private readonly publishedHomeworkByClassCache = new Map<
    string,
    { value: HomeworkDTO[]; expiresAtMs: number }
  >();
  private readonly parentProgressCache = new Map<
    string,
    { value: StudentAcademicProgressDTO; expiresAtMs: number }
  >();

  constructor(options: AuthServiceOptions) {
    if (options.repository) {
      this.repo = options.repository;
      this.storageBackend =
        options.storageBackend ??
        (options.repository instanceof InMemoryAuthRepository ? 'memory_preview' : 'firestore');
    } else {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          'AuthService requires an explicit persistent FirestoreAuthRepository in production.'
        );
      }
      this.repo = new InMemoryAuthRepository({ store: options.store });
      this.storageBackend = options.storageBackend ?? 'memory_preview';
    }

    this.smsProvider = options.smsProvider;
    this.now = options.clock ?? (() => Date.now());
  }

  /** Exposed strictly for legacy non-production tests that inspect in-memory state. */
  get store(): AuthDataStore {
    if (this.repo instanceof InMemoryAuthRepository) {
      return this.repo.store;
    }
    throw new Error('Direct in-memory store access is unavailable when using persistent Firestore.');
  }

  private async checkRateLimit(bucketKey: string, limit = RATE_LIMIT_MAX_PER_WINDOW): Promise<void> {
    const result = await this.repo.checkAndIncrementRateLimitAtomic(
      bucketKey,
      limit,
      RATE_LIMIT_WINDOW_MS,
      this.now()
    );
    if (!result.allowed) {
      throw new AuthServiceError(
        429,
        'RATE_LIMITED',
        'Too many attempts. Please wait a few minutes before trying again.'
      );
    }
  }

  private async toSessionUser(account: StoredUserAccount): Promise<AuthSessionUser> {
    const linkedStudentIds =
      account.role === 'parent'
        ? (await this.repo.listApprovedParentLinks(account.schoolId, account.uid)).map(
            (l) => l.studentId
          )
        : undefined;

    return {
      uid: account.uid,
      schoolId: account.schoolId,
      role: account.role,
      displayName: account.displayName,
      firstName: account.firstName,
      email: account.email,
      username: account.username ? formatStudentUsernameForDisplay(account.username) : undefined,
      mobileMasked: account.mobileMasked,
      isActive: account.isActive,
      isSyntheticDemo: account.isSyntheticDemo,
      studentId: account.studentId,
      linkedStudentIds,
    };
  }

  private buildSessionRecord(account: StoredUserAccount): {
    rawToken: string;
    record: {
      tokenHash: string;
      uid: string;
      schoolId: string;
      role: StoredUserAccount['role'];
      tokenVersion: number;
      expiresAtMs: number;
      createdAtMs: number;
    };
  } {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const nowMs = this.now();
    return {
      rawToken,
      record: {
        tokenHash,
        uid: account.uid,
        schoolId: account.schoolId,
        role: account.role,
        tokenVersion: account.tokenVersion,
        expiresAtMs: nowMs + SESSION_TTL_MS,
        createdAtMs: nowMs,
      },
    };
  }

  private async issueSession(account: StoredUserAccount): Promise<string> {
    const { rawToken, record } = this.buildSessionRecord(account);
    await this.repo.createSession(record);
    return rawToken;
  }

  /** Returns public, non-PII configuration status for the UI (no secrets exposed). */
  async getPublicStatus(schoolId: string) {
    const schools = (await this.repo.listSchools()).map((s) => ({
      id: s.id,
      name: s.name,
      shortName: s.shortName,
      academicYear: s.academicYear,
      isDemoInstance: s.isDemoInstance,
    }));

    const hasEnvAdmin = hasEnvAdminOverride();
    const [hasAnyAdmin, isClaimed] = await Promise.all([
      this.repo.hasAnyAdmin(schoolId),
      this.repo.isBootstrapClaimed(schoolId),
    ]);

    const firebaseAdminConfigured =
      this.storageBackend === 'firestore' || this.storageBackend === 'firestore_emulator';
    const ephemeralPreviewSecrets = isUsingEphemeralAuthSecrets();

    return {
      schools,
      smsProviderConfigured: this.smsProvider.isConfigured,
      smsProviderName: this.smsProvider.providerName,
      firebaseAdminConfigured,
      storageBackend: this.storageBackend,
      ephemeralPreviewSecrets,
      adminBootstrapRequired: !hasEnvAdmin && !hasAnyAdmin && !isClaimed,
      adminEnvOverrideActive: hasEnvAdmin,
      independentStudentLoginEnabled: this.independentStudentLoginEnabled,
      productionReady:
        this.storageBackend === 'firestore' &&
        this.smsProvider.isConfigured &&
        !ephemeralPreviewSecrets,
    };
  }

  /** One-time first-run school_admin setup locked atomically via bootstrapLock/initial. */
  async bootstrapInitialAdmin(
    rawInput: unknown
  ): Promise<{ user: AuthSessionUser; accessToken: string }> {
    const parsed = bootstrapAdminSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid input.'
      );
    }

    const { schoolId, displayName, email, password } = parsed.data;
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const uid = generateRandomId('usr-adm');

    const account: StoredUserAccount = {
      uid,
      schoolId,
      role: 'school_admin',
      displayName,
      firstName: deriveFirstName(displayName),
      email: email.toLowerCase(),
      passwordHash: hashSecret(password),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const { rawToken, record: session } = this.buildSessionRecord(account);
    const outcome = await this.repo.claimInitialAdminAtomic({
      schoolId,
      account,
      hasEnvOverride: hasEnvAdminOverride(),
      session,
      auditLog: {
        id: generateRandomId('aud'),
        schoolId,
        actorRole: 'school_admin',
        actorName: displayName,
        action: 'Claimed initial school administrator account',
        entityType: 'auth',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: 'Completed one-time initial administrator setup; bootstrap endpoint is now locked.',
        createdAtMs: nowMs,
      },
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    return {
      user: await this.toSessionUser(outcome.value.account),
      accessToken: rawToken,
    };
  }

  /** Resolves and validates a Bearer or HttpOnly cookie session token against active user + tokenVersion. */
  async authenticateToken(rawToken: string | undefined | null): Promise<AuthSessionUser> {
    if (!rawToken || rawToken.length < 16) {
      throw new AuthServiceError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }

    const tokenHash = hashOpaqueToken(rawToken);
    const session = await this.repo.getSession(tokenHash);
    if (!session || this.now() > session.expiresAtMs) {
      if (session) await this.repo.deleteSession(tokenHash);
      throw new AuthServiceError(
        401,
        'SESSION_EXPIRED',
        'Your session has expired. Please sign in again.'
      );
    }

    const user = await this.repo.getUserByUid(session.uid, session.schoolId);
    if (
      !user ||
      !user.isActive ||
      (user.accountStatus && user.accountStatus !== 'active') ||
      user.tokenVersion !== session.tokenVersion
    ) {
      await this.repo.deleteSession(tokenHash);
      throw new AuthServiceError(401, 'SESSION_REVOKED', 'Your session is no longer valid.');
    }

    if (!isSameSchoolScope(session.schoolId, user.schoolId)) {
      throw new AuthServiceError(403, 'SCHOOL_SCOPE_VIOLATION', 'Invalid school scope.');
    }

    if (user.role === 'student') {
      await this.repo.deleteSession(tokenHash);
      if (!this.independentStudentLoginEnabled) {
        throw new AuthServiceError(
          403,
          'STUDENT_LOGIN_DISABLED',
          'Independent student login is disabled. Please sign in using a verified parent account.'
        );
      }
      throw new AuthServiceError(401, 'SESSION_REVOKED', 'Your session is no longer valid.');
    }

    return this.toSessionUser(user);
  }

  private assertStudentLoginEnabled(): void {
    if (!this.independentStudentLoginEnabled) {
      throw new AuthServiceError(
        403,
        'STUDENT_LOGIN_DISABLED',
        'Independent student login is disabled. Parents must sign in using their verified parent account.'
      );
    }
  }

  async logout(rawToken: string | undefined | null): Promise<void> {
    if (!rawToken) return;
    await this.repo.deleteSession(hashOpaqueToken(rawToken));
  }

  /**
   * Step 1 of Parent Registration / Password Reset.
   * Enumeration-safe: returns the exact same shape and generic message whether or not
   * the mobile number exists in school admission records or already has a parent account.
   */
  async initiateParentOtpChallenge(
    rawInput: unknown,
    purpose: OtpChallengePurpose,
    clientKey: string
  ): Promise<ParentRegistrationInitResponse> {
    const schema =
      purpose === 'parent_registration' ? parentMobileLookupSchema : forgotPasswordRequestSchema;
    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Enter a valid mobile number.'
      );
    }

    const { schoolId, mobileNumber } = parsed.data;
    const normalized = normalizeIndianMobile(mobileNumber);
    if (!normalized) {
      throw new AuthServiceError(
        400,
        'INVALID_MOBILE',
        'Enter a valid 10-digit Indian mobile number.'
      );
    }
    const mobileE164 = toIndianE164(normalized);
    const mobileBlindIndex = computeMobileBlindIndex(schoolId, mobileE164);

    // Rate limit atomically by both IP/client and school+mobileHash
    await this.checkRateLimit(`otp:ip:${clientKey}`, 12);
    await this.checkRateLimit(`otp:mob:${schoolId}:${mobileBlindIndex}`, 5);

    const schoolExists = await this.repo.hasSchool(schoolId);
    const [matchingAdmissions, existingParent] = schoolExists
      ? await Promise.all([
          this.repo.listStudentsByParentMobile(schoolId, mobileBlindIndex),
          this.repo.findParentByMobileIndex(schoolId, mobileBlindIndex),
        ])
      : [[], null];

    const isEligibleTarget =
      purpose === 'parent_registration'
        ? matchingAdmissions.length > 0 && !existingParent
        : Boolean(existingParent && existingParent.isActive);

    const nowMs = this.now();
    const challengeId = generateRandomId('chl');
    const otpCode = isEligibleTarget ? generateSixDigitOtp() : null;

    let deliveryStatus: ParentRegistrationInitResponse['deliveryStatus'] = this.smsProvider
      .isConfigured
      ? 'sent'
      : 'provider_not_configured';

    if (isEligibleTarget && otpCode) {
      const dispatch = await this.smsProvider.sendOtp({
        schoolId,
        mobileE164,
        otpCode,
        purpose,
        expiresInMinutes: OTP_TTL_MS / 60000,
      });
      deliveryStatus = dispatch.status;
    }

    const challenge: StoredOtpChallenge = {
      challengeId,
      schoolId,
      purpose,
      mobileBlindIndex,
      isEligibleTarget,
      otpHash: otpCode && deliveryStatus === 'sent' ? hashSecret(otpCode) : null,
      encryptedMobileDestination:
        isEligibleTarget && deliveryStatus === 'sent'
          ? encryptOtpDestination({ mobileE164, schoolId, challengeId, purpose })
          : null,
      expiresAtMs: nowMs + OTP_TTL_MS,
      resendAvailableAtMs: nowMs + OTP_RESEND_COOLDOWN_MS,
      resendCount: 0,
      maxResends: OTP_MAX_RESENDS,
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      consumed: false,
      createdAtMs: nowMs,
    };
    await this.repo.createOtpChallenge(challenge);

    const responseMessage =
      deliveryStatus === 'provider_not_configured'
        ? 'Live SMS OTP delivery is not yet configured on this server. Connect an authorized SMS gateway before live parent verification can proceed.'
        : GENERIC_OTP_INIT_MESSAGE;

    return {
      challengeId,
      deliveryStatus,
      expiresInSeconds: OTP_TTL_MS / 1000,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_MS / 1000,
      maxAttempts: OTP_MAX_ATTEMPTS,
      message: responseMessage,
      smsConfigured: this.smsProvider.isConfigured,
    };
  }

  /** Atomically reserves a resend slot, decrypts destination with AAD, and dispatches a fresh OTP hash. */
  async resendParentOtpChallenge(
    challengeId: string,
    clientKey: string
  ): Promise<ParentRegistrationInitResponse> {
    await this.checkRateLimit(`otp:resend:${clientKey}`, 10);
    const nowMs = this.now();

    // Transaction 1: validate cooldown/limits/expiry and atomically reserve the resend slot
    const reserved = await this.repo.mutateOtpChallengeAtomic<
      | { ok: true; challenge: StoredOtpChallenge; decryptedMobile: string | null }
      | { ok: false; error: AuthServiceError }
    >(challengeId, (challenge) => {
      if (!challenge || challenge.consumed) {
        return {
          result: {
            ok: false,
            error: new AuthServiceError(
              400,
              'INVALID_CHALLENGE',
              'Verification session is invalid or expired.'
            ),
          },
        };
      }

      if (nowMs > challenge.expiresAtMs) {
        return {
          next: {
            ...challenge,
            consumed: true,
            otpHash: null,
            encryptedMobileDestination: null,
          },
          result: {
            ok: false,
            error: new AuthServiceError(
              400,
              'OTP_EXPIRED',
              'Verification session expired. Start again.'
            ),
          },
        };
      }

      if (challenge.resendCount >= challenge.maxResends) {
        return {
          result: {
            ok: false,
            error: new AuthServiceError(
              429,
              'RESEND_LIMIT',
              'Maximum resend attempts reached. Please start again later.'
            ),
          },
        };
      }

      if (nowMs < challenge.resendAvailableAtMs) {
        const waitSec = Math.ceil((challenge.resendAvailableAtMs - nowMs) / 1000);
        return {
          result: {
            ok: false,
            error: new AuthServiceError(
              429,
              'RESEND_COOLDOWN',
              `Please wait ${waitSec}s before requesting another code.`
            ),
          },
        };
      }

      let decryptedMobile: string | null = null;
      if (challenge.isEligibleTarget && this.smsProvider.isConfigured) {
        decryptedMobile = decryptOtpDestination({
          payload: challenge.encryptedMobileDestination,
          schoolId: challenge.schoolId,
          challengeId: challenge.challengeId,
          purpose: challenge.purpose,
        });
        if (!decryptedMobile || !/^\+91[6-9]\d{9}$/.test(decryptedMobile)) {
          return {
            next: {
              ...challenge,
              consumed: true,
              otpHash: null,
              encryptedMobileDestination: null,
            },
            result: {
              ok: false,
              error: new AuthServiceError(
                400,
                'INVALID_CHALLENGE',
                'Verification session is invalid or expired. Please start again.'
              ),
            },
          };
        }
      }

      const next: StoredOtpChallenge = {
        ...challenge,
        resendCount: challenge.resendCount + 1,
        resendAvailableAtMs: nowMs + OTP_RESEND_COOLDOWN_MS,
        expiresAtMs: nowMs + OTP_TTL_MS,
        attempts: 0,
        otpHash: !this.smsProvider.isConfigured ? null : challenge.otpHash,
        encryptedMobileDestination: !this.smsProvider.isConfigured
          ? null
          : challenge.encryptedMobileDestination,
      };

      return { next, result: { ok: true, challenge: next, decryptedMobile } };
    });

    if (!reserved.ok) {
      throw reserved.error;
    }

    let deliveryStatus: ParentRegistrationInitResponse['deliveryStatus'] = this.smsProvider
      .isConfigured
      ? 'sent'
      : 'provider_not_configured';

    if (reserved.challenge.isEligibleTarget && this.smsProvider.isConfigured && reserved.decryptedMobile) {
      const otpCode = generateSixDigitOtp();
      const dispatch = await this.smsProvider.sendOtp({
        schoolId: reserved.challenge.schoolId,
        mobileE164: reserved.decryptedMobile,
        otpCode,
        purpose: reserved.challenge.purpose,
        expiresInMinutes: OTP_TTL_MS / 60000,
      });
      deliveryStatus = dispatch.status;

      const nextOtpHash = dispatch.status === 'sent' ? hashSecret(otpCode) : null;
      await this.repo.mutateOtpChallengeAtomic(challengeId, (curr) => {
        if (!curr || curr.consumed) return { result: null };
        return {
          next: { ...curr, otpHash: nextOtpHash },
          result: null,
        };
      });
    }

    return {
      challengeId: reserved.challenge.challengeId,
      deliveryStatus,
      expiresInSeconds: OTP_TTL_MS / 1000,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_MS / 1000,
      maxAttempts: reserved.challenge.maxAttempts,
      message:
        deliveryStatus === 'provider_not_configured'
          ? 'Live SMS OTP delivery is not configured on this server yet.'
          : GENERIC_OTP_INIT_MESSAGE,
      smsConfigured: this.smsProvider.isConfigured,
    };
  }

  /** Step 2: Atomically verifies 6-digit OTP, enforces attempt/expiry limits, and issues single-use token. */
  async verifyOtpChallenge(rawInput: unknown, clientKey: string): Promise<OtpVerifyResponse> {
    await this.checkRateLimit(`otp:verify:${clientKey}`, 20);
    const parsed = otpVerifyRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Enter the 6-digit code.'
      );
    }

    const nowMs = this.now();
    const rawRegToken = generateOpaqueToken(32);
    const regTokenHash = hashOpaqueToken(rawRegToken);

    const outcome = await this.repo.mutateOtpChallengeAtomic<
      | { ok: true; response: OtpVerifyResponse }
      | { ok: false; error: AuthServiceError }
    >(parsed.data.challengeId, (challenge) => {
      if (!challenge || challenge.consumed) {
        return {
          result: {
            ok: false,
            error: new AuthServiceError(400, 'INVALID_OTP', 'Invalid or expired verification code.'),
          },
        };
      }

      if (nowMs > challenge.expiresAtMs) {
        return {
          next: {
            ...challenge,
            consumed: true,
            otpHash: null,
            encryptedMobileDestination: null,
          },
          result: {
            ok: false,
            error: new AuthServiceError(
              400,
              'OTP_EXPIRED',
              'Verification code has expired. Request a new code.'
            ),
          },
        };
      }

      if (challenge.attempts >= challenge.maxAttempts) {
        return {
          next: {
            ...challenge,
            consumed: true,
            otpHash: null,
            encryptedMobileDestination: null,
          },
          result: {
            ok: false,
            error: new AuthServiceError(
              429,
              'OTP_ATTEMPTS_EXCEEDED',
              'Too many incorrect attempts. Start a new verification.'
            ),
          },
        };
      }

      const nextAttempts = challenge.attempts + 1;
      if (!challenge.isEligibleTarget || !challenge.otpHash) {
        return {
          next: { ...challenge, attempts: nextAttempts },
          result: {
            ok: false,
            error: new AuthServiceError(400, 'INVALID_OTP', 'Invalid or expired verification code.'),
          },
        };
      }

      const matched = verifySecret(parsed.data.otpCode, challenge.otpHash);
      if (!matched) {
        if (nextAttempts >= challenge.maxAttempts) {
          return {
            next: {
              ...challenge,
              attempts: nextAttempts,
              consumed: true,
              otpHash: null,
              encryptedMobileDestination: null,
            },
            result: {
              ok: false,
              error: new AuthServiceError(
                429,
                'OTP_ATTEMPTS_EXCEEDED',
                'Too many incorrect attempts. Start a new verification.'
              ),
            },
          };
        }
        return {
          next: { ...challenge, attempts: nextAttempts },
          result: {
            ok: false,
            error: new AuthServiceError(400, 'INVALID_OTP', 'Invalid verification code. Please try again.'),
          },
        };
      }

      return {
        next: {
          ...challenge,
          attempts: nextAttempts,
          consumed: true,
          otpHash: null,
          encryptedMobileDestination: null,
        },
        registrationToken: {
          tokenHash: regTokenHash,
          schoolId: challenge.schoolId,
          purpose: challenge.purpose,
          mobileBlindIndex: challenge.mobileBlindIndex,
          expiresAtMs: nowMs + REGISTRATION_TOKEN_TTL_MS,
          consumed: false,
        },
        result: {
          ok: true,
          response: {
            verified: true,
            registrationToken: rawRegToken,
            expiresInSeconds: REGISTRATION_TOKEN_TTL_MS / 1000,
            message: 'Mobile number verified. Create a secure password to finish.',
          },
        },
      };
    });

    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.response;
  }

  /**
   * Step 3: Atomically completes parent registration from a single-use verified token,
   * prevents duplicate parent accounts via `parentMobileLocks`, links all eligible children
   * in the same school, and provisions student accounts (CSPRNG scrypt-hashed passwords).
   */
  async completeParentRegistration(
    rawInput: unknown
  ): Promise<ParentRegistrationCompleteResponse> {
    const parsed = parentRegistrationCompleteSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid registration data.'
      );
    }

    const tokenHash = hashOpaqueToken(parsed.data.registrationToken);
    const rawSessionToken = generateOpaqueToken(32);
    const sessionTokenHash = hashOpaqueToken(rawSessionToken);
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = await this.repo.consumeRegistrationTokenForParentRegistrationAtomic({
      tokenHash,
      nowMs,
      nowIso,
      parentUid: generateRandomId('usr-par'),
      displayNameOverride: parsed.data.displayName || undefined,
      parentPasswordHash: hashSecret(parsed.data.password),
      sessionTokenHash,
      sessionExpiresAtMs: nowMs + SESSION_TTL_MS,
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      buildStudentProvision: () => ({
        uid: generateRandomId('usr-stu'),
        passwordHash: hashSecret(generateSecureStudentPassword(14)),
      }),
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    return {
      user: await this.toSessionUser(outcome.value.parentAccount),
      accessToken: rawSessionToken,
      linkedStudentCount: outcome.value.linkedStudents.length,
      linkedStudents: outcome.value.linkedStudents.map((s) => ({
        studentId: s.studentId,
        displayName: s.displayName,
        className: s.className,
        sectionName: s.sectionName,
        admissionCode: s.admissionCode,
        username: formatStudentUsernameForDisplay(s.username),
      })),
      message:
        'Parent account created and linked to your verified children. Generate student passwords safely from your signed-in account.',
    };
  }

  /** Completes parent password reset atomically and revokes all prior sessions. */
  async completeParentPasswordReset(
    rawInput: unknown
  ): Promise<{ reset: true; message: string }> {
    const parsed = forgotPasswordResetSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid reset input.'
      );
    }

    const nowMs = this.now();
    const outcome = await this.repo.consumeRegistrationTokenForPasswordResetAtomic({
      tokenHash: hashOpaqueToken(parsed.data.registrationToken),
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
      newPasswordHash: hashSecret(parsed.data.newPassword),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    return {
      reset: true,
      message: 'Password updated successfully. Sign in with your new password.',
    };
  }

  private async verifyPasswordWithLockout(
    lockKey: string,
    user: StoredUserAccount | null,
    password: string
  ): Promise<StoredUserAccount> {
    const nowMs = this.now();
    const lock = await this.repo.getFailedLogin(lockKey);
    if (lock && lock.lockedUntilMs > nowMs) {
      throw new AuthServiceError(
        429,
        'ACCOUNT_LOCKED',
        'Too many failed sign-in attempts. Please wait 15 minutes and try again.'
      );
    }

    const ok = Boolean(
      user &&
        user.isActive &&
        (!user.accountStatus || user.accountStatus === 'active') &&
        verifySecret(password, user.passwordHash)
    );
    if (!ok || !user) {
      await this.repo.recordFailedLoginAtomic(lockKey, LOGIN_MAX_FAILED, LOGIN_LOCKOUT_MS, nowMs);
      throw new AuthServiceError(401, 'INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR);
    }

    await this.repo.clearFailedLogin(lockKey);
    return user;
  }

  async loginParent(rawInput: unknown): Promise<{ user: AuthSessionUser; accessToken: string }> {
    const parsed = parentLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid login details.'
      );
    }

    const mobile10 = normalizeIndianMobile(parsed.data.mobileNumber)!;
    const mobileBlindIndex = computeMobileBlindIndex(parsed.data.schoolId, toIndianE164(mobile10));
    const user = await this.repo.findParentByMobileIndex(parsed.data.schoolId, mobileBlindIndex);
    const verified = await this.verifyPasswordWithLockout(
      `par:${parsed.data.schoolId}:${mobileBlindIndex}`,
      user,
      parsed.data.password
    );
    return { user: await this.toSessionUser(verified), accessToken: await this.issueSession(verified) };
  }

  async loginStudent(rawInput: unknown): Promise<{ user: AuthSessionUser; accessToken: string }> {
    this.assertStudentLoginEnabled();
    const parsed = studentLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid login details.'
      );
    }

    const username = parsed.data.username.toLowerCase();
    const user = await this.repo.findStudentByUsername(parsed.data.schoolId, username);
    if (user?.studentId) {
      const stuRecord = await this.repo.getStudent(user.studentId, parsed.data.schoolId);
      const status = stuRecord?.enrollmentStatus ?? 'active';
      if (isInactiveStudentEnrollmentStatus(status)) {
        await this.repo.recordFailedLoginAtomic(
          `stu:${parsed.data.schoolId}:${username}`,
          LOGIN_MAX_FAILED,
          LOGIN_LOCKOUT_MS,
          this.now()
        );
        throw new AuthServiceError(401, 'INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR);
      }
    }
    const verified = await this.verifyPasswordWithLockout(
      `stu:${parsed.data.schoolId}:${username}`,
      user,
      parsed.data.password
    );
    return { user: await this.toSessionUser(verified), accessToken: await this.issueSession(verified) };
  }

  async loginStaff(rawInput: unknown): Promise<{ user: AuthSessionUser; accessToken: string }> {
    const parsed = staffLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid login details.'
      );
    }

    const email = parsed.data.email.toLowerCase();
    const user = await this.repo.findStaffByEmail(parsed.data.schoolId, email);
    const verified = await this.verifyPasswordWithLockout(
      `stf:${parsed.data.schoolId}:${email}`,
      user,
      parsed.data.password
    );
    return { user: await this.toSessionUser(verified), accessToken: await this.issueSession(verified) };
  }

  /** Students are strictly forbidden from changing or resetting their own passwords. */
  rejectStudentSelfPasswordChange(actor: AuthSessionUser): never {
    if (actor.role === 'student') {
      this.assertStudentLoginEnabled();
      throw new AuthServiceError(
        403,
        'STUDENT_PASSWORD_LOCKED',
        'Students cannot change their own password. Ask your verified parent to generate a new password.'
      );
    }
    throw new AuthServiceError(
      403,
      'PASSWORD_RESET_POLICY',
      'Use the authorized password reset flow for your account type.'
    );
  }

  /** Returns ONLY children currently linked via a school-approved parentChildLink in the same school. */
  async listLinkedChildrenForParent(actor: AuthSessionUser) {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(
        403,
        'FORBIDDEN',
        'Only parent accounts may view linked children credentials.'
      );
    }

    const [links, classes, subjects] = await Promise.all([
      this.repo.listApprovedParentLinks(actor.schoolId, actor.uid),
      this.repo.listClasses(actor.schoolId),
      this.repo.listSubjects(actor.schoolId),
    ]);
    const classMap = new Map(classes.map((c) => [c.id, c]));
    const activeSubjects = subjects.filter((s) => s.isActive !== false);

    // Cache teacher display name lookups (zero email/mobile/uid leaked to parent)
    const teacherNameCache = new Map<string, string | undefined>();
    const resolveTeacherDisplayName = async (uid?: string): Promise<string | undefined> => {
      if (!uid) return undefined;
      if (teacherNameCache.has(uid)) return teacherNameCache.get(uid);
      const user = await this.repo.getUserByUid(uid, actor.schoolId);
      const name = user && user.role === 'teacher' ? user.displayName : undefined;
      teacherNameCache.set(uid, name);
      return name;
    };

    const items = await Promise.all(
      links.map(async (link) => {
        const student = await this.repo.getStudent(link.studentId, actor.schoolId);
        if (!student || student.schoolId !== actor.schoolId) return null;
        const meta = await this.repo.getStudentCredentialMeta(student.studentId, actor.schoolId);
        const enrollmentStatus = student.enrollmentStatus ?? 'active';
        const initialCredentialIssued = Boolean(
          meta?.initialCredentialIssued || (meta?.resetCount ?? 0) > 0
        );
        const cls = classMap.get(student.classId);
        const classTeacherName = await resolveTeacherDisplayName(cls?.classTeacherUid);
        const childSubjects = activeSubjects
          .filter((s) => s.classIds && s.classIds.includes(student.classId))
          .map((s) => ({ name: s.name, code: s.code }));

        return {
          studentId: student.studentId,
          admissionCode: student.admissionCode,
          displayName: student.displayName,
          className: student.className,
          sectionName: student.sectionName,
          rollNumber: student.rollNumber,
          academicYear: student.academicYear,
          enrollmentStatus,
          isActiveEnrollment: enrollmentStatus === 'active',
          classTeacherName,
          subjects: childSubjects,
          username: formatStudentUsernameForDisplay(student.username),
          relationship: link.relationship,
          initialCredentialIssued,
          resetCount: meta?.resetCount ?? 0,
          lastResetAtIso: meta?.lastResetAtIso,
          studentCanChangePassword: false as const,
          studentLoginEnabled: this.independentStudentLoginEnabled,
          canResetStudentPassword:
            this.independentStudentLoginEnabled && enrollmentStatus === 'active',
        };
      })
    );

    return items.filter((x): x is NonNullable<typeof x> => Boolean(x));
  }

  /** Read-only official self profile for an authenticated student account (blocked under parent-only policy). */
  async getStudentSelfProfile(actor: AuthSessionUser): Promise<StudentSelfProfileDTO> {
    this.assertStudentLoginEnabled();
    if (actor.role !== 'student' || !actor.studentId) {
      throw new AuthServiceError(
        403,
        'FORBIDDEN',
        'Only signed-in student accounts may view their student profile.'
      );
    }
    const [student, school] = await Promise.all([
      this.repo.getStudent(actor.studentId, actor.schoolId),
      this.repo.getSchool(actor.schoolId),
    ]);
    if (!student || student.schoolId !== actor.schoolId) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student profile was not found.');
    }
    return {
      studentId: student.studentId,
      schoolId: student.schoolId,
      schoolName: school?.name || actor.schoolId,
      admissionCode: student.admissionCode,
      username: formatStudentUsernameForDisplay(student.username),
      displayName: student.displayName,
      firstName: student.firstName,
      classId: student.classId,
      className: student.className,
      sectionName: student.sectionName,
      rollNumber: student.rollNumber,
      academicYear: student.academicYear,
      enrollmentStatus: student.enrollmentStatus ?? 'active',
      studentCanChangePassword: false,
      passwordPolicyNotice:
        'Password changes and resets can only be performed by your verified parent or guardian from their signed-in account.',
    };
  }

  /**
   * Safely retired under the final parent-only authentication policy.
   * Independent student login is disabled (`INDEPENDENT_STUDENT_LOGIN_ENABLED = false`),
   * so issuing one-time student passwords is blocked with `403 STUDENT_LOGIN_DISABLED`.
   * Historical student user records, credential metadata, and `VDA-XXXXXX` username locks
   * are preserved without granting student authentication access.
   */
  async resetStudentPasswordByParent(
    actor: AuthSessionUser,
    studentId: string
  ): Promise<OneTimeStudentCredential> {
    this.assertStudentLoginEnabled();
    if (!canInitiateStudentPasswordReset(actor.role)) {
      throw new AuthServiceError(
        403,
        'PARENT_ONLY_RESET',
        'Only the verified parent account may reset a student password.'
      );
    }

    const newPassword = generateSecureStudentPassword(14);
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    const outcome = await this.repo.resetStudentPasswordAtomic({
      actorUid: actor.uid,
      actorName: actor.displayName,
      actorRole: actor.role,
      actorSchoolId: actor.schoolId,
      studentId,
      nowIso,
      nowMs,
      newStudentUidIfMissing: generateRandomId('usr-stu'),
      newPasswordHash: hashSecret(newPassword),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    return {
      studentId: outcome.value.student.studentId,
      studentName: outcome.value.student.displayName,
      admissionCode: outcome.value.student.admissionCode,
      username: formatStudentUsernameForDisplay(outcome.value.student.username),
      oneTimePassword: newPassword,
      generatedAtIso: nowIso,
      studentCanChangePassword: false,
      notice:
        'Shown once only. VDA Connect stores only a salted cryptographic hash and cannot retrieve this password again.',
    };
  }

  /**
   * Authoritative tenant scope resolution. Never trusts client-supplied `schoolId`
   * for non-super_admin sessions.
   */
  resolveAuthorizedSchoolId(actor: AuthSessionUser, requestedSchoolId?: string | null): string {
    const trimmed = requestedSchoolId?.trim();
    if (actor.role === 'super_admin') {
      return trimmed || actor.schoolId;
    }
    if (trimmed && !isSameSchoolScope(actor.schoolId, trimmed)) {
      throw new AuthServiceError(
        403,
        'CROSS_SCHOOL_DENIED',
        'You cannot access or modify another school’s records.'
      );
    }
    return actor.schoolId;
  }

  /** Admin guard enforcing school_admin / super_admin scope. */
  private assertAdmin(actor: AuthSessionUser, targetSchoolId?: string): string {
    if (actor.role !== 'school_admin' && actor.role !== 'super_admin') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Administrator access is required.');
    }
    return this.resolveAuthorizedSchoolId(actor, targetSchoolId);
  }

  private invalidateClassCountCache(schoolId: string): void {
    const prefix = `${schoolId}:`;
    for (const key of this.classCountCache.keys()) {
      if (key.startsWith(prefix)) this.classCountCache.delete(key);
    }
  }

  private toStaffSummary(u: StoredUserAccount): StaffAccountSummary {
    return {
      uid: u.uid,
      schoolId: u.schoolId,
      role: u.role,
      displayName: u.displayName,
      firstName: u.firstName,
      email: u.email || '',
      employeeCode: u.employeeCode,
      department: u.department,
      qualification: u.qualification,
      contactMasked: u.contactMasked,
      accountStatus: u.accountStatus ?? (u.isActive ? 'active' : 'deactivated'),
      statusReason: u.statusReason,
      isActive: u.isActive,
      createdAtIso: u.createdAtIso,
      updatedAtIso: u.updatedAtIso,
      isSyntheticDemo: u.isSyntheticDemo,
    };
  }

  private toStudentSummary(
    s: StoredStudentAdmission,
    meta?: { initialCredentialIssued?: boolean; resetCount?: number } | null
  ): StudentSummaryDTO {
    return {
      studentId: s.studentId,
      schoolId: s.schoolId,
      admissionCode: s.admissionCode,
      username: formatStudentUsernameForDisplay(s.username),
      displayName: s.displayName,
      firstName: s.firstName,
      classId: s.classId,
      className: s.className,
      sectionName: s.sectionName,
      rollNumber: s.rollNumber,
      academicYear: s.academicYear,
      enrollmentStatus: s.enrollmentStatus ?? 'active',
      parentMobileMasked: s.parentMobileMasked,
      parentName: s.parentName,
      relationship: s.relationship,
      admissionDateIso: s.admissionDateIso,
      exitDateIso: s.exitDateIso,
      transferDestinationSchool: s.transferDestinationSchool,
      exitReason: s.exitReason,
      lastCorrectionReason: s.lastCorrectionReason,
      initialCredentialIssued: meta
        ? Boolean(meta.initialCredentialIssued || (meta.resetCount ?? 0) > 0)
        : undefined,
      credentialResetCount: meta?.resetCount,
      isSyntheticDemo: s.isSyntheticDemo,
      createdAtIso: s.createdAtIso,
      updatedAtIso: s.updatedAtIso,
    };
  }

  private clampPageLimit(limit: number | undefined): number {
    if (!Number.isFinite(limit)) return DEFAULT_PAGE_SIZE;
    return Math.min(Math.max(1, Math.floor(limit!)), MAX_PAGE_SIZE);
  }

  async listStaffAccounts(
    actor: AuthSessionUser,
    schoolId: string
  ): Promise<StaffAccountSummary[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const staff = await this.repo.listStaffAccounts(scopedSchoolId);
    return staff.map((u) => this.toStaffSummary(u));
  }

  async listStaffAccountsPaginated(
    actor: AuthSessionUser,
    query: StaffPageQuery
  ): Promise<PageResult<StaffAccountSummary>> {
    const scopedSchoolId = this.assertAdmin(actor, query.schoolId);
    const page = await this.repo.listStaffAccountsPaginated({
      ...query,
      schoolId: scopedSchoolId,
      limit: this.clampPageLimit(query.limit),
    });
    return {
      items: page.items.map((u) => this.toStaffSummary(u)),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async listStudentsPaginated(
    actor: AuthSessionUser,
    query: StudentPageQuery
  ): Promise<PageResult<StudentSummaryDTO>> {
    const scopedSchoolId = this.assertAdmin(actor, query.schoolId);
    const searchField = query.searchField === 'admissionCode' ? 'admissionCode' : 'name';
    const page = await this.repo.listStudentsPaginated({
      ...query,
      schoolId: scopedSchoolId,
      searchField,
      limit: this.clampPageLimit(query.limit),
    });
    // Strip internal blind-index hashes before returning to admin UI/API clients
    return {
      items: page.items.map((s) => this.toStudentSummary(s)),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async listApprovedParentsForStudent(
    actor: AuthSessionUser,
    schoolId: string,
    studentId: string
  ): Promise<StudentParentLinkDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const links = await this.repo.listAllParentsForStudent(scopedSchoolId, studentId);
    const enriched = await Promise.all(
      links.map(async (link) => {
        const parent = await this.repo.getUserByUid(link.parentUid, scopedSchoolId);
        return {
          ...link,
          parentDisplayName: parent?.displayName,
          parentMobileMasked: parent?.mobileMasked,
          parentIsActive: parent?.isActive,
        };
      })
    );
    return enriched;
  }

  /**
   * Links an additional verified parent account (e.g., mother + father with distinct mobiles)
   * to an existing student in the same school.
   */
  async linkApprovedParentToStudent(
    actor: AuthSessionUser,
    rawInput: {
      schoolId: string;
      parentUid: string;
      studentId: string;
      relationship?: 'mother' | 'father' | 'guardian';
    }
  ): Promise<ParentChildLinkRecord> {
    this.assertAdmin(actor, rawInput.schoolId);
    const relationship =
      rawInput.relationship === 'mother' ||
      rawInput.relationship === 'father' ||
      rawInput.relationship === 'guardian'
        ? rawInput.relationship
        : 'guardian';
    const parentUid = String(rawInput.parentUid || '').trim();
    const studentId = String(rawInput.studentId || '').trim();
    if (!parentUid || !studentId || parentUid.includes('/') || studentId.includes('/')) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        'Valid parentUid and studentId values are required.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.linkApprovedParentToStudentAtomic({
      schoolId: rawInput.schoolId,
      parentUid,
      studentId,
      relationship,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      historyEventId: generateRandomId('hst'),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async revokeParentLink(
    actor: AuthSessionUser,
    schoolId: string,
    linkId: string,
    rawInput: unknown
  ): Promise<ParentChildLinkRecord> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = parentLinkRevokeSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Provide a reason to revoke this link.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.revokeParentLinkAtomic({
      schoolId: scopedSchoolId,
      linkId: linkId.trim(),
      reason: parsed.data.reason,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      historyEventId: generateRandomId('hst'),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async createStaffAccount(
    actor: AuthSessionUser,
    rawInput: unknown
  ): Promise<StaffAccountSummary> {
    const parsed = staffAccountCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid staff details.'
      );
    }

    const {
      schoolId: requestedSchoolId,
      displayName,
      email,
      role,
      employeeCode,
      department,
      qualification,
      contactMobile,
      initialPassword,
    } = parsed.data;
    const schoolId = this.assertAdmin(actor, requestedSchoolId);

    if (
      !canAssignRole({
        actorRole: actor.role,
        actorSchoolId: actor.schoolId,
        targetSchoolId: schoolId,
        targetRole: role,
      })
    ) {
      throw new AuthServiceError(
        403,
        'ROLE_ESCALATION_DENIED',
        'You do not have permission to assign this role.'
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const uid = generateRandomId('usr-stf');
    const school = await this.repo.getSchool(schoolId);
    const account: StoredUserAccount = {
      uid,
      schoolId,
      role,
      displayName,
      firstName: deriveFirstName(displayName),
      email: email.toLowerCase(),
      employeeCode: employeeCode || undefined,
      department: department || undefined,
      qualification: qualification || undefined,
      contactMasked: contactMobile ? maskIndianMobile(contactMobile) : undefined,
      passwordHash: hashSecret(initialPassword),
      isActive: true,
      accountStatus: 'active',
      tokenVersion: 1,
      isSyntheticDemo: Boolean(school?.isDemoInstance),
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const outcome = await this.repo.createStaffAccountAtomic({
      account,
      auditLog: {
        id: generateRandomId('aud'),
        schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Created ${role} staff account`,
        entityType: 'role',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `Provisioned ${displayName} (${account.email}) with role ${role}.`,
        createdAtMs: nowMs,
      },
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    return this.toStaffSummary(outcome.value);
  }

  async updateStaffAccount(
    actor: AuthSessionUser,
    targetUid: string,
    rawInput: unknown
  ): Promise<StaffAccountSummary> {
    this.assertAdmin(actor);
    const parsed = staffAccountUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid account update.'
      );
    }

    const nowMs = this.now();
    const outcome = await this.repo.updateStaffAccountAtomic({
      actorUid: actor.uid,
      actorName: actor.displayName,
      actorRole: actor.role,
      actorSchoolId: actor.schoolId,
      targetUid,
      patch: {
        role: parsed.data.role,
        isActive: parsed.data.isActive,
        accountStatus: parsed.data.accountStatus,
        statusReason: parsed.data.statusReason,
        displayName: parsed.data.displayName,
        firstName: parsed.data.displayName ? deriveFirstName(parsed.data.displayName) : undefined,
        department: parsed.data.department,
        employeeCode: parsed.data.employeeCode,
        qualification: parsed.data.qualification,
        contactMasked: parsed.data.contactMobile
          ? maskIndianMobile(parsed.data.contactMobile)
          : undefined,
      },
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      canManage: (target) =>
        canManageAccount({
          actorUid: actor.uid,
          actorRole: actor.role,
          actorSchoolId: actor.schoolId,
          targetUid: target.uid,
          targetRole: target.role,
          targetSchoolId: target.schoolId,
        }),
      canAssign: (target, nextRole) =>
        canAssignRole({
          actorRole: actor.role,
          actorSchoolId: actor.schoolId,
          targetSchoolId: target.schoolId,
          targetRole: nextRole,
        }),
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    return this.toStaffSummary(outcome.value);
  }

  async revokeStaffSessions(
    actor: AuthSessionUser,
    schoolId: string,
    targetUid: string
  ): Promise<{ revoked: true }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const target = await this.repo.getUserByUid(targetUid, scopedSchoolId);
    if (!target) {
      throw new AuthServiceError(404, 'STAFF_NOT_FOUND', 'Staff account was not found.');
    }
    if (
      !canManageAccount({
        actorUid: actor.uid,
        actorRole: actor.role,
        actorSchoolId: actor.schoolId,
        targetUid: target.uid,
        targetRole: target.role,
        targetSchoolId: target.schoolId,
      })
    ) {
      throw new AuthServiceError(
        403,
        'ACCOUNT_MANAGEMENT_DENIED',
        'You are not authorized to revoke sessions for this account.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.revokeStaffSessionsWithAudit({
      schoolId: scopedSchoolId,
      targetUid,
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: 'Revoked all staff sessions',
        entityType: 'account_status',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `Explicitly invalidated active sessions for ${target.displayName} (${target.email || target.uid}).`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  /**
   * Generates `count` unique CSPRNG `VDA-XXXXXX` usernames guaranteed not to collide
   * with each other or with existing school `studentUsernameLocks` (returns lowercase keys).
   */
  private async allocateUniqueVdaUsernames(
    schoolId: string,
    count: number,
    maxRounds = 10
  ): Promise<string[]> {
    const allocated: string[] = [];
    const seen = new Set<string>();

    for (let round = 0; round < maxRounds && allocated.length < count; round += 1) {
      const needed = count - allocated.length;
      const candidates: string[] = [];
      while (candidates.length < needed) {
        const candidateLower = generateVdaStudentUsername().toLowerCase();
        if (!seen.has(candidateLower)) {
          seen.add(candidateLower);
          candidates.push(candidateLower);
        }
      }
      const existing = await this.repo.lookupExistingStudentUsernames(schoolId, candidates);
      for (const candidateLower of candidates) {
        if (!existing.has(candidateLower)) {
          allocated.push(candidateLower);
        }
      }
    }

    if (allocated.length < count) {
      throw new AuthServiceError(
        503,
        'USERNAME_ALLOCATION_EXHAUSTED',
        'Unable to allocate a unique student username after multiple retries. Please try again.'
      );
    }
    return allocated;
  }

  /** Dry-run validator for CSV/XLSX official student records (zero DB writes). */
  async validateStudentImport(params: {
    actor: AuthSessionUser;
    schoolId: string;
    academicYear: string;
    fileName: string;
    records: Array<{ rowNumber: number; data: RawImportRecord }>;
  }): Promise<StudentImportValidationReport> {
    this.assertAdmin(params.actor, params.schoolId);

    const parsedYear = academicYearSchema.safeParse(params.academicYear);
    if (!parsedYear.success) {
      throw new AuthServiceError(
        400,
        'INVALID_YEAR',
        parsedYear.error.issues[0]?.message || 'Invalid academic year.'
      );
    }

    // O(batch) deterministic admission lock lookup — avoids scanning 5,000+ student documents
    const candidateAdmissionCodes: string[] = [];
    for (const rec of params.records) {
      const admId = (rec.data.admissionId || '').trim();
      if (admId) candidateAdmissionCodes.push(admId.toLowerCase());
    }

    const [existingAdmissions, previewUsernames] = await Promise.all([
      this.repo.lookupExistingAdmissionsByCodes(params.schoolId, candidateAdmissionCodes),
      this.allocateUniqueVdaUsernames(params.schoolId, params.records.length),
    ]);
    let previewUsernameIdx = 0;

    const seenAdmissionMobile = new Map<string, { rowNumber: number; mobileHash: string }>();
    const allIssues: StudentImportIssue[] = [];
    const previewRows: StudentImportValidationReport['previewRows'] = [];

    for (const rec of params.records) {
      const rowIssues: StudentImportIssue[] = [];
      const candidate = {
        admissionId: rec.data.admissionId || '',
        fullName: rec.data.fullName || '',
        className: rec.data.className || '',
        sectionName: rec.data.sectionName || '',
        rollNumber: rec.data.rollNumber || '',
        parentMobile:
          normalizeIndianMobile(rec.data.parentMobile || '') || rec.data.parentMobile || '',
        academicYear: rec.data.academicYear || params.academicYear,
        schoolId: rec.data.schoolId || undefined,
        parentName: rec.data.parentName || undefined,
        relationship: rec.data.relationship
          ? (rec.data.relationship.toLowerCase() as 'mother' | 'father' | 'guardian')
          : undefined,
      };

      const parsed = studentImportRowSchema.safeParse(candidate);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          rowIssues.push({
            rowNumber: rec.rowNumber,
            field: String(issue.path[0] || 'row'),
            severity: 'error',
            code: 'INVALID_FIELD',
            message: issue.message,
          });
        }
      }

      const safeSchoolId = parsed.success ? parsed.data.schoolId : candidate.schoolId;
      if (safeSchoolId && safeSchoolId !== params.schoolId) {
        rowIssues.push({
          rowNumber: rec.rowNumber,
          field: 'schoolId',
          severity: 'error',
          code: 'SCHOOL_MISMATCH',
          message: `Row schoolId "${safeSchoolId}" does not match target school "${params.schoolId}".`,
        });
      }

      const rowYear = parsed.success ? parsed.data.academicYear : candidate.academicYear;
      if (rowYear && rowYear !== parsedYear.data) {
        rowIssues.push({
          rowNumber: rec.rowNumber,
          field: 'academicYear',
          severity: 'error',
          code: 'ACADEMIC_YEAR_MISMATCH',
          message: `Row academicYear "${rowYear}" does not match selected batch year "${parsedYear.data}".`,
        });
      }

      let generatedUsername = '';
      if (parsed.success) {
        const admKey = parsed.data.admissionId.toLowerCase();
        const mobHash = computeMobileBlindIndex(params.schoolId, toIndianE164(parsed.data.parentMobile));

        const seenInFile = seenAdmissionMobile.get(admKey);
        if (seenInFile) {
          if (seenInFile.mobileHash !== mobHash) {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: 'parentMobile',
              severity: 'error',
              code: 'CONFLICTING_PARENT_MOBILE',
              message: `Duplicate admission ID "${parsed.data.admissionId}" conflicts with a different parent mobile from row ${seenInFile.rowNumber}.`,
            });
          } else {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: 'admissionId',
              severity: 'error',
              code: 'DUPLICATE_ADMISSION_IN_FILE',
              message: `Duplicate admission ID "${parsed.data.admissionId}" also appears on row ${seenInFile.rowNumber}.`,
            });
          }
        } else {
          seenAdmissionMobile.set(admKey, { rowNumber: rec.rowNumber, mobileHash: mobHash });
        }

        const existing = existingAdmissions.get(admKey);
        if (existing) {
          if (existing.parentMobileBlindIndex !== mobHash) {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: 'parentMobile',
              severity: 'error',
              code: 'CONFLICTING_PARENT_MOBILE',
              message: `Admission ID "${parsed.data.admissionId}" already exists with a different registered parent mobile number.`,
            });
          } else {
            rowIssues.push({
              rowNumber: rec.rowNumber,
              field: 'admissionId',
              severity: 'error',
              code: 'DUPLICATE_ADMISSION_EXISTING',
              message: `Admission ID "${parsed.data.admissionId}" already exists in this school.`,
            });
          }
        }

        generatedUsername = formatStudentUsernameForDisplay(
          previewUsernames[previewUsernameIdx++] ?? generateVdaStudentUsername()
        );
      }

      const hasError = rowIssues.some((i) => i.severity === 'error');
      const hasWarning = rowIssues.some((i) => i.severity === 'warning');
      allIssues.push(...rowIssues);

      previewRows.push({
        rowNumber: rec.rowNumber,
        admissionId: parsed.success ? parsed.data.admissionId : candidate.admissionId,
        fullName: parsed.success ? parsed.data.fullName : candidate.fullName,
        className: parsed.success ? parsed.data.className : candidate.className,
        sectionName: parsed.success ? parsed.data.sectionName : candidate.sectionName,
        rollNumber: parsed.success ? parsed.data.rollNumber : Number(candidate.rollNumber) || 0,
        parentMobile: parsed.success
          ? maskIndianMobile(parsed.data.parentMobile)
          : candidate.parentMobile,
        academicYear: rowYear,
        schoolId: params.schoolId,
        parentName: parsed.success ? parsed.data.parentName : candidate.parentName,
        relationship: parsed.success ? parsed.data.relationship : candidate.relationship,
        generatedUsername,
        status: hasError ? 'error' : hasWarning ? 'warning' : 'valid',
        issues: rowIssues,
      });
    }

    const errorCount = allIssues.filter((i) => i.severity === 'error').length;
    const warningCount = allIssues.filter((i) => i.severity === 'warning').length;
    const validRowsCount = previewRows.filter((r) => r.status !== 'error').length;

    return {
      schoolId: params.schoolId,
      academicYear: parsedYear.data,
      fileName: params.fileName,
      totalRows: previewRows.length,
      validRowsCount,
      errorCount,
      warningCount,
      canCommit: previewRows.length > 0 && errorCount === 0,
      previewRows,
      issues: allIssues,
    };
  }

  private sha256Hex(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  private computeImportFingerprint(params: {
    schoolId: string;
    academicYear: string;
    rawFileFingerprint?: string;
    records: Array<{ rowNumber: number; data: RawImportRecord }>;
  }): string {
    if (params.rawFileFingerprint && params.rawFileFingerprint.trim()) {
      return this.sha256Hex(
        `${params.schoolId}::${params.academicYear}::file::${params.rawFileFingerprint.trim().toLowerCase()}`
      );
    }
    const canonical = params.records
      .map((rec, idx) => {
        const d = rec.data;
        return [
          idx,
          (d.admissionId || '').trim().toLowerCase(),
          (d.fullName || '').trim().toLowerCase(),
          (d.className || '').trim(),
          (d.sectionName || '').trim(),
          String(d.rollNumber || '').trim(),
          (normalizeIndianMobile(d.parentMobile || '') || d.parentMobile || '').trim(),
          (d.academicYear || params.academicYear).trim(),
          (d.schoolId || '').trim(),
        ].join('|');
      })
      .join('\n');
    return this.sha256Hex(`${params.schoolId}::${params.academicYear}::rows::${canonical}`);
  }

  private computeDeterministicRowIdentity(
    schoolId: string,
    batchId: string,
    rowIndex: number,
    admissionCodeLower: string
  ): { rowId: string; studentId: string; provisionUserUid: string } {
    const rowId = this.sha256Hex(
      `${schoolId}::${batchId}::${rowIndex}::${admissionCodeLower}`
    ).slice(0, 24);
    return {
      rowId,
      studentId: `stu-imp-${rowId}`,
      provisionUserUid: `usr-stu-imp-${rowId}`,
    };
  }

  private toImportJobSummary(batch: StoredImportBatch): StudentImportJobSummary {
    return {
      importId: batch.batchId,
      batchId: batch.batchId,
      schoolId: batch.schoolId,
      academicYear: batch.academicYear,
      fileName: batch.fileName,
      contentFingerprint: batch.contentFingerprint,
      status: batch.status,
      totalRows: batch.totalRows,
      totalChunks: batch.totalChunks,
      chunkSize: batch.chunkSize,
      importedCount: batch.importedCount,
      failedRowsCount: batch.failedRowsCount,
      remainingRowsCount: batch.remainingRowsCount,
      linkedParentsCount: batch.linkedParentsCount,
      committedChunks: [...batch.committedChunks],
      lastCommittedChunkIndex: batch.lastCommittedChunkIndex,
      currentChunkIndex: batch.currentChunkIndex,
      lastErrorCode: batch.lastErrorCode,
      lastErrorMessage: batch.lastErrorMessage,
      lastErrorChunkIndex: batch.lastErrorChunkIndex,
      failedRowNumbers: batch.failedRowNumbers ? [...batch.failedRowNumbers] : undefined,
      createdAtIso: batch.createdAtIso,
      updatedAtIso: batch.updatedAtIso,
      auditLogId: batch.auditLogId,
    };
  }

  /** Lists school-scoped import jobs (metadata only, no student PII). */
  async listImportJobs(
    actor: AuthSessionUser,
    schoolId: string,
    limit?: number
  ): Promise<StudentImportJobSummary[]> {
    this.assertAdmin(actor, schoolId);
    const batches = await this.repo.listImportBatches(schoolId, this.clampPageLimit(limit));
    return batches.map((b) => this.toImportJobSummary(b));
  }

  /** Inspects a single school-scoped import job (404 if missing or outside actor school). */
  async getImportJob(
    actor: AuthSessionUser,
    schoolId: string,
    importId: string
  ): Promise<StudentImportJobSummary> {
    this.assertAdmin(actor, schoolId);
    const safeId = String(importId || '').trim();
    if (!safeId || safeId.includes('/')) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'A valid importId is required.');
    }
    const batch = await this.repo.getImportBatch(schoolId, safeId);
    if (!batch) {
      throw new AuthServiceError(404, 'IMPORT_NOT_FOUND', 'Import job was not found in this school.');
    }
    return this.toImportJobSummary(batch);
  }

  /** Resumes an existing partially completed or failed import job from its first uncommitted chunk. */
  async resumeStudentImport(params: {
    actor: AuthSessionUser;
    schoolId: string;
    importId: string;
    academicYear: string;
    fileName: string;
    contentFingerprint?: string;
    failBeforeChunkIndex?: number;
    records: Array<{ rowNumber: number; data: RawImportRecord }>;
  }): Promise<StudentImportCommitResult> {
    return this.commitStudentImport({
      ...params,
      resume: true,
    });
  }

  /** Commits or resumes a validated student roster import with per-chunk checkpoints & locks. */
  async commitStudentImport(params: {
    actor: AuthSessionUser;
    schoolId: string;
    academicYear: string;
    fileName: string;
    importId?: string;
    contentFingerprint?: string;
    failBeforeChunkIndex?: number;
    resume?: boolean;
    records: Array<{ rowNumber: number; data: RawImportRecord }>;
  }): Promise<StudentImportCommitResult> {
    this.assertAdmin(params.actor, params.schoolId);

    const parsedYear = academicYearSchema.safeParse(params.academicYear);
    if (!parsedYear.success) {
      throw new AuthServiceError(
        400,
        'INVALID_YEAR',
        parsedYear.error.issues[0]?.message || 'Invalid academic year.'
      );
    }

    const requestedImportId =
      typeof params.importId === 'string' && params.importId.trim()
        ? params.importId.trim()
        : undefined;
    if (requestedImportId && requestedImportId.includes('/')) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'Invalid importId format.');
    }
    if (params.resume && !requestedImportId) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'importId is required to resume an import.');
    }

    const batchId = requestedImportId ?? generateRandomId('imp');
    const contentFingerprint = this.computeImportFingerprint({
      schoolId: params.schoolId,
      academicYear: parsedYear.data,
      rawFileFingerprint: params.contentFingerprint,
      records: params.records,
    });

    // Atomically acquire the processing lease BEFORE expensive validation, username allocation,
    // and synchronous scrypt hashing so concurrent resumes immediately return 409 IMPORT_IN_PROGRESS.
    let acquiredLeaseOwner: string | undefined;
    let leasePreviousStatus: StoredImportBatch['status'] | undefined;
    let existingJob: StoredImportBatch | null = null;

    if (requestedImportId) {
      const candidateLeaseOwner = generateRandomId('lease');
      const leaseResult = await this.repo.acquireImportLeaseAtomic({
        schoolId: params.schoolId,
        batchId: requestedImportId,
        contentFingerprint,
        leaseOwner: candidateLeaseOwner,
      });
      if (leaseResult.kind === 'error') {
        throw new AuthServiceError(
          leaseResult.statusCode,
          leaseResult.code,
          leaseResult.message,
          leaseResult.batch ? { importJob: this.toImportJobSummary(leaseResult.batch) } : undefined
        );
      }
      if (leaseResult.kind === 'already_completed') {
        const done = leaseResult.batch;
        return {
          importId: done.batchId,
          batchId: done.batchId,
          schoolId: done.schoolId,
          academicYear: done.academicYear,
          status: done.status,
          contentFingerprint: done.contentFingerprint,
          totalRows: done.totalRows,
          importedCount: done.importedCount,
          failedRowsCount: 0,
          remainingRowsCount: done.remainingRowsCount,
          lastCommittedChunkIndex: done.lastCommittedChunkIndex,
          totalChunks: done.totalChunks,
          linkedParentsCount: done.linkedParentsCount,
          committedAtIso: done.committedAtIso,
          auditLogId: done.auditLogId,
          chunksCommitted: 0,
          chunksSkipped: done.totalChunks,
          provisionedStudents: [],
        };
      }
      if (leaseResult.kind === 'acquired') {
        existingJob = leaseResult.batch;
        acquiredLeaseOwner = candidateLeaseOwner;
        leasePreviousStatus = leaseResult.previousStatus;
      }
    }

    if (params.resume && !existingJob) {
      throw new AuthServiceError(
        404,
        'IMPORT_NOT_FOUND',
        'Import job was not found in this school.'
      );
    }

    let commitCalled = false;
    try {
      const committedChunkSet = new Set<number>(existingJob?.committedChunks ?? []);
      const isResumingWithCommittedChunks = committedChunkSet.size > 0;

      if (!isResumingWithCommittedChunks) {
        const report = await this.validateStudentImport(params);
        if (!report.canCommit) {
          throw new AuthServiceError(
            422,
            'IMPORT_VALIDATION_FAILED',
            `Import blocked: resolve ${report.errorCount} validation error(s) before committing.`
          );
        }
      } else {
        // On resume, validate the entire roster structurally while ignoring
        // duplicate-admission errors ONLY for rows whose chunk checkpoint already committed.
        const report = await this.validateStudentImport(params);
        const blockingIssues = report.issues.filter((issue) => {
          if (issue.severity !== 'error') return false;
          if (issue.code !== 'DUPLICATE_ADMISSION_EXISTING') return true;
          const rowIndex = params.records.findIndex((r) => r.rowNumber === issue.rowNumber);
          if (rowIndex === -1) return true;
          const chunkIndex = Math.floor(rowIndex / IMPORT_CHUNK_SIZE);
          return !committedChunkSet.has(chunkIndex);
        });
        if (blockingIssues.length > 0) {
          throw new AuthServiceError(
            422,
            'IMPORT_VALIDATION_FAILED',
            `Import resume blocked: resolve ${blockingIssues.length} validation error(s) in uncommitted rows.`
          );
        }
      }

      const nowMs = this.now();
      const nowIso = new Date(nowMs).toISOString();
      const [allocatedUsernames, school] = await Promise.all([
        this.allocateUniqueVdaUsernames(params.schoolId, params.records.length),
        this.repo.getSchool(params.schoolId),
      ]);

      const rows = params.records.map((rec, rowIndex) => {
        const parsed = studentImportRowSchema.parse({
          admissionId: rec.data.admissionId,
          fullName: rec.data.fullName,
          className: rec.data.className,
          sectionName: rec.data.sectionName,
          rollNumber: rec.data.rollNumber,
          parentMobile: normalizeIndianMobile(rec.data.parentMobile || '') || '',
          academicYear: rec.data.academicYear || parsedYear.data,
          schoolId: rec.data.schoolId || undefined,
          parentName: rec.data.parentName || undefined,
          relationship: rec.data.relationship
            ? (rec.data.relationship.toLowerCase() as 'mother' | 'father' | 'guardian')
            : undefined,
        });

        const admissionCodeLower = parsed.admissionId.toLowerCase();
        const { rowId, studentId, provisionUserUid } = this.computeDeterministicRowIdentity(
          params.schoolId,
          batchId,
          rowIndex,
          admissionCodeLower
        );
        const mobileBlindIndex = computeMobileBlindIndex(
          params.schoolId,
          toIndianE164(parsed.parentMobile)
        );
        const username = allocatedUsernames[rowIndex];

        const admission: StoredStudentAdmission = {
          studentId,
          schoolId: params.schoolId,
          admissionCode: parsed.admissionId,
          admissionCodeLower,
          username,
          displayName: parsed.fullName,
          displayNameLower: parsed.fullName.toLowerCase(),
          firstName: deriveFirstName(parsed.fullName),
          classId: deriveClassId(parsed.className, parsed.sectionName),
          className: parsed.className,
          sectionName: parsed.sectionName,
          rollNumber: parsed.rollNumber,
          academicYear: parsed.academicYear,
          enrollmentStatus: 'active',
          parentMobileBlindIndex: mobileBlindIndex,
          parentMobileMasked: maskIndianMobile(parsed.parentMobile),
          parentName: parsed.parentName,
          relationship: parsed.relationship || 'guardian',
          isSyntheticDemo: Boolean(school?.isDemoInstance),
          createdAtIso: nowIso,
        };

        return {
          rowIndex,
          rowNumber: rec.rowNumber,
          rowId,
          admission,
          provisionUserUid,
          provisionPasswordHash: hashSecret(generateSecureStudentPassword(14)),
        };
      });

      const auditLogId = generateRandomId('aud');
      commitCalled = true;
      const outcome = await this.repo.commitStudentImportAtomic({
        schoolId: params.schoolId,
        academicYear: parsedYear.data,
        fileName: params.fileName,
        batchId,
        contentFingerprint,
        leaseOwner: acquiredLeaseOwner,
        committedByUid: params.actor.uid,
        committedByName: params.actor.displayName,
        nowIso,
        nowMs,
        auditLogId,
        auditTimestampLabel: formatShortTimestamp(nowMs),
        failBeforeChunkIndex: params.failBeforeChunkIndex,
        rows,
      });

      if (!outcome.ok) {
        const errorDetails = outcome.details
          ? {
              importJob: this.toImportJobSummary(outcome.details.batch),
              failedChunkIndex: outcome.details.failedChunkIndex,
              failedRowsCount: outcome.details.failedRowsCount,
              failedRowNumbers: outcome.details.failedRowNumbers,
            }
          : undefined;
        throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message, errorDetails);
      }

      const batch = outcome.value.batch;
      this.invalidateClassCountCache(params.schoolId);
      return {
        importId: batch.batchId,
        batchId: batch.batchId,
        schoolId: batch.schoolId,
        academicYear: batch.academicYear,
        status: batch.status,
        contentFingerprint: batch.contentFingerprint,
        totalRows: batch.totalRows,
        importedCount: batch.importedCount,
        failedRowsCount: batch.failedRowsCount,
        remainingRowsCount: batch.remainingRowsCount,
        lastCommittedChunkIndex: batch.lastCommittedChunkIndex,
        totalChunks: batch.totalChunks,
        linkedParentsCount: outcome.value.linkedParentsCount,
        committedAtIso: batch.committedAtIso,
        auditLogId: batch.auditLogId,
        chunksCommitted: outcome.value.chunksCommitted,
        chunksSkipped: outcome.value.chunksSkipped,
        provisionedStudents: outcome.value.provisionedStudents.map((s) => ({
          ...s,
          username: formatStudentUsernameForDisplay(s.username),
        })),
      };
    } catch (err) {
      if (acquiredLeaseOwner && requestedImportId && !commitCalled) {
        await this.repo
          .releaseImportLeaseAtomic({
            schoolId: params.schoolId,
            batchId: requestedImportId,
            leaseOwner: acquiredLeaseOwner,
            previousStatus: leasePreviousStatus ?? 'partially_completed',
          })
          .catch(() => undefined);
      }
      throw err;
    }
  }

  async listAuditLogs(actor: AuthSessionUser, schoolId: string): Promise<AuditLogEntry[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listAuditLogs(scopedSchoolId, 100);
  }

  async listAuditLogsPaginated(
    actor: AuthSessionUser,
    query: AuditLogPageQuery
  ): Promise<PageResult<AuditLogEntry>> {
    const scopedSchoolId = this.assertAdmin(actor, query.schoolId);
    return this.repo.listAuditLogsPaginated({
      ...query,
      schoolId: scopedSchoolId,
      limit: this.clampPageLimit(query.limit),
    });
  }

  // --- Phase 2C: School Profile, Academic Years, Classes (hotspot-free counts), Subjects ---

  async getSchoolProfile(actor: AuthSessionUser, schoolId?: string): Promise<SchoolProfileDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const school = await this.repo.getSchool(scopedSchoolId);
    if (!school) {
      throw new AuthServiceError(404, 'SCHOOL_NOT_FOUND', 'School profile was not found.');
    }
    return { ...school };
  }

  async updateSchoolProfile(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<SchoolProfileDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = schoolProfileUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid school settings.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.updateSchoolProfileAtomic({
      schoolId: scopedSchoolId,
      patch: parsed.data,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return { ...outcome.value };
  }

  private assertAcademicReader(actor: AuthSessionUser, schoolId?: string): string {
    if (
      actor.role !== 'school_admin' &&
      actor.role !== 'super_admin' &&
      actor.role !== 'teacher'
    ) {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Staff authorization is required.');
    }
    return this.resolveAuthorizedSchoolId(actor, schoolId);
  }

  async listAcademicYears(
    actor: AuthSessionUser,
    schoolId?: string
  ): Promise<AcademicYearDTO[]> {
    const scopedSchoolId = this.assertAcademicReader(actor, schoolId);
    return this.repo.listAcademicYears(scopedSchoolId);
  }

  async createAcademicYear(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<AcademicYearDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = academicYearCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid academic year.'
      );
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const slug = parsed.data.label.toLowerCase().replace(/[^a-z0-9]/g, '-');
    const outcome = await this.repo.createAcademicYearAtomic({
      year: {
        id: `ay-${slug}`,
        schoolId: scopedSchoolId,
        label: parsed.data.label,
        startDateIso: parsed.data.startDateIso,
        endDateIso: parsed.data.endDateIso,
        status: 'draft',
        isDefault: false,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        updatedByUid: actor.uid,
      },
      actorRole: actor.role,
      actorName: actor.displayName,
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async updateAcademicYear(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    yearId: string,
    rawInput: unknown
  ): Promise<AcademicYearDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = academicYearUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid academic year update.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.updateAcademicYearAtomic({
      schoolId: scopedSchoolId,
      yearId: yearId.trim(),
      patch: parsed.data,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateClassCountCache(scopedSchoolId);
    return outcome.value;
  }

  async listClasses(
    actor: AuthSessionUser,
    schoolId?: string,
    academicYearId?: string
  ): Promise<ClassSectionDTO[]> {
    const scopedSchoolId = this.assertAcademicReader(actor, schoolId);
    const classes = await this.repo.listClasses(scopedSchoolId, academicYearId);
    const nowMs = this.now();
    const enriched = await Promise.all(
      classes.map(async (cls) => {
        const cacheKey = `${scopedSchoolId}:${cls.academicYearLabel}:${cls.id}:${cls.sectionName}`;
        const cached = this.classCountCache.get(cacheKey);
        if (cached && cached.expiresAtMs > nowMs) {
          return { ...cls, activeStudentCount: cached.count };
        }
        const count = await this.repo.countActiveStudentsInClass({
          schoolId: scopedSchoolId,
          academicYear: cls.academicYearLabel,
          classId: cls.id,
          sectionName: cls.sectionName,
        });
        this.classCountCache.set(cacheKey, {
          count,
          expiresAtMs: nowMs + CLASS_COUNT_CACHE_TTL_MS,
        });
        return { ...cls, activeStudentCount: count };
      })
    );
    return enriched;
  }

  private async validateActiveClassTeacher(
    scopedSchoolId: string,
    classTeacherUid: string | undefined
  ): Promise<void> {
    if (!classTeacherUid) return;
    const teacher = await this.repo.getUserByUid(classTeacherUid, scopedSchoolId);
    if (!teacher || teacher.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(
        400,
        'INVALID_CLASS_TEACHER',
        'Assigned class teacher was not found in this school.'
      );
    }
    if (teacher.role !== 'teacher') {
      throw new AuthServiceError(
        400,
        'INVALID_CLASS_TEACHER',
        'Only accounts with the teacher role can be assigned as class teacher.'
      );
    }
    const status = teacher.accountStatus ?? (teacher.isActive ? 'active' : 'deactivated');
    if (!teacher.isActive || status !== 'active') {
      throw new AuthServiceError(
        400,
        'INVALID_CLASS_TEACHER',
        'Assigned class teacher account is not active.'
      );
    }
  }

  private async validateSubjectClassReferences(
    scopedSchoolId: string,
    academicYearId: string | undefined,
    classIds: string[] | undefined
  ): Promise<void> {
    if (!classIds || classIds.length === 0) return;
    const yearStatusCache = new Map<string, string | undefined>();
    const getYearStatus = async (yearId: string) => {
      if (yearStatusCache.has(yearId)) return yearStatusCache.get(yearId);
      const yr = await this.repo.getAcademicYear(scopedSchoolId, yearId);
      const status = yr?.status;
      yearStatusCache.set(yearId, status);
      return status;
    };

    for (const cid of classIds) {
      const cls = await this.repo.getClass(scopedSchoolId, cid);
      if (!cls || cls.schoolId !== scopedSchoolId) {
        throw new AuthServiceError(
          400,
          'INVALID_CLASS_REFERENCE',
          `Referenced class "${cid}" does not exist in this school.`
        );
      }
      if (academicYearId && cls.academicYearId !== academicYearId) {
        throw new AuthServiceError(
          400,
          'CLASS_ACADEMIC_YEAR_MISMATCH',
          `Referenced class "${cls.displayName}" does not belong to the selected academic year.`
        );
      }
      const clsYearStatus = await getYearStatus(cls.academicYearId);
      if (clsYearStatus === 'archived') {
        throw new AuthServiceError(
          409,
          'ACADEMIC_YEAR_ARCHIVED',
          `Referenced class "${cls.displayName}" belongs to an archived academic year.`
        );
      }
    }
  }

  async createClass(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<ClassSectionDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = classCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid class details.'
      );
    }
    const year = await this.repo.getAcademicYear(scopedSchoolId, parsed.data.academicYearId);
    if (!year || year.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year was not found.');
    }
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot accept new classes or sections.'
      );
    }
    const normalizedTeacherUid = parsed.data.classTeacherUid || undefined;
    await this.validateActiveClassTeacher(scopedSchoolId, normalizedTeacherUid);

    const classId = deriveClassId(parsed.data.gradeName, parsed.data.sectionName);
    const existing = await this.repo.getClass(scopedSchoolId, classId);
    if (existing && existing.academicYearId === year.id) {
      throw new AuthServiceError(
        409,
        'DUPLICATE_CLASS',
        `${parsed.data.gradeName} - ${parsed.data.sectionName} already exists for ${year.label}.`
      );
    }
    const yearClasses = await this.repo.listClasses(scopedSchoolId, year.id);
    if (
      yearClasses.some(
        (c) =>
          c.gradeName.toLowerCase() === parsed.data.gradeName.toLowerCase() &&
          c.sectionName.toLowerCase() === parsed.data.sectionName.toLowerCase()
      )
    ) {
      throw new AuthServiceError(
        409,
        'DUPLICATE_CLASS',
        `${parsed.data.gradeName} - ${parsed.data.sectionName} already exists for ${year.label}.`
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const cls = {
      id: existing ? `${classId}-${year.label.replace(/[^a-z0-9]/gi, '')}` : classId,
      schoolId: scopedSchoolId,
      academicYearId: year.id,
      academicYearLabel: year.label,
      gradeName: parsed.data.gradeName,
      sectionName: parsed.data.sectionName,
      displayName: `${parsed.data.gradeName} - ${parsed.data.sectionName}`,
      classTeacherUid: normalizedTeacherUid,
      capacity: parsed.data.capacity,
      isActive: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
    };
    const outcome = await this.repo.saveClassAtomic(scopedSchoolId, cls, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: 'Created class/section',
      entityType: 'class_structure',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Created ${cls.displayName} for academic year ${year.label}.`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return { ...outcome.value, activeStudentCount: 0 };
  }

  async updateClass(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    classId: string,
    rawInput: unknown
  ): Promise<ClassSectionDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = classUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid class update.'
      );
    }
    const existing = await this.repo.getClass(scopedSchoolId, classId);
    if (!existing || existing.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class/section was not found.');
    }
    const year = await this.repo.getAcademicYear(scopedSchoolId, existing.academicYearId);
    if (!year || year.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year was not found.');
    }
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Classes belonging to an archived academic year are read-only.'
      );
    }
    const nextTeacherUid =
      parsed.data.classTeacherUid === null
        ? undefined
        : parsed.data.classTeacherUid ?? existing.classTeacherUid;
    if (parsed.data.classTeacherUid && parsed.data.classTeacherUid !== existing.classTeacherUid) {
      await this.validateActiveClassTeacher(scopedSchoolId, nextTeacherUid);
    }

    const gradeName = parsed.data.gradeName ?? existing.gradeName;
    const sectionName = parsed.data.sectionName ?? existing.sectionName;
    if (
      gradeName.toLowerCase() !== existing.gradeName.toLowerCase() ||
      sectionName.toLowerCase() !== existing.sectionName.toLowerCase()
    ) {
      const yearClasses = await this.repo.listClasses(scopedSchoolId, existing.academicYearId);
      if (
        yearClasses.some(
          (c) =>
            c.id !== existing.id &&
            c.gradeName.toLowerCase() === gradeName.toLowerCase() &&
            c.sectionName.toLowerCase() === sectionName.toLowerCase()
        )
      ) {
        throw new AuthServiceError(
          409,
          'DUPLICATE_CLASS',
          `${gradeName} - ${sectionName} already exists for ${year.label}.`
        );
      }
    }

    const nowMs = this.now();
    const next = {
      ...existing,
      gradeName,
      sectionName,
      displayName: `${gradeName} - ${sectionName}`,
      classTeacherUid: nextTeacherUid,
      capacity:
        parsed.data.capacity === null ? undefined : parsed.data.capacity ?? existing.capacity,
      isActive: parsed.data.isActive ?? existing.isActive,
      updatedAtIso: new Date(nowMs).toISOString(),
      updatedByUid: actor.uid,
    };
    const outcome = await this.repo.saveClassAtomic(scopedSchoolId, next, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: 'Updated class/section',
      entityType: 'class_structure',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Updated ${next.displayName} (active=${next.isActive}).`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateClassCountCache(scopedSchoolId);
    return outcome.value;
  }

  async listSubjects(actor: AuthSessionUser, schoolId?: string): Promise<SubjectDTO[]> {
    const scopedSchoolId = this.assertAcademicReader(actor, schoolId);
    return this.repo.listSubjects(scopedSchoolId);
  }

  async createSubject(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<SubjectDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = subjectCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid subject details.'
      );
    }
    const normalizedYearId = parsed.data.academicYearId || undefined;
    if (normalizedYearId) {
      const year = await this.repo.getAcademicYear(scopedSchoolId, normalizedYearId);
      if (!year || year.schoolId !== scopedSchoolId) {
        throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year was not found.');
      }
      if (year.status === 'archived') {
        throw new AuthServiceError(
          409,
          'ACADEMIC_YEAR_ARCHIVED',
          'Subjects cannot be linked to an archived academic year.'
        );
      }
    }
    const normalizedClassIds = parsed.data.classIds
      ? Array.from(new Set(parsed.data.classIds))
      : undefined;
    await this.validateSubjectClassReferences(scopedSchoolId, normalizedYearId, normalizedClassIds);

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const subject = {
      id: `sub-${parsed.data.code.toLowerCase()}`,
      schoolId: scopedSchoolId,
      name: parsed.data.name,
      code: parsed.data.code.toUpperCase(),
      department: parsed.data.department || undefined,
      academicYearId: normalizedYearId,
      classIds: normalizedClassIds,
      isElective: Boolean(parsed.data.isElective),
      combinationGroup: parsed.data.combinationGroup || undefined,
      isActive: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    const outcome = await this.repo.saveSubjectAtomic(scopedSchoolId, subject, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: 'Created subject',
      entityType: 'class_structure',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Created subject ${subject.name} (${subject.code}).`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async updateSubject(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    subjectId: string,
    rawInput: unknown
  ): Promise<SubjectDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = subjectUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid subject update.'
      );
    }
    const existing = await this.repo.getSubject(scopedSchoolId, subjectId);
    if (!existing || existing.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'SUBJECT_NOT_FOUND', 'Subject was not found.');
    }
    const targetYearId =
      parsed.data.academicYearId === null
        ? undefined
        : parsed.data.academicYearId ?? existing.academicYearId;
    if (existing.academicYearId) {
      const existingYear = await this.repo.getAcademicYear(scopedSchoolId, existing.academicYearId);
      if (existingYear?.status === 'archived') {
        throw new AuthServiceError(
          409,
          'ACADEMIC_YEAR_ARCHIVED',
          'Subjects scoped to an archived academic year are read-only.'
        );
      }
    }
    if (parsed.data.academicYearId && parsed.data.academicYearId !== existing.academicYearId) {
      const nextYear = await this.repo.getAcademicYear(scopedSchoolId, parsed.data.academicYearId);
      if (!nextYear || nextYear.schoolId !== scopedSchoolId) {
        throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year was not found.');
      }
      if (nextYear.status === 'archived') {
        throw new AuthServiceError(
          409,
          'ACADEMIC_YEAR_ARCHIVED',
          'Subjects cannot be moved to an archived academic year.'
        );
      }
    }
    const targetClassIds =
      parsed.data.classIds !== undefined
        ? Array.from(new Set(parsed.data.classIds))
        : existing.classIds;
    if (
      parsed.data.classIds !== undefined ||
      parsed.data.academicYearId !== undefined
    ) {
      await this.validateSubjectClassReferences(scopedSchoolId, targetYearId, targetClassIds);
    }

    const nowMs = this.now();
    const next = {
      ...existing,
      name: parsed.data.name ?? existing.name,
      code: parsed.data.code ? parsed.data.code.toUpperCase() : existing.code,
      department: parsed.data.department ?? existing.department,
      academicYearId: targetYearId,
      classIds: targetClassIds,
      isElective: parsed.data.isElective ?? existing.isElective,
      combinationGroup:
        parsed.data.combinationGroup === null
          ? undefined
          : parsed.data.combinationGroup ?? existing.combinationGroup,
      isActive: parsed.data.isActive ?? existing.isActive,
      updatedAtIso: new Date(nowMs).toISOString(),
    };
    const outcome = await this.repo.saveSubjectAtomic(scopedSchoolId, next, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: 'Updated subject',
      entityType: 'class_structure',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Updated subject ${next.name} (${next.code}, active=${next.isActive}).`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  getRolePermissionsMatrix(actor: AuthSessionUser) {
    this.assertAdmin(actor);
    return {
      matrix: getRolePermissionMatrix(),
      accessPolicy: {
        parentAccess:
          'OTP verified against official admission mobile; read-only access to approved linked children. Official student records are administrator-controlled.',
        studentAccess:
          'Independent student login is disabled (parent-only access policy). Historical student records and permanent VDA-XXXXXX identifiers are preserved safely without enabling authentication.',
      },
    };
  }

  // --- Phase 2C: Teacher Assignments ---

  async listTeacherAssignments(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    teacherUid: string
  ): Promise<TeacherAssignmentDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const [assignments, classes] = await Promise.all([
      this.repo.listTeacherAssignments(scopedSchoolId, teacherUid),
      this.repo.listClasses(scopedSchoolId),
    ]);
    const classMap = new Map(classes.map((c) => [c.id, c.displayName]));
    return assignments.map((a) => ({
      ...a,
      classDisplayName: classMap.get(a.classId),
    }));
  }

  async replaceTeacherAssignments(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    teacherUid: string,
    rawInput: unknown
  ): Promise<TeacherAssignmentDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = teacherAssignmentsUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid teacher assignments payload.'
      );
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const outcome = await this.repo.replaceTeacherAssignmentsAtomic({
      schoolId: scopedSchoolId,
      teacherUid,
      assignments: parsed.data.assignments.map((a) => ({
        id: `${teacherUid}_${a.classId}`,
        schoolId: scopedSchoolId,
        teacherUid,
        classId: a.classId,
        academicYearId: a.academicYearId,
        sectionName: a.sectionName,
        subjectIds: a.subjectIds,
        isClassTeacher: a.isClassTeacher,
        isActive: a.isActive,
        updatedAtIso: nowIso,
        updatedByUid: actor.uid,
      })),
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso,
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  // --- Phase 2C: Official Student Create, Detail, Audited Corrections, Lifecycle & History ---

  private async validateStudentClassBinding(
    schoolId: string,
    params: {
      classId?: string;
      requireExistingClass: boolean;
      className: string;
      sectionName: string;
      academicYear: string;
    }
  ): Promise<{ classId: string; className: string; sectionName: string; academicYear: string }> {
    const [years, classes] = await Promise.all([
      this.repo.listAcademicYears(schoolId),
      this.repo.listClasses(schoolId),
    ]);
    const yearById = new Map(years.map((y) => [y.id, y]));
    const yearByLabel = new Map(years.map((y) => [y.label.trim().toLowerCase(), y]));
    const matchingYear = yearByLabel.get(params.academicYear.trim().toLowerCase());
    if (matchingYear?.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        `Academic year "${matchingYear.label}" is archived and cannot accept student placements.`
      );
    }

    const derivedId = params.classId?.trim() || deriveClassId(params.className, params.sectionName);
    const cls = classes.find((c) => c.id === derivedId);
    if (!cls) {
      if (params.requireExistingClass) {
        throw new AuthServiceError(
          404,
          'CLASS_NOT_FOUND',
          `Class "${params.classId || derivedId}" was not found in this school.`
        );
      }
      return {
        classId: derivedId,
        className: params.className,
        sectionName: params.sectionName,
        academicYear: params.academicYear,
      };
    }

    const clsYear = yearById.get(cls.academicYearId);
    if (clsYear?.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        `Class "${cls.displayName}" belongs to archived academic year "${clsYear.label}".`
      );
    }
    if (cls.isActive === false) {
      throw new AuthServiceError(
        409,
        'CLASS_INACTIVE',
        `Class "${cls.displayName}" is inactive and cannot accept student placements.`
      );
    }
    if (cls.sectionName.trim().toLowerCase() !== params.sectionName.trim().toLowerCase()) {
      throw new AuthServiceError(
        400,
        'SECTION_MISMATCH',
        `Section "${params.sectionName}" does not match class "${cls.displayName}".`
      );
    }
    if (cls.academicYearLabel.trim().toLowerCase() !== params.academicYear.trim().toLowerCase()) {
      throw new AuthServiceError(
        400,
        'CLASS_ACADEMIC_YEAR_MISMATCH',
        `Class "${cls.displayName}" belongs to academic year "${cls.academicYearLabel}", not "${params.academicYear}".`
      );
    }
    return {
      classId: cls.id,
      className: cls.gradeName,
      sectionName: cls.sectionName,
      academicYear: cls.academicYearLabel,
    };
  }

  async createStudent(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<StudentSummaryDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = studentCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid student record details.'
      );
    }

    const mobile10 = normalizeIndianMobile(parsed.data.parentMobile);
    if (!mobile10) {
      throw new AuthServiceError(400, 'INVALID_MOBILE', 'Enter a valid 10-digit Indian mobile number.');
    }

    const resolvedBinding = await this.validateStudentClassBinding(scopedSchoolId, {
      classId: parsed.data.classId,
      requireExistingClass: Boolean(parsed.data.classId),
      className: parsed.data.className,
      sectionName: parsed.data.sectionName,
      academicYear: parsed.data.academicYear,
    });

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const school = await this.repo.getSchool(scopedSchoolId);
    const admissionCodeLower = parsed.data.admissionCode.toLowerCase();
    const studentId = generateRandomId('stu');
    const provisionUserUid = generateRandomId('usr-stu');
    const provisionPasswordHash = hashSecret(generateSecureStudentPassword(18));
    const historyEventId = generateRandomId('hst');
    const auditLogId = generateRandomId('aud');
    const mobileBlindIndex = computeMobileBlindIndex(scopedSchoolId, toIndianE164(mobile10));
    const mobileMasked = maskIndianMobile(mobile10);

    let lastOutcome: Awaited<ReturnType<typeof this.repo.createStudentAtomic>> | null = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const [username] = await this.allocateUniqueVdaUsernames(scopedSchoolId, 1);
      const admission: StoredStudentAdmission = {
        studentId,
        schoolId: scopedSchoolId,
        admissionCode: parsed.data.admissionCode,
        admissionCodeLower,
        username,
        displayName: parsed.data.displayName,
        displayNameLower: parsed.data.displayName.toLowerCase(),
        firstName: deriveFirstName(parsed.data.displayName),
        classId: resolvedBinding.classId,
        className: resolvedBinding.className,
        sectionName: resolvedBinding.sectionName,
        rollNumber: parsed.data.rollNumber,
        academicYear: resolvedBinding.academicYear,
        enrollmentStatus: 'active',
        admissionDateIso: parsed.data.admissionDateIso,
        parentMobileBlindIndex: mobileBlindIndex,
        parentMobileMasked: mobileMasked,
        parentName: parsed.data.parentName || undefined,
        relationship: parsed.data.relationship,
        isSyntheticDemo: Boolean(school?.isDemoInstance),
        createdAtIso: nowIso,
      };

      const outcome = await this.repo.createStudentAtomic({
        admission,
        provisionUserUid,
        // Unusable CSPRNG hash — zero plaintext stored at rest; approved parent issues initial password once
        provisionPasswordHash,
        actorUid: actor.uid,
        actorRole: actor.role,
        actorName: actor.displayName,
        historyEventId,
        auditLogId,
        auditTimestampLabel: formatShortTimestamp(nowMs),
        nowIso,
        nowMs,
      });
      if (outcome.ok) {
        this.invalidateClassCountCache(scopedSchoolId);
        return this.toStudentSummary(outcome.value, { initialCredentialIssued: false, resetCount: 0 });
      }
      lastOutcome = outcome;
      if (outcome.code !== 'DUPLICATE_USERNAME') {
        throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
      }
    }

    throw new AuthServiceError(
      lastOutcome?.statusCode ?? 503,
      lastOutcome?.code ?? 'USERNAME_ALLOCATION_EXHAUSTED',
      lastOutcome?.message ?? 'Unable to allocate a unique student username. Please retry.'
    );
  }

  async getStudentDetail(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    studentId: string
  ): Promise<StudentSummaryDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const [student, meta] = await Promise.all([
      this.repo.getStudent(studentId, scopedSchoolId),
      this.repo.getStudentCredentialMeta(studentId, scopedSchoolId),
    ]);
    if (!student || student.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student record was not found.');
    }
    return this.toStudentSummary(student, meta);
  }

  async updateStudentOfficial(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    studentId: string,
    rawInput: unknown
  ): Promise<{ student: StudentSummaryDTO; historyEvent: StudentHistoryEventDTO }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    if (
      rawInput &&
      typeof rawInput === 'object' &&
      'username' in (rawInput as Record<string, unknown>) &&
      (rawInput as Record<string, unknown>).username !== undefined
    ) {
      throw new AuthServiceError(
        400,
        'USERNAME_IMMUTABLE',
        'Student usernames are permanent and cannot be modified once issued.'
      );
    }
    const parsed = studentOfficialUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid student correction.'
      );
    }
    const { correctionReason, idempotencyKey, parentMobile, ...fields } = parsed.data;
    const patch: Parameters<typeof this.repo.updateStudentOfficialAtomic>[0]['patch'] = {
      admissionCode: fields.admissionCode,
      displayName: fields.displayName,
      firstName: fields.displayName ? deriveFirstName(fields.displayName) : undefined,
      classId: fields.classId,
      className: fields.className,
      sectionName: fields.sectionName,
      rollNumber: fields.rollNumber,
      academicYear: fields.academicYear,
      parentName: fields.parentName,
      relationship: fields.relationship,
      admissionDateIso: fields.admissionDateIso,
    };
    if (fields.classId || fields.className || fields.sectionName || fields.academicYear) {
      const existing = await this.repo.getStudent(studentId, scopedSchoolId);
      if (!existing) {
        throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student record was not found.');
      }
      const resolved = await this.validateStudentClassBinding(scopedSchoolId, {
        classId: fields.classId,
        requireExistingClass: Boolean(fields.classId),
        className: patch.className ?? existing.className,
        sectionName: patch.sectionName ?? existing.sectionName,
        academicYear: patch.academicYear ?? existing.academicYear,
      });
      if (fields.classId || fields.className || fields.sectionName) {
        patch.classId = resolved.classId;
        patch.className = resolved.className;
        patch.sectionName = resolved.sectionName;
      }
      if (fields.academicYear) {
        patch.academicYear = resolved.academicYear;
      }
    }
    if (parentMobile) {
      const mobile10 = normalizeIndianMobile(parentMobile);
      if (!mobile10) {
        throw new AuthServiceError(400, 'INVALID_MOBILE', 'Enter a valid 10-digit Indian mobile number.');
      }
      patch.parentMobileBlindIndex = computeMobileBlindIndex(scopedSchoolId, toIndianE164(mobile10));
      patch.parentMobileMasked = maskIndianMobile(mobile10);
    }

    const nowMs = this.now();
    const outcome = await this.repo.updateStudentOfficialAtomic({
      schoolId: scopedSchoolId,
      studentId,
      patch,
      correctionReason,
      idempotencyKey,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      historyEventId: generateRandomId('hst'),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateClassCountCache(scopedSchoolId);
    const meta = await this.repo.getStudentCredentialMeta(studentId, scopedSchoolId);
    const { createdAtMs: _ignored, ...historyDto } = outcome.value.historyEvent;
    return {
      student: this.toStudentSummary(outcome.value.student, meta),
      historyEvent: historyDto,
    };
  }

  async transitionStudentLifecycle(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    studentId: string,
    rawInput: unknown
  ): Promise<{ student: StudentSummaryDTO; historyEvent: StudentHistoryEventDTO }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = studentLifecycleSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid lifecycle action.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.transitionStudentLifecycleAtomic({
      schoolId: scopedSchoolId,
      studentId,
      action: parsed.data.action,
      effectiveDateIso: parsed.data.effectiveDateIso,
      reason: parsed.data.reason,
      transferDestinationSchool: parsed.data.transferDestinationSchool,
      idempotencyKey: parsed.data.idempotencyKey,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      historyEventId: generateRandomId('hst'),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateClassCountCache(scopedSchoolId);
    const meta = await this.repo.getStudentCredentialMeta(studentId, scopedSchoolId);
    const { createdAtMs: _ignored, ...historyDto } = outcome.value.historyEvent;
    return {
      student: this.toStudentSummary(outcome.value.student, meta),
      historyEvent: historyDto,
    };
  }

  async reassignStudentsClass(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<{ updatedCount: number; skippedAlreadyApplied: number }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = studentClassReassignSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid bulk reassignment request.'
      );
    }
    const resolvedTarget = await this.validateStudentClassBinding(scopedSchoolId, {
      classId: parsed.data.targetClassId,
      requireExistingClass: true,
      className: parsed.data.targetClassName,
      sectionName: parsed.data.targetSectionName,
      academicYear: parsed.data.targetAcademicYear,
    });
    const nowMs = this.now();
    const outcome = await this.repo.reassignStudentsClassAtomic({
      schoolId: scopedSchoolId,
      studentIds: parsed.data.studentIds,
      targetClassId: resolvedTarget.classId,
      targetClassName: resolvedTarget.className,
      targetSectionName: resolvedTarget.sectionName,
      targetAcademicYear: resolvedTarget.academicYear,
      reason: parsed.data.reason,
      idempotencyKey: parsed.data.idempotencyKey,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      historyEventIdFactory: () => generateRandomId('hst'),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateClassCountCache(scopedSchoolId);
    return outcome.value;
  }

  async listStudentHistoryPaginated(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    studentId: string,
    limit?: number,
    cursor?: string
  ): Promise<PageResult<StudentHistoryEventDTO>> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const page = await this.repo.listStudentHistoryPaginated({
      schoolId: scopedSchoolId,
      studentId,
      limit: this.clampPageLimit(limit),
      cursor,
    });
    return {
      items: page.items.map(({ createdAtMs: _ignored, ...rest }) => rest),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  // --- Phase 2C-2 Stage 3: Parent Directory, Status Lifecycle & Link Approval ---

  private toParentDirectoryItem(
    user: StoredUserAccount,
    links: Array<{ verificationStatus: 'school_approved' | 'pending_review' | 'revoked' }>
  ): ParentDirectoryItemDTO {
    return {
      uid: user.uid,
      schoolId: user.schoolId,
      displayName: user.displayName,
      firstName: user.firstName,
      mobileMasked: user.mobileMasked || '+91 ••••• •••••',
      isActive: user.isActive,
      accountStatus: user.accountStatus ?? (user.isActive ? 'active' : 'suspended'),
      statusReason: user.statusReason,
      linkedStudentCount: links.filter((l) => l.verificationStatus !== 'revoked').length,
      approvedLinkCount: links.filter((l) => l.verificationStatus === 'school_approved').length,
      pendingLinkCount: links.filter((l) => l.verificationStatus === 'pending_review').length,
      createdAtIso: user.createdAtIso,
      updatedAtIso: user.updatedAtIso,
    };
  }

  async listParentsPaginated(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    params: {
      accountStatus?: 'active' | 'suspended' | 'deactivated';
      isActive?: boolean;
      search?: string;
      limit?: number;
      cursor?: string;
    } = {}
  ): Promise<PageResult<ParentDirectoryItemDTO>> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const page = await this.repo.listParentsPaginated({
      schoolId: scopedSchoolId,
      accountStatus: params.accountStatus,
      isActive: params.isActive,
      limit: this.clampPageLimit(params.limit),
      cursor: params.cursor,
    });
    const searchLower = params.search?.trim().toLowerCase();
    const filteredUsers = searchLower
      ? page.items.filter(
          (u) =>
            u.displayName.toLowerCase().includes(searchLower) ||
            (u.mobileMasked || '').toLowerCase().includes(searchLower) ||
            u.uid.toLowerCase().includes(searchLower)
        )
      : page.items;
    const items = await Promise.all(
      filteredUsers.map(async (u) => {
        const links = await this.repo.listAllLinksForParent(scopedSchoolId, u.uid);
        return this.toParentDirectoryItem(u, links);
      })
    );
    return { items, nextCursor: page.nextCursor, hasMore: page.hasMore };
  }

  async getParentDetail(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    parentUid: string
  ): Promise<ParentDetailDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const user = await this.repo.getUserByUid(parentUid, scopedSchoolId);
    if (!user || user.schoolId !== scopedSchoolId || user.role !== 'parent') {
      throw new AuthServiceError(404, 'PARENT_NOT_FOUND', 'Parent account was not found in this school.');
    }
    const links = await this.repo.listAllLinksForParent(scopedSchoolId, parentUid);
    const linkedStudents = (
      await Promise.all(
        links.map(async (link) => {
          const stu = await this.repo.getStudent(link.studentId, scopedSchoolId);
          if (!stu || stu.schoolId !== scopedSchoolId) return null;
          return {
            linkId: link.id,
            studentId: stu.studentId,
            admissionCode: stu.admissionCode,
            studentDisplayName: stu.displayName,
            classId: stu.classId,
            className: stu.className,
            sectionName: stu.sectionName,
            rollNumber: stu.rollNumber,
            academicYear: stu.academicYear,
            enrollmentStatus: stu.enrollmentStatus ?? 'active',
            relationship: link.relationship,
            verificationStatus: link.verificationStatus,
            approvedAt: link.approvedAt,
            revokedAtIso: link.revokedAtIso,
            revokeReason: link.revokeReason,
          };
        })
      )
    ).filter((x): x is NonNullable<typeof x> => Boolean(x));

    return {
      parent: this.toParentDirectoryItem(user, links),
      linkedStudents,
    };
  }

  async updateParentAccountStatus(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    parentUid: string,
    rawInput: unknown
  ): Promise<ParentDirectoryItemDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = parentAccountStatusUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid parent status update.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.updateParentAccountStatusAtomic({
      schoolId: scopedSchoolId,
      parentUid,
      accountStatus: parsed.data.accountStatus,
      statusReason: parsed.data.statusReason,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    const links = await this.repo.listAllLinksForParent(scopedSchoolId, parentUid);
    return this.toParentDirectoryItem(outcome.value, links);
  }

  async approveParentLink(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    linkId: string,
    rawInput: unknown
  ) {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = parentLinkApproveSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid approval payload.'
      );
    }
    const nowMs = this.now();
    const outcome = await this.repo.approveParentLinkAtomic({
      schoolId: scopedSchoolId,
      linkId,
      note: parsed.data.note,
      actorUid: actor.uid,
      actorRole: actor.role,
      actorName: actor.displayName,
      historyEventId: generateRandomId('hst'),
      auditLogId: generateRandomId('aud'),
      auditTimestampLabel: formatShortTimestamp(nowMs),
      nowIso: new Date(nowMs).toISOString(),
      nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  // --- Phase 2C-2 Stage 4: Strictly Scoped Teacher Workspace (Read-Only) ---

  private readonly authzErrorFactory = (statusCode: number, code: string, message: string) =>
    new AuthServiceError(statusCode, code, message);

  private async getCachedActiveClassCount(
    scopedSchoolId: string,
    cls: { id: string; academicYearLabel: string; sectionName: string }
  ): Promise<number> {
    const nowMs = this.now();
    const cacheKey = `${scopedSchoolId}:${cls.academicYearLabel}:${cls.id}:${cls.sectionName}`;
    const cached = this.classCountCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.count;
    }
    const count = await this.repo.countActiveStudentsInClass({
      schoolId: scopedSchoolId,
      academicYear: cls.academicYearLabel,
      classId: cls.id,
      sectionName: cls.sectionName,
    });
    this.classCountCache.set(cacheKey, {
      count,
      expiresAtMs: nowMs + CLASS_COUNT_CACHE_TTL_MS,
    });
    return count;
  }

  async getTeacherWorkspaceProfile(actor: AuthSessionUser): Promise<TeacherWorkspaceProfileDTO> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const [user, school, assignments] = await Promise.all([
      this.repo.getUserByUid(actor.uid, actor.schoolId),
      this.repo.getSchool(actor.schoolId),
      this.repo.listTeacherAssignments(actor.schoolId, actor.uid),
    ]);
    if (!user || !isSameSchoolScope(actor.schoolId, user.schoolId)) {
      throw new AuthServiceError(404, 'TEACHER_NOT_FOUND', 'Teacher account was not found in this school.');
    }
    const activeAssignmentCount = assignments.filter(
      (a) =>
        a.isActive === true &&
        a.teacherUid === actor.uid &&
        isSameSchoolScope(actor.schoolId, a.schoolId)
    ).length;

    return {
      uid: user.uid,
      schoolId: actor.schoolId,
      schoolName: school?.name || actor.schoolId,
      displayName: user.displayName,
      firstName: deriveFirstName(user.displayName),
      email: user.email,
      employeeCode: user.employeeCode,
      department: user.department,
      qualification: user.qualification,
      activeAssignmentCount,
    };
  }

  async listTeacherWorkspaceAssignments(
    actor: AuthSessionUser
  ): Promise<TeacherWorkspaceAssignmentDTO[]> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const [assignments, classes, years, subjects] = await Promise.all([
      this.repo.listTeacherAssignments(actor.schoolId, actor.uid),
      this.repo.listClasses(actor.schoolId),
      this.repo.listAcademicYears(actor.schoolId),
      this.repo.listSubjects(actor.schoolId),
    ]);
    const classMap = new Map(classes.map((c) => [c.id, c]));
    const yearMap = new Map(years.map((y) => [y.id, y.label]));
    const subjectMap = new Map(
      subjects.filter((s) => s.isActive).map((s) => [s.id, { id: s.id, name: s.name, code: s.code }])
    );

    const active = assignments.filter(
      (a) =>
        a.isActive === true &&
        a.teacherUid === actor.uid &&
        isSameSchoolScope(actor.schoolId, a.schoolId)
    );

    const resolved = (
      await Promise.all(
        active.map(async (a): Promise<TeacherWorkspaceAssignmentDTO | null> => {
          const cls = classMap.get(a.classId);
          if (!cls || !cls.isActive || !isSameSchoolScope(actor.schoolId, cls.schoolId)) {
            return null;
          }
          const activeStudentCount = await this.getCachedActiveClassCount(actor.schoolId, cls);
          return {
            assignmentId: a.id,
            classId: cls.id,
            classDisplayName: cls.displayName,
            gradeName: cls.gradeName,
            sectionName: cls.sectionName,
            academicYearId: cls.academicYearId,
            academicYearLabel: yearMap.get(cls.academicYearId) || cls.academicYearLabel,
            isClassTeacher: a.isClassTeacher,
            activeStudentCount,
            subjects: a.subjectIds
              .map((sid) => subjectMap.get(sid))
              .filter((s): s is { id: string; name: string; code: string } => Boolean(s)),
          };
        })
      )
    ).filter((item): item is TeacherWorkspaceAssignmentDTO => Boolean(item));

    return resolved.sort((a, b) =>
      `${a.academicYearLabel}:${a.gradeName}:${a.sectionName}`.localeCompare(
        `${b.academicYearLabel}:${b.gradeName}:${b.sectionName}`
      )
    );
  }

  async getTeacherAssignedClassDetail(
    actor: AuthSessionUser,
    classId: string
  ): Promise<TeacherClassDetailDTO> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const [assignments, classes, years, subjects] = await Promise.all([
      this.repo.listTeacherAssignments(actor.schoolId, actor.uid),
      this.repo.listClasses(actor.schoolId),
      this.repo.listAcademicYears(actor.schoolId),
      this.repo.listSubjects(actor.schoolId),
    ]);
    const assignment = assertTeacherAssignedToClass(
      actor,
      classId,
      assignments,
      this.authzErrorFactory
    );
    const cls = classes.find((c) => c.id === classId && isSameSchoolScope(actor.schoolId, c.schoolId));
    if (!cls || !cls.isActive) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Assigned class was not found or is inactive.');
    }
    const yearLabel =
      years.find((y) => y.id === cls.academicYearId)?.label || cls.academicYearLabel;
    const subjectMap = new Map(
      subjects.filter((s) => s.isActive).map((s) => [s.id, { id: s.id, name: s.name, code: s.code }])
    );
    const activeStudentCount = await this.getCachedActiveClassCount(actor.schoolId, cls);

    return {
      classId: cls.id,
      displayName: cls.displayName,
      gradeName: cls.gradeName,
      sectionName: cls.sectionName,
      academicYearId: cls.academicYearId,
      academicYearLabel: yearLabel,
      isClassTeacher: assignment.isClassTeacher,
      activeStudentCount,
      subjects: assignment.subjectIds
        .map((sid) => subjectMap.get(sid))
        .filter((s): s is { id: string; name: string; code: string } => Boolean(s)),
    };
  }

  async listTeacherAssignedClassStudents(
    actor: AuthSessionUser,
    classId: string,
    limit?: number,
    cursor?: string
  ): Promise<PageResult<TeacherClassStudentRowDTO>> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const [assignments, classes] = await Promise.all([
      this.repo.listTeacherAssignments(actor.schoolId, actor.uid),
      this.repo.listClasses(actor.schoolId),
    ]);
    assertTeacherAssignedToClass(actor, classId, assignments, this.authzErrorFactory);
    const cls = classes.find((c) => c.id === classId && isSameSchoolScope(actor.schoolId, c.schoolId));
    if (!cls || !cls.isActive) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Assigned class was not found or is inactive.');
    }
    const page = await this.repo.listStudentsPaginated({
      schoolId: actor.schoolId,
      academicYear: cls.academicYearLabel,
      classId: cls.id,
      sectionName: cls.sectionName,
      enrollmentStatus: 'active',
      limit: this.clampPageLimit(limit),
      cursor,
    });
    return {
      items: page.items.map(sanitizeTeacherStudentRow),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  // --- Phase 3A: Schedule Config, Timetables, Academic Calendar & Deduplicated Notifications ---

  private invalidateScheduleCache(schoolId: string): void {
    for (const k of this.scheduleConfigCache.keys()) {
      if (k.startsWith(`${schoolId}:`)) this.scheduleConfigCache.delete(k);
    }
  }

  private invalidateTimetableCache(schoolId: string, classId?: string): void {
    if (classId) {
      this.publishedTimetableCache.delete(`${schoolId}:${classId}`);
      return;
    }
    for (const k of this.publishedTimetableCache.keys()) {
      if (k.startsWith(`${schoolId}:`)) this.publishedTimetableCache.delete(k);
    }
  }

  private invalidateCalendarCache(schoolId: string): void {
    for (const k of this.publishedCalendarCache.keys()) {
      if (k.startsWith(`${schoolId}:`)) this.publishedCalendarCache.delete(k);
    }
  }

  private deterministicNotificationId(dedupeKey: string): string {
    return `ntf-${crypto.createHash('sha256').update(dedupeKey).digest('hex').slice(0, 32)}`;
  }

  private currentHHMMInSchoolTime(nowMs: number, timezone = 'Asia/Kolkata'): string {
    try {
      const formatter = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: timezone,
      });
      const parts = formatter.formatToParts(new Date(nowMs));
      const hour = parts.find((p) => p.type === 'hour')?.value ?? '09';
      const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
      return `${hour === '24' ? '00' : hour}:${minute}`;
    } catch {
      const d = new Date(nowMs);
      return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    }
  }

  private async getCachedScheduleConfig(
    schoolId: string,
    academicYearId: string
  ): Promise<ScheduleConfigDTO | null> {
    const cacheKey = `${schoolId}:${academicYearId}`;
    const nowMs = this.now();
    const cached = this.scheduleConfigCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.value ? structuredClone(cached.value) : null;
    }
    const cfg = await this.repo.getScheduleConfig(schoolId, academicYearId);
    this.scheduleConfigCache.set(cacheKey, {
      value: cfg,
      expiresAtMs: nowMs + PHASE3A_CACHE_TTL_MS,
    });
    return cfg ? structuredClone(cfg) : null;
  }

  private async getCachedPublishedTimetable(
    schoolId: string,
    classId: string
  ): Promise<TimetableDTO | null> {
    const cacheKey = `${schoolId}:${classId}`;
    const nowMs = this.now();
    const cached = this.publishedTimetableCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.value ? structuredClone(cached.value) : null;
    }
    const tt = await this.repo.getTimetable(schoolId, classId);
    const published = tt && tt.status === 'published' ? tt : null;
    this.publishedTimetableCache.set(cacheKey, {
      value: published,
      expiresAtMs: nowMs + PHASE3A_CACHE_TTL_MS,
    });
    return published ? structuredClone(published) : null;
  }

  private async getCachedPublishedCalendarEvents(
    schoolId: string,
    academicYearId?: string
  ): Promise<CalendarEventDTO[]> {
    const cacheKey = `${schoolId}:${academicYearId ?? '__all__'}`;
    const nowMs = this.now();
    const cached = this.publishedCalendarCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return structuredClone(cached.value);
    }
    const events = await this.repo.listCalendarEvents({
      schoolId,
      academicYearId,
      status: 'published',
    });
    this.publishedCalendarCache.set(cacheKey, {
      value: events,
      expiresAtMs: nowMs + PHASE3A_CACHE_TTL_MS,
    });
    return structuredClone(events);
  }

  private async resolveDefaultAcademicYearId(
    schoolId: string,
    requestedYearId?: string
  ): Promise<{ id: string; label: string; status: 'draft' | 'active' | 'archived' }> {
    if (requestedYearId) {
      const year = await this.repo.getAcademicYear(schoolId, requestedYearId);
      if (!year || year.schoolId !== schoolId) {
        throw new AuthServiceError(
          404,
          'ACADEMIC_YEAR_NOT_FOUND',
          'Academic year was not found in this school.'
        );
      }
      return { id: year.id, label: year.label, status: year.status };
    }
    const school = await this.repo.getSchool(schoolId);
    if (school?.activeAcademicYearId) {
      const year = await this.repo.getAcademicYear(schoolId, school.activeAcademicYearId);
      if (year) {
        return { id: year.id, label: year.label, status: year.status };
      }
    }
    const years = await this.repo.listAcademicYears(schoolId);
    const active = years.find((y) => y.status === 'active') ?? years[0];
    if (!active) {
      throw new AuthServiceError(
        404,
        'ACADEMIC_YEAR_NOT_FOUND',
        'No academic year is configured for this school.'
      );
    }
    return { id: active.id, label: active.label, status: active.status };
  }

  async getScheduleConfig(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    academicYearId?: string
  ): Promise<ScheduleConfigDTO | null> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const year = await this.resolveDefaultAcademicYearId(scopedSchoolId, academicYearId);
    return this.getCachedScheduleConfig(scopedSchoolId, year.id);
  }

  async upsertScheduleConfig(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<ScheduleConfigDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = scheduleConfigUpsertSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid bell schedule configuration.'
      );
    }
    const year = await this.resolveDefaultAcademicYearId(scopedSchoolId, parsed.data.academicYearId);
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot modify the bell schedule.'
      );
    }
    const nowMs = this.now();
    const sortedPeriods = [...parsed.data.periods].sort(
      (a, b) => a.startTime.localeCompare(b.startTime)
    );
    const config: ScheduleConfigDTO = {
      schoolId: scopedSchoolId,
      academicYearId: year.id,
      academicYearLabel: year.label,
      schoolDays: parsed.data.schoolDays,
      periods: sortedPeriods,
      updatedAtIso: new Date(nowMs).toISOString(),
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const outcome = await this.repo.saveScheduleConfigAtomic(config, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Updated bell schedule (${year.label})`,
      entityType: 'timetable',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Configured ${config.schoolDays.length} school days and ${config.periods.length} period/break slots.`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateScheduleCache(scopedSchoolId);
    return outcome.value;
  }

  async listAdminTimetables(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    academicYearId?: string
  ): Promise<TimetableDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listTimetables(scopedSchoolId, academicYearId);
  }

  async getAdminTimetable(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    classId: string
  ): Promise<{
    timetable: TimetableDTO | null;
    scheduleConfig: ScheduleConfigDTO | null;
    conflicts: TimetableConflictDTO[];
  }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const cls = await this.repo.getClass(scopedSchoolId, classId);
    if (!cls || cls.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class was not found in this school.');
    }
    const [timetable, scheduleConfig, allTimetables] = await Promise.all([
      this.repo.getTimetable(scopedSchoolId, classId),
      this.getCachedScheduleConfig(scopedSchoolId, cls.academicYearId),
      this.repo.listTimetables(scopedSchoolId, cls.academicYearId),
    ]);
    const conflicts =
      timetable && scheduleConfig
        ? detectTimetableConflicts({
            classId: cls.id,
            academicYearId: cls.academicYearId,
            entries: timetable.entries,
            scheduleConfig,
            otherTimetables: allTimetables,
          })
        : [];
    return { timetable, scheduleConfig, conflicts };
  }

  async saveTimetableDraft(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    classId: string,
    rawInput: unknown
  ): Promise<TimetableDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = timetableUpsertSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid timetable entries.'
      );
    }
    const cls = await this.repo.getClass(scopedSchoolId, classId);
    if (!cls || cls.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class was not found in this school.');
    }
    const year = await this.resolveDefaultAcademicYearId(scopedSchoolId, cls.academicYearId);
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot modify timetables.'
      );
    }
    const scheduleConfig = await this.getCachedScheduleConfig(scopedSchoolId, cls.academicYearId);
    if (!scheduleConfig) {
      throw new AuthServiceError(
        400,
        'SCHEDULE_CONFIG_MISSING',
        'Configure school days, periods, and breaks before saving a timetable.'
      );
    }

    const otherTimetables = await this.repo.listTimetables(scopedSchoolId, cls.academicYearId);
    const conflicts = detectTimetableConflicts({
      classId: cls.id,
      academicYearId: cls.academicYearId,
      entries: parsed.data.entries,
      scheduleConfig,
      otherTimetables,
    });
    if (conflicts.length > 0) {
      throw new AuthServiceError(
        409,
        'TIMETABLE_CONFLICT',
        conflicts[0].message,
        { conflicts }
      );
    }

    const existing = await this.repo.getTimetable(scopedSchoolId, cls.id);
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextVersion = (existing?.version ?? 0) + 1;
    const timetable: TimetableDTO = {
      id: cls.id,
      schoolId: scopedSchoolId,
      classId: cls.id,
      classDisplayName: cls.displayName,
      gradeName: cls.gradeName,
      sectionName: cls.sectionName,
      academicYearId: cls.academicYearId,
      academicYearLabel: year.label,
      status: 'draft',
      version: nextVersion,
      entries: parsed.data.entries,
      publishedAtIso: existing?.publishedAtIso,
      publishedByUid: existing?.publishedByUid,
      publishedByName: existing?.publishedByName,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const historyEntry: TimetableHistoryEntryDTO = {
      id: generateRandomId('tth'),
      schoolId: scopedSchoolId,
      classId: cls.id,
      classDisplayName: cls.displayName,
      academicYearId: cls.academicYearId,
      version: nextVersion,
      action: 'saved_draft',
      summary: `Saved draft v${nextVersion} with ${timetable.entries.length} scheduled periods.`,
      entryCount: timetable.entries.length,
      entries: timetable.entries,
      actorUid: actor.uid,
      actorName: actor.displayName,
      actorRole: actor.role,
      createdAtIso: nowIso,
    };
    const outcome = await this.repo.saveTimetableAtomic({
      timetable,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Saved draft timetable (${cls.displayName})`,
        entityType: 'timetable',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: historyEntry.summary,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateTimetableCache(scopedSchoolId, cls.id);
    return outcome.value;
  }

  private async dispatchClassParentsNotifications(params: {
    schoolId: string;
    classIds: string[]; // empty => all active classes in school
    category: 'timetable' | 'event' | 'exam_countdown';
    entityType: 'timetable' | 'calendar_event';
    entityId: string;
    dedupeDateIso: string;
    title: string;
    body: string;
    destinationRoute: string;
    relatedClassId?: string;
    nowMs: number;
  }): Promise<{ createdCount: number; skippedDuplicates: number; skippedByPreference: number }> {
    const school = await this.repo.getSchool(params.schoolId);
    const currentTimeHHMM = this.currentHHMMInSchoolTime(params.nowMs, school?.timezone);
    const parents = await this.repo.listApprovedParentsForClasses(params.schoolId, params.classIds);
    if (parents.length === 0) {
      return { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };
    }

    const toCreate: PersistedNotificationDTO[] = [];
    let skippedByPreference = 0;
    const nowIso = new Date(params.nowMs).toISOString();

    for (const parent of parents) {
      const prefs = await this.repo.getNotificationPreferences(params.schoolId, parent.parentUid);
      const decision = evaluateNotificationDispatch({
        category: params.category,
        preferences: prefs,
        currentTimeHHMM,
      });
      if (!decision.shouldCreate) {
        skippedByPreference += 1;
        continue;
      }
      const dedupeKey = createNotificationDedupeKey({
        schoolId: params.schoolId,
        recipientUserId: parent.parentUid,
        category: params.category,
        entityId: params.entityId,
        dateIso: params.dedupeDateIso,
      });
      toCreate.push({
        id: this.deterministicNotificationId(dedupeKey),
        schoolId: params.schoolId,
        recipientUid: parent.parentUid,
        recipientRole: 'parent',
        category: params.category,
        title: params.title,
        body: params.body,
        entityType: params.entityType,
        entityId: params.entityId,
        dedupeKey,
        relatedStudentId: parent.studentIds[0],
        relatedClassId: params.relatedClassId,
        destinationRoute: params.destinationRoute,
        suppressedByQuietHours: decision.suppressedByQuietHours,
        isRead: false,
        createdAtIso: nowIso,
        isSyntheticDemo: Boolean(school?.isDemoInstance),
      });
    }

    if (toCreate.length === 0) {
      return { createdCount: 0, skippedDuplicates: 0, skippedByPreference };
    }
    const result = await this.repo.createNotificationsDeduplicated(toCreate);
    return { ...result, skippedByPreference };
  }

  async publishTimetable(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    classId: string,
    rawInput: unknown
  ): Promise<{
    timetable: TimetableDTO;
    notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
  }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = timetablePublishSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid publish options.'
      );
    }
    const cls = await this.repo.getClass(scopedSchoolId, classId);
    if (!cls || cls.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class was not found in this school.');
    }
    const year = await this.resolveDefaultAcademicYearId(scopedSchoolId, cls.academicYearId);
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot publish timetables.'
      );
    }
    const existing = await this.repo.getTimetable(scopedSchoolId, cls.id);
    if (!existing) {
      throw new AuthServiceError(
        404,
        'TIMETABLE_NOT_FOUND',
        'Save a draft timetable before publishing.'
      );
    }
    const scheduleConfig = await this.getCachedScheduleConfig(scopedSchoolId, cls.academicYearId);
    if (!scheduleConfig) {
      throw new AuthServiceError(
        400,
        'SCHEDULE_CONFIG_MISSING',
        'Bell schedule configuration is required before publishing.'
      );
    }
    const allTimetables = await this.repo.listTimetables(scopedSchoolId, cls.academicYearId);
    const conflicts = detectTimetableConflicts({
      classId: cls.id,
      academicYearId: cls.academicYearId,
      entries: existing.entries,
      scheduleConfig,
      otherTimetables: allTimetables,
    });
    if (conflicts.length > 0) {
      throw new AuthServiceError(
        409,
        'TIMETABLE_CONFLICT',
        conflicts[0].message,
        { conflicts }
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const isRePublishSameVersion = existing.status === 'published';
    const nextVersion = isRePublishSameVersion ? existing.version : existing.version + 1;
    const published: TimetableDTO = {
      ...existing,
      status: 'published',
      version: nextVersion,
      publishedAtIso: nowIso,
      publishedByUid: actor.uid,
      publishedByName: actor.displayName,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const summary =
      parsed.data.summary?.trim() ||
      `Published timetable v${nextVersion} for ${cls.displayName} (${published.entries.length} periods).`;
    const historyEntry: TimetableHistoryEntryDTO = {
      id: generateRandomId('tth'),
      schoolId: scopedSchoolId,
      classId: cls.id,
      classDisplayName: cls.displayName,
      academicYearId: cls.academicYearId,
      version: nextVersion,
      action: 'published',
      summary,
      entryCount: published.entries.length,
      entries: published.entries,
      actorUid: actor.uid,
      actorName: actor.displayName,
      actorRole: actor.role,
      createdAtIso: nowIso,
    };
    const outcome = await this.repo.saveTimetableAtomic({
      timetable: published,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Published timetable (${cls.displayName})`,
        entityType: 'timetable',
        timestampLabel: formatShortTimestamp(nowMs),
        summary,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateTimetableCache(scopedSchoolId, cls.id);

    const notifications = parsed.data.notifyParents
      ? await this.dispatchClassParentsNotifications({
          schoolId: scopedSchoolId,
          classIds: [cls.id],
          category: 'timetable',
          entityType: 'timetable',
          entityId: `${cls.id}:v${nextVersion}`,
          dedupeDateIso: nowIso.slice(0, 10),
          title: `Timetable updated — ${cls.displayName}`,
          body: `The official class timetable (v${nextVersion}) for ${cls.displayName} has been published by the school.`,
          destinationRoute: '/parent/timetable',
          relatedClassId: cls.id,
          nowMs,
        })
      : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };

    return { timetable: outcome.value, notifications };
  }

  async listTimetableHistory(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    classId: string,
    limit?: number
  ): Promise<TimetableHistoryEntryDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listTimetableHistory(scopedSchoolId, classId, this.clampPageLimit(limit));
  }

  async listAdminCalendarEvents(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    filters?: {
      academicYearId?: string;
      status?: 'draft' | 'published';
      eventType?: CalendarEventType;
    }
  ): Promise<CalendarEventDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listCalendarEvents({
      schoolId: scopedSchoolId,
      academicYearId: filters?.academicYearId,
      status: filters?.status,
      eventType: filters?.eventType,
    });
  }

  private async resolveTargetClassNames(
    schoolId: string,
    academicYearId: string,
    isAllClasses: boolean,
    targetClassIds: string[]
  ): Promise<{ ids: string[]; names: string[] }> {
    if (isAllClasses) return { ids: [], names: [] };
    const uniqueIds = Array.from(new Set(targetClassIds));
    const names: string[] = [];
    for (const cid of uniqueIds) {
      const cls = await this.repo.getClass(schoolId, cid);
      if (!cls || cls.schoolId !== schoolId) {
        throw new AuthServiceError(
          400,
          'INVALID_CLASS_REFERENCE',
          `Referenced class "${cid}" does not exist in this school.`
        );
      }
      if (cls.academicYearId !== academicYearId) {
        throw new AuthServiceError(
          400,
          'CLASS_ACADEMIC_YEAR_MISMATCH',
          `Class "${cls.displayName}" does not belong to the selected academic year.`
        );
      }
      names.push(cls.displayName);
    }
    return { ids: uniqueIds, names };
  }

  async createCalendarEvent(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<{
    event: CalendarEventDTO;
    notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
  }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = calendarEventCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid calendar event.'
      );
    }
    const year = await this.resolveDefaultAcademicYearId(scopedSchoolId, parsed.data.academicYearId);
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot add calendar events.'
      );
    }
    const target = await this.resolveTargetClassNames(
      scopedSchoolId,
      year.id,
      parsed.data.isAllClasses,
      parsed.data.targetClassIds
    );
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const verifiedByRole: 'school_admin' | 'super_admin' =
      actor.role === 'super_admin' ? 'super_admin' : 'school_admin';
    const isPublished = parsed.data.publishImmediately;

    const event: CalendarEventDTO = {
      id: generateRandomId('cal'),
      schoolId: scopedSchoolId,
      academicYearId: year.id,
      academicYearLabel: year.label,
      title: parsed.data.title,
      description: parsed.data.description,
      eventType: parsed.data.eventType,
      status: isPublished ? 'published' : 'draft',
      startDateIso: parsed.data.startDateIso,
      endDateIso: parsed.data.endDateIso,
      startTime: parsed.data.startTime,
      endTime: parsed.data.endTime,
      location: parsed.data.location,
      isAllClasses: parsed.data.isAllClasses,
      targetClassIds: target.ids,
      targetClassNames: target.names,
      isAdminVerified: parsed.data.isAdminVerified,
      verifiedByRole: parsed.data.isAdminVerified ? verifiedByRole : undefined,
      version: 1,
      publishedAtIso: isPublished ? nowIso : undefined,
      publishedByUid: isPublished ? actor.uid : undefined,
      publishedByName: isPublished ? actor.displayName : undefined,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };

    const outcome = await this.repo.saveCalendarEventAtomic(event, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: isPublished ? `Published calendar ${event.eventType}` : `Created draft calendar ${event.eventType}`,
      entityType: 'calendar_event',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `${event.title} (${event.startDateIso}${event.endDateIso !== event.startDateIso ? ` to ${event.endDateIso}` : ''}).`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateCalendarCache(scopedSchoolId);

    const notifications =
      isPublished && parsed.data.notifyParents
        ? await this.notifyParentsOfCalendarEvent(outcome.value, nowMs)
        : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };

    return { event: outcome.value, notifications };
  }

  private async notifyParentsOfCalendarEvent(
    event: CalendarEventDTO,
    nowMs: number
  ): Promise<{ createdCount: number; skippedDuplicates: number; skippedByPreference: number }> {
    const labelMap: Record<CalendarEventType, string> = {
      holiday: 'Holiday Notice',
      exam: 'Examination Schedule',
      event: 'School Event',
      important_date: 'Important Date',
    };
    return this.dispatchClassParentsNotifications({
      schoolId: event.schoolId,
      classIds: event.isAllClasses ? [] : event.targetClassIds,
      category: event.eventType === 'exam' ? 'exam_countdown' : 'event',
      entityType: 'calendar_event',
      entityId: `${event.id}:v${event.version}`,
      dedupeDateIso: event.startDateIso,
      title: `${labelMap[event.eventType]}: ${event.title}`,
      body: `${event.startDateIso}${event.endDateIso !== event.startDateIso ? ` – ${event.endDateIso}` : ''}${event.location ? ` · ${event.location}` : ''}${event.description ? `. ${event.description}` : ''}`,
      destinationRoute: '/parent/calendar',
      nowMs,
    });
  }

  async updateCalendarEvent(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    eventId: string,
    rawInput: unknown
  ): Promise<CalendarEventDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = calendarEventUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid calendar event update.'
      );
    }
    const existing = await this.repo.getCalendarEvent(scopedSchoolId, eventId);
    if (!existing || existing.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'EVENT_NOT_FOUND', 'Calendar event was not found.');
    }
    const year = await this.resolveDefaultAcademicYearId(scopedSchoolId, existing.academicYearId);
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot modify calendar events.'
      );
    }

    const nextStart = parsed.data.startDateIso ?? existing.startDateIso;
    const nextEnd = parsed.data.endDateIso ?? existing.endDateIso;
    if (nextEnd < nextStart) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'End date cannot be before start date.');
    }
    const nextIsAll = parsed.data.isAllClasses ?? existing.isAllClasses;
    const nextTargetIds = nextIsAll
      ? []
      : parsed.data.targetClassIds ?? existing.targetClassIds;
    if (!nextIsAll && nextTargetIds.length === 0) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        'Select at least one target class or apply to all classes.'
      );
    }
    const target = await this.resolveTargetClassNames(
      scopedSchoolId,
      existing.academicYearId,
      nextIsAll,
      nextTargetIds
    );
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const isAdminVerified = parsed.data.isAdminVerified ?? existing.isAdminVerified;
    const verifiedByRole: 'school_admin' | 'super_admin' | undefined = isAdminVerified
      ? actor.role === 'super_admin'
        ? 'super_admin'
        : 'school_admin'
      : undefined;

    const updated: CalendarEventDTO = {
      ...existing,
      title: parsed.data.title ?? existing.title,
      description: parsed.data.description ?? existing.description,
      eventType: parsed.data.eventType ?? existing.eventType,
      startDateIso: nextStart,
      endDateIso: nextEnd,
      startTime: parsed.data.startTime === null ? undefined : parsed.data.startTime ?? existing.startTime,
      endTime: parsed.data.endTime === null ? undefined : parsed.data.endTime ?? existing.endTime,
      location: parsed.data.location === null ? undefined : parsed.data.location ?? existing.location,
      isAllClasses: nextIsAll,
      targetClassIds: target.ids,
      targetClassNames: target.names,
      isAdminVerified,
      verifiedByRole,
      version: existing.version + 1,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const outcome = await this.repo.saveCalendarEventAtomic(updated, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Updated calendar ${updated.eventType}`,
      entityType: 'calendar_event',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Updated "${updated.title}" (v${updated.version}).`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateCalendarCache(scopedSchoolId);
    return outcome.value;
  }

  async publishCalendarEvent(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    eventId: string,
    rawInput: unknown
  ): Promise<{
    event: CalendarEventDTO;
    notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
  }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = calendarEventPublishSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'Invalid publish options.');
    }
    const existing = await this.repo.getCalendarEvent(scopedSchoolId, eventId);
    if (!existing || existing.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'EVENT_NOT_FOUND', 'Calendar event was not found.');
    }
    const year = await this.resolveDefaultAcademicYearId(scopedSchoolId, existing.academicYearId);
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot publish calendar events.'
      );
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const published: CalendarEventDTO = {
      ...existing,
      status: 'published',
      publishedAtIso: nowIso,
      publishedByUid: actor.uid,
      publishedByName: actor.displayName,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const outcome = await this.repo.saveCalendarEventAtomic(published, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Published calendar ${published.eventType}`,
      entityType: 'calendar_event',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Published "${published.title}" (${published.startDateIso}).`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateCalendarCache(scopedSchoolId);

    const notifications = parsed.data.notifyParents
      ? await this.notifyParentsOfCalendarEvent(outcome.value, nowMs)
      : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };

    return { event: outcome.value, notifications };
  }

  async deleteCalendarEvent(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    eventId: string
  ): Promise<{ deleted: true }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const existing = await this.repo.getCalendarEvent(scopedSchoolId, eventId);
    if (!existing || existing.schoolId !== scopedSchoolId) {
      throw new AuthServiceError(404, 'EVENT_NOT_FOUND', 'Calendar event was not found.');
    }
    const nowMs = this.now();
    const outcome = await this.repo.deleteCalendarEventAtomic(scopedSchoolId, eventId, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Deleted calendar ${existing.eventType}`,
      entityType: 'calendar_event',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Deleted "${existing.title}" (${existing.startDateIso}).`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateCalendarCache(scopedSchoolId);
    return outcome.value;
  }

  // --- Parent Read-Only Timetable & Calendar ---

  async getParentChildTimetable(
    actor: AuthSessionUser,
    studentId: string,
    day?: DayOfWeek
  ): Promise<ParentChildTimetableResponse> {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only parents can access linked child timetables.');
    }
    const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
    const approvedLink = links.find(
      (l) => l.studentId === studentId && l.verificationStatus === 'school_approved'
    );
    if (!approvedLink) {
      throw new AuthServiceError(
        403,
        'FORBIDDEN',
        'You do not have an approved school link for this student.'
      );
    }
    const student = await this.repo.getStudent(studentId, actor.schoolId);
    if (!student || !isSameSchoolScope(actor.schoolId, student.schoolId)) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Linked student record was not found.');
    }
    const cls = await this.repo.getClass(actor.schoolId, student.classId);
    const academicYearId = cls?.academicYearId ?? (await this.resolveDefaultAcademicYearId(actor.schoolId)).id;
    const [scheduleConfig, timetable] = await Promise.all([
      this.getCachedScheduleConfig(actor.schoolId, academicYearId),
      this.getCachedPublishedTimetable(actor.schoolId, student.classId),
    ]);

    return {
      student: {
        studentId: student.studentId,
        displayName: student.displayName,
        admissionCode: student.admissionCode,
        classId: student.classId,
        className: student.className,
        sectionName: student.sectionName,
        rollNumber: student.rollNumber,
        academicYear: student.academicYear,
        enrollmentStatus: student.enrollmentStatus ?? 'active',
      },
      scheduleConfig,
      timetable: timetable
        ? {
            ...timetable,
            entries: day
              ? timetable.entries.filter((e) => e.dayOfWeek === day)
              : timetable.entries,
          }
        : null,
      selectedDay: day,
    };
  }

  async listParentCalendarEvents(
    actor: AuthSessionUser,
    filters?: { studentId?: string; eventType?: CalendarEventType }
  ): Promise<CalendarEventDTO[]> {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only parents can access this calendar feed.');
    }
    const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
    let targetLinks = links.filter((l) => l.verificationStatus === 'school_approved');
    if (filters?.studentId) {
      targetLinks = targetLinks.filter((l) => l.studentId === filters.studentId);
      if (targetLinks.length === 0) {
        throw new AuthServiceError(
          403,
          'FORBIDDEN',
          'You do not have an approved school link for this student.'
        );
      }
    }
    const allowedClassIds = new Set<string>();
    for (const link of targetLinks) {
      const student = await this.repo.getStudent(link.studentId, actor.schoolId);
      if (student && isSameSchoolScope(actor.schoolId, student.schoolId)) {
        allowedClassIds.add(student.classId);
      }
    }

    const events = await this.getCachedPublishedCalendarEvents(actor.schoolId);
    return events.filter((ev) => {
      if (filters?.eventType && ev.eventType !== filters.eventType) return false;
      if (ev.isAllClasses) return true;
      return ev.targetClassIds.some((cid) => allowedClassIds.has(cid));
    });
  }

  // --- Teacher Read-Only Timetable & Calendar ---

  async getTeacherClassTimetable(
    actor: AuthSessionUser,
    classId: string
  ): Promise<{ scheduleConfig: ScheduleConfigDTO | null; timetable: TimetableDTO | null }> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const assignments = await this.repo.listTeacherAssignments(actor.schoolId, actor.uid);
    assertTeacherAssignedToClass(actor, classId, assignments, this.authzErrorFactory);
    const cls = await this.repo.getClass(actor.schoolId, classId);
    if (!cls || !isSameSchoolScope(actor.schoolId, cls.schoolId)) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class was not found in this school.');
    }
    const [scheduleConfig, timetable] = await Promise.all([
      this.getCachedScheduleConfig(actor.schoolId, cls.academicYearId),
      this.getCachedPublishedTimetable(actor.schoolId, cls.id),
    ]);
    return { scheduleConfig, timetable };
  }

  async listTeacherCalendarEvents(
    actor: AuthSessionUser,
    eventType?: CalendarEventType
  ): Promise<CalendarEventDTO[]> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const assignments = await this.repo.listTeacherAssignments(actor.schoolId, actor.uid);
    const assignedClassIds = new Set(assignments.filter((a) => a.isActive).map((a) => a.classId));
    const events = await this.getCachedPublishedCalendarEvents(actor.schoolId);
    return events.filter((ev) => {
      if (eventType && ev.eventType !== eventType) return false;
      if (ev.isAllClasses) return true;
      return ev.targetClassIds.some((cid) => assignedClassIds.has(cid));
    });
  }

  // --- User Notifications & Preferences ---

  async listMyNotifications(
    actor: AuthSessionUser,
    limit?: number
  ): Promise<PersistedNotificationDTO[]> {
    return this.repo.listNotificationsForUser(
      actor.schoolId,
      actor.uid,
      this.clampPageLimit(limit)
    );
  }

  async markMyNotificationRead(
    actor: AuthSessionUser,
    notificationId: string
  ): Promise<PersistedNotificationDTO> {
    const updated = await this.repo.markNotificationRead(
      actor.schoolId,
      actor.uid,
      notificationId,
      new Date(this.now()).toISOString()
    );
    if (!updated) {
      throw new AuthServiceError(404, 'NOTIFICATION_NOT_FOUND', 'Notification was not found.');
    }
    return updated;
  }

  async getMyNotificationPreferences(actor: AuthSessionUser): Promise<NotificationPreferences> {
    const stored = await this.repo.getNotificationPreferences(actor.schoolId, actor.uid);
    return {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      ...(stored ?? {}),
    };
  }

  async updateMyNotificationPreferences(
    actor: AuthSessionUser,
    rawInput: unknown
  ): Promise<NotificationPreferences> {
    const parsed = notificationPreferencesUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid notification preferences.'
      );
    }
    const current = await this.getMyNotificationPreferences(actor);
    const next: NotificationPreferences = {
      ...current,
      ...parsed.data,
    };
    return this.repo.saveNotificationPreferences(actor.schoolId, actor.uid, next);
  }

  // --- Phase 3B: Homework & Assignments ---

  private invalidateHomeworkCache(schoolId: string, classId?: string): void {
    if (classId) {
      this.publishedHomeworkByClassCache.delete(`${schoolId}:${classId}`);
      return;
    }
    const prefix = `${schoolId}:`;
    for (const key of this.publishedHomeworkByClassCache.keys()) {
      if (key.startsWith(prefix)) {
        this.publishedHomeworkByClassCache.delete(key);
      }
    }
  }

  private todayIsoInSchoolTimezone(nowMs: number, timeZone?: string): string {
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: timeZone || 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      return fmt.format(new Date(nowMs));
    } catch {
      return new Date(nowMs).toISOString().slice(0, 10);
    }
  }

  private async getCachedPublishedHomeworkForClass(
    schoolId: string,
    classId: string
  ): Promise<HomeworkDTO[]> {
    const cacheKey = `${schoolId}:${classId}`;
    const nowMs = this.now();
    const cached = this.publishedHomeworkByClassCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached.value;
    }
    const rows = await this.repo.listHomework({
      schoolId,
      classId,
      statuses: ['published', 'closed'],
      limit: 100,
    });
    this.publishedHomeworkByClassCache.set(cacheKey, {
      value: rows,
      expiresAtMs: nowMs + PHASE3A_CACHE_TTL_MS,
    });
    return rows;
  }

  private async assertTeacherAuthorizedForHomeworkSubject(
    actor: AuthSessionUser,
    classId: string,
    subjectId: string
  ) {
    assertTeacherRole(actor, this.authzErrorFactory);
    const [assignments, cls, subject] = await Promise.all([
      this.repo.listTeacherAssignments(actor.schoolId, actor.uid),
      this.repo.getClass(actor.schoolId, classId),
      this.repo.getSubject(actor.schoolId, subjectId),
    ]);
    const assignment = assertTeacherAssignedToClass(
      actor,
      classId,
      assignments,
      this.authzErrorFactory
    );
    if (!cls || !isSameSchoolScope(actor.schoolId, cls.schoolId) || !cls.isActive) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class was not found or is inactive.');
    }
    const year = await this.repo.getAcademicYear(actor.schoolId, cls.academicYearId);
    if (year?.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot modify homework.'
      );
    }
    if (!subject || !isSameSchoolScope(actor.schoolId, subject.schoolId) || !subject.isActive) {
      throw new AuthServiceError(404, 'SUBJECT_NOT_FOUND', 'Subject was not found or is inactive.');
    }
    if (subject.classIds && subject.classIds.length > 0 && !subject.classIds.includes(cls.id)) {
      throw new AuthServiceError(
        400,
        'SUBJECT_CLASS_MISMATCH',
        `Subject "${subject.name}" is not mapped to ${cls.displayName}.`
      );
    }
    if (!assignment.isClassTeacher && !assignment.subjectIds.includes(subject.id)) {
      throw new AuthServiceError(
        403,
        'SUBJECT_ACCESS_DENIED',
        `You are not assigned to teach ${subject.name} in ${cls.displayName}.`
      );
    }
    return { cls, subject, year };
  }

  private async buildHomeworkHistoryEntry(params: {
    hw: HomeworkDTO;
    action: HomeworkHistoryAction;
    summary: string;
    actor: AuthSessionUser;
    nowIso: string;
  }): Promise<HomeworkHistoryEntryDTO> {
    return {
      id: generateRandomId('hwh'),
      schoolId: params.hw.schoolId,
      homeworkId: params.hw.id,
      classId: params.hw.classId,
      version: params.hw.version,
      action: params.action,
      summary: params.summary,
      snapshotTitle: params.hw.title,
      snapshotDueDateIso: params.hw.dueDateIso,
      snapshotStatus: params.hw.status,
      actorUid: params.actor.uid,
      actorName: params.actor.displayName,
      actorRole: params.actor.role,
      createdAtIso: params.nowIso,
    };
  }

  private async notifyParentsOfHomeworkPublished(
    hw: HomeworkDTO,
    nowMs: number
  ): Promise<{ createdCount: number; skippedDuplicates: number; skippedByPreference: number }> {
    const school = await this.repo.getSchool(hw.schoolId);
    const currentTimeHHMM = this.currentHHMMInSchoolTime(nowMs, school?.timezone);
    const parents = await this.repo.listApprovedParentsForClasses(hw.schoolId, [hw.classId]);
    if (parents.length === 0) {
      return { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };
    }
    const nowIso = new Date(nowMs).toISOString();
    const publishDateIso = (hw.publishedAtIso ?? nowIso).slice(0, 10);
    const toCreate: PersistedNotificationDTO[] = [];
    let skippedByPreference = 0;

    for (const parent of parents) {
      const prefs = await this.repo.getNotificationPreferences(hw.schoolId, parent.parentUid);
      const decision = evaluateNotificationDispatch({
        category: 'homework',
        preferences: prefs,
        currentTimeHHMM,
      });
      if (!decision.shouldCreate) {
        skippedByPreference += 1;
        continue;
      }
      const dedupeKey = createNotificationDedupeKey({
        schoolId: hw.schoolId,
        recipientUserId: parent.parentUid,
        category: 'homework',
        entityId: `${hw.id}:v${hw.version}`,
        dateIso: publishDateIso,
      });
      toCreate.push({
        id: this.deterministicNotificationId(dedupeKey),
        schoolId: hw.schoolId,
        recipientUid: parent.parentUid,
        recipientRole: 'parent',
        category: 'homework',
        title: `New ${hw.subjectName} homework`,
        body: `"${hw.title}" for ${hw.classDisplayName} is due on ${hw.dueDateIso}${hw.dueTime ? ` at ${hw.dueTime}` : ''}.`,
        entityType: 'homework',
        entityId: hw.id,
        dedupeKey,
        relatedStudentId: parent.studentIds[0],
        relatedClassId: hw.classId,
        destinationRoute: '/auth?view=homework',
        suppressedByQuietHours: decision.suppressedByQuietHours,
        isRead: false,
        createdAtIso: nowIso,
        isSyntheticDemo: Boolean(school?.isDemoInstance),
      });
    }

    if (toCreate.length === 0) {
      return { createdCount: 0, skippedDuplicates: 0, skippedByPreference };
    }
    const result = await this.repo.createNotificationsDeduplicated(toCreate);
    return { ...result, skippedByPreference };
  }

  async listTeacherHomework(
    actor: AuthSessionUser,
    filters?: { classId?: string; status?: HomeworkStatus; limit?: number }
  ): Promise<HomeworkDTO[]> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const assignments = await this.repo.listTeacherAssignments(actor.schoolId, actor.uid);
    const activeAssignments = assignments.filter(
      (a) => a.isActive && a.teacherUid === actor.uid && isSameSchoolScope(actor.schoolId, a.schoolId)
    );
    const allowedClassIds = activeAssignments.map((a) => a.classId);
    if (allowedClassIds.length === 0) return [];
    if (filters?.classId) {
      assertTeacherAssignedToClass(actor, filters.classId, assignments, this.authzErrorFactory);
    }
    const targetClasses = filters?.classId ? [filters.classId] : allowedClassIds;
    const rows = await this.repo.listHomework({
      schoolId: actor.schoolId,
      classIds: targetClasses,
      status: filters?.status,
      limit: this.clampPageLimit(filters?.limit ?? 50),
    });
    // Subject-level filter: class teachers see all homework in their class; subject teachers see their assigned subjects
    const assignmentByClass = new Map(activeAssignments.map((a) => [a.classId, a]));
    return rows.filter((hw) => {
      const a = assignmentByClass.get(hw.classId);
      if (!a) return false;
      return a.isClassTeacher || a.subjectIds.includes(hw.subjectId) || hw.teacherUid === actor.uid;
    });
  }

  async listAdminHomework(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    filters?: {
      classId?: string;
      subjectId?: string;
      teacherUid?: string;
      status?: HomeworkStatus;
      limit?: number;
    }
  ): Promise<HomeworkDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listHomework({
      schoolId: scopedSchoolId,
      classId: filters?.classId,
      subjectId: filters?.subjectId,
      teacherUid: filters?.teacherUid,
      status: filters?.status,
      limit: this.clampPageLimit(filters?.limit ?? 100),
    });
  }

  async createHomework(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<{
    homework: HomeworkDTO;
    notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
  }> {
    const isAdminActor = actor.role === 'school_admin' || actor.role === 'super_admin';
    const isTeacherActor = actor.role === 'teacher';
    if (!isAdminActor && !isTeacherActor) {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only teachers or administrators can create homework.');
    }

    const parsed = homeworkCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid homework details.'
      );
    }

    let scopedSchoolId = actor.schoolId;
    let cls;
    let subject;
    let year;

    if (isAdminActor) {
      scopedSchoolId = this.assertAdmin(actor, schoolId);
      [cls, subject] = await Promise.all([
        this.repo.getClass(scopedSchoolId, parsed.data.classId),
        this.repo.getSubject(scopedSchoolId, parsed.data.subjectId),
      ]);
      if (!cls || !isSameSchoolScope(scopedSchoolId, cls.schoolId) || !cls.isActive) {
        throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class was not found or is inactive.');
      }
      year = await this.repo.getAcademicYear(scopedSchoolId, cls.academicYearId);
      if (year?.status === 'archived') {
        throw new AuthServiceError(409, 'ACADEMIC_YEAR_ARCHIVED', 'Archived academic years are read-only.');
      }
      if (!subject || !isSameSchoolScope(scopedSchoolId, subject.schoolId) || !subject.isActive) {
        throw new AuthServiceError(404, 'SUBJECT_NOT_FOUND', 'Subject was not found or is inactive.');
      }
    } else {
      const checked = await this.assertTeacherAuthorizedForHomeworkSubject(
        actor,
        parsed.data.classId,
        parsed.data.subjectId
      );
      cls = checked.cls;
      subject = checked.subject;
      year = checked.year;
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const status: HomeworkStatus = parsed.data.publishImmediately ? 'published' : 'draft';
    const homework: HomeworkDTO = {
      id: generateRandomId('hw'),
      schoolId: scopedSchoolId,
      academicYearId: cls.academicYearId,
      academicYearLabel: year?.label ?? cls.academicYearLabel,
      classId: cls.id,
      classDisplayName: cls.displayName,
      gradeName: cls.gradeName,
      sectionName: cls.sectionName,
      subjectId: subject.id,
      subjectName: subject.name,
      teacherUid: actor.uid,
      teacherName: actor.displayName,
      title: parsed.data.title,
      instructions: parsed.data.instructions,
      dueDateIso: parsed.data.dueDateIso,
      dueTime: parsed.data.dueTime,
      status,
      version: 1,
      attachments: [],
      publishedAtIso: status === 'published' ? nowIso : undefined,
      publishedByUid: status === 'published' ? actor.uid : undefined,
      publishedByName: status === 'published' ? actor.displayName : undefined,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const historyEntry = await this.buildHomeworkHistoryEntry({
      hw: homework,
      action: status === 'published' ? 'published' : 'created_draft',
      summary:
        status === 'published'
          ? `Created and published "${homework.title}" for ${homework.classDisplayName} (${homework.subjectName}).`
          : `Created draft "${homework.title}" for ${homework.classDisplayName} (${homework.subjectName}).`,
      actor,
      nowIso,
    });
    const outcome = await this.repo.saveHomeworkAtomic({
      homework,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: status === 'published' ? 'Published homework assignment' : 'Created draft homework',
        entityType: 'homework',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: historyEntry.summary,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateHomeworkCache(scopedSchoolId, cls.id);
    const notifications =
      status === 'published' && parsed.data.notifyParents
        ? await this.notifyParentsOfHomeworkPublished(outcome.value, nowMs)
        : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };
    return { homework: outcome.value, notifications };
  }

  private async assertCanManageExistingHomework(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string,
    targetSubjectId?: string
  ): Promise<HomeworkDTO> {
    const isAdminActor = actor.role === 'school_admin' || actor.role === 'super_admin';
    const isTeacherActor = actor.role === 'teacher';
    if (!isAdminActor && !isTeacherActor) {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only teachers or administrators can manage homework.');
    }
    const scopedSchoolId = isAdminActor ? this.assertAdmin(actor, schoolId) : actor.schoolId;
    const hw = await this.repo.getHomework(scopedSchoolId, homeworkId);
    if (!hw || !isSameSchoolScope(scopedSchoolId, hw.schoolId)) {
      throw new AuthServiceError(404, 'HOMEWORK_NOT_FOUND', 'Homework assignment was not found.');
    }
    if (isTeacherActor) {
      await this.assertTeacherAuthorizedForHomeworkSubject(
        actor,
        hw.classId,
        targetSubjectId ?? hw.subjectId
      );
      if (hw.teacherUid !== actor.uid) {
        const assignments = await this.repo.listTeacherAssignments(actor.schoolId, actor.uid);
        const assignment = assignments.find((a) => a.isActive && a.classId === hw.classId);
        if (!assignment?.isClassTeacher) {
          throw new AuthServiceError(
            403,
            'HOMEWORK_OWNER_ONLY',
            'Only the creating teacher, the class teacher, or a school administrator can modify this assignment.'
          );
        }
      }
    }
    return hw;
  }

  async getHomeworkDetailForStaff(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string
  ): Promise<HomeworkDTO> {
    return this.assertCanManageExistingHomework(actor, schoolId, homeworkId);
  }

  async updateHomework(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string,
    rawInput: unknown
  ): Promise<HomeworkDTO> {
    const parsed = homeworkUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid homework update.'
      );
    }
    const existing = await this.assertCanManageExistingHomework(
      actor,
      schoolId,
      homeworkId,
      parsed.data.subjectId
    );
    if (existing.status === 'archived') {
      throw new AuthServiceError(409, 'HOMEWORK_ARCHIVED', 'Archived assignments are read-only.');
    }
    let subjectId = existing.subjectId;
    let subjectName = existing.subjectName;
    if (parsed.data.subjectId && parsed.data.subjectId !== existing.subjectId) {
      const sub = await this.repo.getSubject(existing.schoolId, parsed.data.subjectId);
      if (!sub || !isSameSchoolScope(existing.schoolId, sub.schoolId) || !sub.isActive) {
        throw new AuthServiceError(404, 'SUBJECT_NOT_FOUND', 'Subject was not found or is inactive.');
      }
      subjectId = sub.id;
      subjectName = sub.name;
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const updated: HomeworkDTO = {
      ...existing,
      subjectId,
      subjectName,
      title: parsed.data.title ?? existing.title,
      instructions: parsed.data.instructions ?? existing.instructions,
      dueDateIso: parsed.data.dueDateIso ?? existing.dueDateIso,
      dueTime: parsed.data.dueTime === null ? undefined : parsed.data.dueTime ?? existing.dueTime,
      version: existing.version + 1,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const historyEntry = await this.buildHomeworkHistoryEntry({
      hw: updated,
      action: 'updated',
      summary: `Updated "${updated.title}" (v${updated.version}, due ${updated.dueDateIso}).`,
      actor,
      nowIso,
    });
    const outcome = await this.repo.saveHomeworkAtomic({
      homework: updated,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: existing.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: 'Updated homework assignment',
        entityType: 'homework',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: historyEntry.summary,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateHomeworkCache(existing.schoolId, existing.classId);
    return outcome.value;
  }

  async publishHomework(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string,
    rawInput: unknown
  ): Promise<{
    homework: HomeworkDTO;
    notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
  }> {
    const parsed = homeworkPublishSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'Invalid publish options.');
    }
    const existing = await this.assertCanManageExistingHomework(actor, schoolId, homeworkId);
    if (existing.status === 'archived') {
      throw new AuthServiceError(409, 'HOMEWORK_ARCHIVED', 'Archived assignments cannot be published.');
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const alreadySamePublished = existing.status === 'published' && Boolean(existing.publishedAtIso);
    const published: HomeworkDTO = alreadySamePublished
      ? existing
      : {
          ...existing,
          status: 'published',
          publishedAtIso: nowIso,
          publishedByUid: actor.uid,
          publishedByName: actor.displayName,
          updatedAtIso: nowIso,
          updatedByUid: actor.uid,
          updatedByName: actor.displayName,
        };
    if (!alreadySamePublished) {
      const historyEntry = await this.buildHomeworkHistoryEntry({
        hw: published,
        action: 'published',
        summary:
          parsed.data.summary ||
          `Published "${published.title}" (v${published.version}) to ${published.classDisplayName}.`,
        actor,
        nowIso,
      });
      const outcome = await this.repo.saveHomeworkAtomic({
        homework: published,
        historyEntry,
        audit: {
          id: generateRandomId('aud'),
          schoolId: existing.schoolId,
          actorRole: actor.role,
          actorName: actor.displayName,
          action: 'Published homework assignment',
          entityType: 'homework',
          timestampLabel: formatShortTimestamp(nowMs),
          summary: historyEntry.summary,
          createdAtMs: nowMs,
        },
      });
      if (!outcome.ok) {
        throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
      }
      this.invalidateHomeworkCache(existing.schoolId, existing.classId);
    }

    const notifications = parsed.data.notifyParents
      ? await this.notifyParentsOfHomeworkPublished(published, nowMs)
      : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };

    return { homework: published, notifications };
  }

  async transitionHomeworkStatus(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string,
    nextStatus: 'closed' | 'archived'
  ): Promise<HomeworkDTO> {
    if (nextStatus === 'archived' && actor.role !== 'school_admin' && actor.role !== 'super_admin') {
      throw new AuthServiceError(403, 'ADMIN_ONLY', 'Only school administrators can archive homework.');
    }
    const existing = await this.assertCanManageExistingHomework(actor, schoolId, homeworkId);
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const updated: HomeworkDTO = {
      ...existing,
      status: nextStatus,
      version: existing.version + 1,
      closedAtIso: nextStatus === 'closed' ? nowIso : existing.closedAtIso,
      archivedAtIso: nextStatus === 'archived' ? nowIso : existing.archivedAtIso,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const historyEntry = await this.buildHomeworkHistoryEntry({
      hw: updated,
      action: nextStatus,
      summary: `${nextStatus === 'closed' ? 'Closed' : 'Archived'} "${updated.title}" (v${updated.version}).`,
      actor,
      nowIso,
    });
    const outcome = await this.repo.saveHomeworkAtomic({
      homework: updated,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: existing.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: nextStatus === 'closed' ? 'Closed homework assignment' : 'Archived homework assignment',
        entityType: 'homework',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: historyEntry.summary,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateHomeworkCache(existing.schoolId, existing.classId);
    return outcome.value;
  }

  async listHomeworkHistoryForStaff(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string,
    limit?: number
  ): Promise<HomeworkHistoryEntryDTO[]> {
    const hw = await this.assertCanManageExistingHomework(actor, schoolId, homeworkId);
    return this.repo.listHomeworkHistory(hw.schoolId, hw.id, this.clampPageLimit(limit ?? 50));
  }

  async uploadHomeworkAttachment(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string,
    rawInput: unknown
  ): Promise<{ homework: HomeworkDTO; attachment: HomeworkAttachmentDTO }> {
    const existing = await this.assertCanManageExistingHomework(actor, schoolId, homeworkId);
    if (existing.status === 'archived') {
      throw new AuthServiceError(409, 'HOMEWORK_ARCHIVED', 'Cannot attach files to archived homework.');
    }
    if (existing.attachments.length >= 5) {
      throw new AuthServiceError(400, 'ATTACHMENT_LIMIT', 'Maximum 5 attachments allowed per assignment.');
    }
    const parsed = homeworkAttachmentUploadSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid attachment payload.'
      );
    }
    const cleanBase64 = parsed.data.contentBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const bytes = Buffer.from(cleanBase64, 'base64');
    const check = validateHomeworkAttachment({
      fileName: parsed.data.fileName,
      mimeType: parsed.data.mimeType,
      bytes,
    });
    if (!check.valid) {
      throw new AuthServiceError(400, 'INVALID_ATTACHMENT', check.reason || 'Attachment rejected.');
    }

    const attachmentId = generateRandomId('hwa');
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const mimeType = parsed.data.mimeType.trim().toLowerCase();

    await this.repo.saveHomeworkAttachmentBlob({
      schoolId: existing.schoolId,
      attachmentId,
      homeworkId: existing.id,
      mimeType,
      bytes,
    });

    const attachment: HomeworkAttachmentDTO = {
      id: attachmentId,
      homeworkId: existing.id,
      fileName: check.sanitizedFileName,
      mimeType,
      sizeBytes: bytes.byteLength,
      sha256,
      uploadedByUid: actor.uid,
      uploadedByName: actor.displayName,
      uploadedAtIso: nowIso,
      downloadPath: `/api/homework/${existing.id}/attachments/${attachmentId}/download`,
    };
    const updated: HomeworkDTO = {
      ...existing,
      attachments: [...existing.attachments, attachment],
      version: existing.version + 1,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const historyEntry = await this.buildHomeworkHistoryEntry({
      hw: updated,
      action: 'attachment_added',
      summary: `Attached "${attachment.fileName}" (${attachment.sizeBytes} bytes) to "${updated.title}".`,
      actor,
      nowIso,
    });
    const outcome = await this.repo.saveHomeworkAtomic({
      homework: updated,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: existing.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: 'Uploaded homework attachment',
        entityType: 'homework',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: historyEntry.summary,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      await this.repo.deleteHomeworkAttachmentBlob(existing.schoolId, attachmentId);
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateHomeworkCache(existing.schoolId, existing.classId);
    return { homework: outcome.value, attachment };
  }

  async deleteHomeworkAttachment(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    homeworkId: string,
    attachmentId: string
  ): Promise<HomeworkDTO> {
    const existing = await this.assertCanManageExistingHomework(actor, schoolId, homeworkId);
    if (existing.status === 'archived') {
      throw new AuthServiceError(409, 'HOMEWORK_ARCHIVED', 'Cannot modify attachments on archived homework.');
    }
    const target = existing.attachments.find((a) => a.id === attachmentId);
    if (!target) {
      throw new AuthServiceError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment was not found.');
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const updated: HomeworkDTO = {
      ...existing,
      attachments: existing.attachments.filter((a) => a.id !== attachmentId),
      version: existing.version + 1,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const historyEntry = await this.buildHomeworkHistoryEntry({
      hw: updated,
      action: 'attachment_removed',
      summary: `Removed attachment "${target.fileName}" from "${updated.title}".`,
      actor,
      nowIso,
    });
    const outcome = await this.repo.saveHomeworkAtomic({
      homework: updated,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: existing.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: 'Removed homework attachment',
        entityType: 'homework',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: historyEntry.summary,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    await this.repo.deleteHomeworkAttachmentBlob(existing.schoolId, attachmentId);
    this.invalidateHomeworkCache(existing.schoolId, existing.classId);
    return outcome.value;
  }

  async downloadHomeworkAttachment(
    actor: AuthSessionUser,
    homeworkId: string,
    attachmentId: string
  ): Promise<{ fileName: string; mimeType: string; bytes: Buffer }> {
    const hw = await this.repo.getHomework(actor.schoolId, homeworkId);
    if (!hw || !isSameSchoolScope(actor.schoolId, hw.schoolId)) {
      throw new AuthServiceError(404, 'HOMEWORK_NOT_FOUND', 'Homework assignment was not found.');
    }

    if (actor.role === 'school_admin' || actor.role === 'super_admin') {
      // Authorized inside same school
    } else if (actor.role === 'teacher') {
      const assignments = await this.repo.listTeacherAssignments(actor.schoolId, actor.uid);
      assertTeacherAssignedToClass(actor, hw.classId, assignments, this.authzErrorFactory);
    } else if (actor.role === 'parent') {
      if (hw.status !== 'published' && hw.status !== 'closed') {
        throw new AuthServiceError(403, 'FORBIDDEN', 'This assignment is not published.');
      }
      const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
      let hasChildInClass = false;
      for (const link of links) {
        if (link.verificationStatus !== 'school_approved') continue;
        const stu = await this.repo.getStudent(link.studentId, actor.schoolId);
        if (stu && isSameSchoolScope(actor.schoolId, stu.schoolId) && stu.classId === hw.classId) {
          hasChildInClass = true;
          break;
        }
      }
      if (!hasChildInClass) {
        throw new AuthServiceError(403, 'FORBIDDEN', 'You are not authorized to access this attachment.');
      }
    } else {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Access denied.');
    }

    const meta = hw.attachments.find((a) => a.id === attachmentId);
    if (!meta) {
      throw new AuthServiceError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment was not found.');
    }
    const bytes = await this.repo.getHomeworkAttachmentBlob(hw.schoolId, attachmentId);
    if (!bytes) {
      throw new AuthServiceError(404, 'ATTACHMENT_MISSING', 'Attachment content could not be retrieved.');
    }
    return {
      fileName: meta.fileName,
      mimeType: meta.mimeType,
      bytes,
    };
  }

  async listParentHomeworkFeed(
    actor: AuthSessionUser,
    filters?: { studentId?: string; status?: 'pending' | 'in_progress' | 'completed'; limit?: number }
  ): Promise<HomeworkFeedItemDTO[]> {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only parents can access the child homework feed.');
    }
    const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
    let approved = links.filter((l) => l.verificationStatus === 'school_approved');
    if (filters?.studentId) {
      approved = approved.filter((l) => l.studentId === filters.studentId);
      if (approved.length === 0) {
        throw new AuthServiceError(
          403,
          'FORBIDDEN',
          'You do not have an approved school link for this student.'
        );
      }
    }
    const school = await this.repo.getSchool(actor.schoolId);
    const todayIso = this.todayIsoInSchoolTimezone(this.now(), school?.timezone);
    const feed: HomeworkFeedItemDTO[] = [];

    for (const link of approved) {
      const stu = await this.repo.getStudent(link.studentId, actor.schoolId);
      if (!stu || !isSameSchoolScope(actor.schoolId, stu.schoolId)) continue;
      const [hwList, trackingList] = await Promise.all([
        this.getCachedPublishedHomeworkForClass(actor.schoolId, stu.classId),
        this.repo.listHomeworkTrackingForStudent(actor.schoolId, stu.studentId),
      ]);
      const trackingMap = new Map(trackingList.map((t) => [t.homeworkId, t]));
      for (const hw of hwList) {
        const tracking = trackingMap.get(hw.id) ?? null;
        const effectiveStatus = tracking?.status ?? 'pending';
        if (filters?.status && effectiveStatus !== filters.status) continue;
        feed.push({
          homework: hw,
          studentId: stu.studentId,
          studentName: stu.displayName,
          classDisplayName: `${stu.className} - ${stu.sectionName}`,
          tracking,
          dueState: evaluateHomeworkDueState(hw.dueDateIso, todayIso, hw.status),
        });
      }
    }

    feed.sort((a, b) => a.homework.dueDateIso.localeCompare(b.homework.dueDateIso));
    return feed.slice(0, this.clampPageLimit(filters?.limit ?? 100));
  }

  async updateParentHomeworkTracking(
    actor: AuthSessionUser,
    homeworkId: string,
    rawInput: unknown
  ): Promise<ParentHomeworkTrackingDTO> {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only parents can update child homework tracking.');
    }
    const parsed = homeworkTrackingUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid tracking update.'
      );
    }
    const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
    const hasLink = links.some(
      (l) => l.studentId === parsed.data.studentId && l.verificationStatus === 'school_approved'
    );
    if (!hasLink) {
      throw new AuthServiceError(
        403,
        'FORBIDDEN',
        'You do not have an approved school link for this student.'
      );
    }
    const [student, hw] = await Promise.all([
      this.repo.getStudent(parsed.data.studentId, actor.schoolId),
      this.repo.getHomework(actor.schoolId, homeworkId),
    ]);
    if (!student || !isSameSchoolScope(actor.schoolId, student.schoolId)) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Linked student was not found.');
    }
    if (!hw || !isSameSchoolScope(actor.schoolId, hw.schoolId)) {
      throw new AuthServiceError(404, 'HOMEWORK_NOT_FOUND', 'Homework assignment was not found.');
    }
    if (hw.status !== 'published' && hw.status !== 'closed') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'This homework assignment is not published.');
    }
    if (hw.classId !== student.classId) {
      throw new AuthServiceError(
        403,
        'FORBIDDEN',
        'This homework assignment is not assigned to the selected child class.'
      );
    }

    const tracking: ParentHomeworkTrackingDTO = {
      homeworkId: hw.id,
      studentId: student.studentId,
      status: parsed.data.status,
      parentNote: parsed.data.parentNote,
      updatedAtIso: new Date(this.now()).toISOString(),
      updatedByUid: actor.uid,
    };
    return this.repo.upsertHomeworkTracking(actor.schoolId, tracking);
  }

  async sendHomeworkDeadlineReminders(
    actor: AuthSessionUser,
    schoolId: string | undefined,
    rawInput: unknown
  ): Promise<HomeworkReminderRunResult> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = homeworkReminderRunSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'Invalid reminder options.');
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const school = await this.repo.getSchool(scopedSchoolId);
    const todayIso = this.todayIsoInSchoolTimezone(nowMs, school?.timezone);
    const currentTimeHHMM = this.currentHHMMInSchoolTime(nowMs, school?.timezone);
    const maxDueMs = Date.parse(`${todayIso}T00:00:00Z`) + parsed.data.daysAhead * 86_400_000;
    const maxDueIso = new Date(maxDueMs).toISOString().slice(0, 10);

    const published = await this.repo.listHomework({
      schoolId: scopedSchoolId,
      status: 'published',
      limit: 100,
    });
    const dueSoon = published.filter(
      (hw) => hw.dueDateIso >= todayIso && hw.dueDateIso <= maxDueIso
    );

    const toCreate: PersistedNotificationDTO[] = [];
    let skippedByPreference = 0;
    let skippedCompleted = 0;

    for (const hw of dueSoon) {
      const parents = await this.repo.listApprovedParentsForClasses(scopedSchoolId, [hw.classId]);
      for (const parent of parents) {
        // Check whether all of this parent's children in this class already completed the assignment
        let anyIncomplete = false;
        let firstIncompleteStudentId = parent.studentIds[0];
        for (const studentId of parent.studentIds) {
          const tracking = await this.repo.getHomeworkTracking(scopedSchoolId, studentId, hw.id);
          if (tracking?.status !== 'completed') {
            anyIncomplete = true;
            firstIncompleteStudentId = studentId;
            break;
          }
        }
        if (!anyIncomplete) {
          skippedCompleted += 1;
          continue;
        }
        const prefs = await this.repo.getNotificationPreferences(scopedSchoolId, parent.parentUid);
        const decision = evaluateNotificationDispatch({
          category: 'homework',
          preferences: prefs,
          currentTimeHHMM,
        });
        if (!decision.shouldCreate) {
          skippedByPreference += 1;
          continue;
        }
        const dedupeKey = createNotificationDedupeKey({
          schoolId: scopedSchoolId,
          recipientUserId: parent.parentUid,
          category: 'homework',
          entityId: `${hw.id}:due:${hw.dueDateIso}`,
          dateIso: todayIso,
        });
        const isDueToday = hw.dueDateIso === todayIso;
        toCreate.push({
          id: this.deterministicNotificationId(dedupeKey),
          schoolId: scopedSchoolId,
          recipientUid: parent.parentUid,
          recipientRole: 'parent',
          category: 'homework',
          title: isDueToday
            ? `Due today: ${hw.subjectName}`
            : `Reminder: ${hw.subjectName} due ${hw.dueDateIso}`,
          body: `"${hw.title}" (${hw.classDisplayName}) is due ${isDueToday ? 'today' : `on ${hw.dueDateIso}`}${hw.dueTime ? ` at ${hw.dueTime}` : ''}.`,
          entityType: 'homework',
          entityId: hw.id,
          dedupeKey,
          relatedStudentId: firstIncompleteStudentId,
          relatedClassId: hw.classId,
          destinationRoute: '/auth?view=homework',
          suppressedByQuietHours: decision.suppressedByQuietHours,
          isRead: false,
          createdAtIso: nowIso,
          isSyntheticDemo: Boolean(school?.isDemoInstance),
        });
      }
    }

    const created =
      toCreate.length > 0
        ? await this.repo.createNotificationsDeduplicated(toCreate)
        : { createdCount: 0, skippedDuplicates: 0 };

    await this.repo.appendAuditLog({
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: 'Sent homework deadline reminders',
      entityType: 'homework',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Evaluated ${dueSoon.length} due assignment(s); created ${created.createdCount} reminder(s), skipped ${created.skippedDuplicates} duplicates, ${skippedCompleted} completed, ${skippedByPreference} opted-out.`,
      createdAtMs: nowMs,
    });

    return {
      evaluatedHomeworkCount: dueSoon.length,
      createdCount: created.createdCount,
      skippedDuplicates: created.skippedDuplicates,
      skippedByPreference,
      skippedCompleted,
    };
  }

  // ===========================================================================
  // Phase 3C — Academic Progress, Assessment Management & Report Cards
  // ===========================================================================

  private invalidateProgressCacheForSchool(schoolId: string, studentId?: string): void {
    const prefix = studentId ? `${schoolId}:${studentId}` : `${schoolId}:`;
    for (const key of Array.from(this.parentProgressCache.keys())) {
      if (key.startsWith(prefix)) {
        this.parentProgressCache.delete(key);
      }
    }
  }

  private async resolveGradingConfig(
    schoolId: string,
    academicYearId: string
  ): Promise<GradingConfigDTO> {
    const existing = await this.repo.getGradingConfig(schoolId, academicYearId);
    if (existing) return existing;
    return createDefaultGradingConfig(schoolId, academicYearId, new Date(this.now()).toISOString());
  }

  private async assertTeacherAuthorizedForAssessmentSubject(
    actor: AuthSessionUser,
    classId: string,
    subjectId: string,
    academicYearId: string
  ) {
    assertTeacherRole(actor, this.authzErrorFactory);
    const [assignments, cls, subject, year] = await Promise.all([
      this.repo.listTeacherAssignments(actor.schoolId, actor.uid),
      this.repo.getClass(actor.schoolId, classId),
      this.repo.getSubject(actor.schoolId, subjectId),
      this.repo.getAcademicYear(actor.schoolId, academicYearId),
    ]);
    const assignment = assertTeacherAssignedToClass(
      actor,
      classId,
      assignments,
      this.authzErrorFactory
    );
    if (!cls || !isSameSchoolScope(actor.schoolId, cls.schoolId) || !cls.isActive) {
      throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Class was not found or is inactive.');
    }
    if (!year || !isSameSchoolScope(actor.schoolId, year.schoolId)) {
      throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year was not found.');
    }
    if (year.status === 'archived') {
      throw new AuthServiceError(
        409,
        'ACADEMIC_YEAR_ARCHIVED',
        'Archived academic years are read-only and cannot modify assessments.'
      );
    }
    if (cls.academicYearId !== academicYearId) {
      throw new AuthServiceError(
        400,
        'CLASS_ACADEMIC_YEAR_MISMATCH',
        'Selected class does not belong to the chosen academic year.'
      );
    }
    if (!subject || !isSameSchoolScope(actor.schoolId, subject.schoolId) || !subject.isActive) {
      throw new AuthServiceError(404, 'SUBJECT_NOT_FOUND', 'Subject was not found or is inactive.');
    }
    if (subject.classIds && subject.classIds.length > 0 && !subject.classIds.includes(cls.id)) {
      throw new AuthServiceError(
        400,
        'SUBJECT_CLASS_MISMATCH',
        `Subject "${subject.name}" is not mapped to ${cls.displayName}.`
      );
    }
    if (!assignment.isClassTeacher && !assignment.subjectIds.includes(subject.id)) {
      throw new AuthServiceError(
        403,
        'SUBJECT_ACCESS_DENIED',
        `You are not assigned to manage marks for ${subject.name} in ${cls.displayName}.`
      );
    }
    return { cls, subject, year };
  }

  private buildAssessmentHistoryEntry(params: {
    assessment: AssessmentDTO;
    action: AssessmentHistoryAction;
    summary: string;
    actor: AuthSessionUser;
    nowIso: string;
  }): AssessmentHistoryEntryDTO {
    return {
      id: generateRandomId('ah'),
      schoolId: params.assessment.schoolId,
      assessmentId: params.assessment.id,
      classId: params.assessment.classId,
      version: params.assessment.version,
      action: params.action,
      summary: params.summary,
      snapshotStatus: params.assessment.status,
      actorUid: params.actor.uid,
      actorName: params.actor.displayName,
      actorRole: params.actor.role,
      createdAtIso: params.nowIso,
    };
  }

  /** Lock-screen safe notifications — NEVER includes confidential marks, percentages, or grades. */
  private async notifyParentsOfAcademicEvent(params: {
    schoolId: string;
    classId: string;
    specificStudentId?: string;
    entityType: 'assessment' | 'report_card';
    entityId: string;
    dedupeSuffix: string;
    title: string;
    body: string;
    nowMs: number;
  }): Promise<{ createdCount: number; skippedDuplicates: number; skippedByPreference: number }> {
    const parents = await this.repo.listApprovedParentsForClasses(params.schoolId, [params.classId]);
    const school = await this.repo.getSchool(params.schoolId);
    const nowIso = new Date(params.nowMs).toISOString();
    const todayIso = nowIso.slice(0, 10);
    const currentTimeHHMM = nowIso.slice(11, 16);

    const toCreate: PersistedNotificationDTO[] = [];
    let skippedByPreference = 0;

    for (const parent of parents) {
      if (params.specificStudentId && !parent.studentIds.includes(params.specificStudentId)) {
        continue;
      }
      const prefs =
        (await this.repo.getNotificationPreferences(params.schoolId, parent.parentUid)) ??
        DEFAULT_NOTIFICATION_PREFERENCES;
      const decision = evaluateNotificationDispatch({
        category: 'results',
        preferences: prefs,
        currentTimeHHMM,
      });
      if (!decision.shouldCreate) {
        skippedByPreference += 1;
        continue;
      }
      const dedupeKey = createNotificationDedupeKey({
        schoolId: params.schoolId,
        recipientUserId: parent.parentUid,
        category: 'results',
        entityId: `${params.entityId}:${params.dedupeSuffix}`,
        dateIso: todayIso,
      });
      toCreate.push({
        id: this.deterministicNotificationId(dedupeKey),
        schoolId: params.schoolId,
        recipientUid: parent.parentUid,
        recipientRole: 'parent',
        category: 'results',
        title: params.title,
        body: params.body,
        entityType: params.entityType,
        entityId: params.entityId,
        dedupeKey,
        relatedStudentId: params.specificStudentId ?? parent.studentIds[0],
        relatedClassId: params.classId,
        destinationRoute: '/auth?view=progress',
        suppressedByQuietHours: decision.suppressedByQuietHours,
        isRead: false,
        createdAtIso: nowIso,
        isSyntheticDemo: Boolean(school?.isDemoInstance),
      });
    }

    const result =
      toCreate.length > 0
        ? await this.repo.createNotificationsDeduplicated(toCreate)
        : { createdCount: 0, skippedDuplicates: 0 };

    return { ...result, skippedByPreference };
  }

  // --- Admin Grading Config ---

  async getGradingConfig(
    actor: AuthSessionUser,
    schoolId: string,
    academicYearId: string
  ): Promise<GradingConfigDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.resolveGradingConfig(scopedSchoolId, academicYearId);
  }

  async upsertGradingConfig(
    actor: AuthSessionUser,
    schoolId: string,
    rawBody: unknown
  ): Promise<GradingConfigDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = gradingConfigUpsertSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid grading configuration.'
      );
    }
    const year = await this.repo.getAcademicYear(scopedSchoolId, parsed.data.academicYearId);
    if (!year) {
      throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year was not found.');
    }
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const config: GradingConfigDTO = {
      schoolId: scopedSchoolId,
      academicYearId: year.id,
      passPercentage: parsed.data.passPercentage,
      bands: [...parsed.data.bands].sort((a, b) => b.minPercentage - a.minPercentage),
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const outcome = await this.repo.saveGradingConfigAtomic(config, {
      id: generateRandomId('aud'),
      schoolId: scopedSchoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Updated grading scale (${year.label})`,
      entityType: 'grading_config',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `Set pass threshold to ${config.passPercentage}% with ${config.bands.length} grade bands.`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateProgressCacheForSchool(scopedSchoolId);
    return outcome.value;
  }

  // --- Teacher Assessment Management ---

  async listTeacherAssessments(
    actor: AuthSessionUser,
    filters: { classId?: string; termId?: AssessmentTermId; status?: AssessmentStatus; limit?: number }
  ): Promise<AssessmentDTO[]> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const assignments = await this.repo.listTeacherAssignments(actor.schoolId, actor.uid);
    const activeAssignments = assignments.filter((a) => a.isActive);
    const allowedClassIds = activeAssignments.map((a) => a.classId);
    if (allowedClassIds.length === 0) return [];
    if (filters.classId && !allowedClassIds.includes(filters.classId)) {
      throw new AuthServiceError(403, 'FORBIDDEN', 'You are not assigned to this class.');
    }
    return this.repo.listAssessments({
      schoolId: actor.schoolId,
      classId: filters.classId,
      classIds: filters.classId ? undefined : allowedClassIds,
      termId: filters.termId,
      status: filters.status,
      limit: filters.limit ?? 80,
    });
  }

  async createAssessment(
    actor: AuthSessionUser,
    rawBody: unknown
  ): Promise<AssessmentDTO> {
    const parsed = assessmentCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid assessment details.'
      );
    }
    const { cls, subject, year } = await this.assertTeacherAuthorizedForAssessmentSubject(
      actor,
      parsed.data.classId,
      parsed.data.subjectId,
      parsed.data.academicYearId
    );

    // Duplicate prevention: same year, term, class, subject, and normalized title
    const existing = await this.repo.listAssessments({
      schoolId: actor.schoolId,
      academicYearId: year.id,
      termId: parsed.data.termId,
      classId: cls.id,
      subjectId: subject.id,
      limit: 100,
    });
    const normTitle = parsed.data.title.trim().toLowerCase();
    if (existing.some((a) => a.title.trim().toLowerCase() === normTitle)) {
      throw new AuthServiceError(
        409,
        'DUPLICATE_ASSESSMENT',
        `An assessment titled "${parsed.data.title}" already exists for ${subject.name} in ${ASSESSMENT_TERM_LABELS[parsed.data.termId]}.`
      );
    }

    const totalStudentsCount = await this.repo.countActiveStudentsInClass({
      schoolId: actor.schoolId,
      academicYear: year.label,
      classId: cls.id,
      sectionName: cls.sectionName,
    });

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const assessment: AssessmentDTO = {
      id: generateRandomId('asmt'),
      schoolId: actor.schoolId,
      academicYearId: year.id,
      academicYearLabel: year.label,
      termId: parsed.data.termId,
      termLabel: ASSESSMENT_TERM_LABELS[parsed.data.termId],
      classId: cls.id,
      classDisplayName: cls.displayName,
      gradeName: cls.gradeName,
      sectionName: cls.sectionName,
      subjectId: subject.id,
      subjectName: subject.name,
      teacherUid: actor.uid,
      teacherName: actor.displayName,
      title: parsed.data.title.trim(),
      assessmentDateIso: parsed.data.assessmentDateIso,
      maxMarks: parsed.data.maxMarks,
      passingMarks: parsed.data.passingMarks,
      status: 'draft',
      version: 1,
      totalStudentsCount,
      enteredCount: 0,
      absentCount: 0,
      exemptCount: 0,
      missingCount: totalStudentsCount,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const outcome = await this.repo.saveAssessmentAtomic({
      assessment,
      historyEntry: this.buildAssessmentHistoryEntry({
        assessment,
        action: 'created_draft',
        summary: `Created draft assessment "${assessment.title}" (${assessment.maxMarks} max marks).`,
        actor,
        nowIso,
      }),
      audit: {
        id: generateRandomId('aud'),
        schoolId: actor.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Created assessment "${assessment.title}"`,
        entityType: 'assessment',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `${assessment.classDisplayName} · ${assessment.subjectName} · ${assessment.termLabel}.`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async getAssessmentDetailForStaff(
    actor: AuthSessionUser,
    schoolId: string,
    assessmentId: string
  ): Promise<{
    assessment: AssessmentDTO;
    students: Array<{
      studentId: string;
      displayName: string;
      admissionCode: string;
      rollNumber: number;
      entry: AssessmentMarkEntryDTO | null;
    }>;
  }> {
    const isAdmin = actor.role === 'school_admin' || actor.role === 'super_admin';
    const scopedSchoolId = isAdmin ? this.assertAdmin(actor, schoolId) : actor.schoolId;
    const assessment = await this.repo.getAssessment(scopedSchoolId, assessmentId);
    if (!assessment) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    if (!isAdmin) {
      await this.assertTeacherAuthorizedForAssessmentSubject(
        actor,
        assessment.classId,
        assessment.subjectId,
        assessment.academicYearId
      );
    }

    const [rosterPage, marks] = await Promise.all([
      this.repo.listStudentsPaginated({
        schoolId: scopedSchoolId,
        classId: assessment.classId,
        academicYear: assessment.academicYearLabel,
        enrollmentStatus: 'active',
        limit: 200,
      }),
      this.repo.listMarksForAssessment(scopedSchoolId, assessmentId),
    ]);
    const markByStudent = new Map<string, AssessmentMarkEntryDTO>();
    for (const m of marks) markByStudent.set(m.studentId, m);

    return {
      assessment,
      students: rosterPage.items
        .sort((a, b) => a.rollNumber - b.rollNumber)
        .map((s) => ({
          studentId: s.studentId,
          displayName: s.displayName,
          admissionCode: s.admissionCode,
          rollNumber: s.rollNumber,
          entry: markByStudent.get(s.studentId) ?? null,
        })),
    };
  }

  async updateAssessment(
    actor: AuthSessionUser,
    assessmentId: string,
    rawBody: unknown
  ): Promise<AssessmentDTO> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const parsed = assessmentUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid assessment update.'
      );
    }
    const existing = await this.repo.getAssessment(actor.schoolId, assessmentId);
    if (!existing) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    if (existing.status === 'published') {
      throw new AuthServiceError(
        409,
        'ASSESSMENT_PUBLISHED_IMMUTABLE',
        'Published assessments cannot be edited directly. Submit a correction request instead.'
      );
    }
    if (existing.status !== 'draft') {
      throw new AuthServiceError(
        409,
        'ASSESSMENT_LOCKED',
        'Only draft assessments can be edited before submission.'
      );
    }
    await this.assertTeacherAuthorizedForAssessmentSubject(
      actor,
      existing.classId,
      existing.subjectId,
      existing.academicYearId
    );
    const nextMax = parsed.data.maxMarks ?? existing.maxMarks;
    const nextPass = parsed.data.passingMarks ?? existing.passingMarks;
    if (nextPass > nextMax) {
      throw new AuthServiceError(
        400,
        'INVALID_PASSING_MARKS',
        'Passing marks cannot exceed maximum marks.'
      );
    }
    // Verify no existing mark exceeds lowered maxMarks
    if (nextMax < existing.maxMarks) {
      const existingMarks = await this.repo.listMarksForAssessment(actor.schoolId, assessmentId);
      if (existingMarks.some((m) => m.marksObtained !== null && m.marksObtained > nextMax)) {
        throw new AuthServiceError(
          409,
          'MARKS_EXCEED_NEW_MAX',
          'Existing entered marks exceed the new maximum marks value.'
        );
      }
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextTerm = parsed.data.termId ?? existing.termId;
    const updated: AssessmentDTO = {
      ...existing,
      termId: nextTerm,
      termLabel: ASSESSMENT_TERM_LABELS[nextTerm],
      title: parsed.data.title?.trim() ?? existing.title,
      assessmentDateIso: parsed.data.assessmentDateIso ?? existing.assessmentDateIso,
      maxMarks: nextMax,
      passingMarks: nextPass,
      version: existing.version + 1,
      updatedAtIso: nowIso,
    };

    const outcome = await this.repo.saveAssessmentAtomic({
      assessment: updated,
      historyEntry: this.buildAssessmentHistoryEntry({
        assessment: updated,
        action: 'updated',
        summary: `Updated draft assessment "${updated.title}" (${updated.maxMarks} max / ${updated.passingMarks} pass).`,
        actor,
        nowIso,
      }),
      audit: {
        id: generateRandomId('aud'),
        schoolId: actor.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Updated assessment "${updated.title}"`,
        entityType: 'assessment',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `Draft v${updated.version} updated for ${updated.classDisplayName} · ${updated.subjectName}.`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async saveAssessmentMarks(
    actor: AuthSessionUser,
    assessmentId: string,
    rawBody: unknown
  ): Promise<AssessmentDTO> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const parsed = marksEntryBulkSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid marks entries.'
      );
    }
    const existing = await this.repo.getAssessment(actor.schoolId, assessmentId);
    if (!existing) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    if (existing.status === 'published') {
      throw new AuthServiceError(
        409,
        'ASSESSMENT_PUBLISHED_IMMUTABLE',
        'Published results cannot be overwritten. Use the authorized correction request workflow.'
      );
    }
    if (existing.status !== 'draft') {
      throw new AuthServiceError(
        409,
        'ASSESSMENT_LOCKED',
        'Marks cannot be modified after submission unless returned to draft by an administrator.'
      );
    }
    await this.assertTeacherAuthorizedForAssessmentSubject(
      actor,
      existing.classId,
      existing.subjectId,
      existing.academicYearId
    );

    const rosterPage = await this.repo.listStudentsPaginated({
      schoolId: actor.schoolId,
      classId: existing.classId,
      academicYear: existing.academicYearLabel,
      enrollmentStatus: 'active',
      limit: 200,
    });
    const rosterById = new Map(rosterPage.items.map((s) => [s.studentId, s]));

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const validatedEntries: AssessmentMarkEntryDTO[] = [];

    for (const item of parsed.data.entries) {
      const student = rosterById.get(item.studentId);
      if (!student) {
        throw new AuthServiceError(
          400,
          'STUDENT_NOT_IN_CLASS',
          'One or more students do not belong to this active class roster.'
        );
      }
      const check = validateMarkAgainstAssessment(
        { status: item.status, marksObtained: item.marksObtained },
        existing
      );
      if (!check.valid) {
        throw new AuthServiceError(400, 'INVALID_MARKS', check.reason || 'Invalid marks value.');
      }
      validatedEntries.push({
        assessmentId: existing.id,
        schoolId: actor.schoolId,
        classId: existing.classId,
        studentId: student.studentId,
        studentName: student.displayName,
        admissionCode: student.admissionCode,
        rollNumber: student.rollNumber,
        status: item.status,
        marksObtained: item.status === 'present' ? roundTwoDecimals(item.marksObtained!) : null,
        remarks: item.remarks?.trim() || undefined,
        updatedAtIso: nowIso,
        updatedByUid: actor.uid,
        updatedByName: actor.displayName,
      });
    }

    const prevMarks = await this.repo.listMarksForAssessment(actor.schoolId, assessmentId);
    const mergedMap = new Map(prevMarks.map((m) => [m.studentId, m]));
    for (const entry of validatedEntries) mergedMap.set(entry.studentId, entry);
    const mergedList = Array.from(mergedMap.values());
    const totalStudentsCount = rosterPage.items.length;
    const agg = computeAssessmentAggregates(mergedList, totalStudentsCount);

    const updatedAssessment: AssessmentDTO = {
      ...existing,
      version: existing.version + 1,
      totalStudentsCount,
      ...agg,
      updatedAtIso: nowIso,
    };

    const outcome = await this.repo.saveAssessmentMarksAtomic({
      assessment: updatedAssessment,
      entries: validatedEntries,
      historyEntry: this.buildAssessmentHistoryEntry({
        assessment: updatedAssessment,
        action: 'marks_saved',
        summary: `Saved ${validatedEntries.length} mark entry/entries (${agg.enteredCount}/${totalStudentsCount} entered, ${agg.missingCount} missing).`,
        actor,
        nowIso,
      }),
      audit: {
        id: generateRandomId('aud'),
        schoolId: actor.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Saved marks for "${updatedAssessment.title}"`,
        entityType: 'assessment',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `Updated ${validatedEntries.length} student row(s); missing: ${agg.missingCount}, absent: ${agg.absentCount}, exempt: ${agg.exemptCount}.`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async submitAssessment(actor: AuthSessionUser, assessmentId: string): Promise<AssessmentDTO> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const existing = await this.repo.getAssessment(actor.schoolId, assessmentId);
    if (!existing) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    if (!canTransitionAssessmentStatus(existing.status, 'submitted', actor.role)) {
      throw new AuthServiceError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot submit assessment from "${existing.status}" status.`
      );
    }
    await this.assertTeacherAuthorizedForAssessmentSubject(
      actor,
      existing.classId,
      existing.subjectId,
      existing.academicYearId
    );
    if (existing.totalStudentsCount > 0 && existing.enteredCount === 0) {
      throw new AuthServiceError(
        400,
        'NO_MARKS_ENTERED',
        'Enter at least one student mark (or absent/exempt status) before submitting.'
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const updated: AssessmentDTO = {
      ...existing,
      status: 'submitted',
      version: existing.version + 1,
      submittedAtIso: nowIso,
      submittedByUid: actor.uid,
      submittedByName: actor.displayName,
      updatedAtIso: nowIso,
    };

    const outcome = await this.repo.saveAssessmentAtomic({
      assessment: updated,
      historyEntry: this.buildAssessmentHistoryEntry({
        assessment: updated,
        action: 'submitted',
        summary: `Submitted for administrator review (${updated.enteredCount}/${updated.totalStudentsCount} entered, ${updated.missingCount} missing).`,
        actor,
        nowIso,
      }),
      audit: {
        id: generateRandomId('aud'),
        schoolId: actor.schoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Submitted assessment "${updated.title}"`,
        entityType: 'assessment',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `${updated.classDisplayName} · ${updated.subjectName} submitted for review.`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async listAssessmentHistoryForStaff(
    actor: AuthSessionUser,
    schoolId: string,
    assessmentId: string,
    limit = 60
  ): Promise<AssessmentHistoryEntryDTO[]> {
    const isAdmin = actor.role === 'school_admin' || actor.role === 'super_admin';
    const scopedSchoolId = isAdmin ? this.assertAdmin(actor, schoolId) : actor.schoolId;
    const existing = await this.repo.getAssessment(scopedSchoolId, assessmentId);
    if (!existing) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    if (!isAdmin) {
      await this.assertTeacherAuthorizedForAssessmentSubject(
        actor,
        existing.classId,
        existing.subjectId,
        existing.academicYearId
      );
    }
    return this.repo.listAssessmentHistory(scopedSchoolId, assessmentId, limit);
  }

  // --- Admin Assessment Oversight, Review & Publish ---

  async listAdminAssessments(
    actor: AuthSessionUser,
    schoolId: string,
    filters: {
      academicYearId?: string;
      termId?: AssessmentTermId;
      classId?: string;
      subjectId?: string;
      status?: AssessmentStatus;
      limit?: number;
    }
  ): Promise<AssessmentDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listAssessments({
      schoolId: scopedSchoolId,
      ...filters,
      limit: filters.limit ?? 120,
    });
  }

  async reviewAssessment(
    actor: AuthSessionUser,
    schoolId: string,
    assessmentId: string,
    rawBody: unknown
  ): Promise<AssessmentDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = assessmentReviewSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid review decision.'
      );
    }
    const existing = await this.repo.getAssessment(scopedSchoolId, assessmentId);
    if (!existing) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    const targetStatus: AssessmentStatus = parsed.data.decision === 'approve' ? 'reviewed' : 'draft';
    if (!canTransitionAssessmentStatus(existing.status, targetStatus, actor.role)) {
      throw new AuthServiceError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot move assessment from "${existing.status}" to "${targetStatus}".`
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const updated: AssessmentDTO = {
      ...existing,
      status: targetStatus,
      version: existing.version + 1,
      lastReviewNote: parsed.data.note?.trim() || undefined,
      reviewedAtIso: nowIso,
      reviewedByUid: actor.uid,
      reviewedByName: actor.displayName,
      updatedAtIso: nowIso,
    };

    const outcome = await this.repo.saveAssessmentAtomic({
      assessment: updated,
      historyEntry: this.buildAssessmentHistoryEntry({
        assessment: updated,
        action: parsed.data.decision === 'approve' ? 'reviewed_approved' : 'reviewed_rejected',
        summary:
          parsed.data.decision === 'approve'
            ? `Approved during review${updated.lastReviewNote ? `: ${updated.lastReviewNote}` : '.'}`
            : `Returned to draft for revision: ${updated.lastReviewNote}`,
        actor,
        nowIso,
      }),
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action:
          parsed.data.decision === 'approve'
            ? `Reviewed & approved "${updated.title}"`
            : `Returned "${updated.title}" to draft`,
        entityType: 'assessment',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `${updated.classDisplayName} · ${updated.subjectName}.`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async publishAssessment(
    actor: AuthSessionUser,
    schoolId: string,
    assessmentId: string,
    notifyParents = true
  ): Promise<{
    assessment: AssessmentDTO;
    notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
  }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const existing = await this.repo.getAssessment(scopedSchoolId, assessmentId);
    if (!existing) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    if (existing.status === 'published') {
      const notifications = notifyParents
        ? await this.notifyParentsOfAcademicEvent({
            schoolId: scopedSchoolId,
            classId: existing.classId,
            entityType: 'assessment',
            entityId: existing.id,
            dedupeSuffix: `v${existing.version}`,
            title: `Results published: ${existing.subjectName}`,
            body: `Published assessment results for ${existing.termLabel} are now available inside VDA Connect.`,
            nowMs: this.now(),
          })
        : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };
      return { assessment: existing, notifications };
    }
    if (!canTransitionAssessmentStatus(existing.status, 'published', actor.role)) {
      throw new AuthServiceError(
        409,
        'INVALID_STATE_TRANSITION',
        `Assessment must be reviewed before publishing (current status: "${existing.status}").`
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const updated: AssessmentDTO = {
      ...existing,
      status: 'published',
      version: existing.version + 1,
      publishedAtIso: nowIso,
      publishedByUid: actor.uid,
      publishedByName: actor.displayName,
      updatedAtIso: nowIso,
    };

    const outcome = await this.repo.saveAssessmentAtomic({
      assessment: updated,
      historyEntry: this.buildAssessmentHistoryEntry({
        assessment: updated,
        action: 'published',
        summary: `Published assessment results (${updated.enteredCount}/${updated.totalStudentsCount} entered, ${updated.missingCount} missing).`,
        actor,
        nowIso,
      }),
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Published assessment "${updated.title}"`,
        entityType: 'assessment',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `${updated.classDisplayName} · ${updated.subjectName} · ${updated.termLabel}.`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    this.invalidateProgressCacheForSchool(scopedSchoolId);

    const notifications = notifyParents
      ? await this.notifyParentsOfAcademicEvent({
          schoolId: scopedSchoolId,
          classId: updated.classId,
          entityType: 'assessment',
          entityId: updated.id,
          dedupeSuffix: `v${updated.version}`,
          title: `Results published: ${updated.subjectName}`,
          body: `Published assessment results for ${updated.termLabel} are now available inside VDA Connect.`,
          nowMs,
        })
      : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };

    return { assessment: outcome.value, notifications };
  }

  // --- Authorized Correction Requests Workflow (for Published Results) ---

  async createResultCorrectionRequest(
    actor: AuthSessionUser,
    assessmentId: string,
    rawBody: unknown
  ): Promise<ResultCorrectionRequestDTO> {
    assertTeacherRole(actor, this.authzErrorFactory);
    const parsed = assessmentCorrectionRequestCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid correction request.'
      );
    }
    const assessment = await this.repo.getAssessment(actor.schoolId, assessmentId);
    if (!assessment) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment was not found.');
    }
    if (assessment.status !== 'published') {
      throw new AuthServiceError(
        409,
        'CORRECTION_NOT_REQUIRED',
        'Only published assessments use the formal correction request workflow.'
      );
    }
    await this.assertTeacherAuthorizedForAssessmentSubject(
      actor,
      assessment.classId,
      assessment.subjectId,
      assessment.academicYearId
    );
    const check = validateMarkAgainstAssessment(
      { status: parsed.data.requestedStatus, marksObtained: parsed.data.requestedMarks },
      assessment
    );
    if (!check.valid) {
      throw new AuthServiceError(400, 'INVALID_MARKS', check.reason || 'Invalid correction marks.');
    }

    const marks = await this.repo.listMarksForAssessment(actor.schoolId, assessmentId);
    const prev = marks.find((m) => m.studentId === parsed.data.studentId);
    const student = await this.repo.getStudent(parsed.data.studentId, actor.schoolId);
    if (!student || student.classId !== assessment.classId) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student was not found in this assessment class.');
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const reqDoc: ResultCorrectionRequestDTO = {
      id: generateRandomId('corr'),
      schoolId: actor.schoolId,
      assessmentId: assessment.id,
      assessmentTitle: assessment.title,
      classId: assessment.classId,
      classDisplayName: assessment.classDisplayName,
      subjectId: assessment.subjectId,
      subjectName: assessment.subjectName,
      studentId: student.studentId,
      studentName: student.displayName,
      previousStatus: prev?.status ?? 'absent',
      previousMarks: prev?.marksObtained ?? null,
      requestedStatus: parsed.data.requestedStatus,
      requestedMarks:
        parsed.data.requestedStatus === 'present'
          ? roundTwoDecimals(parsed.data.requestedMarks!)
          : null,
      requestedRemarks: parsed.data.requestedRemarks?.trim() || undefined,
      reason: parsed.data.reason.trim(),
      status: 'pending',
      requestedByUid: actor.uid,
      requestedByName: actor.displayName,
      createdAtIso: nowIso,
    };

    const outcome = await this.repo.createResultCorrectionAtomic(reqDoc, {
      id: generateRandomId('aud'),
      schoolId: actor.schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Requested result correction`,
      entityType: 'assessment',
      timestampLabel: formatShortTimestamp(nowMs),
      summary: `${assessment.title} · ${student.displayName}: ${reqDoc.reason}`,
      createdAtMs: nowMs,
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }
    return outcome.value;
  }

  async listCorrectionRequests(
    actor: AuthSessionUser,
    schoolId: string,
    status?: CorrectionRequestStatus
  ): Promise<ResultCorrectionRequestDTO[]> {
    if (actor.role === 'teacher') {
      return this.repo.listResultCorrections({
        schoolId: actor.schoolId,
        requestedByUid: actor.uid,
        status,
        limit: 80,
      });
    }
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listResultCorrections({
      schoolId: scopedSchoolId,
      status,
      limit: 100,
    });
  }

  async reviewResultCorrectionRequest(
    actor: AuthSessionUser,
    schoolId: string,
    requestId: string,
    rawBody: unknown
  ): Promise<ResultCorrectionRequestDTO> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = assessmentCorrectionReviewSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid correction review decision.'
      );
    }
    const reqDoc = await this.repo.getResultCorrection(scopedSchoolId, requestId);
    if (!reqDoc) {
      throw new AuthServiceError(404, 'CORRECTION_NOT_FOUND', 'Correction request was not found.');
    }
    if (reqDoc.status !== 'pending') {
      throw new AuthServiceError(
        409,
        'CORRECTION_ALREADY_RESOLVED',
        `This correction request has already been ${reqDoc.status}.`
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const resolved: ResultCorrectionRequestDTO = {
      ...reqDoc,
      status: parsed.data.decision === 'approve' ? 'approved' : 'rejected',
      reviewedByUid: actor.uid,
      reviewedByName: actor.displayName,
      reviewNote: parsed.data.note?.trim() || undefined,
      reviewedAtIso: nowIso,
    };

    if (parsed.data.decision === 'reject') {
      const outcome = await this.repo.resolveResultCorrectionAtomic({
        request: resolved,
        audit: {
          id: generateRandomId('aud'),
          schoolId: scopedSchoolId,
          actorRole: actor.role,
          actorName: actor.displayName,
          action: 'Rejected result correction request',
          entityType: 'assessment',
          timestampLabel: formatShortTimestamp(nowMs),
          summary: `${reqDoc.assessmentTitle} · ${reqDoc.studentName}: ${resolved.reviewNote}`,
          createdAtMs: nowMs,
        },
      });
      if (!outcome.ok) {
        throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
      }
      return outcome.value;
    }

    // Approve & apply atomically
    const [assessment, student, existingMarks] = await Promise.all([
      this.repo.getAssessment(scopedSchoolId, reqDoc.assessmentId),
      this.repo.getStudent(reqDoc.studentId, scopedSchoolId),
      this.repo.listMarksForAssessment(scopedSchoolId, reqDoc.assessmentId),
    ]);
    if (!assessment || !student) {
      throw new AuthServiceError(404, 'ASSESSMENT_NOT_FOUND', 'Linked assessment or student record is missing.');
    }

    const updatedMark: AssessmentMarkEntryDTO = {
      assessmentId: assessment.id,
      schoolId: scopedSchoolId,
      classId: assessment.classId,
      studentId: student.studentId,
      studentName: student.displayName,
      admissionCode: student.admissionCode,
      rollNumber: student.rollNumber,
      status: reqDoc.requestedStatus,
      marksObtained: reqDoc.requestedMarks,
      remarks: reqDoc.requestedRemarks,
      updatedAtIso: nowIso,
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    const mergedMarks = [
      ...existingMarks.filter((m) => m.studentId !== student.studentId),
      updatedMark,
    ];
    const agg = computeAssessmentAggregates(mergedMarks, assessment.totalStudentsCount);
    const updatedAssessment: AssessmentDTO = {
      ...assessment,
      ...agg,
      version: assessment.version + 1,
      updatedAtIso: nowIso,
    };
    const historyEntry = this.buildAssessmentHistoryEntry({
      assessment: updatedAssessment,
      action: 'correction_applied',
      summary: `Approved correction for ${student.displayName}: ${reqDoc.reason}`,
      actor,
      nowIso,
    });

    const outcome = await this.repo.resolveResultCorrectionAtomic({
      request: resolved,
      updatedAssessment,
      updatedMark,
      historyEntry,
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: 'Approved & applied published result correction',
        entityType: 'assessment',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `${assessment.title} · ${student.displayName} updated to v${updatedAssessment.version}.`,
        createdAtMs: nowMs,
      },
    });
    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    this.invalidateProgressCacheForSchool(scopedSchoolId, student.studentId);

    if (parsed.data.notifyParents) {
      await this.notifyParentsOfAcademicEvent({
        schoolId: scopedSchoolId,
        classId: assessment.classId,
        specificStudentId: student.studentId,
        entityType: 'assessment',
        entityId: assessment.id,
        dedupeSuffix: `corr:${resolved.id}`,
        title: `Result updated: ${assessment.subjectName}`,
        body: `An authorized correction was applied to a published assessment result. Sign in to VDA Connect to view the updated record.`,
        nowMs,
      });
    }

    return outcome.value;
  }

  // --- Report Card Generation, Publication & Server-Mediated PDF Download ---

  async listAdminReportCards(
    actor: AuthSessionUser,
    schoolId: string,
    filters: { classId?: string; termId?: AssessmentTermId; status?: ReportCardStatus; limit?: number }
  ): Promise<ReportCardDTO[]> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    return this.repo.listReportCards({
      schoolId: scopedSchoolId,
      ...filters,
      limit: filters.limit ?? 100,
    });
  }

  async generateReportCards(
    actor: AuthSessionUser,
    schoolId: string,
    rawBody: unknown
  ): Promise<{ generated: ReportCardDTO[]; notificationsCreated: number }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = reportCardGenerateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AuthServiceError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid report card generation request.'
      );
    }

    const [cls, year, school, gradingCfg, publishedAssessments, rosterPage] = await Promise.all([
      this.repo.getClass(scopedSchoolId, parsed.data.classId),
      this.repo.getAcademicYear(scopedSchoolId, parsed.data.academicYearId),
      this.repo.getSchool(scopedSchoolId),
      this.resolveGradingConfig(scopedSchoolId, parsed.data.academicYearId),
      this.repo.listAssessments({
        schoolId: scopedSchoolId,
        academicYearId: parsed.data.academicYearId,
        termId: parsed.data.termId,
        classId: parsed.data.classId,
        status: 'published',
        limit: 200,
      }),
      this.repo.listStudentsPaginated({
        schoolId: scopedSchoolId,
        classId: parsed.data.classId,
        enrollmentStatus: 'active',
        limit: 200,
      }),
    ]);

    if (!cls || !year || !school) {
      throw new AuthServiceError(404, 'NOT_FOUND', 'Selected class or academic year was not found.');
    }
    if (publishedAssessments.length === 0) {
      throw new AuthServiceError(
        400,
        'NO_PUBLISHED_ASSESSMENTS',
        'No published assessments exist for this class and term yet.'
      );
    }

    const requestedSet =
      parsed.data.studentIds && parsed.data.studentIds.length > 0
        ? new Set(parsed.data.studentIds)
        : null;
    const students = rosterPage.items.filter(
      (s) => s.academicYear === year.label && (!requestedSet || requestedSet.has(s.studentId))
    );
    if (students.length === 0) {
      throw new AuthServiceError(400, 'NO_STUDENTS_FOUND', 'No active students matched this class/selection.');
    }

    // Load marks for all published assessments in parallel (no N+1 per student!)
    const marksLists = await Promise.all(
      publishedAssessments.map((a) => this.repo.listMarksForAssessment(scopedSchoolId, a.id))
    );
    const marksByAssessmentAndStudent = new Map<string, AssessmentMarkEntryDTO>();
    for (const list of marksLists) {
      for (const m of list) {
        marksByAssessmentAndStudent.set(`${m.assessmentId}:${m.studentId}`, m);
      }
    }

    const existingCards = await this.repo.listReportCards({
      schoolId: scopedSchoolId,
      classId: cls.id,
      termId: parsed.data.termId,
      limit: 200,
    });

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const generated: ReportCardDTO[] = [];
    let notificationsCreated = 0;

    for (const student of students) {
      // Group assessments by subject cleanly
      const bySubject = new Map<
        string,
        {
          subjectId: string;
          subjectName: string;
          items: Array<{
            maxMarks: number;
            passingMarks: number;
            entryStatus: 'present' | 'absent' | 'exempt' | 'missing';
            marksObtained: number | null;
            resultStatus: 'pass' | 'fail' | 'absent' | 'exempt' | 'incomplete';
            remarks?: string;
          }>;
        }
      >();
      const allEvalItems: Array<{
        maxMarks: number;
        entryStatus: 'present' | 'absent' | 'exempt' | 'missing';
        marksObtained: number | null;
        resultStatus: 'pass' | 'fail' | 'absent' | 'exempt' | 'incomplete';
      }> = [];

      for (const asmt of publishedAssessments) {
        const entry = marksByAssessmentAndStudent.get(`${asmt.id}:${student.studentId}`);
        const ev = evaluateSingleAssessmentResult(entry, asmt, gradingCfg);
        allEvalItems.push({
          maxMarks: asmt.maxMarks,
          entryStatus: ev.entryStatus,
          marksObtained: ev.marksObtained,
          resultStatus: ev.resultStatus,
        });
        const bucket = bySubject.get(asmt.subjectId) ?? {
          subjectId: asmt.subjectId,
          subjectName: asmt.subjectName,
          items: [],
        };
        bucket.items.push({
          maxMarks: asmt.maxMarks,
          passingMarks: asmt.passingMarks,
          entryStatus: ev.entryStatus,
          marksObtained: ev.marksObtained,
          resultStatus: ev.resultStatus,
          remarks: entry?.remarks,
        });
        bySubject.set(asmt.subjectId, bucket);
      }

      const subjectRows: ReportCardSubjectRowDTO[] = Array.from(bySubject.values())
        .sort((a, b) => a.subjectName.localeCompare(b.subjectName))
        .map((sub) => {
          const agg = aggregateEvaluatedResults(sub.items, gradingCfg);
          const status =
            agg.scoredAssessments === 0 && agg.absentCount > 0 && agg.missingCount === 0
              ? 'absent'
              : agg.scoredAssessments === 0 && agg.exemptCount > 0 && agg.missingCount === 0 && agg.absentCount === 0
              ? 'exempt'
              : agg.resultStatus;
          return {
            subjectId: sub.subjectId,
            subjectName: sub.subjectName,
            marksObtained: agg.scoredAssessments > 0 ? agg.totalMarksObtained : null,
            maxMarks: agg.totalMaxMarks || sub.items.reduce((s, i) => s + i.maxMarks, 0),
            passingMarks: roundTwoDecimals(sub.items.reduce((s, i) => s + i.passingMarks, 0)),
            percentage: agg.percentage,
            grade: agg.grade,
            status,
            assessmentCount: agg.totalAssessments,
            missingCount: agg.missingCount,
            remarks: sub.items.map((i) => i.remarks).filter(Boolean).join(' · ') || undefined,
          };
        });

      const overall = aggregateEvaluatedResults(allEvalItems, gradingCfg);
      const priorForStudent = existingCards.filter((c) => c.studentId === student.studentId);
      const nextVersion =
        priorForStudent.length > 0 ? Math.max(...priorForStudent.map((c) => c.version)) + 1 : 1;
      const supersededIds = parsed.data.publishImmediately
        ? priorForStudent.filter((c) => c.status === 'published').map((c) => c.id)
        : [];

      const rcId = generateRandomId('rc');
      const rcBase = {
        id: rcId,
        schoolId: scopedSchoolId,
        academicYearId: year.id,
        academicYearLabel: year.label,
        termId: parsed.data.termId,
        termLabel: ASSESSMENT_TERM_LABELS[parsed.data.termId],
        classId: cls.id,
        classDisplayName: cls.displayName,
        studentId: student.studentId,
        studentName: student.displayName,
        admissionCode: student.admissionCode,
        rollNumber: student.rollNumber,
        version: nextVersion,
        status: parsed.data.publishImmediately ? ('published' as const) : ('draft' as const),
        subjects: subjectRows,
        totalMarksObtained: overall.totalMarksObtained,
        totalMaxMarks: overall.totalMaxMarks,
        overallPercentage: overall.percentage,
        overallGrade: overall.grade,
        resultStatus: overall.resultStatus,
        isComplete: overall.isComplete,
        absentCount: overall.absentCount,
        exemptCount: overall.exemptCount,
        missingAssessmentsCount: overall.missingCount,
        teacherRemarks: parsed.data.teacherRemarks?.trim() || undefined,
        adminRemarks: parsed.data.adminRemarks?.trim() || undefined,
        generatedAtIso: nowIso,
        generatedByUid: actor.uid,
        generatedByName: actor.displayName,
        publishedAtIso: parsed.data.publishImmediately ? nowIso : undefined,
        publishedByUid: parsed.data.publishImmediately ? actor.uid : undefined,
        publishedByName: parsed.data.publishImmediately ? actor.displayName : undefined,
      };
      const pdfBytes = generateReportCardPdf(rcBase, {
        name: school.name,
        motto: school.motto,
        location: school.location,
        contactEmail: school.contactEmail,
        contactPhone: school.contactPhone,
      });
      const pdfSha256 = crypto.createHash('sha256').update(pdfBytes).digest('hex');
      const reportCard: ReportCardDTO = {
        ...rcBase,
        pdfSha256,
        pdfSizeBytes: pdfBytes.byteLength,
        downloadPath: `/api/report-cards/${rcId}/download`,
      };

      const saved = await this.repo.saveReportCardAtomic({
        reportCard,
        pdfBytes,
        supersededIds,
        audit: {
          id: generateRandomId('aud'),
          schoolId: scopedSchoolId,
          actorRole: actor.role,
          actorName: actor.displayName,
          action: parsed.data.publishImmediately
            ? `Generated & published report card (${reportCard.termLabel})`
            : `Generated draft report card (${reportCard.termLabel})`,
          entityType: 'report_card',
          timestampLabel: formatShortTimestamp(nowMs),
          summary: `${student.displayName} (${cls.displayName}) · v${nextVersion}.`,
          createdAtMs: nowMs,
        },
      });
      if (saved.ok) {
        generated.push(saved.value);
        this.invalidateProgressCacheForSchool(scopedSchoolId, student.studentId);
        if (parsed.data.publishImmediately && parsed.data.notifyParents) {
          const ntf = await this.notifyParentsOfAcademicEvent({
            schoolId: scopedSchoolId,
            classId: cls.id,
            specificStudentId: student.studentId,
            entityType: 'report_card',
            entityId: saved.value.id,
            dedupeSuffix: `v${saved.value.version}`,
            title: `Report card published (${reportCard.termLabel})`,
            body: `An official ${reportCard.termLabel} report card is now ready to download in VDA Connect.`,
            nowMs,
          });
          notificationsCreated += ntf.createdCount;
        }
      }
    }

    return { generated, notificationsCreated };
  }

  async publishReportCard(
    actor: AuthSessionUser,
    schoolId: string,
    reportCardId: string,
    rawBody: unknown
  ): Promise<{
    reportCard: ReportCardDTO;
    notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
  }> {
    const scopedSchoolId = this.assertAdmin(actor, schoolId);
    const parsed = reportCardPublishSchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', 'Invalid report card publish payload.');
    }
    const existing = await this.repo.getReportCard(scopedSchoolId, reportCardId);
    if (!existing) {
      throw new AuthServiceError(404, 'REPORT_CARD_NOT_FOUND', 'Report card was not found.');
    }
    if (existing.status === 'superseded') {
      throw new AuthServiceError(
        409,
        'REPORT_CARD_SUPERSEDED',
        'Superseded report cards are archived and cannot be republished.'
      );
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    if (existing.status === 'published') {
      const notifications = parsed.data.notifyParents
        ? await this.notifyParentsOfAcademicEvent({
            schoolId: scopedSchoolId,
            classId: existing.classId,
            specificStudentId: existing.studentId,
            entityType: 'report_card',
            entityId: existing.id,
            dedupeSuffix: `v${existing.version}`,
            title: `Report card published (${existing.termLabel})`,
            body: `An official ${existing.termLabel} report card is now ready to download in VDA Connect.`,
            nowMs,
          })
        : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };
      return { reportCard: existing, notifications };
    }

    const [school, priorCards] = await Promise.all([
      this.repo.getSchool(scopedSchoolId),
      this.repo.listReportCards({
        schoolId: scopedSchoolId,
        studentId: existing.studentId,
        termId: existing.termId,
        status: 'published',
        limit: 20,
      }),
    ]);
    const supersededIds = priorCards.filter((c) => c.id !== existing.id).map((c) => c.id);

    const rcBase = {
      ...existing,
      status: 'published' as const,
      adminRemarks: parsed.data.adminRemarks?.trim() || existing.adminRemarks,
      publishedAtIso: nowIso,
      publishedByUid: actor.uid,
      publishedByName: actor.displayName,
    };
    const pdfBytes = generateReportCardPdf(rcBase, {
      name: school?.name || 'Vaishno Devi Academy',
      motto: school?.motto,
      location: school?.location,
      contactEmail: school?.contactEmail,
      contactPhone: school?.contactPhone,
    });
    const updated: ReportCardDTO = {
      ...rcBase,
      pdfSha256: crypto.createHash('sha256').update(pdfBytes).digest('hex'),
      pdfSizeBytes: pdfBytes.byteLength,
    };

    const saved = await this.repo.saveReportCardAtomic({
      reportCard: updated,
      pdfBytes,
      supersededIds,
      audit: {
        id: generateRandomId('aud'),
        schoolId: scopedSchoolId,
        actorRole: actor.role,
        actorName: actor.displayName,
        action: `Published report card (${updated.termLabel})`,
        entityType: 'report_card',
        timestampLabel: formatShortTimestamp(nowMs),
        summary: `Published report card v${updated.version} for ${updated.studentName}.`,
        createdAtMs: nowMs,
      },
    });
    if (!saved.ok) {
      throw new AuthServiceError(saved.statusCode, saved.code, saved.message);
    }

    this.invalidateProgressCacheForSchool(scopedSchoolId, updated.studentId);

    const notifications = parsed.data.notifyParents
      ? await this.notifyParentsOfAcademicEvent({
          schoolId: scopedSchoolId,
          classId: updated.classId,
          specificStudentId: updated.studentId,
          entityType: 'report_card',
          entityId: updated.id,
          dedupeSuffix: `v${updated.version}`,
          title: `Report card published (${updated.termLabel})`,
          body: `An official ${updated.termLabel} report card is now ready to download in VDA Connect.`,
          nowMs,
        })
      : { createdCount: 0, skippedDuplicates: 0, skippedByPreference: 0 };

    return { reportCard: saved.value, notifications };
  }

  async downloadReportCardPdf(
    actor: AuthSessionUser,
    reportCardId: string
  ): Promise<{ fileName: string; bytes: Buffer }> {
    const rc = await this.repo.getReportCard(actor.schoolId, reportCardId);
    if (!rc || !isSameSchoolScope(actor.schoolId, rc.schoolId)) {
      // 404 prevents leaking existence of report card IDs across schools
      throw new AuthServiceError(404, 'REPORT_CARD_NOT_FOUND', 'Report card was not found.');
    }

    if (actor.role === 'school_admin' || actor.role === 'super_admin') {
      // Authorized within same school (draft/published/superseded)
    } else if (actor.role === 'parent') {
      if (rc.status !== 'published') {
        throw new AuthServiceError(403, 'FORBIDDEN', 'This report card is not published yet.');
      }
      const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
      const isLinked = links.some(
        (l) => l.verificationStatus === 'school_approved' && l.studentId === rc.studentId
      );
      if (!isLinked) {
        throw new AuthServiceError(403, 'FORBIDDEN', 'You are not authorized to download this report card.');
      }
    } else {
      throw new AuthServiceError(403, 'FORBIDDEN', 'You are not authorized to download report cards.');
    }

    const bytes = await this.repo.getReportCardPdfBlob(rc.schoolId, rc.id);
    if (!bytes) {
      throw new AuthServiceError(404, 'REPORT_CARD_PDF_MISSING', 'Report card PDF file is unavailable.');
    }

    const safeCode = rc.admissionCode.replace(/[^A-Za-z0-9_-]/g, '_');
    const safeTerm = rc.termId.replace(/[^A-Za-z0-9_-]/g, '_');
    return {
      fileName: `ReportCard_${safeCode}_${safeTerm}_v${rc.version}.pdf`,
      bytes,
    };
  }

  // --- Parent Academic Progress Dashboard (Published Data Only) ---

  async listParentReportCards(
    actor: AuthSessionUser,
    studentId?: string
  ): Promise<ReportCardDTO[]> {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only parent accounts can access this endpoint.');
    }
    const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
    const approvedIds = links
      .filter((l) => l.verificationStatus === 'school_approved')
      .map((l) => l.studentId);
    if (approvedIds.length === 0) return [];
    if (studentId && !approvedIds.includes(studentId)) {
      throw new AuthServiceError(403, 'FORBIDDEN', 'You are not linked to this student.');
    }
    return this.repo.listReportCards({
      schoolId: actor.schoolId,
      studentId,
      studentIds: studentId ? undefined : approvedIds,
      status: 'published',
      limit: 60,
    });
  }

  async getParentChildAcademicProgress(
    actor: AuthSessionUser,
    studentId: string
  ): Promise<StudentAcademicProgressDTO> {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only parent accounts can access this endpoint.');
    }
    const links = await this.repo.listApprovedParentLinks(actor.schoolId, actor.uid);
    const isLinked = links.some(
      (l) => l.verificationStatus === 'school_approved' && l.studentId === studentId
    );
    if (!isLinked) {
      throw new AuthServiceError(403, 'FORBIDDEN', 'You are not linked to this student.');
    }

    const cacheKey = `${actor.schoolId}:${studentId}`;
    const cached = this.parentProgressCache.get(cacheKey);
    if (cached && cached.expiresAtMs > this.now()) {
      return cached.value;
    }

    const student = await this.repo.getStudent(studentId, actor.schoolId);
    if (!student || !isSameSchoolScope(actor.schoolId, student.schoolId)) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student record was not found.');
    }

    const [cls, publishedAssessments, studentMarks, reportCards] = await Promise.all([
      this.repo.getClass(actor.schoolId, student.classId),
      this.repo.listAssessments({
        schoolId: actor.schoolId,
        classId: student.classId,
        status: 'published',
        limit: 120,
      }),
      this.repo.listMarksForStudent(actor.schoolId, student.studentId),
      this.repo.listReportCards({
        schoolId: actor.schoolId,
        studentId: student.studentId,
        status: 'published',
        limit: 30,
      }),
    ]);

    const yearId = cls?.academicYearId ?? publishedAssessments[0]?.academicYearId ?? 'ay-2026-27';
    const gradingConfig = await this.resolveGradingConfig(actor.schoolId, yearId);
    const markByAssessment = new Map(studentMarks.map((m) => [m.assessmentId, m]));

    const points: ProgressAssessmentPointDTO[] = [];
    const bySubject = new Map<string, { subjectName: string; items: ProgressAssessmentPointDTO[] }>();
    const byTerm = new Map<AssessmentTermId, ProgressAssessmentPointDTO[]>();

    for (const asmt of [...publishedAssessments].sort((a, b) =>
      a.assessmentDateIso.localeCompare(b.assessmentDateIso)
    )) {
      const entry = markByAssessment.get(asmt.id);
      const ev = evaluateSingleAssessmentResult(entry, asmt, gradingConfig);
      const point: ProgressAssessmentPointDTO = {
        assessmentId: asmt.id,
        title: asmt.title,
        termId: asmt.termId,
        termLabel: asmt.termLabel,
        subjectId: asmt.subjectId,
        subjectName: asmt.subjectName,
        assessmentDateIso: asmt.assessmentDateIso,
        maxMarks: asmt.maxMarks,
        passingMarks: asmt.passingMarks,
        entryStatus: ev.entryStatus,
        marksObtained: ev.marksObtained,
        percentage: ev.percentage,
        grade: ev.grade,
        resultStatus: ev.resultStatus,
        remarks: entry?.remarks,
      };
      points.push(point);

      const subBucket = bySubject.get(asmt.subjectId) ?? {
        subjectName: asmt.subjectName,
        items: [],
      };
      subBucket.items.push(point);
      bySubject.set(asmt.subjectId, subBucket);

      const termBucket = byTerm.get(asmt.termId) ?? [];
      termBucket.push(point);
      byTerm.set(asmt.termId, termBucket);
    }

    const subjects: ProgressSubjectSummaryDTO[] = Array.from(bySubject.entries())
      .map(([subjectId, bucket]) => {
        const agg = aggregateEvaluatedResults(bucket.items, gradingConfig);
        const resultStatus: SubjectResultStatus =
          agg.scoredAssessments === 0 && agg.absentCount > 0 && agg.missingCount === 0
            ? 'absent'
            : agg.scoredAssessments === 0 && agg.exemptCount > 0 && agg.missingCount === 0 && agg.absentCount === 0
            ? 'exempt'
            : agg.resultStatus;
        return {
          subjectId,
          subjectName: bucket.subjectName,
          scoredAssessments: agg.scoredAssessments,
          totalAssessments: agg.totalAssessments,
          absentCount: agg.absentCount,
          exemptCount: agg.exemptCount,
          missingCount: agg.missingCount,
          marksObtained: agg.totalMarksObtained,
          maxMarks: agg.totalMaxMarks,
          percentage: agg.percentage,
          grade: agg.grade,
          resultStatus,
        };
      })
      .sort((a, b) => a.subjectName.localeCompare(b.subjectName));

    const termOrder: AssessmentTermId[] = ['term_1', 'term_2', 'term_3', 'final'];
    const terms: ProgressTermSummaryDTO[] = termOrder
      .filter((tid) => byTerm.has(tid))
      .map((tid) => {
        const agg = aggregateEvaluatedResults(byTerm.get(tid)!, gradingConfig);
        return {
          termId: tid,
          termLabel: ASSESSMENT_TERM_LABELS[tid],
          scoredAssessments: agg.scoredAssessments,
          totalAssessments: agg.totalAssessments,
          absentCount: agg.absentCount,
          exemptCount: agg.exemptCount,
          missingCount: agg.missingCount,
          marksObtained: agg.totalMarksObtained,
          maxMarks: agg.totalMaxMarks,
          percentage: agg.percentage,
          grade: agg.grade,
          resultStatus: agg.resultStatus,
          isComplete: agg.isComplete,
        };
      });

    const overall = aggregateEvaluatedResults(points, gradingConfig);
    const gradeInfo = resolveGradeFromPercentage(overall.percentage, gradingConfig);
    const payload: StudentAcademicProgressDTO = {
      student: {
        studentId: student.studentId,
        displayName: student.displayName,
        admissionCode: student.admissionCode,
        classId: student.classId,
        classDisplayName: cls?.displayName ?? `${student.className} - ${student.sectionName}`,
        rollNumber: student.rollNumber,
        academicYear: student.academicYear,
      },
      gradingConfig,
      summary: {
        totalAssessments: overall.totalAssessments,
        scoredAssessments: overall.scoredAssessments,
        absentCount: overall.absentCount,
        exemptCount: overall.exemptCount,
        missingAssessmentsCount: overall.missingCount,
        totalMarksObtained: overall.totalMarksObtained,
        totalMaxMarks: overall.totalMaxMarks,
        overallPercentage: overall.percentage,
        overallGrade: overall.percentage === null ? overall.grade : gradeInfo.grade,
        resultStatus: overall.resultStatus,
        isComplete: overall.isComplete,
      },
      subjects,
      terms,
      assessments: points,
      reportCards,
    };

    this.parentProgressCache.set(cacheKey, {
      value: payload,
      expiresAtMs: this.now() + PHASE3A_CACHE_TTL_MS,
    });
    return payload;
  }
}
