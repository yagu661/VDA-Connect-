import { DEMO_SCHOOL, DEMO_STUDENTS } from '../packages/synthetic-data';
import {
  maskIndianMobile,
  normalizeIndianMobile,
  toIndianE164,
} from '../packages/business-logic';
import type {
  AuditLogEntry,
  ImportJobStatus,
  OtpChallengePurpose,
  ParentChildLink,
  StudentCredentialMeta,
  UserRole,
} from '../packages/types';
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
