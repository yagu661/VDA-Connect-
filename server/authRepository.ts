import type {
  AuditLogEntry,
  ParentChildLink,
  StudentCredentialMeta,
  UserRole,
} from '../packages/types';
import type {
  StoredImportBatch,
  StoredOtpChallenge,
  StoredRegistrationToken,
  StoredSchoolRecord,
  StoredSessionRecord,
  StoredStudentAdmission,
  StoredUserAccount,
} from './authStore';

/**
 * VDA Connect — Phase 2B Authentication Repository Contract (Server Only)
 *
 * Abstracts atomic multi-school persistence operations so production runs strictly on
 * Firestore via Firebase Admin SDK (`FirestoreAuthRepository`) while local unit tests
 * and unconfigured previews can explicitly use `InMemoryAuthRepository`.
 */

export type ParentChildLinkRecord = ParentChildLink & { parentUid: string };

export interface AuditLogWithTimestamp extends AuditLogEntry {
  createdAtMs?: number;
}

export interface FailedLoginRecord {
  count: number;
  lockedUntilMs: number;
}

export interface AtomicResult<T> {
  ok: true;
  value: T;
}

export interface AtomicFailure<E extends string = string> {
  ok: false;
  code: E;
  statusCode: number;
  message: string;
}

export type AtomicOutcome<T, E extends string = string> = AtomicResult<T> | AtomicFailure<E>;

export interface ClaimInitialAdminInput {
  schoolId: string;
  account: StoredUserAccount;
  hasEnvOverride: boolean;
  auditLog: AuditLogWithTimestamp;
  session: StoredSessionRecord;
}

export interface CompleteParentRegistrationInput {
  tokenHash: string;
  nowMs: number;
  nowIso: string;
  parentUid: string;
  displayNameOverride?: string;
  parentPasswordHash: StoredUserAccount['passwordHash'];
  sessionTokenHash: string;
  sessionExpiresAtMs: number;
  auditLogId: string;
  auditTimestampLabel: string;
  buildStudentProvision: (student: StoredStudentAdmission) => {
    uid: string;
    passwordHash: StoredUserAccount['passwordHash'];
  };
}

export interface CompleteParentRegistrationOutput {
  parentAccount: StoredUserAccount;
  linkedStudents: StoredStudentAdmission[];
  session: StoredSessionRecord;
}

export interface CompletePasswordResetInput {
  tokenHash: string;
  nowMs: number;
  nowIso: string;
  newPasswordHash: StoredUserAccount['passwordHash'];
  auditLogId: string;
  auditTimestampLabel: string;
}

export interface ResetStudentPasswordInput {
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  actorSchoolId: string;
  studentId: string;
  nowIso: string;
  nowMs: number;
  newStudentUidIfMissing: string;
  newPasswordHash: StoredUserAccount['passwordHash'];
  auditLogId: string;
  auditTimestampLabel: string;
}

export interface ResetStudentPasswordOutput {
  student: StoredStudentAdmission;
  studentAccount: StoredUserAccount;
  meta: StudentCredentialMeta;
}

export interface CreateStaffAccountInput {
  account: StoredUserAccount;
  auditLog: AuditLogWithTimestamp;
}

export interface UpdateStaffAccountInput {
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  actorSchoolId: string;
  targetUid: string;
  patch: {
    role?: UserRole;
    isActive?: boolean;
    displayName?: string;
    firstName?: string;
    department?: string;
  };
  nowIso: string;
  nowMs: number;
  auditLogId: string;
  auditTimestampLabel: string;
  canManage: (target: StoredUserAccount) => boolean;
  canAssign: (target: StoredUserAccount, nextRole: UserRole) => boolean;
}

export interface CommitStudentImportRowInput {
  rowIndex: number;
  rowNumber?: number;
  rowId: string;
  admission: StoredStudentAdmission;
  provisionUserUid: string;
  provisionPasswordHash: StoredUserAccount['passwordHash'];
}

export interface CommitStudentImportInput {
  schoolId: string;
  academicYear: string;
  fileName: string;
  batchId: string;
  contentFingerprint?: string;
  leaseOwner?: string;
  committedByUid: string;
  committedByName: string;
  nowIso: string;
  nowMs: number;
  auditLogId: string;
  auditTimestampLabel: string;
  /** Optional non-production test hook to fail before committing a specific chunk index. */
  failBeforeChunkIndex?: number;
  rows: CommitStudentImportRowInput[];
}

export interface ImportJobFailureDetails {
  batch: StoredImportBatch;
  failedChunkIndex: number;
  failedRowsCount: number;
  failedRowNumbers: number[];
}

export interface CommitStudentImportOutput {
  batch: StoredImportBatch;
  linkedParentsCount: number;
  chunksCommitted: number;
  chunksSkipped: number;
  provisionedStudents: Array<{
    studentId: string;
    admissionId: string;
    displayName: string;
    username: string;
    className: string;
    sectionName: string;
  }>;
}

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
export const IMPORT_CHUNK_SIZE = 50; // <= 402 writes max per Firestore transaction (ceiling: 500)
export const IMPORT_LEASE_TTL_MS = 60 * 1000; // 60s lease to prevent concurrent resume races

export interface PageResult<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface StudentPageQuery {
  schoolId: string;
  classId?: string;
  sectionName?: string;
  academicYear?: string;
  search?: string;
  searchField?: 'name' | 'admissionCode';
  limit?: number;
  cursor?: string;
}

export interface StaffPageQuery {
  schoolId: string;
  role?: UserRole;
  isActive?: boolean;
  limit?: number;
  cursor?: string;
}

export interface AuditLogPageQuery {
  schoolId: string;
  entityType?: AuditLogEntry['entityType'];
  limit?: number;
  cursor?: string;
}

export interface ExistingAdmissionLockSummary {
  admissionCodeLower: string;
  studentId: string;
  parentMobileBlindIndex: string;
}

export interface LinkParentToStudentInput {
  schoolId: string;
  parentUid: string;
  studentId: string;
  relationship: 'mother' | 'father' | 'guardian';
  actorRole: UserRole;
  actorName: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface AuthRepository {
  // Schools
  listSchools(): Promise<StoredSchoolRecord[]>;
  getSchool(schoolId: string): Promise<StoredSchoolRecord | null>;
  hasSchool(schoolId: string): Promise<boolean>;

  // Bootstrap lock
  isBootstrapClaimed(schoolId: string): Promise<boolean>;
  hasAnyAdmin(schoolId: string): Promise<boolean>;
  claimInitialAdminAtomic(
    input: ClaimInitialAdminInput
  ): Promise<AtomicOutcome<{ account: StoredUserAccount; session: StoredSessionRecord }>>;

  // Users
  getUserByUid(uid: string, schoolId?: string): Promise<StoredUserAccount | null>;
  findParentByMobileIndex(
    schoolId: string,
    mobileBlindIndex: string
  ): Promise<StoredUserAccount | null>;
  findStudentByUsername(
    schoolId: string,
    usernameLower: string
  ): Promise<StoredUserAccount | null>;
  findStaffByEmail(
    schoolId: string,
    emailLower: string
  ): Promise<StoredUserAccount | null>;
  listStaffAccounts(schoolId: string): Promise<StoredUserAccount[]>;
  listStaffAccountsPaginated(query: StaffPageQuery): Promise<PageResult<StoredUserAccount>>;
  createStaffAccountAtomic(
    input: CreateStaffAccountInput
  ): Promise<AtomicOutcome<StoredUserAccount>>;
  updateStaffAccountAtomic(
    input: UpdateStaffAccountInput
  ): Promise<AtomicOutcome<StoredUserAccount>>;

  // Students & Parent-Child Links
  listStudentsByParentMobile(
    schoolId: string,
    mobileBlindIndex: string
  ): Promise<StoredStudentAdmission[]>;
  listStudentsBySchool(schoolId: string): Promise<StoredStudentAdmission[]>;
  listStudentsPaginated(query: StudentPageQuery): Promise<PageResult<StoredStudentAdmission>>;
  lookupExistingAdmissionsByCodes(
    schoolId: string,
    admissionCodesLower: string[]
  ): Promise<Map<string, ExistingAdmissionLockSummary>>;
  lookupExistingStudentUsernames(
    schoolId: string,
    usernamesLower: string[]
  ): Promise<Set<string>>;
  getStudent(studentId: string, schoolId?: string): Promise<StoredStudentAdmission | null>;
  getStudentCredentialMeta(
    studentId: string,
    schoolId?: string
  ): Promise<StudentCredentialMeta | null>;
  listApprovedParentLinks(
    schoolId: string,
    parentUid: string
  ): Promise<ParentChildLinkRecord[]>;
  listApprovedParentsForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentChildLinkRecord[]>;
  linkApprovedParentToStudentAtomic(
    input: LinkParentToStudentInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>>;
  getImportBatch(
    schoolId: string,
    batchId: string
  ): Promise<StoredImportBatch | null>;
  listImportBatches(
    schoolId: string,
    limit?: number
  ): Promise<StoredImportBatch[]>;
  commitStudentImportAtomic(
    input: CommitStudentImportInput
  ): Promise<
    | AtomicResult<CommitStudentImportOutput>
    | (AtomicFailure & { details?: ImportJobFailureDetails })
  >;

  // OTP Challenges & Single-Use Registration Tokens
  createOtpChallenge(challenge: StoredOtpChallenge): Promise<void>;
  getOtpChallenge(challengeId: string): Promise<StoredOtpChallenge | null>;
  /**
   * Executes an atomic read-modify-write on an OTP challenge.
   * NOTE: returning `{ next, registrationToken, result }` commits state mutations (e.g., attempt count,
   * wiping compromised secrets) EVEN when `result` represents a logical failure outcome.
   */
  mutateOtpChallengeAtomic<T>(
    challengeId: string,
    mutator: (current: StoredOtpChallenge | null) => {
      next?: StoredOtpChallenge | null;
      registrationToken?: StoredRegistrationToken;
      result: T;
    }
  ): Promise<T>;
  createRegistrationToken(token: StoredRegistrationToken): Promise<void>;
  consumeRegistrationTokenForParentRegistrationAtomic(
    input: CompleteParentRegistrationInput
  ): Promise<AtomicOutcome<CompleteParentRegistrationOutput>>;
  consumeRegistrationTokenForPasswordResetAtomic(
    input: CompletePasswordResetInput
  ): Promise<AtomicOutcome<{ parentAccount: StoredUserAccount }>>;

  // Sessions & Revocation
  createSession(session: StoredSessionRecord): Promise<void>;
  getSession(tokenHash: string): Promise<StoredSessionRecord | null>;
  deleteSession(tokenHash: string): Promise<void>;
  revokeAllUserSessionsAtomic(uid: string, schoolId: string): Promise<void>;

  // Student Password Reset
  resetStudentPasswordAtomic(
    input: ResetStudentPasswordInput
  ): Promise<AtomicOutcome<ResetStudentPasswordOutput>>;

  // Rate limits & Login Lockouts
  checkAndIncrementRateLimitAtomic(
    bucketKey: string,
    limit: number,
    windowMs: number,
    nowMs: number
  ): Promise<{ allowed: boolean; count: number }>;
  getFailedLogin(lockKey: string): Promise<FailedLoginRecord | null>;
  recordFailedLoginAtomic(
    lockKey: string,
    maxFailed: number,
    lockoutMs: number,
    nowMs: number
  ): Promise<FailedLoginRecord>;
  clearFailedLogin(lockKey: string): Promise<void>;

  // Audit logs
  appendAuditLog(entry: AuditLogWithTimestamp): Promise<AuditLogEntry>;
  listAuditLogs(schoolId: string, limit?: number): Promise<AuditLogEntry[]>;
  listAuditLogsPaginated(query: AuditLogPageQuery): Promise<PageResult<AuditLogEntry>>;

  // Non-production synthetic demo seed helper (idempotent)
  seedSyntheticDemo?(): Promise<void>;
}
