import {
  canAssignRole,
  canInitiateStudentPasswordReset,
  canManageAccount,
  canParentAccessStudent,
  generateStudentUsername,
  isSameSchoolScope,
  maskIndianMobile,
  normalizeIndianMobile,
  toIndianE164,
} from '../packages/business-logic';
import {
  academicYearSchema,
  bootstrapAdminSchema,
  forgotPasswordRequestSchema,
  forgotPasswordResetSchema,
  otpVerifyRequestSchema,
  parentLoginSchema,
  parentMobileLookupSchema,
  parentRegistrationCompleteSchema,
  staffAccountCreateSchema,
  staffAccountUpdateSchema,
  staffLoginSchema,
  studentImportRowSchema,
  studentLoginSchema,
} from '../packages/validation';
import type {
  AuditLogEntry,
  AuthSessionUser,
  OneTimeStudentCredential,
  OtpChallengePurpose,
  OtpVerifyResponse,
  ParentRegistrationCompleteResponse,
  ParentRegistrationInitResponse,
  StaffAccountSummary,
  StudentImportCommitResult,
  StudentImportIssue,
  StudentImportRow,
  StudentImportValidationReport,
  UserRole,
} from '../packages/types';
import {
  computeMobileBlindIndex,
  decryptOtpDestination,
  encryptOtpDestination,
  generateOpaqueToken,
  generateRandomId,
  generateSecureStudentPassword,
  generateSixDigitOtp,
  hashOpaqueToken,
  hashSecret,
  isUsingEphemeralAuthSecrets,
  verifySecret,
} from './crypto';
import type { SmsOtpProvider } from './smsProvider';
import {
  createSeededAuthStore,
  type AuthDataStore,
  type StoredStudentAdmission,
  type StoredUserAccount,
} from './authStore';
import type { RawImportRecord } from './importParser';

/**
 * VDA Connect — Phase 2A Secure Authentication & Account Service (Server Only)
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

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface AuthServiceOptions {
  store?: AuthDataStore;
  smsProvider: SmsOtpProvider;
  clock?: () => number;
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

export class AuthService {
  readonly store: AuthDataStore;
  readonly smsProvider: SmsOtpProvider;
  private readonly now: () => number;

  constructor(options: AuthServiceOptions) {
    this.store = options.store ?? createSeededAuthStore();
    this.smsProvider = options.smsProvider;
    this.now = options.clock ?? (() => Date.now());
  }

  private appendAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestampLabel'>): AuditLogEntry {
    const log: AuditLogEntry = {
      ...entry,
      id: generateRandomId('aud'),
      timestampLabel: formatShortTimestamp(this.now()),
    };
    this.store.auditLogs.unshift(log);
    return log;
  }

  private checkRateLimit(bucketKey: string, limit = RATE_LIMIT_MAX_PER_WINDOW): void {
    const nowMs = this.now();
    const existing = this.store.rateLimits.get(bucketKey);
    if (!existing || nowMs - existing.windowStartMs > RATE_LIMIT_WINDOW_MS) {
      this.store.rateLimits.set(bucketKey, { count: 1, windowStartMs: nowMs });
      return;
    }
    if (existing.count >= limit) {
      throw new AuthServiceError(
        429,
        'RATE_LIMITED',
        'Too many attempts. Please wait a few minutes before trying again.'
      );
    }
    existing.count += 1;
  }

  private toSessionUser(account: StoredUserAccount): AuthSessionUser {
    const linkedStudentIds =
      account.role === 'parent'
        ? Array.from(this.store.parentChildLinks.values())
            .filter(
              (l) =>
                l.schoolId === account.schoolId &&
                l.parentUid === account.uid &&
                l.verificationStatus === 'school_approved'
            )
            .map((l) => l.studentId)
        : undefined;

    return {
      uid: account.uid,
      schoolId: account.schoolId,
      role: account.role,
      displayName: account.displayName,
      firstName: account.firstName,
      email: account.email,
      username: account.username,
      mobileMasked: account.mobileMasked,
      isActive: account.isActive,
      isSyntheticDemo: account.isSyntheticDemo,
      studentId: account.studentId,
      linkedStudentIds,
    };
  }

  private issueSession(account: StoredUserAccount): string {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawToken);
    const nowMs = this.now();
    this.store.sessions.set(tokenHash, {
      tokenHash,
      uid: account.uid,
      schoolId: account.schoolId,
      role: account.role,
      tokenVersion: account.tokenVersion,
      expiresAtMs: nowMs + SESSION_TTL_MS,
      createdAtMs: nowMs,
    });
    return rawToken;
  }

  /** Returns public, non-PII configuration status for the UI (no secrets exposed). */
  getPublicStatus(schoolId: string) {
    const schools = Array.from(this.store.schools.values()).map((s) => ({
      id: s.id,
      name: s.name,
      shortName: s.shortName,
      academicYear: s.academicYear,
      isDemoInstance: s.isDemoInstance,
    }));

    const hasEnvAdmin = Boolean(
      process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim() &&
        process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD.trim().length >= 10
    );
    const hasAnyAdmin = Array.from(this.store.users.values()).some(
      (u) =>
        u.schoolId === schoolId &&
        (u.role === 'school_admin' || u.role === 'super_admin')
    );

    return {
      schools,
      smsProviderConfigured: this.smsProvider.isConfigured,
      smsProviderName: this.smsProvider.providerName,
      firebaseAdminConfigured: Boolean(
        process.env.FIREBASE_PROJECT_ID?.trim() && process.env.FIREBASE_CLIENT_EMAIL?.trim()
      ),
      ephemeralPreviewSecrets: isUsingEphemeralAuthSecrets(),
      adminBootstrapRequired: !hasEnvAdmin && !hasAnyAdmin && !this.store.claimedBootstrapSchools.has(schoolId),
      adminEnvOverrideActive: hasEnvAdmin,
    };
  }

  /** One-time first-run school_admin setup when no env passcode or admin account exists yet. */
  bootstrapInitialAdmin(rawInput: unknown): { user: AuthSessionUser; accessToken: string } {
    const parsed = bootstrapAdminSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid input.');
    }

    const { schoolId, displayName, email, password } = parsed.data;
    if (!this.store.schools.has(schoolId)) {
      throw new AuthServiceError(404, 'SCHOOL_NOT_FOUND', 'School identifier was not found.');
    }

    const hasEnvOverride = Boolean(
      process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim() &&
        process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD.trim().length >= 10
    );
    const existingAdmin = Array.from(this.store.users.values()).some(
      (u) => u.schoolId === schoolId && (u.role === 'school_admin' || u.role === 'super_admin')
    );

    if (hasEnvOverride || existingAdmin || this.store.claimedBootstrapSchools.has(schoolId)) {
      throw new AuthServiceError(
        409,
        'BOOTSTRAP_LOCKED',
        'Initial administrator setup is already complete and locked for this school.'
      );
    }

    const nowIso = new Date(this.now()).toISOString();
    const uid = generateRandomId('usr-adm');
    const account: StoredUserAccount = {
      uid,
      schoolId,
      role: 'school_admin',
      displayName,
      firstName: deriveFirstName(displayName),
      email,
      passwordHash: hashSecret(password),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.store.users.set(uid, account);
    this.store.claimedBootstrapSchools.add(schoolId);

    this.appendAuditLog({
      schoolId,
      actorRole: 'school_admin',
      actorName: displayName,
      action: 'Claimed initial school administrator account',
      entityType: 'auth',
      summary: 'Completed one-time initial administrator setup; bootstrap endpoint is now locked.',
    });

    return {
      user: this.toSessionUser(account),
      accessToken: this.issueSession(account),
    };
  }

  /** Resolves and validates a Bearer session token against active user + tokenVersion. */
  authenticateToken(rawToken: string | undefined | null): AuthSessionUser {
    if (!rawToken || rawToken.length < 16) {
      throw new AuthServiceError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }

    const tokenHash = hashOpaqueToken(rawToken);
    const session = this.store.sessions.get(tokenHash);
    if (!session || this.now() > session.expiresAtMs) {
      if (session) this.store.sessions.delete(tokenHash);
      throw new AuthServiceError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
    }

    const user = this.store.users.get(session.uid);
    if (!user || !user.isActive || user.tokenVersion !== session.tokenVersion) {
      this.store.sessions.delete(tokenHash);
      throw new AuthServiceError(401, 'SESSION_REVOKED', 'Your session is no longer valid.');
    }

    if (!isSameSchoolScope(session.schoolId, user.schoolId)) {
      throw new AuthServiceError(403, 'SCHOOL_SCOPE_VIOLATION', 'Invalid school scope.');
    }

    return this.toSessionUser(user);
  }

  logout(rawToken: string | undefined | null): void {
    if (!rawToken) return;
    this.store.sessions.delete(hashOpaqueToken(rawToken));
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
    const schema = purpose === 'parent_registration' ? parentMobileLookupSchema : forgotPasswordRequestSchema;
    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Enter a valid mobile number.');
    }

    const { schoolId, mobileNumber } = parsed.data;
    const normalized = normalizeIndianMobile(mobileNumber);
    if (!normalized) {
      throw new AuthServiceError(400, 'INVALID_MOBILE', 'Enter a valid 10-digit Indian mobile number.');
    }
    const mobileE164 = toIndianE164(normalized);
    const mobileBlindIndex = computeMobileBlindIndex(schoolId, mobileE164);

    // Rate limit by both IP/client and school+mobileHash
    this.checkRateLimit(`otp:ip:${clientKey}`, 12);
    this.checkRateLimit(`otp:mob:${schoolId}:${mobileBlindIndex}`, 5);

    const schoolExists = this.store.schools.has(schoolId);
    const matchingAdmissions = schoolExists
      ? Array.from(this.store.students.values()).filter(
          (s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex
        )
      : [];

    const existingParent = schoolExists
      ? Array.from(this.store.users.values()).find(
          (u) => u.schoolId === schoolId && u.role === 'parent' && u.mobileBlindIndex === mobileBlindIndex
        )
      : undefined;

    // Registration requires eligible student admission records AND no duplicate active parent account.
    // Password reset requires an existing active parent account.
    const isEligibleTarget =
      purpose === 'parent_registration'
        ? matchingAdmissions.length > 0 && !existingParent
        : Boolean(existingParent && existingParent.isActive);

    const nowMs = this.now();
    const challengeId = generateRandomId('chl');
    const otpCode = isEligibleTarget ? generateSixDigitOtp() : null;

    let deliveryStatus: ParentRegistrationInitResponse['deliveryStatus'] = this.smsProvider.isConfigured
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

    this.store.challenges.set(challengeId, {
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
    });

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

  /** Enforces cooldown and maximum resend count before dispatching a fresh OTP hash. */
  async resendParentOtpChallenge(challengeId: string, clientKey: string): Promise<ParentRegistrationInitResponse> {
    this.checkRateLimit(`otp:resend:${clientKey}`, 10);
    const challenge = this.store.challenges.get(challengeId);
    if (!challenge || challenge.consumed) {
      throw new AuthServiceError(400, 'INVALID_CHALLENGE', 'Verification session is invalid or expired.');
    }

    const nowMs = this.now();
    if (nowMs > challenge.expiresAtMs) {
      challenge.consumed = true;
      challenge.otpHash = null;
      challenge.encryptedMobileDestination = null;
      throw new AuthServiceError(400, 'OTP_EXPIRED', 'Verification session expired. Start again.');
    }
    if (challenge.resendCount >= challenge.maxResends) {
      throw new AuthServiceError(429, 'RESEND_LIMIT', 'Maximum resend attempts reached. Please start again later.');
    }
    if (nowMs < challenge.resendAvailableAtMs) {
      const waitSec = Math.ceil((challenge.resendAvailableAtMs - nowMs) / 1000);
      throw new AuthServiceError(429, 'RESEND_COOLDOWN', `Please wait ${waitSec}s before requesting another code.`);
    }

    challenge.resendCount += 1;
    challenge.resendAvailableAtMs = nowMs + OTP_RESEND_COOLDOWN_MS;
    challenge.expiresAtMs = nowMs + OTP_TTL_MS;
    challenge.attempts = 0;

    let deliveryStatus: ParentRegistrationInitResponse['deliveryStatus'] = this.smsProvider.isConfigured
      ? 'sent'
      : 'provider_not_configured';

    if (challenge.isEligibleTarget) {
      if (!this.smsProvider.isConfigured) {
        deliveryStatus = 'provider_not_configured';
        challenge.otpHash = null;
        challenge.encryptedMobileDestination = null;
      } else {
        const decryptedMobile = decryptOtpDestination({
          payload: challenge.encryptedMobileDestination,
          schoolId: challenge.schoolId,
          challengeId: challenge.challengeId,
          purpose: challenge.purpose,
        });
        if (!decryptedMobile || !/^\+91[6-9]\d{9}$/.test(decryptedMobile)) {
          challenge.consumed = true;
          challenge.otpHash = null;
          challenge.encryptedMobileDestination = null;
          throw new AuthServiceError(
            400,
            'INVALID_CHALLENGE',
            'Verification session is invalid or expired. Please start again.'
          );
        }

        const otpCode = generateSixDigitOtp();
        const dispatch = await this.smsProvider.sendOtp({
          schoolId: challenge.schoolId,
          mobileE164: decryptedMobile,
          otpCode,
          purpose: challenge.purpose,
          expiresInMinutes: OTP_TTL_MS / 60000,
        });
        deliveryStatus = dispatch.status;
        challenge.otpHash = dispatch.status === 'sent' ? hashSecret(otpCode) : null;
      }
    }

    return {
      challengeId: challenge.challengeId,
      deliveryStatus,
      expiresInSeconds: OTP_TTL_MS / 1000,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_MS / 1000,
      maxAttempts: challenge.maxAttempts,
      message:
        deliveryStatus === 'provider_not_configured'
          ? 'Live SMS OTP delivery is not configured on this server yet.'
          : GENERIC_OTP_INIT_MESSAGE,
      smsConfigured: this.smsProvider.isConfigured,
    };
  }

  /** Step 2: Verifies 6-digit OTP against salted scrypt hash with expiry and attempt limits. */
  verifyOtpChallenge(rawInput: unknown, clientKey: string): OtpVerifyResponse {
    this.checkRateLimit(`otp:verify:${clientKey}`, 20);
    const parsed = otpVerifyRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Enter the 6-digit code.');
    }

    const challenge = this.store.challenges.get(parsed.data.challengeId);
    if (!challenge || challenge.consumed) {
      throw new AuthServiceError(400, 'INVALID_OTP', 'Invalid or expired verification code.');
    }

    const nowMs = this.now();
    if (nowMs > challenge.expiresAtMs) {
      challenge.consumed = true;
      challenge.otpHash = null;
      challenge.encryptedMobileDestination = null;
      throw new AuthServiceError(400, 'OTP_EXPIRED', 'Verification code has expired. Request a new code.');
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      challenge.consumed = true;
      challenge.otpHash = null;
      challenge.encryptedMobileDestination = null;
      throw new AuthServiceError(429, 'OTP_ATTEMPTS_EXCEEDED', 'Too many incorrect attempts. Start a new verification.');
    }

    challenge.attempts += 1;

    if (!challenge.isEligibleTarget || !challenge.otpHash) {
      throw new AuthServiceError(400, 'INVALID_OTP', 'Invalid or expired verification code.');
    }

    const matched = verifySecret(parsed.data.otpCode, challenge.otpHash);
    if (!matched) {
      if (challenge.attempts >= challenge.maxAttempts) {
        challenge.consumed = true;
        challenge.otpHash = null;
        challenge.encryptedMobileDestination = null;
        throw new AuthServiceError(429, 'OTP_ATTEMPTS_EXCEEDED', 'Too many incorrect attempts. Start a new verification.');
      }
      throw new AuthServiceError(400, 'INVALID_OTP', 'Invalid verification code. Please try again.');
    }

    challenge.consumed = true;
    challenge.otpHash = null;
    challenge.encryptedMobileDestination = null;
    const rawRegToken = generateOpaqueToken(32);
    const regTokenHash = hashOpaqueToken(rawRegToken);
    this.store.registrationTokens.set(regTokenHash, {
      tokenHash: regTokenHash,
      schoolId: challenge.schoolId,
      purpose: challenge.purpose,
      mobileBlindIndex: challenge.mobileBlindIndex,
      expiresAtMs: nowMs + REGISTRATION_TOKEN_TTL_MS,
      consumed: false,
    });

    return {
      verified: true,
      registrationToken: rawRegToken,
      expiresInSeconds: REGISTRATION_TOKEN_TTL_MS / 1000,
      message: 'Mobile number verified. Create a secure password to finish.',
    };
  }

  /**
   * Step 3: Completes parent registration from a single-use verified token,
   * prevents duplicate parent accounts, links all eligible children in the same school,
   * and provisions student accounts (random hashed passwords, zero plaintext stored).
   */
  completeParentRegistration(rawInput: unknown): ParentRegistrationCompleteResponse {
    const parsed = parentRegistrationCompleteSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid registration data.');
    }

    const tokenHash = hashOpaqueToken(parsed.data.registrationToken);
    const regToken = this.store.registrationTokens.get(tokenHash);
    if (
      !regToken ||
      regToken.consumed ||
      regToken.purpose !== 'parent_registration' ||
      this.now() > regToken.expiresAtMs
    ) {
      throw new AuthServiceError(401, 'INVALID_TOKEN', 'Verification session expired. Please verify your mobile again.');
    }

    const { schoolId, mobileBlindIndex } = regToken;

    // Duplicate registration protection
    const duplicateParent = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === schoolId && u.role === 'parent' && u.mobileBlindIndex === mobileBlindIndex
    );
    if (duplicateParent) {
      regToken.consumed = true;
      throw new AuthServiceError(
        409,
        'DUPLICATE_PARENT',
        'An account is already registered for this mobile number. Please sign in or use Forgot Password.'
      );
    }

    const eligibleStudents = Array.from(this.store.students.values()).filter(
      (s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex
    );
    if (eligibleStudents.length === 0) {
      regToken.consumed = true;
      throw new AuthServiceError(403, 'NOT_ELIGIBLE', 'No eligible student admission records found for registration.');
    }

    // Consume token immediately before mutating accounts
    regToken.consumed = true;

    const nowIso = new Date(this.now()).toISOString();
    const displayName =
      parsed.data.displayName || eligibleStudents[0].parentName || 'Parent Account';
    const parentUid = generateRandomId('usr-par');

    const parentAccount: StoredUserAccount = {
      uid: parentUid,
      schoolId,
      role: 'parent',
      displayName,
      firstName: deriveFirstName(displayName),
      mobileBlindIndex,
      mobileMasked: eligibleStudents[0].parentMobileMasked,
      passwordHash: hashSecret(parsed.data.password),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: eligibleStudents.some((s) => s.isSyntheticDemo),
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.store.users.set(parentUid, parentAccount);

    for (const student of eligibleStudents) {
      this.ensureStudentAccountProvisioned(student, nowIso);
      const linkId = `${parentUid}_${student.studentId}`;
      this.store.parentChildLinks.set(linkId, {
        id: linkId,
        schoolId,
        parentId: parentUid,
        parentUid,
        studentId: student.studentId,
        relationship: student.relationship,
        verificationStatus: 'school_approved',
        approvedAt: nowIso.slice(0, 10),
      });
    }

    this.appendAuditLog({
      schoolId,
      actorRole: 'parent',
      actorName: parentAccount.displayName,
      action: 'Completed verified parent registration',
      entityType: 'parent_link',
      summary: `Linked parent account to ${eligibleStudents.length} eligible student record(s) after OTP verification.`,
    });

    const accessToken = this.issueSession(parentAccount);
    return {
      user: this.toSessionUser(parentAccount),
      accessToken,
      linkedStudentCount: eligibleStudents.length,
      linkedStudents: eligibleStudents.map((s) => ({
        studentId: s.studentId,
        displayName: s.displayName,
        className: s.className,
        sectionName: s.sectionName,
        admissionCode: s.admissionCode,
        username: s.username,
      })),
      message:
        'Parent account created and linked to your verified children. Generate student passwords safely from your signed-in account.',
    };
  }

  /** Ensures a student account exists with a CSPRNG scrypt-hashed password (never stored in plaintext). */
  private ensureStudentAccountProvisioned(student: StoredStudentAdmission, nowIso: string): StoredUserAccount {
    if (student.userId) {
      const existing = this.store.users.get(student.userId);
      if (existing) return existing;
    }

    const uid = generateRandomId('usr-stu');
    const generatedPassword = generateSecureStudentPassword(14);
    const account: StoredUserAccount = {
      uid,
      schoolId: student.schoolId,
      role: 'student',
      displayName: student.displayName,
      firstName: student.firstName,
      username: student.username,
      passwordHash: hashSecret(generatedPassword),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: student.isSyntheticDemo,
      studentId: student.studentId,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.store.users.set(uid, account);
    student.userId = uid;

    this.store.studentCredentialMeta.set(student.studentId, {
      studentId: student.studentId,
      schoolId: student.schoolId,
      username: student.username,
      passwordHashAlgorithm: 'scrypt',
      studentCanChangePassword: false,
      parentManagedOnly: true,
      resetCount: 0,
      updatedAtIso: nowIso,
    });

    return account;
  }

  /** Completes parent password reset using a verified single-use token and revokes prior sessions. */
  completeParentPasswordReset(rawInput: unknown): { reset: true; message: string } {
    const parsed = forgotPasswordResetSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid reset input.');
    }

    const tokenHash = hashOpaqueToken(parsed.data.registrationToken);
    const regToken = this.store.registrationTokens.get(tokenHash);
    if (
      !regToken ||
      regToken.consumed ||
      regToken.purpose !== 'password_reset' ||
      this.now() > regToken.expiresAtMs
    ) {
      throw new AuthServiceError(401, 'INVALID_TOKEN', 'Verification session expired. Request a new code.');
    }

    const parent = Array.from(this.store.users.values()).find(
      (u) =>
        u.schoolId === regToken.schoolId &&
        u.role === 'parent' &&
        u.mobileBlindIndex === regToken.mobileBlindIndex &&
        u.isActive
    );
    regToken.consumed = true;
    if (!parent) {
      throw new AuthServiceError(400, 'RESET_FAILED', 'Unable to reset password for this account.');
    }

    parent.passwordHash = hashSecret(parsed.data.newPassword);
    parent.tokenVersion += 1;
    parent.updatedAtIso = new Date(this.now()).toISOString();

    this.appendAuditLog({
      schoolId: parent.schoolId,
      actorRole: 'parent',
      actorName: parent.displayName,
      action: 'Reset parent password',
      entityType: 'credential_reset',
      summary: 'Parent password updated after OTP verification; prior sessions revoked.',
    });

    return {
      reset: true,
      message: 'Password updated successfully. Sign in with your new password.',
    };
  }

  private verifyPasswordWithLockout(lockKey: string, user: StoredUserAccount | undefined, password: string): StoredUserAccount {
    const nowMs = this.now();
    const lock = this.store.failedLogins.get(lockKey);
    if (lock && lock.lockedUntilMs > nowMs) {
      throw new AuthServiceError(
        429,
        'ACCOUNT_LOCKED',
        'Too many failed sign-in attempts. Please wait 15 minutes and try again.'
      );
    }

    const ok = Boolean(user && user.isActive && verifySecret(password, user.passwordHash));
    if (!ok || !user) {
      const nextCount = (lock && lock.lockedUntilMs <= nowMs ? 0 : lock?.count ?? 0) + 1;
      this.store.failedLogins.set(lockKey, {
        count: nextCount,
        lockedUntilMs: nextCount >= LOGIN_MAX_FAILED ? nowMs + LOGIN_LOCKOUT_MS : 0,
      });
      throw new AuthServiceError(401, 'INVALID_CREDENTIALS', GENERIC_LOGIN_ERROR);
    }

    this.store.failedLogins.delete(lockKey);
    return user;
  }

  loginParent(rawInput: unknown): { user: AuthSessionUser; accessToken: string } {
    const parsed = parentLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid login details.');
    }

    const mobile10 = normalizeIndianMobile(parsed.data.mobileNumber)!;
    const mobileBlindIndex = computeMobileBlindIndex(parsed.data.schoolId, toIndianE164(mobile10));
    const user = Array.from(this.store.users.values()).find(
      (u) =>
        u.schoolId === parsed.data.schoolId &&
        u.role === 'parent' &&
        u.mobileBlindIndex === mobileBlindIndex
    );
    const verified = this.verifyPasswordWithLockout(
      `par:${parsed.data.schoolId}:${mobileBlindIndex}`,
      user,
      parsed.data.password
    );
    return { user: this.toSessionUser(verified), accessToken: this.issueSession(verified) };
  }

  loginStudent(rawInput: unknown): { user: AuthSessionUser; accessToken: string } {
    const parsed = studentLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid login details.');
    }

    const username = parsed.data.username.toLowerCase();
    const user = Array.from(this.store.users.values()).find(
      (u) =>
        u.schoolId === parsed.data.schoolId &&
        u.role === 'student' &&
        u.username?.toLowerCase() === username
    );
    const verified = this.verifyPasswordWithLockout(
      `stu:${parsed.data.schoolId}:${username}`,
      user,
      parsed.data.password
    );
    return { user: this.toSessionUser(verified), accessToken: this.issueSession(verified) };
  }

  loginStaff(rawInput: unknown): { user: AuthSessionUser; accessToken: string } {
    const parsed = staffLoginSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid login details.');
    }

    const email = parsed.data.email.toLowerCase();
    const user = Array.from(this.store.users.values()).find(
      (u) =>
        u.schoolId === parsed.data.schoolId &&
        u.role !== 'parent' &&
        u.role !== 'student' &&
        u.email?.toLowerCase() === email
    );
    const verified = this.verifyPasswordWithLockout(
      `stf:${parsed.data.schoolId}:${email}`,
      user,
      parsed.data.password
    );
    return { user: this.toSessionUser(verified), accessToken: this.issueSession(verified) };
  }

  /** Students are strictly forbidden from changing or resetting their own passwords. */
  rejectStudentSelfPasswordChange(actor: AuthSessionUser): never {
    if (actor.role === 'student') {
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

  /** Returns ONLY children linked via a school-approved parentChildLink in the same school. */
  listLinkedChildrenForParent(actor: AuthSessionUser) {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only parent accounts may view linked children credentials.');
    }

    const links = Array.from(this.store.parentChildLinks.values()).filter(
      (l) =>
        l.schoolId === actor.schoolId &&
        l.parentUid === actor.uid &&
        l.verificationStatus === 'school_approved'
    );

    return links
      .map((link) => {
        const student = this.store.students.get(link.studentId);
        if (!student || student.schoolId !== actor.schoolId) return null;
        const meta = this.store.studentCredentialMeta.get(student.studentId);
        return {
          studentId: student.studentId,
          admissionCode: student.admissionCode,
          displayName: student.displayName,
          className: student.className,
          sectionName: student.sectionName,
          username: student.username,
          relationship: link.relationship,
          resetCount: meta?.resetCount ?? 0,
          lastResetAtIso: meta?.lastResetAtIso,
          studentCanChangePassword: false as const,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }

  /**
   * Parent-only student password reset.
   * Verifies `school_approved` parent-child link within matching `schoolId`,
   * generates a new CSPRNG password, stores ONLY its scrypt hash, revokes existing student sessions,
   * logs the reset event, and returns the plaintext password strictly ONCE in the HTTP response.
   */
  resetStudentPasswordByParent(actor: AuthSessionUser, studentId: string): OneTimeStudentCredential {
    if (!canInitiateStudentPasswordReset(actor.role)) {
      throw new AuthServiceError(
        403,
        'PARENT_ONLY_RESET',
        'Only the verified parent account may reset a student password.'
      );
    }

    const student = this.store.students.get(studentId);
    if (!student) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student record was not found.');
    }

    const allowed = canParentAccessStudent({
      parentId: actor.uid,
      parentSchoolId: actor.schoolId,
      studentId: student.studentId,
      studentSchoolId: student.schoolId,
      links: Array.from(this.store.parentChildLinks.values()),
    });
    if (!allowed) {
      throw new AuthServiceError(
        403,
        'UNAUTHORIZED_LINK',
        'You are not authorized to reset credentials for this student.'
      );
    }

    const nowIso = new Date(this.now()).toISOString();
    const studentAccount = this.ensureStudentAccountProvisioned(student, nowIso);
    const newPassword = generateSecureStudentPassword(14);
    studentAccount.passwordHash = hashSecret(newPassword);
    studentAccount.tokenVersion += 1; // Revoke active student sessions immediately
    studentAccount.updatedAtIso = nowIso;

    const prevMeta = this.store.studentCredentialMeta.get(student.studentId);
    this.store.studentCredentialMeta.set(student.studentId, {
      studentId: student.studentId,
      schoolId: student.schoolId,
      username: student.username,
      passwordHashAlgorithm: 'scrypt',
      studentCanChangePassword: false,
      parentManagedOnly: true,
      resetCount: (prevMeta?.resetCount ?? 0) + 1,
      lastResetAtIso: nowIso,
      lastResetByUid: actor.uid,
      updatedAtIso: nowIso,
    });

    this.appendAuditLog({
      schoolId: actor.schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: 'Reset linked student password',
      entityType: 'credential_reset',
      summary: `Generated a new one-time password for student ${student.admissionCode} (${student.username}); prior sessions revoked.`,
    });

    return {
      studentId: student.studentId,
      studentName: student.displayName,
      admissionCode: student.admissionCode,
      username: student.username,
      oneTimePassword: newPassword,
      generatedAtIso: nowIso,
      studentCanChangePassword: false,
      notice:
        'Shown once only. VDA Connect stores only a salted cryptographic hash and cannot retrieve this password again.',
    };
  }

  /** Admin guard enforcing school_admin / super_admin scope. */
  private assertAdmin(actor: AuthSessionUser, targetSchoolId?: string): void {
    if (actor.role !== 'school_admin' && actor.role !== 'super_admin') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Administrator access is required.');
    }
    if (
      targetSchoolId &&
      actor.role !== 'super_admin' &&
      !isSameSchoolScope(actor.schoolId, targetSchoolId)
    ) {
      throw new AuthServiceError(403, 'CROSS_SCHOOL_DENIED', 'You cannot access another school’s records.');
    }
  }

  listStaffAccounts(actor: AuthSessionUser, schoolId: string): StaffAccountSummary[] {
    this.assertAdmin(actor, schoolId);
    return Array.from(this.store.users.values())
      .filter(
        (u) =>
          u.schoolId === schoolId &&
          u.role !== 'parent' &&
          u.role !== 'student'
      )
      .map((u) => ({
        uid: u.uid,
        schoolId: u.schoolId,
        role: u.role,
        displayName: u.displayName,
        firstName: u.firstName,
        email: u.email || '',
        employeeCode: u.employeeCode,
        department: u.department,
        isActive: u.isActive,
        createdAtIso: u.createdAtIso,
        isSyntheticDemo: u.isSyntheticDemo,
      }));
  }

  createStaffAccount(actor: AuthSessionUser, rawInput: unknown): StaffAccountSummary {
    const parsed = staffAccountCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid staff details.');
    }

    const { schoolId, displayName, email, role, employeeCode, department, initialPassword } = parsed.data;
    this.assertAdmin(actor, schoolId);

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

    const duplicate = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === schoolId && u.email?.toLowerCase() === email.toLowerCase()
    );
    if (duplicate) {
      throw new AuthServiceError(409, 'DUPLICATE_EMAIL', 'A staff account with this email already exists in this school.');
    }

    const nowIso = new Date(this.now()).toISOString();
    const uid = generateRandomId('usr-stf');
    const account: StoredUserAccount = {
      uid,
      schoolId,
      role,
      displayName,
      firstName: deriveFirstName(displayName),
      email,
      employeeCode: employeeCode || undefined,
      department: department || undefined,
      passwordHash: hashSecret(initialPassword),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.store.users.set(uid, account);

    this.appendAuditLog({
      schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action: `Created ${role} staff account`,
      entityType: 'role',
      summary: `Provisioned ${displayName} (${email}) with role ${role}.`,
    });

    return {
      uid: account.uid,
      schoolId: account.schoolId,
      role: account.role,
      displayName: account.displayName,
      firstName: account.firstName,
      email: account.email || '',
      employeeCode: account.employeeCode,
      department: account.department,
      isActive: account.isActive,
      createdAtIso: account.createdAtIso,
      isSyntheticDemo: account.isSyntheticDemo,
    };
  }

  updateStaffAccount(
    actor: AuthSessionUser,
    targetUid: string,
    rawInput: unknown
  ): StaffAccountSummary {
    this.assertAdmin(actor);
    const parsed = staffAccountUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new AuthServiceError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid account update.');
    }

    const target = this.store.users.get(targetUid);
    if (!target || target.role === 'parent' || target.role === 'student') {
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
        'You are not authorized to modify this account.'
      );
    }

    if (
      parsed.data.role &&
      !canAssignRole({
        actorRole: actor.role,
        actorSchoolId: actor.schoolId,
        targetSchoolId: target.schoolId,
        targetRole: parsed.data.role,
      })
    ) {
      throw new AuthServiceError(
        403,
        'ROLE_ESCALATION_DENIED',
        'You do not have permission to assign this role.'
      );
    }

    const prevRole = target.role;
    const prevActive = target.isActive;

    if (parsed.data.role !== undefined) target.role = parsed.data.role;
    if (parsed.data.isActive !== undefined) target.isActive = parsed.data.isActive;
    if (parsed.data.displayName !== undefined) {
      target.displayName = parsed.data.displayName;
      target.firstName = deriveFirstName(parsed.data.displayName);
    }
    if (parsed.data.department !== undefined) target.department = parsed.data.department;

    // Immediately revoke existing sessions on role change or deactivation
    if (prevRole !== target.role || prevActive !== target.isActive) {
      target.tokenVersion += 1;
    }
    target.updatedAtIso = new Date(this.now()).toISOString();

    this.appendAuditLog({
      schoolId: target.schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action:
        prevActive && !target.isActive
          ? 'Deactivated staff account'
          : prevRole !== target.role
          ? 'Updated staff role'
          : 'Updated staff account',
      entityType: prevActive !== target.isActive ? 'account_status' : 'role',
      summary: `${target.displayName} (${target.email || target.uid}): role ${prevRole} → ${target.role}, active ${prevActive} → ${target.isActive}.`,
    });

    return {
      uid: target.uid,
      schoolId: target.schoolId,
      role: target.role,
      displayName: target.displayName,
      firstName: target.firstName,
      email: target.email || '',
      employeeCode: target.employeeCode,
      department: target.department,
      isActive: target.isActive,
      createdAtIso: target.createdAtIso,
      isSyntheticDemo: target.isSyntheticDemo,
    };
  }

  /** Dry-run validator for CSV/XLSX official student records (zero DB writes). */
  validateStudentImport(params: {
    actor: AuthSessionUser;
    schoolId: string;
    academicYear: string;
    fileName: string;
    records: Array<{ rowNumber: number; data: RawImportRecord }>;
  }): StudentImportValidationReport {
    this.assertAdmin(params.actor, params.schoolId);

    const parsedYear = academicYearSchema.safeParse(params.academicYear);
    if (!parsedYear.success) {
      throw new AuthServiceError(400, 'INVALID_YEAR', parsedYear.error.issues[0]?.message || 'Invalid academic year.');
    }

    const existingAdmissions = new Map<string, StoredStudentAdmission>();
    const usedUsernames = new Set<string>();
    for (const s of this.store.students.values()) {
      if (s.schoolId === params.schoolId) {
        existingAdmissions.set(s.admissionCode.toLowerCase(), s);
        usedUsernames.add(s.username.toLowerCase());
      }
    }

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
        parentMobile: normalizeIndianMobile(rec.data.parentMobile || '') || rec.data.parentMobile || '',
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

        generatedUsername = generateStudentUsername({
          fullName: parsed.data.fullName,
          admissionId: parsed.data.admissionId,
          existingUsernames: usedUsernames,
        });
        usedUsernames.add(generatedUsername.toLowerCase());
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
        parentMobile: parsed.success ? maskIndianMobile(parsed.data.parentMobile) : candidate.parentMobile,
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

  /**
   * Commits a previously validated import batch atomically.
   * Re-validates every row server-side before creating any student record,
   * auto-provisions hashed student accounts, links existing verified parents,
   * and writes an immutable audit log entry.
   */
  commitStudentImport(params: {
    actor: AuthSessionUser;
    schoolId: string;
    academicYear: string;
    fileName: string;
    records: Array<{ rowNumber: number; data: RawImportRecord }>;
  }): StudentImportCommitResult {
    const report = this.validateStudentImport(params);
    if (!report.canCommit) {
      throw new AuthServiceError(
        422,
        'IMPORT_VALIDATION_FAILED',
        `Import blocked: resolve ${report.errorCount} validation error(s) before committing.`
      );
    }

    const nowIso = new Date(this.now()).toISOString();
    const usedUsernames = new Set<string>(
      Array.from(this.store.students.values())
        .filter((s) => s.schoolId === params.schoolId)
        .map((s) => s.username.toLowerCase())
    );

    const provisionedStudents: StudentImportCommitResult['provisionedStudents'] = [];
    let linkedParentsCount = 0;

    for (const rec of params.records) {
      const parsed = studentImportRowSchema.parse({
        admissionId: rec.data.admissionId,
        fullName: rec.data.fullName,
        className: rec.data.className,
        sectionName: rec.data.sectionName,
        rollNumber: rec.data.rollNumber,
        parentMobile: normalizeIndianMobile(rec.data.parentMobile || '') || '',
        academicYear: rec.data.academicYear || params.academicYear,
        schoolId: rec.data.schoolId || undefined,
        parentName: rec.data.parentName || undefined,
        relationship: rec.data.relationship
          ? (rec.data.relationship.toLowerCase() as 'mother' | 'father' | 'guardian')
          : undefined,
      });

      const mobileBlindIndex = computeMobileBlindIndex(
        params.schoolId,
        toIndianE164(parsed.parentMobile)
      );
      const username = generateStudentUsername({
        fullName: parsed.fullName,
        admissionId: parsed.admissionId,
        existingUsernames: usedUsernames,
      });
      usedUsernames.add(username.toLowerCase());

      const studentId = generateRandomId('stu');
      const admission: StoredStudentAdmission = {
        studentId,
        schoolId: params.schoolId,
        admissionCode: parsed.admissionId,
        username,
        displayName: parsed.fullName,
        firstName: deriveFirstName(parsed.fullName),
        classId: deriveClassId(parsed.className, parsed.sectionName),
        className: parsed.className,
        sectionName: parsed.sectionName,
        rollNumber: parsed.rollNumber,
        academicYear: parsed.academicYear,
        parentMobileBlindIndex: mobileBlindIndex,
        parentMobileMasked: maskIndianMobile(parsed.parentMobile),
        parentName: parsed.parentName,
        relationship: parsed.relationship || 'guardian',
        isSyntheticDemo: Boolean(this.store.schools.get(params.schoolId)?.isDemoInstance),
        createdAtIso: nowIso,
      };

      this.store.students.set(studentId, admission);
      this.ensureStudentAccountProvisioned(admission, nowIso);

      // Auto-link if a verified parent account already exists for this school + mobileBlindIndex
      const existingParent = Array.from(this.store.users.values()).find(
        (u) =>
          u.schoolId === params.schoolId &&
          u.role === 'parent' &&
          u.mobileBlindIndex === mobileBlindIndex
      );
      if (existingParent) {
        const linkId = `${existingParent.uid}_${studentId}`;
        this.store.parentChildLinks.set(linkId, {
          id: linkId,
          schoolId: params.schoolId,
          parentId: existingParent.uid,
          parentUid: existingParent.uid,
          studentId,
          relationship: admission.relationship,
          verificationStatus: 'school_approved',
          approvedAt: nowIso.slice(0, 10),
        });
        linkedParentsCount += 1;
      }

      provisionedStudents.push({
        studentId,
        admissionId: admission.admissionCode,
        displayName: admission.displayName,
        username: admission.username,
        className: admission.className,
        sectionName: admission.sectionName,
      });
    }

    const batchId = generateRandomId('imp');
    const log = this.appendAuditLog({
      schoolId: params.schoolId,
      actorRole: params.actor.role,
      actorName: params.actor.displayName,
      action: 'Imported official student roster',
      entityType: 'student_import',
      summary: `Batch ${batchId} (${params.fileName}): imported ${provisionedStudents.length} student(s) for ${params.academicYear}; auto-linked ${linkedParentsCount} to existing parent accounts.`,
    });

    this.store.importBatches.set(batchId, {
      batchId,
      schoolId: params.schoolId,
      academicYear: params.academicYear,
      fileName: params.fileName,
      importedCount: provisionedStudents.length,
      linkedParentsCount,
      committedByUid: params.actor.uid,
      committedByName: params.actor.displayName,
      committedAtIso: nowIso,
      auditLogId: log.id,
    });

    return {
      batchId,
      schoolId: params.schoolId,
      academicYear: params.academicYear,
      importedCount: provisionedStudents.length,
      linkedParentsCount,
      committedAtIso: nowIso,
      auditLogId: log.id,
      provisionedStudents,
    };
  }

  listAuditLogs(actor: AuthSessionUser, schoolId: string): AuditLogEntry[] {
    this.assertAdmin(actor, schoolId);
    return this.store.auditLogs.filter((l) => l.schoolId === schoolId).slice(0, 100);
  }
}
