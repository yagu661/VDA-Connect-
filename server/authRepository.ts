import type {
  AcademicYearStatus,
  AssessmentDTO,
  AssessmentHistoryEntryDTO,
  AssessmentMarkEntryDTO,
  AssessmentStatus,
  AssessmentTermId,
  AuditLogEntry,
  CalendarEventDTO,
  CalendarEventStatus,
  CalendarEventType,
  CorrectionRequestStatus,
  GradingConfigDTO,
  HomeworkDTO,
  HomeworkHistoryEntryDTO,
  HomeworkStatus,
  NotificationPreferences,
  ParentHomeworkTrackingDTO,
  ParentChildLink,
  PersistedNotificationDTO,
  ReportCardDTO,
  ReportCardStatus,
  ResultCorrectionRequestDTO,
  ScheduleConfigDTO,
  StaffAccountStatus,
  StudentCredentialMeta,
  StudentEnrollmentStatus,
  StudentHistoryEventType,
  TimetableDTO,
  TimetableHistoryEntryDTO,
  UserRole,
} from '../packages/types';
import type {
  StoredAcademicYear,
  StoredClassSection,
  StoredImportBatch,
  StoredOtpChallenge,
  StoredRegistrationToken,
  StoredSchoolRecord,
  StoredSessionRecord,
  StoredStudentAdmission,
  StoredStudentHistoryEvent,
  StoredSubject,
  StoredTeacherAssignment,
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
    accountStatus?: StaffAccountStatus;
    statusReason?: string;
    displayName?: string;
    firstName?: string;
    department?: string;
    employeeCode?: string;
    qualification?: string;
    contactMasked?: string;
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

export interface AcquireImportLeaseInput {
  schoolId: string;
  batchId: string;
  contentFingerprint: string;
  leaseOwner: string;
  nowMs?: number;
  nowIso?: string;
}

export type AcquireImportLeaseResult =
  | { kind: 'not_found' }
  | {
      kind: 'acquired';
      batch: StoredImportBatch;
      previousStatus: StoredImportBatch['status'];
    }
  | { kind: 'already_completed'; batch: StoredImportBatch }
  | {
      kind: 'error';
      code: string;
      statusCode: number;
      message: string;
      batch?: StoredImportBatch;
    };

export interface ReleaseImportLeaseInput {
  schoolId: string;
  batchId: string;
  leaseOwner: string;
  previousStatus: StoredImportBatch['status'];
  nowIso?: string;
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
  enrollmentStatus?: StudentEnrollmentStatus;
  search?: string;
  searchField?: 'name' | 'admissionCode';
  limit?: number;
  cursor?: string;
}

export interface StaffPageQuery {
  schoolId: string;
  role?: UserRole;
  isActive?: boolean;
  accountStatus?: StaffAccountStatus;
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
  actorUid?: string;
  actorRole: UserRole;
  actorName: string;
  historyEventId?: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface RevokeParentLinkInput {
  schoolId: string;
  linkId: string;
  reason: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  historyEventId: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface ParentPageQuery {
  schoolId: string;
  isActive?: boolean;
  accountStatus?: 'active' | 'suspended' | 'deactivated';
  limit?: number;
  cursor?: string;
}

export interface UpdateParentAccountStatusInput {
  schoolId: string;
  parentUid: string;
  accountStatus: 'active' | 'suspended' | 'deactivated';
  statusReason: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface ApproveParentLinkInput {
  schoolId: string;
  linkId: string;
  note?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  historyEventId: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface UpdateSchoolProfileInput {
  schoolId: string;
  patch: Partial<
    Pick<
      StoredSchoolRecord,
      | 'name'
      | 'shortName'
      | 'motto'
      | 'location'
      | 'timezone'
      | 'contactEmail'
      | 'contactPhone'
      | 'address'
      | 'logoUrl'
      | 'academicSettings'
      | 'academicYear'
      | 'activeAcademicYearId'
    >
  >;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface CreateAcademicYearInput {
  year: StoredAcademicYear;
  actorRole: UserRole;
  actorName: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowMs: number;
}

export interface UpdateAcademicYearInput {
  schoolId: string;
  yearId: string;
  patch: {
    label?: string;
    startDateIso?: string;
    endDateIso?: string;
    status?: AcademicYearStatus;
  };
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface CreateStudentAtomicInput {
  admission: StoredStudentAdmission;
  provisionUserUid: string;
  provisionPasswordHash: StoredUserAccount['passwordHash'];
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  historyEventId: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface UpdateStudentOfficialInput {
  schoolId: string;
  studentId: string;
  patch: {
    admissionCode?: string;
    displayName?: string;
    firstName?: string;
    classId?: string;
    className?: string;
    sectionName?: string;
    rollNumber?: number;
    academicYear?: string;
    parentMobileBlindIndex?: string;
    parentMobileMasked?: string;
    parentName?: string;
    relationship?: 'mother' | 'father' | 'guardian';
    admissionDateIso?: string;
  };
  correctionReason: string;
  idempotencyKey?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  historyEventId: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface StudentLifecycleTransitionInput {
  schoolId: string;
  studentId: string;
  action: 'transfer' | 'withdraw' | 'graduate' | 'reactivate';
  effectiveDateIso: string;
  reason: string;
  transferDestinationSchool?: string;
  idempotencyKey?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  historyEventId: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface ReassignStudentsClassInput {
  schoolId: string;
  studentIds: string[];
  targetClassId: string;
  targetClassName: string;
  targetSectionName: string;
  targetAcademicYear: string;
  reason: string;
  idempotencyKey?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  historyEventIdFactory: (studentId: string) => string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export interface StudentHistoryPageQuery {
  schoolId: string;
  studentId: string;
  limit?: number;
  cursor?: string;
}

export interface UpsertTeacherAssignmentsInput {
  schoolId: string;
  teacherUid: string;
  assignments: StoredTeacherAssignment[];
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  auditLogId: string;
  auditTimestampLabel: string;
  nowIso: string;
  nowMs: number;
}

export type StudentHistoryEventTypeAlias = StudentHistoryEventType;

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
  acquireImportLeaseAtomic(
    input: AcquireImportLeaseInput
  ): Promise<AcquireImportLeaseResult>;
  releaseImportLeaseAtomic(
    input: ReleaseImportLeaseInput
  ): Promise<void>;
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

  // Phase 2C — School Profile, Academic Years, Classes (hotspot-free counts), Subjects
  updateSchoolProfileAtomic(
    input: UpdateSchoolProfileInput
  ): Promise<AtomicOutcome<StoredSchoolRecord>>;
  listAcademicYears(schoolId: string): Promise<StoredAcademicYear[]>;
  getAcademicYear(schoolId: string, yearId: string): Promise<StoredAcademicYear | null>;
  createAcademicYearAtomic(
    input: CreateAcademicYearInput
  ): Promise<AtomicOutcome<StoredAcademicYear>>;
  updateAcademicYearAtomic(
    input: UpdateAcademicYearInput
  ): Promise<AtomicOutcome<StoredAcademicYear>>;

  listClasses(schoolId: string, academicYearId?: string): Promise<StoredClassSection[]>;
  getClass(schoolId: string, classId: string): Promise<StoredClassSection | null>;
  saveClassAtomic(
    schoolId: string,
    cls: StoredClassSection,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<StoredClassSection>>;
  countActiveStudentsInClass(params: {
    schoolId: string;
    academicYear: string;
    classId: string;
    sectionName: string;
  }): Promise<number>;

  listSubjects(schoolId: string): Promise<StoredSubject[]>;
  getSubject(schoolId: string, subjectId: string): Promise<StoredSubject | null>;
  saveSubjectAtomic(
    schoolId: string,
    subject: StoredSubject,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<StoredSubject>>;

  // Phase 2C — Teacher Assignments
  listTeacherAssignments(
    schoolId: string,
    teacherUid: string
  ): Promise<StoredTeacherAssignment[]>;
  replaceTeacherAssignmentsAtomic(
    input: UpsertTeacherAssignmentsInput
  ): Promise<AtomicOutcome<StoredTeacherAssignment[]>>;

  // Phase 2C — Official Student Create, Audited Corrections, Lifecycle, Bulk Reassign & History
  createStudentAtomic(
    input: CreateStudentAtomicInput
  ): Promise<AtomicOutcome<StoredStudentAdmission>>;
  updateStudentOfficialAtomic(
    input: UpdateStudentOfficialInput
  ): Promise<AtomicOutcome<{ student: StoredStudentAdmission; historyEvent: StoredStudentHistoryEvent }>>;
  transitionStudentLifecycleAtomic(
    input: StudentLifecycleTransitionInput
  ): Promise<AtomicOutcome<{ student: StoredStudentAdmission; historyEvent: StoredStudentHistoryEvent }>>;
  reassignStudentsClassAtomic(
    input: ReassignStudentsClassInput
  ): Promise<AtomicOutcome<{ updatedCount: number; skippedAlreadyApplied: number }>>;
  listStudentHistoryPaginated(
    query: StudentHistoryPageQuery
  ): Promise<PageResult<StoredStudentHistoryEvent>>;

  // Phase 2C — Parent Link Management (including revoked history)
  listAllParentsForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentChildLinkRecord[]>;
  revokeParentLinkAtomic(
    input: RevokeParentLinkInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>>;

  // Phase 2C-2 — Parent Directory, Status Lifecycle & Link Approval
  listParentsPaginated(query: ParentPageQuery): Promise<PageResult<StoredUserAccount>>;
  listAllLinksForParent(schoolId: string, parentUid: string): Promise<ParentChildLinkRecord[]>;
  updateParentAccountStatusAtomic(
    input: UpdateParentAccountStatusInput
  ): Promise<AtomicOutcome<StoredUserAccount>>;
  approveParentLinkAtomic(
    input: ApproveParentLinkInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>>;

  // Phase 2C — Explicit staff session revocation helper
  revokeStaffSessionsWithAudit(params: {
    schoolId: string;
    targetUid: string;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<{ revoked: true }>>;

  // Phase 3A — Schedule Configs, Timetables, Revision History, Calendar Events & Notifications
  getScheduleConfig(schoolId: string, academicYearId: string): Promise<ScheduleConfigDTO | null>;
  saveScheduleConfigAtomic(
    config: ScheduleConfigDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<ScheduleConfigDTO>>;

  listTimetables(schoolId: string, academicYearId?: string): Promise<TimetableDTO[]>;
  getTimetable(schoolId: string, classId: string): Promise<TimetableDTO | null>;
  saveTimetableAtomic(params: {
    timetable: TimetableDTO;
    historyEntry: TimetableHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<TimetableDTO>>;
  listTimetableHistory(
    schoolId: string,
    classId: string,
    limit?: number
  ): Promise<TimetableHistoryEntryDTO[]>;

  listCalendarEvents(params: {
    schoolId: string;
    academicYearId?: string;
    status?: CalendarEventStatus;
    eventType?: CalendarEventType;
  }): Promise<CalendarEventDTO[]>;
  getCalendarEvent(schoolId: string, eventId: string): Promise<CalendarEventDTO | null>;
  saveCalendarEventAtomic(
    event: CalendarEventDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<CalendarEventDTO>>;
  deleteCalendarEventAtomic(
    schoolId: string,
    eventId: string,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<{ deleted: true }>>;

  // Phase 3A — Deduplicated Notifications & User Notification Preferences
  listApprovedParentsForClasses(
    schoolId: string,
    classIds: string[]
  ): Promise<Array<{ parentUid: string; studentIds: string[] }>>;
  getNotificationPreferences(
    schoolId: string,
    uid: string
  ): Promise<NotificationPreferences | null>;
  saveNotificationPreferences(
    schoolId: string,
    uid: string,
    prefs: NotificationPreferences
  ): Promise<NotificationPreferences>;
  createNotificationsDeduplicated(
    notifications: PersistedNotificationDTO[]
  ): Promise<{ createdCount: number; skippedDuplicates: number }>;
  listNotificationsForUser(
    schoolId: string,
    recipientUid: string,
    limit?: number
  ): Promise<PersistedNotificationDTO[]>;
  markNotificationRead(
    schoolId: string,
    recipientUid: string,
    notificationId: string,
    readAtIso: string
  ): Promise<PersistedNotificationDTO | null>;

  // Phase 3B — Homework & Assignments, Revision History, Tracking & Secure Attachment Blobs
  listHomework(params: {
    schoolId: string;
    classId?: string;
    classIds?: string[];
    subjectId?: string;
    teacherUid?: string;
    status?: HomeworkStatus;
    statuses?: HomeworkStatus[];
    limit?: number;
  }): Promise<HomeworkDTO[]>;
  getHomework(schoolId: string, homeworkId: string): Promise<HomeworkDTO | null>;
  saveHomeworkAtomic(params: {
    homework: HomeworkDTO;
    historyEntry: HomeworkHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<HomeworkDTO>>;
  listHomeworkHistory(
    schoolId: string,
    homeworkId: string,
    limit?: number
  ): Promise<HomeworkHistoryEntryDTO[]>;
  saveHomeworkAttachmentBlob(params: {
    schoolId: string;
    attachmentId: string;
    homeworkId: string;
    mimeType: string;
    bytes: Buffer;
  }): Promise<void>;
  getHomeworkAttachmentBlob(
    schoolId: string,
    attachmentId: string
  ): Promise<Buffer | null>;
  deleteHomeworkAttachmentBlob(schoolId: string, attachmentId: string): Promise<void>;
  upsertHomeworkTracking(
    schoolId: string,
    tracking: ParentHomeworkTrackingDTO
  ): Promise<ParentHomeworkTrackingDTO>;
  listHomeworkTrackingForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentHomeworkTrackingDTO[]>;
  getHomeworkTracking(
    schoolId: string,
    studentId: string,
    homeworkId: string
  ): Promise<ParentHomeworkTrackingDTO | null>;

  // Phase 3C — Grading Config, Assessments, Marks, History, Corrections & Report Cards
  getGradingConfig(schoolId: string, academicYearId: string): Promise<GradingConfigDTO | null>;
  saveGradingConfigAtomic(
    config: GradingConfigDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<GradingConfigDTO>>;

  listAssessments(params: {
    schoolId: string;
    academicYearId?: string;
    termId?: AssessmentTermId;
    classId?: string;
    classIds?: string[];
    subjectId?: string;
    teacherUid?: string;
    status?: AssessmentStatus;
    limit?: number;
  }): Promise<AssessmentDTO[]>;
  getAssessment(schoolId: string, assessmentId: string): Promise<AssessmentDTO | null>;
  saveAssessmentAtomic(params: {
    assessment: AssessmentDTO;
    historyEntry: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<AssessmentDTO>>;
  listAssessmentHistory(
    schoolId: string,
    assessmentId: string,
    limit?: number
  ): Promise<AssessmentHistoryEntryDTO[]>;

  listMarksForAssessment(
    schoolId: string,
    assessmentId: string
  ): Promise<AssessmentMarkEntryDTO[]>;
  listMarksForStudent(
    schoolId: string,
    studentId: string
  ): Promise<AssessmentMarkEntryDTO[]>;
  saveAssessmentMarksAtomic(params: {
    assessment: AssessmentDTO;
    entries: AssessmentMarkEntryDTO[];
    historyEntry: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<AssessmentDTO>>;

  createResultCorrectionAtomic(
    request: ResultCorrectionRequestDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<ResultCorrectionRequestDTO>>;
  getResultCorrection(
    schoolId: string,
    requestId: string
  ): Promise<ResultCorrectionRequestDTO | null>;
  listResultCorrections(params: {
    schoolId: string;
    status?: CorrectionRequestStatus;
    requestedByUid?: string;
    limit?: number;
  }): Promise<ResultCorrectionRequestDTO[]>;
  resolveResultCorrectionAtomic(params: {
    request: ResultCorrectionRequestDTO;
    updatedAssessment?: AssessmentDTO;
    updatedMark?: AssessmentMarkEntryDTO;
    historyEntry?: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<ResultCorrectionRequestDTO>>;

  saveReportCardAtomic(params: {
    reportCard: ReportCardDTO;
    pdfBytes?: Buffer;
    supersededIds?: string[];
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<ReportCardDTO>>;
  getReportCard(schoolId: string, reportCardId: string): Promise<ReportCardDTO | null>;
  listReportCards(params: {
    schoolId: string;
    classId?: string;
    termId?: AssessmentTermId;
    studentId?: string;
    studentIds?: string[];
    status?: ReportCardStatus;
    limit?: number;
  }): Promise<ReportCardDTO[]>;
  getReportCardPdfBlob(schoolId: string, reportCardId: string): Promise<Buffer | null>;

  // Non-production synthetic demo seed helper (idempotent)
  seedSyntheticDemo?(): Promise<void>;
}
