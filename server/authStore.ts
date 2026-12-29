import { DEMO_SCHOOL, DEMO_STUDENTS } from '../packages/synthetic-data';
import {
  aggregateEvaluatedResults,
  buildInstalmentSchedulePaise,
  computeInvoiceBalancePaise,
  createDefaultGradingConfig,
  evaluateSingleAssessmentResult,
  maskIndianMobile,
  normalizeIndianMobile,
  toIndianE164,
} from '../packages/business-logic';
import type {
  AssessmentDTO,
  AssessmentHistoryEntryDTO,
  AssessmentMarkEntryDTO,
  AuditLogEntry,
  CalendarEventDTO,
  FeeCategoryDTO,
  FeeConcessionDTO,
  FeeInvoiceDTO,
  FeeInvoiceHistoryEntryDTO,
  FeeLedgerEntryDTO,
  FeePaymentDTO,
  FeePaymentOrderDTO,
  FeeReceiptDTO,
  FeeRefundRequestDTO,
  FeeStructureDTO,
  FinanceSettingsDTO,
  GradingConfigDTO,
  HomeworkDTO,
  HomeworkHistoryEntryDTO,
  ImportJobStatus,
  NotificationPreferences,
  OtpChallengePurpose,
  ParentChildLink,
  ParentHomeworkTrackingDTO,
  PersistedNotificationDTO,
  ReportCardDTO,
  ResultCorrectionRequestDTO,
  ScheduleConfigDTO,
  StudentCredentialMeta,
  StudentFeeAssignmentDTO,
  TimetableDTO,
  TimetableHistoryEntryDTO,
  UserRole,
} from '../packages/types';
import { generateReportCardPdf } from './reportCardPdf';
import { generateFeeInvoicePdf, generateFeeReceiptPdf } from './financePdf';
import crypto from 'crypto';
import {
  computeMobileBlindIndex,
  generateRandomId,
  hashSecret,
  type EncryptedPayload,
  type PasswordHashRecord,
} from './crypto';

/**
 * VDA Connect — Phase 2A Multi-School Authentication Store (Server Only)
 *
 * Strictly scoped by `schoolId`. Keeps zero plaintext passwords or OTPs.
 * Pre-seeded ONLY with clearly marked synthetic demonstration school admission records
 * (no hardcoded login passwords — admin access uses `VDA_ADMIN_BOOTSTRAP_PASSWORD`
 * or the one-time first-run setup flow; parent accounts register via OTP + password).
 */

export interface StoredSchoolRecord {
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
  academicSettings?: {
    schoolCode?: string;
    gradingScale?: string;
    workingDaysPerWeek?: number;
    defaultClassCapacity?: number;
  };
  isDemoInstance: boolean;
  updatedAtIso?: string;
  updatedByUid?: string;
}

export interface StoredUserAccount {
  uid: string;
  schoolId: string;
  role: UserRole;
  displayName: string;
  firstName: string;
  email?: string;
  username?: string;
  mobileBlindIndex?: string;
  mobileMasked?: string;
  passwordHash: PasswordHashRecord;
  isActive: boolean;
  accountStatus?: 'active' | 'suspended' | 'deactivated';
  statusReason?: string;
  suspendedAtIso?: string;
  deactivatedAtIso?: string;
  tokenVersion: number;
  isSyntheticDemo: boolean;
  studentId?: string;
  employeeCode?: string;
  department?: string;
  qualification?: string;
  contactMasked?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface StoredStudentAdmission {
  studentId: string;
  schoolId: string;
  userId?: string;
  admissionCode: string;
  admissionCodeLower?: string;
  username: string;
  displayName: string;
  displayNameLower?: string;
  firstName: string;
  classId: string;
  className: string;
  sectionName: string;
  rollNumber: number;
  academicYear: string;
  enrollmentStatus?: 'active' | 'transferred' | 'withdrawn' | 'graduated';
  admissionDateIso?: string;
  exitDateIso?: string;
  transferDestinationSchool?: string;
  exitReason?: string;
  lastCorrectionReason?: string;
  parentMobileBlindIndex: string;
  parentMobileMasked: string;
  parentName?: string;
  relationship: 'mother' | 'father' | 'guardian';
  isSyntheticDemo: boolean;
  createdAtIso: string;
  updatedAtIso?: string;
  updatedByUid?: string;
}

export interface StoredOtpChallenge {
  challengeId: string;
  schoolId: string;
  purpose: OtpChallengePurpose;
  mobileBlindIndex: string;
  /** True only if an eligible official admission record (or existing parent for reset) matched. */
  isEligibleTarget: boolean;
  /** Salted scrypt hash of the 6-digit OTP; null when target is ineligible (enumeration safety). */
  otpHash: PasswordHashRecord | null;
  /**
   * AES-256-GCM encrypted E.164 destination strictly for OTP resend on active eligible challenges.
   * Bound via AAD to (schoolId, challengeId, purpose); wiped immediately on consume, expiry, or lockout.
   */
  encryptedMobileDestination: EncryptedPayload | null;
  expiresAtMs: number;
  resendAvailableAtMs: number;
  resendCount: number;
  maxResends: number;
  attempts: number;
  maxAttempts: number;
  consumed: boolean;
  createdAtMs: number;
}

export interface StoredRegistrationToken {
  tokenHash: string;
  schoolId: string;
  purpose: OtpChallengePurpose;
  mobileBlindIndex: string;
  expiresAtMs: number;
  consumed: boolean;
}

export interface StoredSessionRecord {
  tokenHash: string;
  uid: string;
  schoolId: string;
  role: UserRole;
  tokenVersion: number;
  expiresAtMs: number;
  createdAtMs: number;
}

export interface StoredImportBatch {
  batchId: string;
  schoolId: string;
  academicYear: string;
  fileName: string;
  contentFingerprint: string;
  chunkSize: number;
  totalRows: number;
  totalChunks: number;
  importedCount: number;
  failedRowsCount: number;
  remainingRowsCount: number;
  linkedParentsCount: number;
  committedChunks: number[];
  lastCommittedChunkIndex: number;
  currentChunkIndex: number;
  status: ImportJobStatus;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  lastErrorChunkIndex?: number;
  failedRowNumbers?: number[];
  processingLeaseUntilMs?: number;
  processingLeaseOwner?: string;
  committedByUid: string;
  committedByName: string;
  createdAtIso: string;
  updatedAtIso: string;
  committedAtIso: string;
  auditLogId: string;
}

export interface StoredImportChunk {
  batchId: string;
  schoolId: string;
  chunkIndex: number;
  rowStartIndex: number;
  rowEndIndex: number;
  rowCount: number;
  rowIds: string[];
  contentFingerprint: string;
  linkedParentsCount: number;
  committedAtIso: string;
}

export interface RateLimitBucket {
  count: number;
  windowStartMs: number;
}

export interface StoredAcademicYear {
  id: string;
  schoolId: string;
  label: string;
  startDateIso: string;
  endDateIso: string;
  status: 'draft' | 'active' | 'archived';
  isDefault: boolean;
  createdAtIso: string;
  updatedAtIso: string;
  updatedByUid?: string;
}

export interface StoredClassSection {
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
  createdAtIso: string;
  updatedAtIso: string;
  updatedByUid?: string;
}

export interface StoredSubject {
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

export interface StoredTeacherAssignment {
  id: string;
  schoolId: string;
  teacherUid: string;
  classId: string;
  academicYearId: string;
  sectionName: string;
  subjectIds: string[];
  isClassTeacher: boolean;
  isActive: boolean;
  updatedAtIso: string;
  updatedByUid?: string;
}

export interface StoredStudentHistoryEvent {
  id: string;
  schoolId: string;
  studentId: string;
  eventType:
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
  reason: string;
  changedFields: string[];
  before?: Record<string, string | number | boolean | null>;
  after?: Record<string, string | number | boolean | null>;
  idempotencyKey?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  createdAtIso: string;
  createdAtMs: number;
}

export interface AuthDataStore {
  schools: Map<string, StoredSchoolRecord>;
  academicYears: Map<string, StoredAcademicYear>;
  classes: Map<string, StoredClassSection>;
  subjects: Map<string, StoredSubject>;
  teacherAssignments: Map<string, StoredTeacherAssignment>;
  studentHistory: StoredStudentHistoryEvent[];
  users: Map<string, StoredUserAccount>;
  students: Map<string, StoredStudentAdmission>;
  parentChildLinks: Map<string, ParentChildLink & { parentUid: string }>;
  studentCredentialMeta: Map<string, StudentCredentialMeta>;
  challenges: Map<string, StoredOtpChallenge>;
  registrationTokens: Map<string, StoredRegistrationToken>;
  sessions: Map<string, StoredSessionRecord>;
  importBatches: Map<string, StoredImportBatch>;
  importChunks: Map<string, StoredImportChunk>;
  auditLogs: AuditLogEntry[];
  rateLimits: Map<string, RateLimitBucket>;
  failedLogins: Map<string, { count: number; lockedUntilMs: number }>;
  claimedBootstrapSchools: Set<string>;
  // Phase 3A — Timetable, Schedule Config, Academic Calendar, Notifications & Preferences
  scheduleConfigs: Map<string, ScheduleConfigDTO>;
  timetables: Map<string, TimetableDTO>;
  timetableHistory: TimetableHistoryEntryDTO[];
  calendarEvents: Map<string, CalendarEventDTO>;
  notifications: Map<string, PersistedNotificationDTO>;
  notificationPreferences: Map<string, NotificationPreferences>;
  // Phase 3B — Homework & Assignments, Revision History, Parent Tracking & Verified Attachment Blobs
  homework: Map<string, HomeworkDTO>;
  homeworkHistory: HomeworkHistoryEntryDTO[];
  homeworkTracking: Map<string, ParentHomeworkTrackingDTO>;
  homeworkAttachmentBlobs: Map<string, Buffer>;
  // Phase 3C — Academic Progress, Assessments, Corrections, Grading Config & Report Cards
  gradingConfigs: Map<string, GradingConfigDTO>;
  assessments: Map<string, AssessmentDTO>;
  assessmentMarks: Map<string, AssessmentMarkEntryDTO>;
  assessmentHistory: AssessmentHistoryEntryDTO[];
  resultCorrections: Map<string, ResultCorrectionRequestDTO>;
  reportCards: Map<string, ReportCardDTO>;
  reportCardBlobs: Map<string, Buffer>;
  // Phase 3D — Fee Management, Online Payments, Digital Receipts & Financial Ledger
  financeSettings: Map<string, FinanceSettingsDTO>;
  feeCategories: Map<string, FeeCategoryDTO>;
  feeStructures: Map<string, FeeStructureDTO>;
  feeAssignments: Map<string, StudentFeeAssignmentDTO>;
  feeInvoices: Map<string, FeeInvoiceDTO>;
  feeInvoiceHistory: FeeInvoiceHistoryEntryDTO[];
  feeConcessions: Map<string, FeeConcessionDTO>;
  feePaymentOrders: Map<string, FeePaymentOrderDTO>;
  feePayments: Map<string, FeePaymentDTO>;
  feeLedger: FeeLedgerEntryDTO[];
  feeReceipts: Map<string, FeeReceiptDTO>;
  feeReceiptBlobs: Map<string, Buffer>;
  feeInvoiceBlobs: Map<string, Buffer>;
  feeRefunds: Map<string, FeeRefundRequestDTO>;
  paymentWebhookEvents: Map<string, { eventId: string; processedAtIso: string; outcome: string }>;
  financeCounters: Map<string, number>;
}

/**
 * Fictional demo mobile number used strictly for automated eligibility demonstration.
 * Shown clearly in docs/UI as synthetic demo data — never a real person's number.
 */
export const DEMO_SYNTHETIC_PARENT_MOBILE = '9000004321';
export const DEMO_SECONDARY_SCHOOL_ID = 'northstar-academy-demo';

function deriveFirstName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return parts[0] || fullName.trim();
}

export function createSeededAuthStore(options?: { seedSyntheticDemo?: boolean }): AuthDataStore {
  const seedDemo = options?.seedSyntheticDemo ?? true;
  const nowIso = new Date().toISOString();

  const store: AuthDataStore = {
    schools: new Map(),
    academicYears: new Map(),
    classes: new Map(),
    subjects: new Map(),
    teacherAssignments: new Map(),
    studentHistory: [],
    users: new Map(),
    students: new Map(),
    parentChildLinks: new Map(),
    studentCredentialMeta: new Map(),
    challenges: new Map(),
    registrationTokens: new Map(),
    sessions: new Map(),
    importBatches: new Map(),
    importChunks: new Map(),
    auditLogs: [],
    rateLimits: new Map(),
    failedLogins: new Map(),
    claimedBootstrapSchools: new Set(),
    scheduleConfigs: new Map(),
    timetables: new Map(),
    timetableHistory: [],
    calendarEvents: new Map(),
    notifications: new Map(),
    notificationPreferences: new Map(),
    homework: new Map(),
    homeworkHistory: [],
    homeworkTracking: new Map(),
    homeworkAttachmentBlobs: new Map(),
    gradingConfigs: new Map(),
    assessments: new Map(),
    assessmentMarks: new Map(),
    assessmentHistory: [],
    resultCorrections: new Map(),
    reportCards: new Map(),
    reportCardBlobs: new Map(),
    financeSettings: new Map(),
    feeCategories: new Map(),
    feeStructures: new Map(),
    feeAssignments: new Map(),
    feeInvoices: new Map(),
    feeInvoiceHistory: [],
    feeConcessions: new Map(),
    feePaymentOrders: new Map(),
    feePayments: new Map(),
    feeLedger: [],
    feeReceipts: new Map(),
    feeReceiptBlobs: new Map(),
    feeInvoiceBlobs: new Map(),
    feeRefunds: new Map(),
    paymentWebhookEvents: new Map(),
    financeCounters: new Map(),
  };

  if (seedDemo) {
    const defaultYearId = 'ay-2026-27';
    store.schools.set(DEMO_SCHOOL.id, {
      id: DEMO_SCHOOL.id,
      name: DEMO_SCHOOL.name,
      shortName: DEMO_SCHOOL.shortName,
      academicYear: '2026-27',
      activeAcademicYearId: defaultYearId,
      motto: DEMO_SCHOOL.motto,
      location: DEMO_SCHOOL.location,
      timezone: DEMO_SCHOOL.timezone,
      isDemoInstance: true,
    });

    store.schools.set(DEMO_SECONDARY_SCHOOL_ID, {
      id: DEMO_SECONDARY_SCHOOL_ID,
      name: 'Northstar Academy (Second Tenant Demo)',
      shortName: 'Northstar Academy',
      academicYear: '2026-27',
      activeAcademicYearId: defaultYearId,
      timezone: 'Asia/Kolkata',
      isDemoInstance: true,
    });

    store.academicYears.set(`${DEMO_SCHOOL.id}:${defaultYearId}`, {
      id: defaultYearId,
      schoolId: DEMO_SCHOOL.id,
      label: '2026-27',
      startDateIso: '2026-04-01',
      endDateIso: '2027-03-31',
      status: 'active',
      isDefault: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    });

    const demoMobile10 = normalizeIndianMobile(DEMO_SYNTHETIC_PARENT_MOBILE)!;
    const demoMobileHash = computeMobileBlindIndex(DEMO_SCHOOL.id, toIndianE164(demoMobile10));
    const demoMobileMasked = maskIndianMobile(demoMobile10);

    // Seed official synthetic student admission records WITHOUT pre-set plaintext passwords
    for (const stu of DEMO_STUDENTS) {
      store.students.set(stu.id, {
        studentId: stu.id,
        schoolId: DEMO_SCHOOL.id,
        userId: undefined, // Provisioned upon parent registration/admin activation
        admissionCode: stu.admissionCode,
        admissionCodeLower: stu.admissionCode.toLowerCase(),
        username: stu.username.toLowerCase(),
        displayName: stu.displayName,
        displayNameLower: stu.displayName.toLowerCase(),
        firstName: stu.firstName,
        classId: stu.classId,
        className: stu.className,
        sectionName: stu.sectionName,
        rollNumber: stu.rollNumber,
        academicYear: '2026-27',
        enrollmentStatus: 'active',
        parentMobileBlindIndex: demoMobileHash,
        parentMobileMasked: demoMobileMasked,
        parentName: 'Debashish Sen (Synthetic Demo)',
        relationship: 'father',
        isSyntheticDemo: true,
        createdAtIso: nowIso,
      });

      store.classes.set(`${DEMO_SCHOOL.id}:${stu.classId}`, {
        id: stu.classId,
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        gradeName: stu.className,
        sectionName: stu.sectionName,
        displayName: `${stu.className} - ${stu.sectionName}`,
        isActive: true,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      });
    }

    // Seed one synthetic student in the second school tenant to verify cross-school isolation
    const otherMobileHash = computeMobileBlindIndex(
      DEMO_SECONDARY_SCHOOL_ID,
      toIndianE164('9000008877')
    );
    store.students.set('stu-northstar-01', {
      studentId: 'stu-northstar-01',
      schoolId: DEMO_SECONDARY_SCHOOL_ID,
      admissionCode: 'NSA-2026-0011',
      username: 'vda-x9t427',
      displayName: 'Riya Das (Demo)',
      firstName: 'Riya',
      classId: 'cls-7a',
      className: 'Class VII',
      sectionName: 'Section A',
      rollNumber: 3,
      academicYear: '2026-27',
      parentMobileBlindIndex: otherMobileHash,
      parentMobileMasked: maskIndianMobile('9000008877'),
      parentName: 'Suman Das (Synthetic Demo)',
      relationship: 'mother',
      isSyntheticDemo: true,
      createdAtIso: nowIso,
    });

    store.auditLogs.push({
      id: generateRandomId('aud'),
      schoolId: DEMO_SCHOOL.id,
      actorRole: 'super_admin',
      actorName: 'System Seed (Synthetic Demo)',
      action: 'Initialized synthetic admission roster',
      entityType: 'auth',
      timestampLabel: 'Demo seed',
      summary:
        'Loaded 2 fictional student admission records for Phase 2A parent OTP registration testing (no live credentials stored).',
    });

    // Phase 3A — Seed synthetic subjects, bell schedule config, published timetables & calendar events
    const demoSubjects = [
      { id: 'sub-math', name: 'Mathematics', code: 'MATH', department: 'Mathematics' },
      { id: 'sub-eng', name: 'English Literature', code: 'ENG', department: 'Languages' },
      { id: 'sub-sci', name: 'Physical Science', code: 'PSCI', department: 'Science' },
      { id: 'sub-ben', name: 'Bengali', code: 'BEN', department: 'Languages' },
      { id: 'sub-hist', name: 'History & Civics', code: 'HIST', department: 'Humanities' },
      { id: 'sub-evs', name: 'Environmental Studies', code: 'EVS', department: 'Science' },
      { id: 'sub-cs', name: 'Computer Science', code: 'CS', department: 'Technology' },
    ];
    for (const s of demoSubjects) {
      store.subjects.set(`${DEMO_SCHOOL.id}:${s.id}`, {
        id: s.id,
        schoolId: DEMO_SCHOOL.id,
        name: s.name,
        code: s.code,
        department: s.department,
        academicYearId: defaultYearId,
        isActive: true,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      });
    }

    const demoScheduleConfig: ScheduleConfigDTO = {
      schoolId: DEMO_SCHOOL.id,
      academicYearId: defaultYearId,
      academicYearLabel: '2026-27',
      schoolDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      periods: [
        { periodNumber: 1, label: 'Period 1', startTime: '08:15', endTime: '08:55', isBreak: false },
        { periodNumber: 2, label: 'Period 2', startTime: '08:55', endTime: '09:35', isBreak: false },
        { periodNumber: 3, label: 'Morning Recess', startTime: '09:35', endTime: '09:50', isBreak: true },
        { periodNumber: 4, label: 'Period 3', startTime: '09:50', endTime: '10:30', isBreak: false },
        { periodNumber: 5, label: 'Period 4', startTime: '10:30', endTime: '11:10', isBreak: false },
        { periodNumber: 6, label: 'Lunch Break', startTime: '11:10', endTime: '11:40', isBreak: true },
        { periodNumber: 7, label: 'Period 5', startTime: '11:40', endTime: '12:20', isBreak: false },
        { periodNumber: 8, label: 'Period 6', startTime: '12:20', endTime: '13:00', isBreak: false },
      ],
      updatedAtIso: nowIso,
      updatedByName: 'System Seed (Synthetic Demo)',
    };
    store.scheduleConfigs.set(`${DEMO_SCHOOL.id}:${defaultYearId}`, demoScheduleConfig);

    const tt8a: TimetableDTO = {
      id: 'cls-8a',
      schoolId: DEMO_SCHOOL.id,
      classId: 'cls-8a',
      classDisplayName: 'Class VIII - Section A',
      gradeName: 'Class VIII',
      sectionName: 'Section A',
      academicYearId: defaultYearId,
      academicYearLabel: '2026-27',
      status: 'published',
      version: 1,
      entries: [
        { dayOfWeek: 'Mon', periodNumber: 1, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 204' },
        { dayOfWeek: 'Mon', periodNumber: 2, subjectId: 'sub-eng', subjectName: 'English Literature', teacherUid: 'usr-demo-tch-eng', teacherName: 'Sandeep Mukherjee', roomLabel: 'Room 204' },
        { dayOfWeek: 'Mon', periodNumber: 4, subjectId: 'sub-sci', subjectName: 'Physical Science', teacherUid: 'usr-demo-tch-sci', teacherName: 'Nandini Bose', roomLabel: 'Science Lab 1' },
        { dayOfWeek: 'Mon', periodNumber: 5, subjectId: 'sub-ben', subjectName: 'Bengali', teacherUid: 'usr-demo-tch-ben', teacherName: 'Kaushik Das', roomLabel: 'Room 204' },
        { dayOfWeek: 'Mon', periodNumber: 7, subjectId: 'sub-hist', subjectName: 'History & Civics', teacherUid: 'usr-demo-tch-hist', teacherName: 'Anirban Sen', roomLabel: 'Room 204' },
        { dayOfWeek: 'Tue', periodNumber: 1, subjectId: 'sub-eng', subjectName: 'English Literature', teacherUid: 'usr-demo-tch-eng', teacherName: 'Sandeep Mukherjee', roomLabel: 'Room 204' },
        { dayOfWeek: 'Tue', periodNumber: 2, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 204' },
        { dayOfWeek: 'Tue', periodNumber: 4, subjectId: 'sub-cs', subjectName: 'Computer Science', teacherUid: 'usr-demo-tch-cs', teacherName: 'Priya Chatterjee', roomLabel: 'Computer Lab' },
        { dayOfWeek: 'Tue', periodNumber: 5, subjectId: 'sub-sci', subjectName: 'Physical Science', teacherUid: 'usr-demo-tch-sci', teacherName: 'Nandini Bose', roomLabel: 'Science Lab 1' },
        { dayOfWeek: 'Wed', periodNumber: 1, subjectId: 'sub-sci', subjectName: 'Physical Science', teacherUid: 'usr-demo-tch-sci', teacherName: 'Nandini Bose', roomLabel: 'Room 204' },
        { dayOfWeek: 'Wed', periodNumber: 2, subjectId: 'sub-ben', subjectName: 'Bengali', teacherUid: 'usr-demo-tch-ben', teacherName: 'Kaushik Das', roomLabel: 'Room 204' },
        { dayOfWeek: 'Wed', periodNumber: 4, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 204' },
        { dayOfWeek: 'Wed', periodNumber: 5, subjectId: 'sub-hist', subjectName: 'History & Civics', teacherUid: 'usr-demo-tch-hist', teacherName: 'Anirban Sen', roomLabel: 'Room 204' },
        { dayOfWeek: 'Thu', periodNumber: 1, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 204' },
        { dayOfWeek: 'Thu', periodNumber: 2, subjectId: 'sub-cs', subjectName: 'Computer Science', teacherUid: 'usr-demo-tch-cs', teacherName: 'Priya Chatterjee', roomLabel: 'Computer Lab' },
        { dayOfWeek: 'Thu', periodNumber: 4, subjectId: 'sub-eng', subjectName: 'English Literature', teacherUid: 'usr-demo-tch-eng', teacherName: 'Sandeep Mukherjee', roomLabel: 'Room 204' },
        { dayOfWeek: 'Thu', periodNumber: 5, subjectId: 'sub-ben', subjectName: 'Bengali', teacherUid: 'usr-demo-tch-ben', teacherName: 'Kaushik Das', roomLabel: 'Room 204' },
        { dayOfWeek: 'Fri', periodNumber: 1, subjectId: 'sub-hist', subjectName: 'History & Civics', teacherUid: 'usr-demo-tch-hist', teacherName: 'Anirban Sen', roomLabel: 'Room 204' },
        { dayOfWeek: 'Fri', periodNumber: 2, subjectId: 'sub-sci', subjectName: 'Physical Science', teacherUid: 'usr-demo-tch-sci', teacherName: 'Nandini Bose', roomLabel: 'Science Lab 1' },
        { dayOfWeek: 'Fri', periodNumber: 4, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 204' },
        { dayOfWeek: 'Fri', periodNumber: 5, subjectId: 'sub-eng', subjectName: 'English Literature', teacherUid: 'usr-demo-tch-eng', teacherName: 'Sandeep Mukherjee', roomLabel: 'Room 204' },
      ],
      publishedAtIso: nowIso,
      publishedByName: 'System Seed (Synthetic Demo)',
      updatedAtIso: nowIso,
      updatedByName: 'System Seed (Synthetic Demo)',
    };
    store.timetables.set(`${DEMO_SCHOOL.id}:cls-8a`, tt8a);

    const tt5b: TimetableDTO = {
      id: 'cls-5b',
      schoolId: DEMO_SCHOOL.id,
      classId: 'cls-5b',
      classDisplayName: 'Class V - Section B',
      gradeName: 'Class V',
      sectionName: 'Section B',
      academicYearId: defaultYearId,
      academicYearLabel: '2026-27',
      status: 'published',
      version: 1,
      entries: [
        { dayOfWeek: 'Mon', periodNumber: 1, subjectId: 'sub-evs', subjectName: 'Environmental Studies', teacherUid: 'usr-demo-tch-evs', teacherName: 'Moumita Pal', roomLabel: 'Room 108' },
        { dayOfWeek: 'Mon', periodNumber: 2, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 108' },
        { dayOfWeek: 'Mon', periodNumber: 4, subjectId: 'sub-eng', subjectName: 'English Literature', teacherUid: 'usr-demo-tch-eng', teacherName: 'Sandeep Mukherjee', roomLabel: 'Room 108' },
        { dayOfWeek: 'Tue', periodNumber: 1, subjectId: 'sub-ben', subjectName: 'Bengali', teacherUid: 'usr-demo-tch-ben', teacherName: 'Kaushik Das', roomLabel: 'Room 108' },
        { dayOfWeek: 'Tue', periodNumber: 2, subjectId: 'sub-evs', subjectName: 'Environmental Studies', teacherUid: 'usr-demo-tch-evs', teacherName: 'Moumita Pal', roomLabel: 'Room 108' },
        { dayOfWeek: 'Wed', periodNumber: 1, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 108' },
        { dayOfWeek: 'Wed', periodNumber: 2, subjectId: 'sub-eng', subjectName: 'English Literature', teacherUid: 'usr-demo-tch-eng', teacherName: 'Sandeep Mukherjee', roomLabel: 'Room 108' },
        { dayOfWeek: 'Thu', periodNumber: 1, subjectId: 'sub-evs', subjectName: 'Environmental Studies', teacherUid: 'usr-demo-tch-evs', teacherName: 'Moumita Pal', roomLabel: 'Room 108' },
        { dayOfWeek: 'Thu', periodNumber: 2, subjectId: 'sub-ben', subjectName: 'Bengali', teacherUid: 'usr-demo-tch-ben', teacherName: 'Kaushik Das', roomLabel: 'Room 108' },
        { dayOfWeek: 'Fri', periodNumber: 1, subjectId: 'sub-eng', subjectName: 'English Literature', teacherUid: 'usr-demo-tch-eng', teacherName: 'Sandeep Mukherjee', roomLabel: 'Room 108' },
        { dayOfWeek: 'Fri', periodNumber: 2, subjectId: 'sub-math', subjectName: 'Mathematics', teacherUid: 'usr-demo-tch-math', teacherName: 'Rituparna Ghosh', roomLabel: 'Room 108' },
      ],
      publishedAtIso: nowIso,
      publishedByName: 'System Seed (Synthetic Demo)',
      updatedAtIso: nowIso,
      updatedByName: 'System Seed (Synthetic Demo)',
    };
    store.timetables.set(`${DEMO_SCHOOL.id}:cls-5b`, tt5b);

    const demoEvents: CalendarEventDTO[] = [
      {
        id: 'cal-demo-holiday-1',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        title: 'Winter Recess (Demo Holiday)',
        description: 'School remains closed for annual winter break. Regular classes resume on 4 January.',
        eventType: 'holiday',
        status: 'published',
        startDateIso: '2026-12-25',
        endDateIso: '2027-01-03',
        isAllClasses: true,
        targetClassIds: [],
        isAdminVerified: true,
        verifiedByRole: 'school_admin',
        version: 1,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'cal-demo-exam-1',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        title: 'Winter Term Assessment — Mathematics (Demo)',
        description: 'Administrator-verified written examination for Class VIII Section A.',
        eventType: 'exam',
        status: 'published',
        startDateIso: '2027-01-12',
        endDateIso: '2027-01-12',
        startTime: '09:30',
        endTime: '11:30',
        location: 'Examination Hall A',
        isAllClasses: false,
        targetClassIds: ['cls-8a'],
        targetClassNames: ['Class VIII - Section A'],
        isAdminVerified: true,
        verifiedByRole: 'school_admin',
        version: 1,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'cal-demo-event-1',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        title: 'Annual Science Exhibition (Demo Event)',
        description: 'Student project showcase across Science Lab and Auditorium. Parents welcome from 10:00 AM.',
        eventType: 'event',
        status: 'published',
        startDateIso: '2027-01-20',
        endDateIso: '2027-01-20',
        startTime: '10:00',
        endTime: '14:00',
        location: 'Main Auditorium',
        isAllClasses: true,
        targetClassIds: [],
        isAdminVerified: true,
        verifiedByRole: 'school_admin',
        version: 1,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'cal-demo-imp-1',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        title: 'Term 3 Progress Report Distribution (Demo)',
        description: 'Important academic date for parent-teacher progress review and report collection.',
        eventType: 'important_date',
        status: 'published',
        startDateIso: '2027-01-28',
        endDateIso: '2027-01-28',
        startTime: '09:00',
        endTime: '12:30',
        location: 'Respective Classrooms',
        isAllClasses: true,
        targetClassIds: [],
        isAdminVerified: true,
        verifiedByRole: 'school_admin',
        version: 1,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
    ];
    for (const ev of demoEvents) {
      store.calendarEvents.set(`${DEMO_SCHOOL.id}:${ev.id}`, ev);
    }

    // Phase 3B — Seed synthetic demo homework assignments for multi-child parent feed
    const addDaysIso = (days: number): string => {
      const dt = new Date(Date.now() + days * 86_400_000);
      return dt.toISOString().slice(0, 10);
    };
    const demoHomework: HomeworkDTO[] = [
      {
        id: 'hw-demo-8a-math',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        classId: 'cls-8a',
        classDisplayName: 'Class VIII - Section A',
        gradeName: 'Class VIII',
        sectionName: 'Section A',
        subjectId: 'sub-math',
        subjectName: 'Mathematics',
        teacherUid: 'usr-demo-tch-math',
        teacherName: 'Rituparna Ghosh',
        title: 'Linear Equations — Practice Set 4.2 (Demo)',
        instructions: 'Solve questions 1 to 10 in your mathematics notebook and show every algebraic step clearly.',
        dueDateIso: addDaysIso(1),
        dueTime: '08:30',
        status: 'published',
        version: 1,
        attachments: [],
        publishedAtIso: nowIso,
        publishedByName: 'Rituparna Ghosh',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'hw-demo-8a-sci',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        classId: 'cls-8a',
        classDisplayName: 'Class VIII - Section A',
        gradeName: 'Class VIII',
        sectionName: 'Section A',
        subjectId: 'sub-sci',
        subjectName: 'Physical Science',
        teacherUid: 'usr-demo-tch-sci',
        teacherName: 'Nandini Bose',
        title: 'Force & Pressure — Lab Reflection Sheet (Demo)',
        instructions: 'Write a short one-paragraph observation comparing atmospheric pressure across two everyday examples.',
        dueDateIso: addDaysIso(4),
        status: 'published',
        version: 1,
        attachments: [],
        publishedAtIso: nowIso,
        publishedByName: 'Nandini Bose',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'hw-demo-5b-evs',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        classId: 'cls-5b',
        classDisplayName: 'Class V - Section B',
        gradeName: 'Class V',
        sectionName: 'Section B',
        subjectId: 'sub-evs',
        subjectName: 'Environmental Studies',
        teacherUid: 'usr-demo-tch-evs',
        teacherName: 'Moumita Pal',
        title: 'Water Conservation Poster Sketch (Demo)',
        instructions: 'Draw three practical ways your family saves water at home on one A4 sheet with brief captions.',
        dueDateIso: addDaysIso(2),
        status: 'published',
        version: 1,
        attachments: [],
        publishedAtIso: nowIso,
        publishedByName: 'Moumita Pal',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
    ];
    for (const hw of demoHomework) {
      store.homework.set(`${DEMO_SCHOOL.id}:${hw.id}`, hw);
      store.homeworkHistory.push({
        id: `hwh-seed-${hw.id}`,
        schoolId: DEMO_SCHOOL.id,
        homeworkId: hw.id,
        classId: hw.classId,
        version: 1,
        action: 'published',
        summary: `Seeded synthetic demo assignment "${hw.title}".`,
        snapshotTitle: hw.title,
        snapshotDueDateIso: hw.dueDateIso,
        snapshotStatus: hw.status,
        actorUid: hw.teacherUid,
        actorName: hw.teacherName,
        actorRole: 'teacher',
        createdAtIso: nowIso,
      });
    }

    // Phase 3C — Seed default grading config, synthetic published assessments, marks & 1 sample report card PDF
    const gradingCfg = createDefaultGradingConfig(DEMO_SCHOOL.id, defaultYearId, nowIso);
    store.gradingConfigs.set(`${DEMO_SCHOOL.id}:${defaultYearId}`, gradingCfg);

    const aarav = DEMO_STUDENTS.find((s) => s.classId === 'cls-8a');
    const ananya = DEMO_STUDENTS.find((s) => s.classId === 'cls-5b');

    const demoAssessments: AssessmentDTO[] = [
      {
        id: 'asmt-demo-8a-math-t1',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        termId: 'term_1',
        termLabel: 'Term 1',
        classId: 'cls-8a',
        classDisplayName: 'Class VIII - Section A',
        gradeName: 'Class VIII',
        sectionName: 'Section A',
        subjectId: 'sub-math',
        subjectName: 'Mathematics',
        teacherUid: 'usr-demo-tch-math',
        teacherName: 'Rituparna Ghosh',
        title: 'Term 1 Unit Assessment — Algebra (Demo)',
        assessmentDateIso: '2026-07-18',
        maxMarks: 50,
        passingMarks: 17,
        status: 'published',
        version: 1,
        totalStudentsCount: 1,
        enteredCount: 1,
        absentCount: 0,
        exemptCount: 0,
        missingCount: 0,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'asmt-demo-8a-sci-t1',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        termId: 'term_1',
        termLabel: 'Term 1',
        classId: 'cls-8a',
        classDisplayName: 'Class VIII - Section A',
        gradeName: 'Class VIII',
        sectionName: 'Section A',
        subjectId: 'sub-sci',
        subjectName: 'Physical Science',
        teacherUid: 'usr-demo-tch-sci',
        teacherName: 'Nandini Bose',
        title: 'Term 1 Theory — Force & Motion (Demo)',
        assessmentDateIso: '2026-07-22',
        maxMarks: 50,
        passingMarks: 17,
        status: 'published',
        version: 1,
        totalStudentsCount: 1,
        enteredCount: 1,
        absentCount: 0,
        exemptCount: 0,
        missingCount: 0,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'asmt-demo-8a-math-t2',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        termId: 'term_2',
        termLabel: 'Term 2',
        classId: 'cls-8a',
        classDisplayName: 'Class VIII - Section A',
        gradeName: 'Class VIII',
        sectionName: 'Section A',
        subjectId: 'sub-math',
        subjectName: 'Mathematics',
        teacherUid: 'usr-demo-tch-math',
        teacherName: 'Rituparna Ghosh',
        title: 'Term 2 Mid-Term Examination (Demo)',
        assessmentDateIso: '2026-10-12',
        maxMarks: 100,
        passingMarks: 33,
        status: 'published',
        version: 1,
        totalStudentsCount: 1,
        enteredCount: 1,
        absentCount: 0,
        exemptCount: 0,
        missingCount: 0,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'asmt-demo-8a-sci-t2',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        termId: 'term_2',
        termLabel: 'Term 2',
        classId: 'cls-8a',
        classDisplayName: 'Class VIII - Section A',
        gradeName: 'Class VIII',
        sectionName: 'Section A',
        subjectId: 'sub-sci',
        subjectName: 'Physical Science',
        teacherUid: 'usr-demo-tch-sci',
        teacherName: 'Nandini Bose',
        title: 'Term 2 Lab & Written Assessment (Demo)',
        assessmentDateIso: '2026-10-16',
        maxMarks: 80,
        passingMarks: 27,
        status: 'published',
        version: 1,
        totalStudentsCount: 1,
        enteredCount: 1,
        absentCount: 0,
        exemptCount: 0,
        missingCount: 0,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      {
        id: 'asmt-demo-5b-evs-t1',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        termId: 'term_1',
        termLabel: 'Term 1',
        classId: 'cls-5b',
        classDisplayName: 'Class V - Section B',
        gradeName: 'Class V',
        sectionName: 'Section B',
        subjectId: 'sub-evs',
        subjectName: 'Environmental Studies',
        teacherUid: 'usr-demo-tch-evs',
        teacherName: 'Moumita Pal',
        title: 'Term 1 Project & Quiz — Ecosystems (Demo)',
        assessmentDateIso: '2026-07-20',
        maxMarks: 50,
        passingMarks: 17,
        status: 'published',
        version: 1,
        totalStudentsCount: 1,
        enteredCount: 1,
        absentCount: 0,
        exemptCount: 0,
        missingCount: 0,
        publishedAtIso: nowIso,
        publishedByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
    ];

    for (const a of demoAssessments) {
      store.assessments.set(`${DEMO_SCHOOL.id}:${a.id}`, a);
      store.assessmentHistory.push({
        id: `ah-seed-${a.id}`,
        schoolId: DEMO_SCHOOL.id,
        assessmentId: a.id,
        classId: a.classId,
        version: 1,
        action: 'published',
        summary: `Seeded synthetic published assessment "${a.title}".`,
        snapshotStatus: 'published',
        actorUid: a.teacherUid,
        actorName: a.teacherName,
        actorRole: 'teacher',
        createdAtIso: nowIso,
      });
    }

    if (aarav) {
      const aaravMarks: Array<{ id: string; score: number; remark: string }> = [
        { id: 'asmt-demo-8a-math-t1', score: 42, remark: 'Strong algebraic reasoning.' },
        { id: 'asmt-demo-8a-sci-t1', score: 44, remark: 'Clear diagrams and definitions.' },
        { id: 'asmt-demo-8a-math-t2', score: 89, remark: 'Consistent improvement across sections.' },
        { id: 'asmt-demo-8a-sci-t2', score: 69, remark: 'Good lab observation accuracy.' },
      ];
      for (const m of aaravMarks) {
        const asmt = store.assessments.get(`${DEMO_SCHOOL.id}:${m.id}`)!;
        store.assessmentMarks.set(`${DEMO_SCHOOL.id}:${m.id}:${aarav.id}`, {
          assessmentId: m.id,
          schoolId: DEMO_SCHOOL.id,
          classId: aarav.classId,
          studentId: aarav.id,
          studentName: aarav.displayName,
          admissionCode: aarav.admissionCode,
          rollNumber: aarav.rollNumber,
          status: 'present',
          marksObtained: m.score,
          remarks: m.remark,
          updatedAtIso: nowIso,
          updatedByUid: asmt.teacherUid,
          updatedByName: asmt.teacherName,
        });
      }

      // Seed 1 published Term 1 report card PDF for Aarav (Demo)
      const t1Subjects = ['asmt-demo-8a-math-t1', 'asmt-demo-8a-sci-t1'].map((aid) => {
        const a = store.assessments.get(`${DEMO_SCHOOL.id}:${aid}`)!;
        const entry = store.assessmentMarks.get(`${DEMO_SCHOOL.id}:${aid}:${aarav.id}`)!;
        const evaluated = evaluateSingleAssessmentResult(entry, a, gradingCfg);
        return {
          subjectId: a.subjectId,
          subjectName: a.subjectName,
          marksObtained: evaluated.marksObtained,
          maxMarks: a.maxMarks,
          passingMarks: a.passingMarks,
          percentage: evaluated.percentage,
          grade: evaluated.grade,
          status: evaluated.resultStatus,
          assessmentCount: 1,
          missingCount: 0,
          remarks: entry.remarks,
        };
      });
      const t1Agg = aggregateEvaluatedResults(
        t1Subjects.map((s) => ({
          maxMarks: s.maxMarks,
          entryStatus: 'present' as const,
          marksObtained: s.marksObtained,
          resultStatus: s.status,
        })),
        gradingCfg
      );
      const rcBase = {
        id: 'rc-demo-8a-t1-aarav',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        termId: 'term_1' as const,
        termLabel: 'Term 1',
        classId: aarav.classId,
        classDisplayName: 'Class VIII - Section A',
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        rollNumber: aarav.rollNumber,
        version: 1,
        status: 'published' as const,
        subjects: t1Subjects,
        totalMarksObtained: t1Agg.totalMarksObtained,
        totalMaxMarks: t1Agg.totalMaxMarks,
        overallPercentage: t1Agg.percentage,
        overallGrade: t1Agg.grade,
        resultStatus: t1Agg.resultStatus,
        isComplete: t1Agg.isComplete,
        absentCount: t1Agg.absentCount,
        exemptCount: t1Agg.exemptCount,
        missingAssessmentsCount: t1Agg.missingCount,
        teacherRemarks: 'Attentive in class with steady analytical progress.',
        adminRemarks: 'Term 1 official synthetic demo report card.',
        generatedAtIso: nowIso,
        generatedByUid: 'usr-seed-system',
        generatedByName: 'System Seed (Synthetic Demo)',
        publishedAtIso: nowIso,
        publishedByUid: 'usr-seed-system',
        publishedByName: 'System Seed (Synthetic Demo)',
      };
      const pdfBytes = generateReportCardPdf(rcBase, {
        name: DEMO_SCHOOL.name,
        motto: DEMO_SCHOOL.motto,
        location: DEMO_SCHOOL.location,
      });
      const rc: ReportCardDTO = {
        ...rcBase,
        pdfSha256: 'seed-sha256-verified',
        pdfSizeBytes: pdfBytes.byteLength,
        downloadPath: `/api/report-cards/${rcBase.id}/download`,
      };
      store.reportCards.set(`${DEMO_SCHOOL.id}:${rc.id}`, rc);
      store.reportCardBlobs.set(`${DEMO_SCHOOL.id}:${rc.id}`, pdfBytes);
    }

    if (ananya) {
      const asmt = store.assessments.get(`${DEMO_SCHOOL.id}:asmt-demo-5b-evs-t1`)!;
      store.assessmentMarks.set(`${DEMO_SCHOOL.id}:asmt-demo-5b-evs-t1:${ananya.id}`, {
        assessmentId: asmt.id,
        schoolId: DEMO_SCHOOL.id,
        classId: ananya.classId,
        studentId: ananya.id,
        studentName: ananya.displayName,
        admissionCode: ananya.admissionCode,
        rollNumber: ananya.rollNumber,
        status: 'present',
        marksObtained: 46,
        remarks: 'Creative project presentation.',
        updatedAtIso: nowIso,
        updatedByUid: asmt.teacherUid,
        updatedByName: asmt.teacherName,
      });
    }

    // Phase 3D — Seed synthetic demo finance settings, fee categories, structures, invoices, verified payment, ledger & PDFs
    const schoolInfoPdf = {
      name: DEMO_SCHOOL.name,
      location: DEMO_SCHOOL.location,
      contactEmail: 'accounts@vda-demo.invalid',
      contactPhone: '+91 33 0000 0000',
    };
    store.financeSettings.set(DEMO_SCHOOL.id, {
      schoolId: DEMO_SCHOOL.id,
      currency: 'INR',
      allowPartialPayments: true,
      minPartialPaymentPaise: 50000, // INR 500.00
      allowOverpayment: false,
      receiptPrefix: 'VDA-RCP',
      invoicePrefix: 'VDA-INV',
      gatewayProviderName: 'razorpay_compatible_sandbox',
      gatewayMode: 'sandbox_test',
      livePaymentsEnabled: false,
      updatedAtIso: nowIso,
      updatedByUid: 'usr-seed-system',
      updatedByName: 'System Seed (Synthetic Demo)',
    });

    const demoFeeCategories: Array<{ id: string; name: string; code: string; description: string }> = [
      { id: 'cat-admission', name: 'Admission Fee', code: 'ADM', description: 'One-time admission processing fee.' },
      { id: 'cat-tuition', name: 'Tuition Fee', code: 'TUI', description: 'Quarterly academic tuition fee.' },
      { id: 'cat-annual', name: 'Annual Development Fee', code: 'ANN', description: 'Annual campus and academic resources fee.' },
      { id: 'cat-exam', name: 'Examination Fee', code: 'EXM', description: 'Term assessment and report card processing fee.' },
      { id: 'cat-lab', name: 'Laboratory Fee', code: 'LAB', description: 'Science and practical lab usage fee.' },
      { id: 'cat-library', name: 'Library Fee', code: 'LIB', description: 'School library membership and book maintenance.' },
      { id: 'cat-computer', name: 'Computer Lab Fee', code: 'CMP', description: 'Computer lab systems and coursework software.' },
      { id: 'cat-transport', name: 'Transportation Fee', code: 'TRN', description: 'Optional school bus route service fee.' },
      { id: 'cat-activity', name: 'Activity & Sports Fee', code: 'ACT', description: 'Co-curricular clubs and sports equipment.' },
    ];
    for (const c of demoFeeCategories) {
      store.feeCategories.set(`${DEMO_SCHOOL.id}:${c.id}`, {
        id: c.id,
        schoolId: DEMO_SCHOOL.id,
        name: c.name,
        code: c.code,
        description: c.description,
        isActive: true,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      });
    }

    const tuition8aInstalments = buildInstalmentSchedulePaise({
      totalAmountPaise: 1800000, // INR 18,000.00 / yr -> 4 x INR 4,500.00
      frequency: 'quarterly',
      firstDueDateIso: '2026-04-15',
    });
    const tuition5bInstalments = buildInstalmentSchedulePaise({
      totalAmountPaise: 1400000, // INR 14,000.00 / yr -> 4 x INR 3,500.00
      frequency: 'quarterly',
      firstDueDateIso: '2026-04-15',
    });

    const fs8aTuition: FeeStructureDTO = {
      id: 'fs-demo-8a-tuition',
      schoolId: DEMO_SCHOOL.id,
      academicYearId: defaultYearId,
      academicYearLabel: '2026-27',
      categoryId: 'cat-tuition',
      categoryName: 'Tuition Fee',
      title: 'Class VIII Quarterly Tuition (2026-27)',
      description: 'Four quarterly tuition instalments for Class VIII.',
      classId: 'cls-8a',
      classDisplayName: 'Class VIII - Section A',
      sectionName: 'Section A',
      currency: 'INR',
      amountPaise: 1800000,
      frequency: 'quarterly',
      instalments: tuition8aInstalments,
      dueDateIso: '2026-04-15',
      lateFeePolicy: { type: 'fixed', value: 15000, gracePeriodDays: 7, maxLateFeePaise: 50000 },
      status: 'active',
      version: 1,
      history: [
        {
          version: 1,
          action: 'activated',
          summary: 'Seeded synthetic active tuition structure for Class VIII - Section A.',
          snapshotAmountPaise: 1800000,
          snapshotStatus: 'active',
          actorUid: 'usr-seed-system',
          actorName: 'System Seed (Synthetic Demo)',
          createdAtIso: nowIso,
        },
      ],
      createdByUid: 'usr-seed-system',
      createdByName: 'System Seed (Synthetic Demo)',
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const fs8aExam: FeeStructureDTO = {
      id: 'fs-demo-8a-exam',
      schoolId: DEMO_SCHOOL.id,
      academicYearId: defaultYearId,
      academicYearLabel: '2026-27',
      categoryId: 'cat-exam',
      categoryName: 'Examination Fee',
      title: 'Term 2 Examination Fee (Class VIII)',
      description: 'Term 2 written and practical examination fee.',
      classId: 'cls-8a',
      classDisplayName: 'Class VIII - Section A',
      sectionName: 'Section A',
      currency: 'INR',
      amountPaise: 120000,
      frequency: 'one_time',
      instalments: [{ instalmentNumber: 1, label: 'One-Time Payment', amountPaise: 120000, dueDateIso: addDaysIso(15) }],
      dueDateIso: addDaysIso(15),
      lateFeePolicy: { type: 'none', value: 0, gracePeriodDays: 0, maxLateFeePaise: 0 },
      status: 'active',
      version: 1,
      history: [
        {
          version: 1,
          action: 'activated',
          summary: 'Seeded synthetic active examination fee for Class VIII - Section A.',
          snapshotAmountPaise: 120000,
          snapshotStatus: 'active',
          actorUid: 'usr-seed-system',
          actorName: 'System Seed (Synthetic Demo)',
          createdAtIso: nowIso,
        },
      ],
      createdByUid: 'usr-seed-system',
      createdByName: 'System Seed (Synthetic Demo)',
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const fs5bTuition: FeeStructureDTO = {
      id: 'fs-demo-5b-tuition',
      schoolId: DEMO_SCHOOL.id,
      academicYearId: defaultYearId,
      academicYearLabel: '2026-27',
      categoryId: 'cat-tuition',
      categoryName: 'Tuition Fee',
      title: 'Class V Quarterly Tuition (2026-27)',
      description: 'Four quarterly tuition instalments for Class V.',
      classId: 'cls-5b',
      classDisplayName: 'Class V - Section B',
      sectionName: 'Section B',
      currency: 'INR',
      amountPaise: 1400000,
      frequency: 'quarterly',
      instalments: tuition5bInstalments,
      dueDateIso: '2026-04-15',
      lateFeePolicy: { type: 'daily', value: 2500, gracePeriodDays: 5, maxLateFeePaise: 40000 },
      status: 'active',
      version: 1,
      history: [
        {
          version: 1,
          action: 'activated',
          summary: 'Seeded synthetic active tuition structure for Class V - Section B.',
          snapshotAmountPaise: 1400000,
          snapshotStatus: 'active',
          actorUid: 'usr-seed-system',
          actorName: 'System Seed (Synthetic Demo)',
          createdAtIso: nowIso,
        },
      ],
      createdByUid: 'usr-seed-system',
      createdByName: 'System Seed (Synthetic Demo)',
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    for (const fsItem of [fs8aTuition, fs8aExam, fs5bTuition]) {
      store.feeStructures.set(`${DEMO_SCHOOL.id}:${fsItem.id}`, fsItem);
    }

    const pushSeedInvoiceAndPdf = (inv: FeeInvoiceDTO, ledgerDesc: string) => {
      store.feeInvoices.set(`${DEMO_SCHOOL.id}:${inv.id}`, inv);
      store.feeInvoiceBlobs.set(`${DEMO_SCHOOL.id}:${inv.id}`, generateFeeInvoicePdf(inv, schoolInfoPdf));
      store.feeLedger.push({
        id: `led-seed-${inv.id}`,
        schoolId: DEMO_SCHOOL.id,
        studentId: inv.studentId,
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        entryType: 'invoice_issued',
        currency: 'INR',
        debitPaise: inv.originalAmountPaise,
        creditPaise: 0,
        referenceId: inv.id,
        description: ledgerDesc,
        actorUid: 'usr-seed-system',
        actorName: 'System Seed (Synthetic Demo)',
        actorRole: 'school_admin',
        createdAtIso: inv.createdAtIso,
      });
      store.feeInvoiceHistory.push({
        id: `invh-seed-${inv.id}`,
        schoolId: DEMO_SCHOOL.id,
        invoiceId: inv.id,
        action: 'issued',
        summary: `Issued invoice ${inv.invoiceNumber} for ${inv.title}.`,
        deltaPaise: inv.originalAmountPaise,
        resultingBalancePaise: inv.originalAmountPaise,
        actorUid: 'usr-seed-system',
        actorName: 'System Seed (Synthetic Demo)',
        actorRole: 'school_admin',
        createdAtIso: inv.createdAtIso,
      });
    };

    if (aarav) {
      store.feeAssignments.set(`${DEMO_SCHOOL.id}:asgn-demo-aarav-tuition`, {
        id: 'asgn-demo-aarav-tuition',
        schoolId: DEMO_SCHOOL.id,
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        classId: aarav.classId,
        classDisplayName: 'Class VIII - Section A',
        sectionName: aarav.sectionName,
        feeStructureId: fs8aTuition.id,
        categoryId: fs8aTuition.categoryId,
        categoryName: fs8aTuition.categoryName,
        title: fs8aTuition.title,
        currency: 'INR',
        amountPaise: 1800000,
        discountPaise: 0,
        status: 'active',
        assignedByUid: 'usr-seed-system',
        assignedByName: 'System Seed (Synthetic Demo)',
        assignedAtIso: nowIso,
        updatedAtIso: nowIso,
      });

      const invPaidBase: FeeInvoiceDTO = {
        id: 'inv-demo-8a-q1',
        schoolId: DEMO_SCHOOL.id,
        invoiceNumber: 'VDA-INV-2026-0001',
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        classId: aarav.classId,
        classDisplayName: 'Class VIII - Section A',
        sectionName: aarav.sectionName,
        assignmentId: 'asgn-demo-aarav-tuition',
        feeStructureId: fs8aTuition.id,
        categoryId: 'cat-tuition',
        categoryName: 'Tuition Fee',
        title: 'Class VIII Quarterly Tuition',
        frequency: 'quarterly',
        instalmentNumber: 1,
        instalmentLabel: 'Quarter 1',
        currency: 'INR',
        originalAmountPaise: 450000,
        discountPaise: 0,
        lateFeePaise: 0,
        lateFeeWaivedPaise: 0,
        adjustmentDebitPaise: 0,
        adjustmentCreditPaise: 0,
        amountPaidPaise: 450000,
        refundedPaise: 0,
        balancePaise: 0,
        issueDateIso: '2026-04-01',
        dueDateIso: '2026-04-15',
        status: 'paid',
        lateFeePolicy: fs8aTuition.lateFeePolicy,
        lateFeeAppliedCount: 0,
        version: 2,
        downloadPath: '/api/finance/invoices/inv-demo-8a-q1/download',
        createdByUid: 'usr-seed-system',
        createdByName: 'System Seed (Synthetic Demo)',
        createdAtIso: '2026-04-01T08:00:00.000Z',
        updatedAtIso: '2026-04-10T10:15:00.000Z',
      };
      pushSeedInvoiceAndPdf(invPaidBase, 'Issued Quarter 1 tuition fee invoice.');

      const seedPayment: FeePaymentDTO = {
        id: 'pay-demo-8a-q1',
        schoolId: DEMO_SCHOOL.id,
        orderId: 'ord-demo-8a-q1',
        gatewayOrderId: 'order_sandbox_demo0001',
        gatewayPaymentId: 'pay_sandbox_demo0001',
        invoiceId: invPaidBase.id,
        invoiceNumber: invPaidBase.invoiceNumber,
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        classId: aarav.classId,
        classDisplayName: 'Class VIII - Section A',
        categoryName: 'Tuition Fee',
        payerUid: 'usr-seed-parent',
        payerName: 'Debashish Sen (Synthetic Demo)',
        payerRole: 'parent',
        currency: 'INR',
        amountPaise: 450000,
        refundedPaise: 0,
        method: 'online_gateway',
        status: 'verified',
        gatewayMode: 'sandbox_test',
        transactionRef: 'SANDBOX-TXN-2026-0001',
        idempotencyKey: 'seed-pay-8a-q1',
        receiptId: 'rcp-demo-8a-q1',
        receiptNumber: 'VDA-RCP-2026-0001',
        reconciledAtIso: '2026-04-10T10:15:00.000Z',
        paidAtIso: '2026-04-10T10:15:00.000Z',
        createdAtIso: '2026-04-10T10:15:00.000Z',
        updatedAtIso: '2026-04-10T10:15:00.000Z',
      };
      store.feePayments.set(`${DEMO_SCHOOL.id}:${seedPayment.id}`, seedPayment);
      store.feeLedger.push({
        id: 'led-seed-pay-8a-q1',
        schoolId: DEMO_SCHOOL.id,
        studentId: aarav.id,
        invoiceId: invPaidBase.id,
        invoiceNumber: invPaidBase.invoiceNumber,
        entryType: 'payment_verified',
        currency: 'INR',
        debitPaise: 0,
        creditPaise: 450000,
        referenceId: seedPayment.id,
        description: `Verified sandbox payment ${seedPayment.transactionRef}.`,
        actorUid: 'usr-seed-parent',
        actorName: seedPayment.payerName,
        actorRole: 'parent',
        createdAtIso: '2026-04-10T10:15:00.000Z',
      });

      const receiptBase = {
        id: 'rcp-demo-8a-q1',
        schoolId: DEMO_SCHOOL.id,
        receiptNumber: 'VDA-RCP-2026-0001',
        verificationCode: 'VDA-VER-8A01-DEMO',
        paymentId: seedPayment.id,
        transactionRef: seedPayment.transactionRef,
        invoiceId: invPaidBase.id,
        invoiceNumber: invPaidBase.invoiceNumber,
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        classDisplayName: 'Class VIII - Section A',
        sectionName: aarav.sectionName,
        academicYearLabel: '2026-27',
        categoryName: 'Tuition Fee',
        currency: 'INR' as const,
        amountPaidPaise: 450000,
        remainingBalancePaise: 0,
        method: 'online_gateway' as const,
        status: 'issued' as const,
        paymentDateIso: '2026-04-10T10:15:00.000Z',
        issuedAtIso: '2026-04-10T10:15:00.000Z',
        issuedByUid: 'usr-seed-system',
        issuedByName: 'VDA Connect Ledger',
      };
      const rcpPdf = generateFeeReceiptPdf(receiptBase, schoolInfoPdf);
      const rcpSha = crypto.createHash('sha256').update(rcpPdf).digest('hex');
      store.feeReceipts.set(`${DEMO_SCHOOL.id}:${receiptBase.id}`, {
        ...receiptBase,
        pdfSha256: rcpSha,
        pdfSizeBytes: rcpPdf.byteLength,
        downloadPath: `/api/finance/receipts/${receiptBase.id}/download`,
      });
      store.feeReceiptBlobs.set(`${DEMO_SCHOOL.id}:${receiptBase.id}`, rcpPdf);

      const invUpcoming: FeeInvoiceDTO = {
        id: 'inv-demo-8a-exam',
        schoolId: DEMO_SCHOOL.id,
        invoiceNumber: 'VDA-INV-2026-0002',
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        classId: aarav.classId,
        classDisplayName: 'Class VIII - Section A',
        sectionName: aarav.sectionName,
        assignmentId: null,
        feeStructureId: fs8aExam.id,
        categoryId: 'cat-exam',
        categoryName: 'Examination Fee',
        title: 'Term 2 Examination Fee',
        frequency: 'one_time',
        instalmentNumber: 1,
        instalmentLabel: 'One-Time Payment',
        currency: 'INR',
        originalAmountPaise: 120000,
        discountPaise: 0,
        lateFeePaise: 0,
        lateFeeWaivedPaise: 0,
        adjustmentDebitPaise: 0,
        adjustmentCreditPaise: 0,
        amountPaidPaise: 0,
        refundedPaise: 0,
        balancePaise: 120000,
        issueDateIso: addDaysIso(-5),
        dueDateIso: addDaysIso(15),
        status: 'issued',
        lateFeePolicy: fs8aExam.lateFeePolicy,
        lateFeeAppliedCount: 0,
        version: 1,
        downloadPath: '/api/finance/invoices/inv-demo-8a-exam/download',
        createdByUid: 'usr-seed-system',
        createdByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      };
      pushSeedInvoiceAndPdf(invUpcoming, 'Issued Term 2 examination fee invoice.');

      const invPartial: FeeInvoiceDTO = {
        id: 'inv-demo-8a-q2',
        schoolId: DEMO_SCHOOL.id,
        invoiceNumber: 'VDA-INV-2026-0003',
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        classId: aarav.classId,
        classDisplayName: 'Class VIII - Section A',
        sectionName: aarav.sectionName,
        assignmentId: 'asgn-demo-aarav-tuition',
        feeStructureId: fs8aTuition.id,
        categoryId: 'cat-tuition',
        categoryName: 'Tuition Fee',
        title: 'Class VIII Quarterly Tuition',
        frequency: 'quarterly',
        instalmentNumber: 2,
        instalmentLabel: 'Quarter 2',
        currency: 'INR',
        originalAmountPaise: 450000,
        discountPaise: 50000, // INR 500 approved merit scholarship
        lateFeePaise: 0,
        lateFeeWaivedPaise: 0,
        adjustmentDebitPaise: 0,
        adjustmentCreditPaise: 0,
        amountPaidPaise: 200000,
        refundedPaise: 0,
        balancePaise: computeInvoiceBalancePaise({
          originalAmountPaise: 450000,
          discountPaise: 50000,
          lateFeePaise: 0,
          lateFeeWaivedPaise: 0,
          adjustmentDebitPaise: 0,
          adjustmentCreditPaise: 0,
          amountPaidPaise: 200000,
          refundedPaise: 0,
        }).balancePaise,
        issueDateIso: '2026-07-01',
        dueDateIso: '2026-07-15',
        status: 'partially_paid',
        lateFeePolicy: fs8aTuition.lateFeePolicy,
        lateFeeAppliedCount: 0,
        version: 2,
        downloadPath: '/api/finance/invoices/inv-demo-8a-q2/download',
        createdByUid: 'usr-seed-system',
        createdByName: 'System Seed (Synthetic Demo)',
        createdAtIso: '2026-07-01T08:00:00.000Z',
        updatedAtIso: '2026-07-12T09:00:00.000Z',
      };
      pushSeedInvoiceAndPdf(invPartial, 'Issued Quarter 2 tuition fee invoice.');
      store.feeConcessions.set(`${DEMO_SCHOOL.id}:conc-demo-8a-q2`, {
        id: 'conc-demo-8a-q2',
        schoolId: DEMO_SCHOOL.id,
        studentId: aarav.id,
        studentName: aarav.displayName,
        admissionCode: aarav.admissionCode,
        classDisplayName: 'Class VIII - Section A',
        invoiceId: invPartial.id,
        invoiceNumber: invPartial.invoiceNumber,
        category: 'merit',
        concessionType: 'fixed',
        value: 50000,
        computedAmountPaise: 50000,
        reason: 'Synthetic demo merit scholarship waiver.',
        status: 'approved',
        requestedByUid: 'usr-seed-system',
        requestedByName: 'System Seed (Synthetic Demo)',
        approvedByUid: 'usr-seed-system',
        approvedByName: 'School Administrator (Demo)',
        createdAtIso: '2026-07-05T08:00:00.000Z',
        reviewedAtIso: '2026-07-06T08:00:00.000Z',
      });
    }

    if (ananya) {
      const invOverdue: FeeInvoiceDTO = {
        id: 'inv-demo-5b-q1',
        schoolId: DEMO_SCHOOL.id,
        invoiceNumber: 'VDA-INV-2026-0004',
        academicYearId: defaultYearId,
        academicYearLabel: '2026-27',
        studentId: ananya.id,
        studentName: ananya.displayName,
        admissionCode: ananya.admissionCode,
        classId: ananya.classId,
        classDisplayName: 'Class V - Section B',
        sectionName: ananya.sectionName,
        assignmentId: null,
        feeStructureId: fs5bTuition.id,
        categoryId: 'cat-tuition',
        categoryName: 'Tuition Fee',
        title: 'Class V Quarterly Tuition',
        frequency: 'quarterly',
        instalmentNumber: 1,
        instalmentLabel: 'Quarter 1',
        currency: 'INR',
        originalAmountPaise: 350000,
        discountPaise: 0,
        lateFeePaise: 0,
        lateFeeWaivedPaise: 0,
        adjustmentDebitPaise: 0,
        adjustmentCreditPaise: 0,
        amountPaidPaise: 0,
        refundedPaise: 0,
        balancePaise: 350000,
        issueDateIso: addDaysIso(-30),
        dueDateIso: addDaysIso(-12),
        status: 'overdue',
        lateFeePolicy: fs5bTuition.lateFeePolicy,
        lateFeeAppliedCount: 0,
        version: 1,
        downloadPath: '/api/finance/invoices/inv-demo-5b-q1/download',
        createdByUid: 'usr-seed-system',
        createdByName: 'System Seed (Synthetic Demo)',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      };
      pushSeedInvoiceAndPdf(invOverdue, 'Issued Class V Quarter 1 tuition invoice.');
    }

    store.financeCounters.set(`${DEMO_SCHOOL.id}:invoice`, 4);
    store.financeCounters.set(`${DEMO_SCHOOL.id}:receipt`, 1);
  }

  // If server-side bootstrap password is configured via process.env, provision initial school_admin
  const envAdminPass = process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim();
  if (envAdminPass && envAdminPass.length >= 10 && store.schools.has(DEMO_SCHOOL.id)) {
    const adminUid = 'usr-env-admin-vda';
    store.users.set(adminUid, {
      uid: adminUid,
      schoolId: DEMO_SCHOOL.id,
      role: 'school_admin',
      displayName: 'School Administrator',
      firstName: deriveFirstName('School Administrator'),
      email: 'admin@vda-demo.invalid',
      passwordHash: hashSecret(envAdminPass),
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    });
    store.claimedBootstrapSchools.add(DEMO_SCHOOL.id);
  }

  return store;
}
