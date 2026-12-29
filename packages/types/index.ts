/**
 * VDA Connect — Shared Multi-School Domain Types
 * Every school-owned record carries `schoolId` for strict tenant isolation.
 */

export type UserRole =
  | 'super_admin'
  | 'school_admin'
  | 'teacher'
  | 'student'
  | 'parent'
  | 'accountant';

export type PreviewRole = 'student' | 'parent' | 'teacher' | 'school_admin';

export type ThemeMode = 'light' | 'dark';

export interface School {
  id: string;
  name: string;
  shortName: string;
  motto: string;
  location: string;
  emblemAssetPath: string;
  isDemoInstance: boolean;
  academicYearLabel: string;
  timezone: string;
}

export interface UserProfile {
  id: string;
  schoolId: string;
  role: UserRole;
  displayName: string;
  firstName: string;
  email?: string;
  phoneNumber?: string;
  avatarInitials: string;
  isActive: boolean;
  isSyntheticDemo: true;
  createdAt: string;
}

export interface StudentRecord {
  id: string;
  schoolId: string;
  userId: string;
  admissionCode: string;
  username: string;
  displayName: string;
  firstName: string;
  classId: string;
  className: string;
  sectionName: string;
  rollNumber: number;
  houseName?: string;
  attendanceRatePercent: number;
  presentDays: number;
  totalSchoolDays: number;
  /** Credentials are never stored in plaintext in production; preview placeholder only. */
  credentialPreviewHint: {
    issuedBySchool: boolean;
    studentCanResetPassword: false;
    lastResetLabel: string;
  };
  isSyntheticDemo: true;
}

export interface ParentRecord {
  id: string;
  schoolId: string;
  userId: string;
  displayName: string;
  firstName: string;
  registeredMobileMasked: string;
  mobileVerified: boolean;
  linkedStudentIds: string[];
  isSyntheticDemo: true;
}

export interface ParentChildLink {
  id: string;
  schoolId: string;
  parentId: string;
  studentId: string;
  relationship: 'mother' | 'father' | 'guardian';
  verificationStatus: 'school_approved' | 'pending_review' | 'revoked';
  approvedAt?: string;
  revokedAtIso?: string;
  revokedByUid?: string;
  revokeReason?: string;
}

export interface TeacherRecord {
  id: string;
  schoolId: string;
  userId: string;
  displayName: string;
  firstName: string;
  employeeCode: string;
  primaryDepartment: string;
  assignedClasses: Array<{
    classId: string;
    className: string;
    sectionName: string;
    subjectName: string;
    studentCount: number;
  }>;
  isSyntheticDemo: true;
}

export interface TimetableSlot {
  id: string;
  schoolId: string;
  classId: string;
  dayOfWeek: 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat';
  periodNumber: number;
  startTime: string;
  endTime: string;
  subjectName: string;
  teacherName: string;
  roomLabel: string;
}

export interface HomeworkItem {
  id: string;
  schoolId: string;
  classId: string;
  studentId?: string;
  subjectName: string;
  title: string;
  instructions: string;
  dueDateIso: string;
  dueLabel: string;
  status: 'pending' | 'submitted' | 'reviewed';
  assignedByTeacher: string;
}

export interface ExamSchedule {
  id: string;
  schoolId: string;
  examTitle: string;
  subjectName: string;
  className: string;
  /** Must be entered and verified by an authorized school administrator. */
  examDateIso: string;
  startTimeLabel: string;
  durationMinutes: number;
  isAdminVerified: boolean;
  verifiedByRole?: 'school_admin' | 'super_admin';
}

export interface ProgressSeriesPoint {
  label: string;
  scorePercent: number;
  classAveragePercent: number;
  attendancePercent: number;
}

export interface NoticeItem {
  id: string;
  schoolId: string;
  title: string;
  summary: string;
  category: 'academic' | 'event' | 'holiday' | 'administrative';
  publishedDateIso: string;
  audience: UserRole[];
  isPinned?: boolean;
}

export type NotificationCategory =
  | 'greeting'
  | 'exam_countdown'
  | 'homework'
  | 'attendance'
  | 'results'
  | 'timetable'
  | 'fee_reminder'
  | 'announcement'
  | 'event';

export interface NotificationItem {
  id: string;
  schoolId: string;
  recipientUserId: string;
  recipientRole: UserRole;
  category: NotificationCategory;
  title: string;
  body: string;
  createdAtIso: string;
  timeLabel: string;
  isRead: boolean;
  destinationRoute: string;
  relatedStudentId?: string;
  isExamCountdownVerified?: boolean;
  isSyntheticDemo: true;
}

export interface NotificationPreferences {
  pushEnabledPlanned: boolean;
  greetingsEnabled: boolean;
  examCountdownsEnabled: boolean;
  homeworkRemindersEnabled: boolean;
  attendanceUpdatesEnabled: boolean;
  feeRemindersEnabled: boolean;
  timetableUpdatesEnabled?: boolean;
  calendarEventsEnabled?: boolean;
  resultsUpdatesEnabled?: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string; // "21:30"
  quietHoursEnd: string;   // "06:30"
  countdownIntervalsDays: number[]; // e.g., [30, 14, 7, 3, 1]
}

export interface FeeSummaryPreview {
  schoolId: string;
  studentId: string;
  termLabel: string;
  totalDueInr: number;
  paidInr: number;
  outstandingInr: number;
  nextDueDateLabel: string;
  isPaymentProcessingEnabled: false;
  lastReceiptCode?: string;
}

export interface AuditLogEntry {
  id: string;
  schoolId: string;
  actorRole: UserRole;
  actorName: string;
  action: string;
  entityType:
    | 'attendance'
    | 'fees'
    | 'exam_schedule'
    | 'parent_link'
    | 'notice'
    | 'role'
    | 'auth'
    | 'student_import'
    | 'credential_reset'
    | 'account_status'
    | 'school_settings'
    | 'academic_year'
    | 'class_structure'
    | 'student_profile'
    | 'student_lifecycle'
    | 'teacher_assignment'
    | 'timetable'
    | 'calendar_event'
    | 'homework'
    | 'assessment'
    | 'report_card'
    | 'grading_config'
    | 'fee_structure'
    | 'fee_assignment'
    | 'invoice'
    | 'payment'
    | 'concession'
    | 'late_fee'
    | 'refund'
    | 'receipt'
    | 'finance_settings';
  timestampLabel: string;
  summary: string;
}

/** Phase 2A — Authentication, Provisioning & Account Management Types */

export type OtpDeliveryStatus =
  | 'sent'
  | 'provider_not_configured'
  | 'rate_limited'
  | 'error';

export type OtpChallengePurpose = 'parent_registration' | 'password_reset';

export interface AuthSessionUser {
  uid: string;
  schoolId: string;
  role: UserRole;
  displayName: string;
  firstName: string;
  email?: string;
  username?: string;
  mobileMasked?: string;
  isActive: boolean;
  isSyntheticDemo: boolean;
  studentId?: string;
  linkedStudentIds?: string[];
}

export interface ParentRegistrationInitResponse {
  challengeId: string;
  deliveryStatus: OtpDeliveryStatus;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
  maxAttempts: number;
  message: string;
  smsConfigured: boolean;
}

export interface OtpVerifyResponse {
  verified: true;
  registrationToken: string;
  expiresInSeconds: number;
  message: string;
}

export interface ParentRegistrationCompleteResponse {
  user: AuthSessionUser;
  accessToken: string;
  linkedStudentCount: number;
  linkedStudents: Array<{
    studentId: string;
    displayName: string;
    className: string;
    sectionName: string;
    admissionCode: string;
    username: string;
  }>;
  message: string;
}

export interface OneTimeStudentCredential {
  studentId: string;
  studentName: string;
  admissionCode: string;
  username: string;
  /** Generated strictly with CSPRNG and returned once in memory; never persisted in plaintext. */
  oneTimePassword: string;
  generatedAtIso: string;
  studentCanChangePassword: false;
  notice: string;
}

export interface StudentCredentialMeta {
  studentId: string;
  schoolId: string;
  username: string;
  passwordHashAlgorithm: 'scrypt';
  studentCanChangePassword: false;
  parentManagedOnly: true;
  /** False until an authenticated approved parent explicitly issues/rotates the one-time password. */
  initialCredentialIssued?: boolean;
  resetCount: number;
  lastResetAtIso?: string;
  lastResetByUid?: string;
  updatedAtIso: string;
}

export type StaffAccountStatus = 'active' | 'suspended' | 'deactivated';

export interface StaffAccountSummary {
  uid: string;
  schoolId: string;
  role: UserRole;
  displayName: string;
  firstName: string;
  email: string;
  employeeCode?: string;
  department?: string;
  qualification?: string;
  contactMasked?: string;
  accountStatus: StaffAccountStatus;
  statusReason?: string;
  isActive: boolean;
  createdAtIso: string;
  updatedAtIso?: string;
  isSyntheticDemo: boolean;
}

export interface StudentImportRow {
  rowNumber: number;
  admissionId: string;
  fullName: string;
  className: string;
  sectionName: string;
  rollNumber: number;
  parentMobile: string;
  academicYear: string;
  schoolId?: string;
  parentName?: string;
  relationship?: 'mother' | 'father' | 'guardian';
}

export type ImportIssueSeverity = 'error' | 'warning';

export interface StudentImportIssue {
  rowNumber: number;
  field: string;
  severity: ImportIssueSeverity;
  code:
    | 'INVALID_FIELD'
    | 'DUPLICATE_ADMISSION_IN_FILE'
    | 'DUPLICATE_ADMISSION_EXISTING'
    | 'CONFLICTING_PARENT_MOBILE'
    | 'SCHOOL_MISMATCH'
    | 'ACADEMIC_YEAR_MISMATCH';
  message: string;
}

export interface StudentImportValidationReport {
  schoolId: string;
  academicYear: string;
  fileName: string;
  totalRows: number;
  validRowsCount: number;
  errorCount: number;
  warningCount: number;
  canCommit: boolean;
  previewRows: Array<
    StudentImportRow & {
      generatedUsername: string;
      status: 'valid' | 'warning' | 'error';
      issues: StudentImportIssue[];
    }
  >;
  issues: StudentImportIssue[];
}

export type ImportJobStatus =
  | 'pending'
  | 'processing'
  | 'partially_completed'
  | 'completed'
  | 'failed';

export interface StudentImportJobSummary {
  importId: string;
  batchId: string;
  schoolId: string;
  academicYear: string;
  fileName: string;
  contentFingerprint: string;
  status: ImportJobStatus;
  totalRows: number;
  totalChunks: number;
  chunkSize: number;
  importedCount: number;
  failedRowsCount: number;
  remainingRowsCount: number;
  linkedParentsCount: number;
  committedChunks: number[];
  lastCommittedChunkIndex: number;
  currentChunkIndex: number;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  lastErrorChunkIndex?: number;
  failedRowNumbers?: number[];
  createdAtIso: string;
  updatedAtIso: string;
  auditLogId: string;
}

export interface StudentImportCommitResult {
  importId: string;
  batchId: string;
  schoolId: string;
  academicYear: string;
  status: ImportJobStatus;
  contentFingerprint: string;
  totalRows: number;
  importedCount: number;
  failedRowsCount: number;
  remainingRowsCount: number;
  lastCommittedChunkIndex: number;
  totalChunks: number;
  linkedParentsCount: number;
  committedAtIso: string;
  auditLogId: string;
  chunksCommitted?: number;
  chunksSkipped?: number;
  provisionedStudents: Array<{
    studentId: string;
    admissionId: string;
    displayName: string;
    username: string;
    className: string;
    sectionName: string;
  }>;
}

/** Signature Opening-Book Loader lifecycle states */
export type BookLoaderPhase =
  | 'idle'
  | 'opening'
  | 'looping'
  | 'finishing_cycle'
  | 'closing'
  | 'done'
  | 'error';

export type BookLoaderSize = 'sm' | 'md' | 'fullscreen';

export type AppSectionId =
  | 'overview'
  | 'auth'
  | 'notifications'
  | 'motion_lab'
  | 'design_system'
  | 'architecture';

/** Phase 2C — School Administration, Academic Structure & Student Lifecycle Types */

export type AcademicYearStatus = 'draft' | 'active' | 'archived';

export type StudentEnrollmentStatus = 'active' | 'transferred' | 'withdrawn' | 'graduated';

export type StudentHistoryEventType =
  | 'created'
  | 'profile_corrected'
  | 'class_reassigned'
  | 'transferred'
  | 'withdrawn'
  | 'graduated'
  | 'reactivated'
  | 'parent_linked'
  | 'parent_revoked'
  | 'credential_issued'
  | 'credential_reset';

export interface SchoolAcademicSettingsDTO {
  schoolCode?: string;
  gradingScale?: string;
  workingDaysPerWeek?: number;
  defaultClassCapacity?: number;
}

export interface SchoolProfileDTO {
  id: string;
  name: string;
  shortName: string;
  academicYear: string;
  activeAcademicYearId?: string;
  motto?: string;
  location?: string;
  timezone?: string;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
  logoUrl?: string;
  academicSettings?: SchoolAcademicSettingsDTO;
  isDemoInstance: boolean;
  updatedAtIso?: string;
  updatedByUid?: string;
}

export interface AcademicYearDTO {
  id: string;
  schoolId: string;
  label: string;
  startDateIso: string;
  endDateIso: string;
  status: AcademicYearStatus;
  isDefault: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  updatedByUid?: string;
}

export interface ClassSectionDTO {
  id: string;
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  gradeName: string;
  sectionName: string;
  displayName: string;
  classTeacherUid?: string;
  capacity?: number;
  isActive: boolean;
  /** Exact active count computed on demand via indexed count() aggregation (never stored on hot doc). */
  activeStudentCount?: number;
  createdAtIso: string;
  updatedAtIso: string;
  updatedByUid?: string;
}

export interface SubjectDTO {
  id: string;
  schoolId: string;
  name: string;
  code: string;
  department?: string;
  academicYearId?: string;
  classIds?: string[];
  isElective?: boolean;
  combinationGroup?: string;
  isActive: boolean;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface TeacherAssignmentDTO {
  id: string;
  schoolId: string;
  teacherUid: string;
  classId: string;
  academicYearId: string;
  sectionName: string;
  classDisplayName?: string;
  subjectIds: string[];
  isClassTeacher: boolean;
  isActive: boolean;
  updatedAtIso: string;
  updatedByUid?: string;
}

export interface StudentSummaryDTO {
  studentId: string;
  schoolId: string;
  admissionCode: string;
  username: string;
  displayName: string;
  firstName: string;
  classId: string;
  className: string;
  sectionName: string;
  rollNumber: number;
  academicYear: string;
  enrollmentStatus: StudentEnrollmentStatus;
  parentMobileMasked: string;
  parentName?: string;
  relationship: 'mother' | 'father' | 'guardian';
  admissionDateIso?: string;
  exitDateIso?: string;
  transferDestinationSchool?: string;
  exitReason?: string;
  lastCorrectionReason?: string;
  initialCredentialIssued?: boolean;
  credentialResetCount?: number;
  isSyntheticDemo: boolean;
  createdAtIso: string;
  updatedAtIso?: string;
}

export interface StudentHistoryEventDTO {
  id: string;
  schoolId: string;
  studentId: string;
  eventType: StudentHistoryEventType;
  reason: string;
  changedFields: string[];
  before?: Record<string, string | number | boolean | null>;
  after?: Record<string, string | number | boolean | null>;
  idempotencyKey?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  createdAtIso: string;
}

export interface StudentParentLinkDTO extends ParentChildLink {
  parentUid: string;
  parentDisplayName?: string;
  parentMobileMasked?: string;
  parentIsActive?: boolean;
}

export interface ParentDirectoryItemDTO {
  uid: string;
  schoolId: string;
  displayName: string;
  firstName: string;
  mobileMasked: string;
  isActive: boolean;
  accountStatus: StaffAccountStatus;
  statusReason?: string;
  linkedStudentCount: number;
  approvedLinkCount: number;
  pendingLinkCount: number;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface ParentDetailLinkedStudentDTO {
  linkId: string;
  studentId: string;
  admissionCode: string;
  studentDisplayName: string;
  classId: string;
  className: string;
  sectionName: string;
  rollNumber: number;
  academicYear: string;
  enrollmentStatus: StudentEnrollmentStatus;
  relationship: 'mother' | 'father' | 'guardian';
  verificationStatus: ParentChildLink['verificationStatus'];
  approvedAt?: string;
  revokedAtIso?: string;
  revokeReason?: string;
}

export interface ParentDetailDTO {
  parent: ParentDirectoryItemDTO;
  linkedStudents: ParentDetailLinkedStudentDTO[];
}

export interface TeacherWorkspaceProfileDTO {
  uid: string;
  schoolId: string;
  schoolName: string;
  displayName: string;
  firstName: string;
  email?: string;
  employeeCode?: string;
  department?: string;
  qualification?: string;
  activeAssignmentCount: number;
}

export interface TeacherWorkspaceAssignmentDTO {
  assignmentId: string;
  classId: string;
  classDisplayName: string;
  gradeName: string;
  sectionName: string;
  academicYearId: string;
  academicYearLabel: string;
  isClassTeacher: boolean;
  activeStudentCount: number;
  subjects: Array<{ id: string; name: string; code: string }>;
}

export interface TeacherClassDetailDTO {
  classId: string;
  displayName: string;
  gradeName: string;
  sectionName: string;
  academicYearId: string;
  academicYearLabel: string;
  isClassTeacher: boolean;
  activeStudentCount: number;
  subjects: Array<{ id: string; name: string; code: string }>;
}

export interface TeacherClassStudentRowDTO {
  studentId: string;
  admissionCode: string;
  displayName: string;
  rollNumber: number;
  classId: string;
  className: string;
  sectionName: string;
  academicYear: string;
  enrollmentStatus: StudentEnrollmentStatus;
}

export interface StudentSelfProfileDTO {
  studentId: string;
  schoolId: string;
  schoolName: string;
  admissionCode: string;
  username: string;
  displayName: string;
  firstName: string;
  classId: string;
  className: string;
  sectionName: string;
  rollNumber: number;
  academicYear: string;
  enrollmentStatus: StudentEnrollmentStatus;
  studentCanChangePassword: false;
  passwordPolicyNotice: string;
}

/** Phase 3A — Timetable & Academic Calendar Types */

export type DayOfWeek = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat';

export interface PeriodSlotDTO {
  periodNumber: number;
  label: string;
  startTime: string; // "HH:MM" 24-hour
  endTime: string;   // "HH:MM" 24-hour
  isBreak: boolean;
}

export interface ScheduleConfigDTO {
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  schoolDays: DayOfWeek[];
  periods: PeriodSlotDTO[];
  updatedAtIso: string;
  updatedByUid?: string;
  updatedByName?: string;
}

export interface TimetableEntryDTO {
  dayOfWeek: DayOfWeek;
  periodNumber: number;
  subjectId: string;
  subjectName: string;
  teacherUid: string;
  teacherName: string;
  roomLabel: string;
  notes?: string;
}

export type TimetableStatus = 'draft' | 'published';

export interface TimetableDTO {
  id: string; // same as classId
  schoolId: string;
  classId: string;
  classDisplayName: string;
  gradeName: string;
  sectionName: string;
  academicYearId: string;
  academicYearLabel: string;
  status: TimetableStatus;
  version: number;
  entries: TimetableEntryDTO[];
  publishedAtIso?: string;
  publishedByUid?: string;
  publishedByName?: string;
  updatedAtIso: string;
  updatedByUid?: string;
  updatedByName?: string;
}

export type TimetableConflictType =
  | 'teacher_conflict'
  | 'room_conflict'
  | 'duplicate_slot'
  | 'invalid_day'
  | 'invalid_period'
  | 'break_slot_assigned';

export interface TimetableConflictDTO {
  type: TimetableConflictType;
  dayOfWeek: DayOfWeek;
  periodNumber: number;
  message: string;
  teacherUid?: string;
  roomLabel?: string;
  conflictingClassId?: string;
  conflictingClassDisplayName?: string;
  conflictingPeriodNumber?: number;
}

export interface TimetableHistoryEntryDTO {
  id: string;
  schoolId: string;
  classId: string;
  classDisplayName: string;
  academicYearId: string;
  version: number;
  action: 'saved_draft' | 'published';
  summary: string;
  entryCount: number;
  entries: TimetableEntryDTO[];
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAtIso: string;
}

export type CalendarEventType = 'holiday' | 'exam' | 'event' | 'important_date';

export type CalendarEventStatus = 'draft' | 'published';

export interface CalendarEventDTO {
  id: string;
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  title: string;
  description: string;
  eventType: CalendarEventType;
  status: CalendarEventStatus;
  startDateIso: string; // YYYY-MM-DD
  endDateIso: string;   // YYYY-MM-DD
  startTime?: string;   // HH:MM
  endTime?: string;     // HH:MM
  location?: string;
  isAllClasses: boolean;
  targetClassIds: string[];
  targetClassNames?: string[];
  isAdminVerified: boolean;
  verifiedByRole?: 'school_admin' | 'super_admin';
  version: number;
  publishedAtIso?: string;
  publishedByUid?: string;
  publishedByName?: string;
  createdAtIso: string;
  updatedAtIso: string;
  updatedByUid?: string;
  updatedByName?: string;
}

export interface PersistedNotificationDTO {
  id: string;
  schoolId: string;
  recipientUid: string;
  recipientRole: UserRole;
  category: NotificationCategory;
  title: string;
  body: string;
  entityType:
    | 'timetable'
    | 'calendar_event'
    | 'homework'
    | 'assessment'
    | 'report_card'
    | 'invoice'
    | 'payment'
    | 'receipt'
    | 'refund'
    | 'fee_adjustment'
    | 'system';
  entityId: string;
  dedupeKey: string;
  relatedStudentId?: string;
  relatedClassId?: string;
  destinationRoute: string;
  suppressedByQuietHours: boolean;
  isRead: boolean;
  readAt?: string;
  createdAtIso: string;
  isSyntheticDemo: boolean;
}

export interface ParentChildTimetableResponse {
  student: {
    studentId: string;
    displayName: string;
    admissionCode: string;
    classId: string;
    className: string;
    sectionName: string;
    rollNumber: number;
    academicYear: string;
    enrollmentStatus: StudentEnrollmentStatus;
  };
  scheduleConfig: ScheduleConfigDTO | null;
  timetable: TimetableDTO | null;
  selectedDay?: DayOfWeek;
}

/** Phase 3B — Homework & Assignments Types */

export type HomeworkStatus = 'draft' | 'published' | 'closed' | 'archived';

export type HomeworkTrackingStatus = 'pending' | 'in_progress' | 'completed';

export type HomeworkDueState = 'overdue' | 'due_today' | 'due_soon' | 'upcoming' | 'closed';

export type HomeworkHistoryAction =
  | 'created_draft'
  | 'updated'
  | 'published'
  | 'closed'
  | 'archived'
  | 'attachment_added'
  | 'attachment_removed';

export interface HomeworkAttachmentDTO {
  id: string;
  homeworkId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedByUid: string;
  uploadedByName: string;
  uploadedAtIso: string;
  downloadPath: string;
}

export interface HomeworkDTO {
  id: string;
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  classId: string;
  classDisplayName: string;
  gradeName: string;
  sectionName: string;
  subjectId: string;
  subjectName: string;
  teacherUid: string;
  teacherName: string;
  title: string;
  instructions: string;
  dueDateIso: string; // YYYY-MM-DD
  dueTime?: string;   // HH:MM
  status: HomeworkStatus;
  version: number;
  attachments: HomeworkAttachmentDTO[];
  publishedAtIso?: string;
  publishedByUid?: string;
  publishedByName?: string;
  closedAtIso?: string;
  archivedAtIso?: string;
  createdAtIso: string;
  updatedAtIso: string;
  updatedByUid?: string;
  updatedByName?: string;
}

export interface HomeworkHistoryEntryDTO {
  id: string;
  schoolId: string;
  homeworkId: string;
  classId: string;
  version: number;
  action: HomeworkHistoryAction;
  summary: string;
  snapshotTitle: string;
  snapshotDueDateIso: string;
  snapshotStatus: HomeworkStatus;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAtIso: string;
}

export interface ParentHomeworkTrackingDTO {
  homeworkId: string;
  studentId: string;
  status: HomeworkTrackingStatus;
  parentNote?: string;
  updatedAtIso: string;
  updatedByUid: string;
}

export interface HomeworkFeedItemDTO {
  homework: HomeworkDTO;
  studentId: string;
  studentName: string;
  classDisplayName: string;
  tracking: ParentHomeworkTrackingDTO | null;
  dueState: HomeworkDueState;
}

export interface HomeworkReminderRunResult {
  evaluatedHomeworkCount: number;
  createdCount: number;
  skippedDuplicates: number;
  skippedByPreference: number;
  skippedCompleted: number;
}

/** Phase 3C — Academic Progress, Assessment Management & Report Cards Types */

export type AssessmentTermId = 'term_1' | 'term_2' | 'term_3' | 'final';

export type AssessmentStatus = 'draft' | 'submitted' | 'reviewed' | 'published';

export type MarkEntryStatus = 'present' | 'absent' | 'exempt';

export type CorrectionRequestStatus = 'pending' | 'approved' | 'rejected';

export type ReportCardStatus = 'draft' | 'published' | 'superseded';

export type SubjectResultStatus = 'pass' | 'fail' | 'absent' | 'exempt' | 'incomplete';

export type OverallResultStatus = 'pass' | 'fail' | 'incomplete';

export type AssessmentHistoryAction =
  | 'created_draft'
  | 'updated'
  | 'marks_saved'
  | 'submitted'
  | 'reviewed_approved'
  | 'reviewed_rejected'
  | 'published'
  | 'correction_applied';

export interface GradeBandDTO {
  minPercentage: number;
  maxPercentage: number;
  grade: string;
  label: string;
  pass: boolean;
}

export interface GradingConfigDTO {
  schoolId: string;
  academicYearId: string;
  passPercentage: number;
  bands: GradeBandDTO[];
  updatedAtIso: string;
  updatedByUid?: string;
  updatedByName?: string;
}

export interface AssessmentDTO {
  id: string;
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  termId: AssessmentTermId;
  termLabel: string;
  classId: string;
  classDisplayName: string;
  gradeName: string;
  sectionName: string;
  subjectId: string;
  subjectName: string;
  teacherUid: string;
  teacherName: string;
  title: string;
  assessmentDateIso: string; // YYYY-MM-DD
  maxMarks: number;
  passingMarks: number;
  status: AssessmentStatus;
  version: number;
  totalStudentsCount: number;
  enteredCount: number;
  absentCount: number;
  exemptCount: number;
  missingCount: number;
  lastReviewNote?: string;
  submittedAtIso?: string;
  submittedByUid?: string;
  submittedByName?: string;
  reviewedAtIso?: string;
  reviewedByUid?: string;
  reviewedByName?: string;
  publishedAtIso?: string;
  publishedByUid?: string;
  publishedByName?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface AssessmentMarkEntryDTO {
  assessmentId: string;
  schoolId: string;
  classId: string;
  studentId: string;
  studentName: string;
  admissionCode: string;
  rollNumber: number;
  status: MarkEntryStatus;
  marksObtained: number | null;
  remarks?: string;
  updatedAtIso: string;
  updatedByUid: string;
  updatedByName: string;
}

export interface AssessmentHistoryEntryDTO {
  id: string;
  schoolId: string;
  assessmentId: string;
  classId: string;
  version: number;
  action: AssessmentHistoryAction;
  summary: string;
  snapshotStatus: AssessmentStatus;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAtIso: string;
}

export interface ResultCorrectionRequestDTO {
  id: string;
  schoolId: string;
  assessmentId: string;
  assessmentTitle: string;
  classId: string;
  classDisplayName: string;
  subjectId: string;
  subjectName: string;
  studentId: string;
  studentName: string;
  previousStatus: MarkEntryStatus;
  previousMarks: number | null;
  requestedStatus: MarkEntryStatus;
  requestedMarks: number | null;
  requestedRemarks?: string;
  reason: string;
  status: CorrectionRequestStatus;
  requestedByUid: string;
  requestedByName: string;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewNote?: string;
  createdAtIso: string;
  reviewedAtIso?: string;
}

export interface ReportCardSubjectRowDTO {
  subjectId: string;
  subjectName: string;
  marksObtained: number | null;
  maxMarks: number;
  passingMarks: number;
  percentage: number | null;
  grade: string;
  status: SubjectResultStatus;
  assessmentCount: number;
  missingCount: number;
  remarks?: string;
}

export interface ReportCardDTO {
  id: string;
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  termId: AssessmentTermId;
  termLabel: string;
  classId: string;
  classDisplayName: string;
  studentId: string;
  studentName: string;
  admissionCode: string;
  rollNumber: number;
  version: number;
  status: ReportCardStatus;
  subjects: ReportCardSubjectRowDTO[];
  totalMarksObtained: number;
  totalMaxMarks: number;
  overallPercentage: number | null;
  overallGrade: string;
  resultStatus: OverallResultStatus;
  isComplete: boolean;
  absentCount: number;
  exemptCount: number;
  missingAssessmentsCount: number;
  teacherRemarks?: string;
  adminRemarks?: string;
  pdfSha256: string;
  pdfSizeBytes: number;
  downloadPath: string;
  generatedAtIso: string;
  generatedByUid: string;
  generatedByName: string;
  publishedAtIso?: string;
  publishedByUid?: string;
  publishedByName?: string;
}

export interface ProgressAssessmentPointDTO {
  assessmentId: string;
  title: string;
  termId: AssessmentTermId;
  termLabel: string;
  subjectId: string;
  subjectName: string;
  assessmentDateIso: string;
  maxMarks: number;
  passingMarks: number;
  entryStatus: MarkEntryStatus | 'missing';
  marksObtained: number | null;
  percentage: number | null;
  grade: string;
  resultStatus: SubjectResultStatus;
  remarks?: string;
}

export interface ProgressSubjectSummaryDTO {
  subjectId: string;
  subjectName: string;
  scoredAssessments: number;
  totalAssessments: number;
  absentCount: number;
  exemptCount: number;
  missingCount: number;
  marksObtained: number;
  maxMarks: number;
  percentage: number | null;
  grade: string;
  resultStatus: SubjectResultStatus;
}

export interface ProgressTermSummaryDTO {
  termId: AssessmentTermId;
  termLabel: string;
  scoredAssessments: number;
  totalAssessments: number;
  absentCount: number;
  exemptCount: number;
  missingCount: number;
  marksObtained: number;
  maxMarks: number;
  percentage: number | null;
  grade: string;
  resultStatus: OverallResultStatus;
  isComplete: boolean;
}

export interface StudentAcademicProgressDTO {
  student: {
    studentId: string;
    displayName: string;
    admissionCode: string;
    classId: string;
    classDisplayName: string;
    rollNumber: number;
    academicYear: string;
  };
  gradingConfig: GradingConfigDTO;
  summary: {
    totalAssessments: number;
    scoredAssessments: number;
    absentCount: number;
    exemptCount: number;
    missingAssessmentsCount: number;
    totalMarksObtained: number;
    totalMaxMarks: number;
    overallPercentage: number | null;
    overallGrade: string;
    resultStatus: OverallResultStatus;
    isComplete: boolean;
  };
  subjects: ProgressSubjectSummaryDTO[];
  terms: ProgressTermSummaryDTO[];
  assessments: ProgressAssessmentPointDTO[];
  reportCards: ReportCardDTO[];
}

/** Phase 3D — Fee Management, Online Payments, Digital Receipts & Financial Administration Types */

export type CurrencyCode = 'INR';

export type PaymentGatewayMode = 'unconfigured' | 'sandbox_test' | 'live';

export type FeeFrequency =
  | 'one_time'
  | 'monthly'
  | 'quarterly'
  | 'half_yearly'
  | 'annual'
  | 'custom';

export type FeeStructureStatus = 'draft' | 'active' | 'inactive';

export type InvoiceStatus =
  | 'draft'
  | 'issued'
  | 'partially_paid'
  | 'paid'
  | 'overdue'
  | 'cancelled'
  | 'adjusted';

export type PaymentMethod =
  | 'online_gateway'
  | 'upi'
  | 'card'
  | 'netbanking'
  | 'cash'
  | 'bank_transfer'
  | 'cheque';

export type PaymentStatus =
  | 'created'
  | 'pending'
  | 'verified'
  | 'failed'
  | 'cancelled'
  | 'refunded'
  | 'partially_refunded';

export type ConcessionType = 'fixed' | 'percentage';

export type ConcessionCategory =
  | 'scholarship'
  | 'sibling'
  | 'need_based'
  | 'merit'
  | 'staff_ward'
  | 'other';

export type ConcessionStatus = 'pending' | 'approved' | 'rejected';

export type LateFeeType = 'none' | 'fixed' | 'percentage' | 'daily';

export type RefundStatus =
  | 'requested'
  | 'under_review'
  | 'approved'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'rejected';

export type LedgerEntryType =
  | 'invoice_issued'
  | 'payment_verified'
  | 'concession_applied'
  | 'late_fee_applied'
  | 'late_fee_waived'
  | 'adjustment_debit'
  | 'adjustment_credit'
  | 'refund_completed'
  | 'invoice_cancelled';

export interface FinanceSettingsDTO {
  schoolId: string;
  currency: CurrencyCode;
  allowPartialPayments: boolean;
  minPartialPaymentPaise: number;
  allowOverpayment: boolean;
  receiptPrefix: string;
  invoicePrefix: string;
  gatewayProviderName: string;
  gatewayMode: PaymentGatewayMode;
  livePaymentsEnabled: boolean;
  updatedAtIso: string;
  updatedByUid?: string;
  updatedByName?: string;
}

export interface FeeCategoryDTO {
  id: string;
  schoolId: string;
  name: string;
  code: string;
  description: string;
  isActive: boolean;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface FeeInstalmentTemplateDTO {
  instalmentNumber: number;
  label: string;
  amountPaise: number;
  dueDateIso: string; // YYYY-MM-DD
}

export interface LateFeePolicyDTO {
  type: LateFeeType;
  value: number; // paise for fixed/daily, percentage points (0..100) for percentage
  gracePeriodDays: number;
  maxLateFeePaise: number;
}

export interface FeeStructureHistoryEntryDTO {
  version: number;
  action: 'created' | 'updated' | 'activated' | 'deactivated';
  summary: string;
  snapshotAmountPaise: number;
  snapshotStatus: FeeStructureStatus;
  actorUid: string;
  actorName: string;
  createdAtIso: string;
}

export interface FeeStructureDTO {
  id: string;
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  categoryId: string;
  categoryName: string;
  title: string;
  description: string;
  classId: string | null; // null = applies to all classes
  classDisplayName: string;
  sectionName: string | null; // null = all sections
  currency: CurrencyCode;
  amountPaise: number;
  frequency: FeeFrequency;
  instalments: FeeInstalmentTemplateDTO[];
  dueDateIso: string;
  lateFeePolicy: LateFeePolicyDTO;
  status: FeeStructureStatus;
  version: number;
  history: FeeStructureHistoryEntryDTO[];
  createdByUid: string;
  createdByName: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface StudentFeeAssignmentDTO {
  id: string;
  schoolId: string;
  academicYearId: string;
  academicYearLabel: string;
  studentId: string;
  studentName: string;
  admissionCode: string;
  classId: string;
  classDisplayName: string;
  sectionName: string;
  feeStructureId: string | null; // null for ad-hoc approved individual charge
  categoryId: string;
  categoryName: string;
  title: string;
  currency: CurrencyCode;
  amountPaise: number;
  discountPaise: number;
  status: 'active' | 'cancelled';
  notes?: string;
  assignedByUid: string;
  assignedByName: string;
  assignedAtIso: string;
  updatedAtIso: string;
}

export interface FeeInvoiceHistoryEntryDTO {
  id: string;
  schoolId: string;
  invoiceId: string;
  action:
    | 'created_draft'
    | 'issued'
    | 'payment_applied'
    | 'concession_applied'
    | 'late_fee_applied'
    | 'late_fee_waived'
    | 'adjusted'
    | 'refund_reversed'
    | 'cancelled';
  summary: string;
  deltaPaise?: number;
  resultingBalancePaise: number;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAtIso: string;
}

export interface FeeInvoiceDTO {
  id: string;
  schoolId: string;
  invoiceNumber: string;
  academicYearId: string;
  academicYearLabel: string;
  studentId: string;
  studentName: string;
  admissionCode: string;
  classId: string;
  classDisplayName: string;
  sectionName: string;
  assignmentId: string | null;
  feeStructureId: string | null;
  categoryId: string;
  categoryName: string;
  title: string;
  frequency: FeeFrequency;
  instalmentNumber?: number;
  instalmentLabel?: string;
  currency: CurrencyCode;
  originalAmountPaise: number;
  discountPaise: number;
  lateFeePaise: number;
  lateFeeWaivedPaise: number;
  adjustmentDebitPaise: number;
  adjustmentCreditPaise: number;
  amountPaidPaise: number;
  refundedPaise: number;
  balancePaise: number;
  issueDateIso: string;
  dueDateIso: string;
  status: InvoiceStatus;
  lateFeePolicy: LateFeePolicyDTO;
  lateFeeAppliedCount: number;
  lastLateFeeAppliedIso?: string;
  version: number;
  cancelReason?: string;
  downloadPath: string;
  createdByUid: string;
  createdByName: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface FeeConcessionDTO {
  id: string;
  schoolId: string;
  studentId: string;
  studentName: string;
  admissionCode: string;
  classDisplayName: string;
  invoiceId: string;
  invoiceNumber: string;
  category: ConcessionCategory;
  concessionType: ConcessionType;
  value: number; // paise for fixed, percentage points (0..100) for percentage
  computedAmountPaise: number;
  reason: string;
  status: ConcessionStatus;
  requestedByUid: string;
  requestedByName: string;
  approvedByUid?: string;
  approvedByName?: string;
  reviewNote?: string;
  createdAtIso: string;
  reviewedAtIso?: string;
}

export interface FeePaymentOrderDTO {
  id: string;
  schoolId: string;
  invoiceId: string;
  invoiceNumber: string;
  studentId: string;
  parentUid: string;
  currency: CurrencyCode;
  amountPaise: number;
  gatewayProvider: string;
  gatewayMode: PaymentGatewayMode;
  gatewayOrderId: string;
  idempotencyKey: string;
  status: 'created' | 'paid' | 'failed' | 'expired';
  expiresAtIso: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface FeePaymentDTO {
  id: string;
  schoolId: string;
  orderId: string | null;
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  invoiceId: string;
  invoiceNumber: string;
  studentId: string;
  studentName: string;
  admissionCode: string;
  classId: string;
  classDisplayName: string;
  categoryName: string;
  payerUid: string;
  payerName: string;
  payerRole: UserRole;
  currency: CurrencyCode;
  amountPaise: number;
  refundedPaise: number;
  method: PaymentMethod;
  status: PaymentStatus;
  gatewayMode: PaymentGatewayMode;
  transactionRef: string;
  idempotencyKey: string;
  failureReason?: string;
  receiptId?: string;
  receiptNumber?: string;
  reconciledAtIso?: string;
  paidAtIso?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface FeeLedgerEntryDTO {
  id: string;
  schoolId: string;
  studentId: string;
  invoiceId: string;
  invoiceNumber: string;
  entryType: LedgerEntryType;
  currency: CurrencyCode;
  debitPaise: number;  // increases amount owed
  creditPaise: number; // reduces amount owed
  referenceId: string;
  description: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  createdAtIso: string;
}

export interface FeeReceiptDTO {
  id: string;
  schoolId: string;
  receiptNumber: string;
  verificationCode: string;
  paymentId: string;
  transactionRef: string;
  invoiceId: string;
  invoiceNumber: string;
  studentId: string;
  studentName: string;
  admissionCode: string;
  classDisplayName: string;
  sectionName: string;
  academicYearLabel: string;
  categoryName: string;
  currency: CurrencyCode;
  amountPaidPaise: number;
  remainingBalancePaise: number;
  method: PaymentMethod;
  status: 'issued' | 'superseded' | 'refunded';
  pdfSha256: string;
  pdfSizeBytes: number;
  downloadPath: string;
  paymentDateIso: string;
  issuedAtIso: string;
  issuedByUid: string;
  issuedByName: string;
}

export interface FeeRefundRequestDTO {
  id: string;
  schoolId: string;
  paymentId: string;
  transactionRef: string;
  invoiceId: string;
  invoiceNumber: string;
  studentId: string;
  studentName: string;
  classDisplayName: string;
  currency: CurrencyCode;
  originalPaidPaise: number;
  requestedAmountPaise: number;
  reason: string;
  status: RefundStatus;
  gatewayRefundId?: string;
  gatewayMode: PaymentGatewayMode;
  requestedByUid: string;
  requestedByName: string;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewNote?: string;
  completedAtIso?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface ParentFeeAccountSummaryDTO {
  student: {
    studentId: string;
    displayName: string;
    admissionCode: string;
    classId: string;
    classDisplayName: string;
    sectionName: string;
    academicYear: string;
  };
  settings: Pick<
    FinanceSettingsDTO,
    'currency' | 'allowPartialPayments' | 'minPartialPaymentPaise' | 'gatewayProviderName' | 'gatewayMode' | 'livePaymentsEnabled'
  >;
  totals: {
    totalAssignedPaise: number;
    totalDiscountsPaise: number;
    totalLateFeesPaise: number;
    totalPaidPaise: number;
    totalRefundedPaise: number;
    totalOutstandingPaise: number;
    upcomingPaise: number;
    overduePaise: number;
  };
  invoices: FeeInvoiceDTO[];
  payments: FeePaymentDTO[];
  receipts: FeeReceiptDTO[];
  concessions: FeeConcessionDTO[];
}

export interface AdminFinanceOverviewDTO {
  currency: CurrencyCode;
  totalAssignedPaise: number;
  totalVerifiedCollectedPaise: number;
  totalOutstandingPaise: number;
  totalOverduePaise: number;
  totalDiscountsPaise: number;
  totalLateFeesPaise: number;
  totalRefundedPaise: number;
  invoiceCounts: Record<InvoiceStatus, number>;
  pendingVerificationsCount: number;
  failedPaymentsCount: number;
  pendingConcessionsCount: number;
  pendingRefundsCount: number;
  monthlyTrend: Array<{ month: string; collectedInr: number; collectedPaise: number }>;
  classWiseCollection: Array<{
    classId: string;
    classDisplayName: string;
    assignedPaise: number;
    collectedPaise: number;
    outstandingPaise: number;
  }>;
}

export type FinanceReportType =
  | 'daily_collection'
  | 'monthly_collection'
  | 'class_wise_collection'
  | 'student_outstanding'
  | 'fee_category'
  | 'overdue'
  | 'concessions'
  | 'refunds'
  | 'reconciliation';

export interface FinanceReportDTO {
  type: FinanceReportType;
  generatedAtIso: string;
  currency: CurrencyCode;
  columns: string[];
  rows: Array<Record<string, string | number>>;
  totals: Record<string, string | number>;
}



