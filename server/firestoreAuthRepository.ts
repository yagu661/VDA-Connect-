import crypto from 'crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { DEMO_SCHOOL, DEMO_STUDENTS } from '../packages/synthetic-data';
import {
  maskIndianMobile,
  normalizeIndianMobile,
  toIndianE164,
} from '../packages/business-logic';
import type {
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
  PersistedNotificationDTO,
  ReportCardDTO,
  ReportCardStatus,
  ResultCorrectionRequestDTO,
  ScheduleConfigDTO,
  StudentCredentialMeta,
  TimetableDTO,
  TimetableHistoryEntryDTO,
} from '../packages/types';
import {
  computeMobileBlindIndex,
  generateRandomId,
  hashSecret,
} from './crypto';
import {
  DEFAULT_PAGE_SIZE,
  IMPORT_CHUNK_SIZE,
  IMPORT_LEASE_TTL_MS,
  MAX_PAGE_SIZE,
  type AcquireImportLeaseInput,
  type AcquireImportLeaseResult,
  type AtomicFailure,
  type AtomicOutcome,
  type AtomicResult,
  type AuditLogPageQuery,
  type AuditLogWithTimestamp,
  type AuthRepository,
  type ClaimInitialAdminInput,
  type ReleaseImportLeaseInput,
  type CommitStudentImportInput,
  type CommitStudentImportOutput,
  type CompleteParentRegistrationInput,
  type CompleteParentRegistrationOutput,
  type CompletePasswordResetInput,
  type CreateAcademicYearInput,
  type CreateStaffAccountInput,
  type CreateStudentAtomicInput,
  type ExistingAdmissionLockSummary,
  type FailedLoginRecord,
  type ImportJobFailureDetails,
  type ApproveParentLinkInput,
  type LinkParentToStudentInput,
  type PageResult,
  type ParentChildLinkRecord,
  type ParentPageQuery,
  type ReassignStudentsClassInput,
  type ResetStudentPasswordInput,
  type ResetStudentPasswordOutput,
  type RevokeParentLinkInput,
  type StaffPageQuery,
  type UpdateParentAccountStatusInput,
  type StudentHistoryPageQuery,
  type StudentLifecycleTransitionInput,
  type StudentPageQuery,
  type UpdateAcademicYearInput,
  type UpdateSchoolProfileInput,
  type UpdateStaffAccountInput,
  type UpdateStudentOfficialInput,
  type UpsertTeacherAssignmentsInput,
} from './authRepository';
import {
  DEMO_SECONDARY_SCHOOL_ID,
  DEMO_SYNTHETIC_PARENT_MOBILE,
  type StoredAcademicYear,
  type StoredClassSection,
  type StoredImportBatch,
  type StoredImportChunk,
  type StoredOtpChallenge,
  type StoredRegistrationToken,
  type StoredSchoolRecord,
  type StoredSessionRecord,
  type StoredStudentAdmission,
  type StoredStudentHistoryEvent,
  type StoredSubject,
  type StoredTeacherAssignment,
  type StoredUserAccount,
} from './authStore';

/**
 * VDA Connect — Phase 2B Persistent Firestore Authentication Repository (Server Only)
 *
 * Uses Firebase Admin SDK transactions and deterministic uniqueness-lock documents so
 * concurrent registrations, admin bootstrap claims, OTP verification/consumption,
 * session revocations, password resets, and roster imports remain strictly atomic.
 *
 * Document structure:
 *   Top-level server-only collections:
 *     /authSessions/{tokenHash}
 *     /authRegistrationTokens/{tokenHash}
 *     /authChallenges/{challengeId}
 *     /authRateLimits/{sha256(bucketKey)}
 *     /authFailedLogins/{sha256(lockKey)}
 *     /authUserDirectory/{uid}
 *
 *   School-scoped subcollections (/schools/{schoolId}/...):
 *     users/{uid}
 *     students/{studentId}
 *     admissionMobileIndex/{mobileBlindIndex}
 *     parentMobileLocks/{mobileBlindIndex}
 *     staffEmailLocks/{sha256(emailLower)}
 *     admissionCodeLocks/{sha256(admissionCodeLower)}
 *     parentChildLinks/{parentUid}_{studentId}
 *     studentCredentialMeta/{studentId}
 *     importBatches/{batchId}
 *     auditLogs/{logId}
 *     bootstrapLock/initial
 */

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function deriveFirstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName.trim();
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export class FirestoreAuthRepository implements AuthRepository {
  readonly db: Firestore;

  constructor(db: Firestore) {
    this.db = db;
  }

  private schoolRef(schoolId: string) {
    return this.db.collection('schools').doc(schoolId);
  }

  private userRef(schoolId: string, uid: string) {
    return this.schoolRef(schoolId).collection('users').doc(uid);
  }

  private studentRef(schoolId: string, studentId: string) {
    return this.schoolRef(schoolId).collection('students').doc(studentId);
  }

  private studentMetaRef(schoolId: string, studentId: string) {
    return this.schoolRef(schoolId).collection('studentCredentialMeta').doc(studentId);
  }

  private admissionMobileIndexRef(schoolId: string, mobileBlindIndex: string) {
    return this.schoolRef(schoolId).collection('admissionMobileIndex').doc(mobileBlindIndex);
  }

  private parentMobileLockRef(schoolId: string, mobileBlindIndex: string) {
    return this.schoolRef(schoolId).collection('parentMobileLocks').doc(mobileBlindIndex);
  }

  private staffEmailLockRef(schoolId: string, emailLower: string) {
    return this.schoolRef(schoolId).collection('staffEmailLocks').doc(sha256Hex(emailLower));
  }

  private admissionCodeLockRef(schoolId: string, admissionCodeLower: string) {
    return this.schoolRef(schoolId)
      .collection('admissionCodeLocks')
      .doc(sha256Hex(admissionCodeLower));
  }

  private studentUsernameLockRef(schoolId: string, usernameLower: string) {
    return this.schoolRef(schoolId)
      .collection('studentUsernameLocks')
      .doc(sha256Hex(usernameLower));
  }

  private parentChildLinkRef(schoolId: string, parentUid: string, studentId: string) {
    return this.schoolRef(schoolId)
      .collection('parentChildLinks')
      .doc(`${parentUid}_${studentId}`);
  }

  private bootstrapLockRef(schoolId: string) {
    return this.schoolRef(schoolId).collection('bootstrapLock').doc('initial');
  }

  private academicYearRef(schoolId: string, yearId: string) {
    return this.schoolRef(schoolId).collection('academicYears').doc(yearId);
  }

  private classRef(schoolId: string, classId: string) {
    return this.schoolRef(schoolId).collection('classes').doc(classId);
  }

  private subjectRef(schoolId: string, subjectId: string) {
    return this.schoolRef(schoolId).collection('subjects').doc(subjectId);
  }

  private teacherAssignmentRef(schoolId: string, teacherUid: string, classId: string) {
    return this.schoolRef(schoolId)
      .collection('teacherAssignments')
      .doc(`${teacherUid}_${classId}`);
  }

  // Canonical school-scoped path: /schools/{schoolId}/studentHistory/{eventId}
  // Matches firebase/firestore.rules and supports tenant-scoped idempotency queries.
  private studentHistoryRef(schoolId: string, eventId: string) {
    return this.schoolRef(schoolId).collection('studentHistory').doc(eventId);
  }

  private auditLogRef(schoolId: string, logId: string) {
    return this.schoolRef(schoolId).collection('auditLogs').doc(logId);
  }

  private importBatchRef(schoolId: string, batchId: string) {
    return this.schoolRef(schoolId).collection('importBatches').doc(batchId);
  }

  private importChunkRef(schoolId: string, batchId: string, chunkIndex: number) {
    return this.importBatchRef(schoolId, batchId).collection('chunks').doc(String(chunkIndex));
  }

  private sessionRef(tokenHash: string) {
    return this.db.collection('authSessions').doc(tokenHash);
  }

  private regTokenRef(tokenHash: string) {
    return this.db.collection('authRegistrationTokens').doc(tokenHash);
  }

  private challengeRef(challengeId: string) {
    return this.db.collection('authChallenges').doc(challengeId);
  }

  private rateLimitRef(bucketKey: string) {
    return this.db.collection('authRateLimits').doc(sha256Hex(bucketKey));
  }

  private failedLoginRef(lockKey: string) {
    return this.db.collection('authFailedLogins').doc(sha256Hex(lockKey));
  }

  private userDirectoryRef(uid: string) {
    return this.db.collection('authUserDirectory').doc(uid);
  }

  // --- Schools ---

  async listSchools(): Promise<StoredSchoolRecord[]> {
    const snap = await this.db.collection('schools').limit(MAX_PAGE_SIZE).get();
    return snap.docs.map((d) => d.data() as StoredSchoolRecord);
  }

  async getSchool(schoolId: string): Promise<StoredSchoolRecord | null> {
    const snap = await this.schoolRef(schoolId).get();
    return snap.exists ? (snap.data() as StoredSchoolRecord) : null;
  }

  async hasSchool(schoolId: string): Promise<boolean> {
    const snap = await this.schoolRef(schoolId).get();
    return snap.exists;
  }

  // --- Bootstrap Lock ---

  async isBootstrapClaimed(schoolId: string): Promise<boolean> {
    const snap = await this.bootstrapLockRef(schoolId).get();
    return snap.exists;
  }

  async hasAnyAdmin(schoolId: string): Promise<boolean> {
    const snap = await this.schoolRef(schoolId)
      .collection('users')
      .where('role', 'in', ['school_admin', 'super_admin'])
      .limit(1)
      .get();
    return !snap.empty;
  }

  async claimInitialAdminAtomic(
    input: ClaimInitialAdminInput
  ): Promise<AtomicOutcome<{ account: StoredUserAccount; session: StoredSessionRecord }>> {
    return this.db.runTransaction(async (tx) => {
      const schoolRef = this.schoolRef(input.schoolId);
      const lockRef = this.bootstrapLockRef(input.schoolId);
      const emailLower = (input.account.email ?? '').toLowerCase();
      const emailLockRef = this.staffEmailLockRef(input.schoolId, emailLower);

      const [schoolSnap, lockSnap, emailLockSnap, existingAdminSnap] = await Promise.all([
        tx.get(schoolRef),
        tx.get(lockRef),
        tx.get(emailLockRef),
        tx.get(
          schoolRef
            .collection('users')
            .where('role', 'in', ['school_admin', 'super_admin'])
            .limit(1)
        ),
      ]);

      if (!schoolSnap.exists) {
        return {
          ok: false,
          code: 'SCHOOL_NOT_FOUND',
          statusCode: 404,
          message: 'School identifier was not found.',
        };
      }

      if (input.hasEnvOverride || lockSnap.exists || !existingAdminSnap.empty) {
        return {
          ok: false,
          code: 'BOOTSTRAP_LOCKED',
          statusCode: 409,
          message: 'Initial administrator setup is already complete and locked for this school.',
        };
      }

      if (emailLockSnap.exists) {
        return {
          ok: false,
          code: 'DUPLICATE_EMAIL',
          statusCode: 409,
          message: 'A staff account with this email already exists in this school.',
        };
      }

      const nowMs = input.session.createdAtMs;
      tx.set(lockRef, {
        schoolId: input.schoolId,
        claimedByUid: input.account.uid,
        claimedAtIso: input.account.createdAtIso,
      });
      tx.set(emailLockRef, {
        schoolId: input.schoolId,
        uid: input.account.uid,
        createdAtIso: input.account.createdAtIso,
      });
      tx.set(this.userRef(input.schoolId, input.account.uid), stripUndefined({ ...input.account }));
      tx.set(this.userDirectoryRef(input.account.uid), {
        schoolId: input.schoolId,
        role: input.account.role,
        updatedAtMs: nowMs,
      });
      tx.set(this.sessionRef(input.session.tokenHash), stripUndefined({ ...input.session }));
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLog.id),
        stripUndefined({
          ...input.auditLog,
          createdAtMs: input.auditLog.createdAtMs ?? nowMs,
        })
      );

      return {
        ok: true,
        value: { account: input.account, session: input.session },
      };
    });
  }

  // --- Users ---

  async getUserByUid(uid: string, schoolId?: string): Promise<StoredUserAccount | null> {
    if (schoolId) {
      const snap = await this.userRef(schoolId, uid).get();
      return snap.exists ? (snap.data() as StoredUserAccount) : null;
    }

    const dirSnap = await this.userDirectoryRef(uid).get();
    if (!dirSnap.exists) return null;
    const dir = dirSnap.data() as { schoolId?: string };
    if (!dir?.schoolId) return null;
    const snap = await this.userRef(dir.schoolId, uid).get();
    return snap.exists ? (snap.data() as StoredUserAccount) : null;
  }

  async findParentByMobileIndex(
    schoolId: string,
    mobileBlindIndex: string
  ): Promise<StoredUserAccount | null> {
    const lockSnap = await this.parentMobileLockRef(schoolId, mobileBlindIndex).get();
    if (lockSnap.exists) {
      const lock = lockSnap.data() as { parentUid?: string };
      if (lock.parentUid) {
        const userSnap = await this.userRef(schoolId, lock.parentUid).get();
        if (userSnap.exists) return userSnap.data() as StoredUserAccount;
      }
    }
    const q = await this.schoolRef(schoolId)
      .collection('users')
      .where('role', '==', 'parent')
      .where('mobileBlindIndex', '==', mobileBlindIndex)
      .limit(1)
      .get();
    return q.empty ? null : (q.docs[0].data() as StoredUserAccount);
  }

  async findStudentByUsername(
    schoolId: string,
    usernameLower: string
  ): Promise<StoredUserAccount | null> {
    const lockSnap = await this.studentUsernameLockRef(schoolId, usernameLower).get();
    if (lockSnap.exists) {
      const lock = lockSnap.data() as { userId?: string };
      if (lock.userId) {
        const userSnap = await this.userRef(schoolId, lock.userId).get();
        if (userSnap.exists) return userSnap.data() as StoredUserAccount;
      }
    }
    const q = await this.schoolRef(schoolId)
      .collection('users')
      .where('role', '==', 'student')
      .where('username', '==', usernameLower)
      .limit(1)
      .get();
    return q.empty ? null : (q.docs[0].data() as StoredUserAccount);
  }

  async findStaffByEmail(
    schoolId: string,
    emailLower: string
  ): Promise<StoredUserAccount | null> {
    const lockSnap = await this.staffEmailLockRef(schoolId, emailLower).get();
    if (lockSnap.exists) {
      const lock = lockSnap.data() as { uid?: string };
      if (lock.uid) {
        const userSnap = await this.userRef(schoolId, lock.uid).get();
        if (userSnap.exists) {
          const u = userSnap.data() as StoredUserAccount;
          if (u.role !== 'parent' && u.role !== 'student') return u;
        }
      }
    }
    const q = await this.schoolRef(schoolId)
      .collection('users')
      .where('email', '==', emailLower)
      .limit(1)
      .get();
    if (q.empty) return null;
    const u = q.docs[0].data() as StoredUserAccount;
    return u.role !== 'parent' && u.role !== 'student' ? u : null;
  }

  async listStaffAccounts(schoolId: string): Promise<StoredUserAccount[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('users')
      .where('role', 'in', ['super_admin', 'school_admin', 'teacher', 'accountant'])
      .limit(MAX_PAGE_SIZE)
      .get();
    return snap.docs.map((d) => d.data() as StoredUserAccount);
  }

  async listStaffAccountsPaginated(
    query: StaffPageQuery
  ): Promise<PageResult<StoredUserAccount>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    let ref: FirebaseFirestore.Query = this.schoolRef(query.schoolId).collection('users');

    if (query.role) {
      ref = ref.where('role', '==', query.role);
    } else {
      ref = ref.where('role', 'in', ['super_admin', 'school_admin', 'teacher', 'accountant']);
    }
    if (query.isActive !== undefined) {
      ref = ref.where('isActive', '==', query.isActive);
    }
    if (query.accountStatus) {
      ref = ref.where('accountStatus', '==', query.accountStatus);
    }
    ref = ref.orderBy('createdAtIso', 'desc');

    if (query.cursor) {
      const cursorSnap = await this.userRef(query.schoolId, query.cursor).get();
      if (cursorSnap.exists) {
        ref = ref.startAfter(cursorSnap);
      }
    }

    const snap = await ref.limit(pageSize + 1).get();
    const hasMore = snap.docs.length > pageSize;
    const docs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const items = docs.map((d) => d.data() as StoredUserAccount);
    return {
      items,
      hasMore,
      nextCursor: hasMore && docs.length > 0 ? docs[docs.length - 1].id : null,
    };
  }

  async createStaffAccountAtomic(
    input: CreateStaffAccountInput
  ): Promise<AtomicOutcome<StoredUserAccount>> {
    const emailLower = (input.account.email ?? '').toLowerCase();
    return this.db.runTransaction(async (tx) => {
      const schoolSnap = await tx.get(this.schoolRef(input.account.schoolId));
      if (!schoolSnap.exists) {
        return {
          ok: false,
          code: 'SCHOOL_NOT_FOUND',
          statusCode: 404,
          message: 'School identifier was not found.',
        };
      }

      const emailLockRef = this.staffEmailLockRef(input.account.schoolId, emailLower);
      const emailLockSnap = await tx.get(emailLockRef);
      if (emailLockSnap.exists) {
        return {
          ok: false,
          code: 'DUPLICATE_EMAIL',
          statusCode: 409,
          message: 'A staff account with this email already exists in this school.',
        };
      }

      const accountNormalized: StoredUserAccount = {
        ...input.account,
        email: emailLower,
      };
      const nowMs = Date.parse(accountNormalized.createdAtIso) || Date.now();

      tx.set(emailLockRef, {
        schoolId: accountNormalized.schoolId,
        uid: accountNormalized.uid,
        createdAtIso: accountNormalized.createdAtIso,
      });
      tx.set(
        this.userRef(accountNormalized.schoolId, accountNormalized.uid),
        stripUndefined({ ...accountNormalized })
      );
      tx.set(this.userDirectoryRef(accountNormalized.uid), {
        schoolId: accountNormalized.schoolId,
        role: accountNormalized.role,
        updatedAtMs: nowMs,
      });
      tx.set(
        this.auditLogRef(accountNormalized.schoolId, input.auditLog.id),
        stripUndefined({
          ...input.auditLog,
          createdAtMs: input.auditLog.createdAtMs ?? nowMs,
        })
      );

      return { ok: true, value: accountNormalized };
    });
  }

  async updateStaffAccountAtomic(
    input: UpdateStaffAccountInput
  ): Promise<AtomicOutcome<StoredUserAccount>> {
    const outcome = await this.db.runTransaction(async (tx) => {
      const dirSnap = await tx.get(this.userDirectoryRef(input.targetUid));
      let targetSchoolId: string | null = null;
      if (dirSnap.exists) {
        targetSchoolId = (dirSnap.data() as { schoolId?: string }).schoolId ?? null;
      } else {
        targetSchoolId = input.actorSchoolId;
      }

      if (!targetSchoolId) {
        return {
          ok: false as const,
          code: 'STAFF_NOT_FOUND',
          statusCode: 404,
          message: 'Staff account was not found.',
        };
      }

      const targetRef = this.userRef(targetSchoolId, input.targetUid);
      const targetSnap = await tx.get(targetRef);
      if (!targetSnap.exists) {
        return {
          ok: false as const,
          code: 'STAFF_NOT_FOUND',
          statusCode: 404,
          message: 'Staff account was not found.',
        };
      }

      const target = targetSnap.data() as StoredUserAccount;
      if (target.role === 'parent' || target.role === 'student') {
        return {
          ok: false as const,
          code: 'STAFF_NOT_FOUND',
          statusCode: 404,
          message: 'Staff account was not found.',
        };
      }

      if (!input.canManage(target)) {
        return {
          ok: false as const,
          code: 'ACCOUNT_MANAGEMENT_DENIED',
          statusCode: 403,
          message: 'You are not authorized to modify this account.',
        };
      }

      if (input.patch.role && !input.canAssign(target, input.patch.role)) {
        return {
          ok: false as const,
          code: 'ROLE_ESCALATION_DENIED',
          statusCode: 403,
          message: 'You do not have permission to assign this role.',
        };
      }

      const prevRole = target.role;
      const prevActive = target.isActive;
      const prevStatus = target.accountStatus ?? (prevActive ? 'active' : 'deactivated');
      const updated: StoredUserAccount = { ...target };

      if (input.patch.role !== undefined) updated.role = input.patch.role;
      if (input.patch.accountStatus !== undefined) {
        updated.accountStatus = input.patch.accountStatus;
        updated.isActive = input.patch.accountStatus === 'active';
        if (input.patch.statusReason !== undefined) updated.statusReason = input.patch.statusReason;
        if (input.patch.accountStatus === 'suspended') {
          updated.suspendedAtIso = input.nowIso;
        } else if (input.patch.accountStatus === 'deactivated') {
          updated.deactivatedAtIso = input.nowIso;
        } else {
          updated.statusReason = undefined;
        }
      } else if (input.patch.isActive !== undefined) {
        updated.isActive = input.patch.isActive;
        updated.accountStatus = input.patch.isActive ? 'active' : 'deactivated';
        if (input.patch.statusReason !== undefined) updated.statusReason = input.patch.statusReason;
      }
      if (input.patch.displayName !== undefined) {
        updated.displayName = input.patch.displayName;
        updated.firstName = input.patch.firstName ?? deriveFirstName(input.patch.displayName);
      }
      if (input.patch.department !== undefined) updated.department = input.patch.department;
      if (input.patch.employeeCode !== undefined) updated.employeeCode = input.patch.employeeCode;
      if (input.patch.qualification !== undefined) updated.qualification = input.patch.qualification;
      if (input.patch.contactMasked !== undefined) updated.contactMasked = input.patch.contactMasked;

      const nextStatus = updated.accountStatus ?? (updated.isActive ? 'active' : 'deactivated');
      const shouldRevoke =
        prevRole !== updated.role || prevActive !== updated.isActive || prevStatus !== nextStatus;
      if (shouldRevoke) {
        updated.tokenVersion += 1;
      }
      updated.updatedAtIso = input.nowIso;

      tx.set(targetRef, stripUndefined({ ...updated }));
      tx.set(this.userDirectoryRef(updated.uid), {
        schoolId: updated.schoolId,
        role: updated.role,
        updatedAtMs: input.nowMs,
      });
      tx.set(
        this.auditLogRef(updated.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: updated.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action:
            prevStatus !== nextStatus
              ? `Changed staff status to ${nextStatus}`
              : prevRole !== updated.role
              ? 'Updated staff role'
              : 'Updated staff account',
          entityType: prevStatus !== nextStatus ? 'account_status' : 'role',
          timestampLabel: input.auditTimestampLabel,
          summary: `${updated.displayName} (${updated.email || updated.uid}): role ${prevRole} → ${updated.role}, status ${prevStatus} → ${nextStatus}${input.patch.statusReason ? ` (reason: ${input.patch.statusReason})` : ''}.`,
          createdAtMs: input.nowMs,
        })
      );

      return { ok: true as const, value: updated, shouldRevoke };
    });

    if (outcome.ok && outcome.shouldRevoke) {
      await this.deleteSessionsForUser(outcome.value.uid, outcome.value.schoolId);
    }

    if (!outcome.ok) return outcome;
    return { ok: true, value: outcome.value };
  }

  // --- Students & Parent-Child Links ---

  async listStudentsByParentMobile(
    schoolId: string,
    mobileBlindIndex: string
  ): Promise<StoredStudentAdmission[]> {
    const idxSnap = await this.admissionMobileIndexRef(schoolId, mobileBlindIndex).get();
    if (!idxSnap.exists) return [];
    const idx = idxSnap.data() as { studentIds?: string[] };
    const studentIds = Array.isArray(idx.studentIds) ? idx.studentIds : [];
    if (studentIds.length === 0) return [];

    const snaps = await Promise.all(studentIds.map((id) => this.studentRef(schoolId, id).get()));
    return snaps
      .filter((s) => s.exists)
      .map((s) => s.data() as StoredStudentAdmission)
      .filter((s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex);
  }

  async listStudentsBySchool(schoolId: string): Promise<StoredStudentAdmission[]> {
    // Bounded safety cap — use listStudentsPaginated() for large rosters (5,000+ students).
    const snap = await this.schoolRef(schoolId).collection('students').limit(MAX_PAGE_SIZE).get();
    return snap.docs.map((d) => d.data() as StoredStudentAdmission);
  }

  async listStudentsPaginated(
    query: StudentPageQuery
  ): Promise<PageResult<StoredStudentAdmission>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    const searchLower = query.search?.trim().toLowerCase() || '';
    const searchField = query.searchField ?? 'name';

    let ref: FirebaseFirestore.Query = this.schoolRef(query.schoolId).collection('students');

    if (query.academicYear) {
      ref = ref.where('academicYear', '==', query.academicYear);
    }
    if (query.enrollmentStatus) {
      ref = ref.where('enrollmentStatus', '==', query.enrollmentStatus);
    }
    if (query.classId) {
      ref = ref.where('classId', '==', query.classId);
    }
    if (query.sectionName) {
      ref = ref.where('sectionName', '==', query.sectionName);
    }

    if (searchLower) {
      const targetField = searchField === 'admissionCode' ? 'admissionCodeLower' : 'displayNameLower';
      ref = ref
        .where(targetField, '>=', searchLower)
        .where(targetField, '<=', `${searchLower}\uf8ff`)
        .orderBy(targetField, 'asc');
    } else if (query.classId && query.sectionName) {
      ref = ref.orderBy('rollNumber', 'asc');
    } else {
      ref = ref.orderBy('displayNameLower', 'asc');
    }

    if (query.cursor) {
      const cursorSnap = await this.studentRef(query.schoolId, query.cursor).get();
      if (cursorSnap.exists) {
        ref = ref.startAfter(cursorSnap);
      }
    }

    const snap = await ref.limit(pageSize + 1).get();
    const hasMore = snap.docs.length > pageSize;
    const docs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const items = docs.map((d) => d.data() as StoredStudentAdmission);
    return {
      items,
      hasMore,
      nextCursor: hasMore && docs.length > 0 ? docs[docs.length - 1].id : null,
    };
  }

  async lookupExistingAdmissionsByCodes(
    schoolId: string,
    admissionCodesLower: string[]
  ): Promise<Map<string, ExistingAdmissionLockSummary>> {
    const result = new Map<string, ExistingAdmissionLockSummary>();
    const unique = Array.from(new Set(admissionCodesLower.map((c) => c.toLowerCase()).filter(Boolean)));
    if (unique.length === 0) return result;

    // Fetch lock documents in bounded getAll batches (100 refs per RPC, O(batch) instead of O(school))
    const CHUNK = 100;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const refs = slice.map((code) => this.admissionCodeLockRef(schoolId, code));
      const snaps = await this.db.getAll(...refs);
      snaps.forEach((snap, idx) => {
        if (snap.exists) {
          const data = snap.data() as { studentId?: string; parentMobileBlindIndex?: string };
          result.set(slice[idx], {
            admissionCodeLower: slice[idx],
            studentId: data.studentId ?? '',
            parentMobileBlindIndex: data.parentMobileBlindIndex ?? '',
          });
        }
      });
    }
    return result;
  }

  async lookupExistingStudentUsernames(
    schoolId: string,
    usernamesLower: string[]
  ): Promise<Set<string>> {
    const found = new Set<string>();
    const unique = Array.from(new Set(usernamesLower.map((u) => u.toLowerCase()).filter(Boolean)));
    if (unique.length === 0) return found;

    const CHUNK = 100;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const refs = slice.map((u) => this.studentUsernameLockRef(schoolId, u));
      const snaps = await this.db.getAll(...refs);
      snaps.forEach((snap, idx) => {
        if (snap.exists) found.add(slice[idx]);
      });
    }
    return found;
  }

  async getStudent(studentId: string, schoolId?: string): Promise<StoredStudentAdmission | null> {
    if (!schoolId) return null;
    const snap = await this.studentRef(schoolId, studentId).get();
    return snap.exists ? (snap.data() as StoredStudentAdmission) : null;
  }

  async getStudentCredentialMeta(
    studentId: string,
    schoolId?: string
  ): Promise<StudentCredentialMeta | null> {
    if (!schoolId) return null;
    const snap = await this.studentMetaRef(schoolId, studentId).get();
    return snap.exists ? (snap.data() as StudentCredentialMeta) : null;
  }

  async listApprovedParentLinks(
    schoolId: string,
    parentUid: string
  ): Promise<ParentChildLinkRecord[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('parentChildLinks')
      .where('parentUid', '==', parentUid)
      .where('verificationStatus', '==', 'school_approved')
      .limit(20)
      .get();
    return snap.docs.map((d) => d.data() as ParentChildLinkRecord);
  }

  async listApprovedParentsForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentChildLinkRecord[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('parentChildLinks')
      .where('studentId', '==', studentId)
      .where('verificationStatus', '==', 'school_approved')
      .limit(10)
      .get();
    return snap.docs.map((d) => d.data() as ParentChildLinkRecord);
  }

  async linkApprovedParentToStudentAtomic(
    input: LinkParentToStudentInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>> {
    return this.db.runTransaction(async (tx) => {
      const [parentSnap, studentSnap] = await Promise.all([
        tx.get(this.userRef(input.schoolId, input.parentUid)),
        tx.get(this.studentRef(input.schoolId, input.studentId)),
      ]);

      if (!parentSnap.exists) {
        return {
          ok: false,
          code: 'PARENT_NOT_FOUND',
          statusCode: 404,
          message: 'Parent account not found in this school.',
        };
      }
      const parent = parentSnap.data() as StoredUserAccount;
      if (parent.schoolId !== input.schoolId || parent.role !== 'parent') {
        return {
          ok: false,
          code: 'PARENT_NOT_FOUND',
          statusCode: 404,
          message: 'Parent account not found in this school.',
        };
      }
      if (!parent.isActive) {
        return {
          ok: false,
          code: 'PARENT_INACTIVE',
          statusCode: 409,
          message: 'Cannot link an inactive parent account.',
        };
      }
      if (!studentSnap.exists) {
        return {
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          statusCode: 404,
          message: 'Student record not found in this school.',
        };
      }
      const student = studentSnap.data() as StoredStudentAdmission;
      if (student.schoolId !== input.schoolId) {
        return {
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          statusCode: 404,
          message: 'Student record not found in this school.',
        };
      }

      const linkId = `${input.parentUid}_${input.studentId}`;
      const record: ParentChildLinkRecord = {
        id: linkId,
        schoolId: input.schoolId,
        parentId: input.parentUid,
        parentUid: input.parentUid,
        studentId: input.studentId,
        relationship: input.relationship,
        verificationStatus: 'school_approved',
        approvedAt: input.nowIso.slice(0, 10),
      };
      tx.set(this.parentChildLinkRef(input.schoolId, input.parentUid, input.studentId), record);
      if (input.historyEventId) {
        tx.set(
          this.studentHistoryRef(input.schoolId, input.historyEventId),
          stripUndefined({
            id: input.historyEventId,
            schoolId: input.schoolId,
            studentId: student.studentId,
            eventType: 'parent_linked',
            reason: `Verified parent linked (${input.relationship})`,
            changedFields: ['parentChildLinks'],
            after: {
              parentUid: input.parentUid,
              relationship: input.relationship,
              verificationStatus: 'school_approved',
            },
            actorUid: input.actorUid ?? 'admin',
            actorRole: input.actorRole,
            actorName: input.actorName,
            createdAtIso: input.nowIso,
            createdAtMs: input.nowMs,
          })
        );
      }
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Linked approved parent to student',
          entityType: 'parent_link',
          timestampLabel: input.auditTimestampLabel,
          summary: `Linked parent ${input.parentUid} (${input.relationship}) to student ${student.admissionCode}.`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: record };
    });
  }

  async getImportBatch(
    schoolId: string,
    batchId: string
  ): Promise<StoredImportBatch | null> {
    const snap = await this.importBatchRef(schoolId, batchId).get();
    if (!snap.exists) return null;
    const data = snap.data() as StoredImportBatch;
    return data.schoolId === schoolId ? data : null;
  }

  async listImportBatches(
    schoolId: string,
    limit = DEFAULT_PAGE_SIZE
  ): Promise<StoredImportBatch[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    const snap = await this.schoolRef(schoolId)
      .collection('importBatches')
      .orderBy('createdAtIso', 'desc')
      .limit(safeLimit)
      .get();
    return snap.docs.map((d) => d.data() as StoredImportBatch);
  }

  private computeFallbackFingerprint(input: CommitStudentImportInput): string {
    const canonical = input.rows
      .map(
        (r) =>
          `${r.rowIndex}|${r.admission.admissionCode.toLowerCase()}|${r.admission.displayName.toLowerCase()}|${r.admission.className}|${r.admission.sectionName}|${r.admission.rollNumber}|${r.admission.parentMobileBlindIndex}|${r.admission.academicYear}`
      )
      .join('\n');
    return sha256Hex(`${input.schoolId}::${input.academicYear}::${canonical}`);
  }

  /**
   * Resumable, idempotent chunked student roster import.
   *
   * - Acquires an atomic processing lease on `importBatches/{batchId}` (blocks concurrent resumes).
   * - Enforces `schoolId` isolation and exact SHA-256 `contentFingerprint` match.
   * - Commits each 50-row chunk together with its `chunks/{chunkIndex}` checkpoint and updated
   *   `importBatches/{batchId}` progress inside ONE Firestore transaction (<= 402 writes < 500 ceiling).
   * - Never re-processes an already committed chunk.
   * - Records exact partial/failed checkpoint state and audit log when a later chunk fails.
   */
  async acquireImportLeaseAtomic(
    input: AcquireImportLeaseInput
  ): Promise<AcquireImportLeaseResult> {
    const batchRef = this.importBatchRef(input.schoolId, input.batchId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(batchRef);
      if (!snap.exists) {
        return { kind: 'not_found' as const };
      }
      const nowMs = input.nowMs ?? Date.now();
      const nowIso = input.nowIso ?? new Date(nowMs).toISOString();
      const existing = snap.data() as StoredImportBatch;
      if (existing.schoolId !== input.schoolId) {
        return {
          kind: 'error' as const,
          code: 'CROSS_SCHOOL_DENIED',
          statusCode: 403,
          message: 'Import job does not belong to this school.',
        };
      }
      if (existing.contentFingerprint !== input.contentFingerprint) {
        return {
          kind: 'error' as const,
          code: 'IMPORT_FINGERPRINT_MISMATCH',
          statusCode: 409,
          message:
            'This import ID is already bound to different file contents. Start a new import for a modified file.',
          batch: existing,
        };
      }
      if (existing.status === 'completed') {
        return { kind: 'already_completed' as const, batch: existing };
      }
      if (
        existing.status === 'processing' &&
        typeof existing.processingLeaseUntilMs === 'number' &&
        existing.processingLeaseUntilMs > nowMs &&
        existing.processingLeaseOwner !== input.leaseOwner
      ) {
        return {
          kind: 'error' as const,
          code: 'IMPORT_IN_PROGRESS',
          statusCode: 409,
          message:
            'This import job is currently being processed by another request. Please wait and retry.',
        };
      }
      const resumed: StoredImportBatch = {
        ...existing,
        status: 'processing',
        processingLeaseOwner: input.leaseOwner,
        processingLeaseUntilMs: nowMs + IMPORT_LEASE_TTL_MS,
        updatedAtIso: nowIso,
      };
      tx.set(batchRef, stripUndefined({ ...resumed }));
      return {
        kind: 'acquired' as const,
        batch: resumed,
        previousStatus: existing.status,
      };
    });
  }

  async releaseImportLeaseAtomic(input: ReleaseImportLeaseInput): Promise<void> {
    const batchRef = this.importBatchRef(input.schoolId, input.batchId);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(batchRef);
      if (!snap.exists) return;
      const existing = snap.data() as StoredImportBatch;
      // Only the current lease owner may release the lease; never clear another worker's lease.
      if (existing.processingLeaseOwner !== input.leaseOwner) return;
      if (existing.status !== 'processing') return;
      const restored: StoredImportBatch = {
        ...existing,
        status: input.previousStatus === 'processing' ? (existing.importedCount > 0 ? 'partially_completed' : 'failed') : input.previousStatus,
        processingLeaseOwner: undefined,
        processingLeaseUntilMs: undefined,
        updatedAtIso: input.nowIso ?? new Date().toISOString(),
      };
      tx.set(batchRef, stripUndefined({ ...restored }));
    });
  }

  async commitStudentImportAtomic(
    input: CommitStudentImportInput
  ): Promise<
    | AtomicResult<CommitStudentImportOutput>
    | (AtomicFailure & { details?: ImportJobFailureDetails })
  > {
    const totalRows = input.rows.length;
    const totalChunks = Math.ceil(totalRows / IMPORT_CHUNK_SIZE);
    const fingerprint = input.contentFingerprint || this.computeFallbackFingerprint(input);
    const leaseOwner = input.leaseOwner || generateRandomId('lease');
    const batchRef = this.importBatchRef(input.schoolId, input.batchId);

    // Step 1: Atomically create or lease the import job document
    const leaseOutcome = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(batchRef);
      const nowMs = Date.now();
      const nowIso = input.nowIso || new Date(nowMs).toISOString();

      if (!snap.exists) {
        const created: StoredImportBatch = {
          batchId: input.batchId,
          schoolId: input.schoolId,
          academicYear: input.academicYear,
          fileName: input.fileName,
          contentFingerprint: fingerprint,
          chunkSize: IMPORT_CHUNK_SIZE,
          totalRows,
          totalChunks,
          importedCount: 0,
          failedRowsCount: 0,
          remainingRowsCount: totalRows,
          linkedParentsCount: 0,
          committedChunks: [],
          lastCommittedChunkIndex: -1,
          currentChunkIndex: 0,
          status: totalRows === 0 ? 'completed' : 'processing',
          processingLeaseOwner: totalRows === 0 ? undefined : leaseOwner,
          processingLeaseUntilMs: totalRows === 0 ? undefined : nowMs + IMPORT_LEASE_TTL_MS,
          committedByUid: input.committedByUid,
          committedByName: input.committedByName,
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
          committedAtIso: nowIso,
          auditLogId: input.auditLogId,
        };
        tx.set(batchRef, stripUndefined({ ...created }));
        return { kind: 'acquired' as const, batch: created };
      }

      const existing = snap.data() as StoredImportBatch;
      if (existing.schoolId !== input.schoolId) {
        return {
          kind: 'error' as const,
          code: 'CROSS_SCHOOL_DENIED',
          statusCode: 403,
          message: 'Import job does not belong to this school.',
        };
      }
      if (existing.contentFingerprint !== fingerprint) {
        return {
          kind: 'error' as const,
          code: 'IMPORT_FINGERPRINT_MISMATCH',
          statusCode: 409,
          message:
            'This import ID is already bound to different file contents. Start a new import for a modified file.',
        };
      }
      if (existing.status === 'completed') {
        return { kind: 'already_completed' as const, batch: existing };
      }
      if (
        existing.status === 'processing' &&
        typeof existing.processingLeaseUntilMs === 'number' &&
        existing.processingLeaseUntilMs > nowMs &&
        existing.processingLeaseOwner !== leaseOwner
      ) {
        return {
          kind: 'error' as const,
          code: 'IMPORT_IN_PROGRESS',
          statusCode: 409,
          message:
            'This import job is currently being processed by another request. Please wait and retry.',
        };
      }

      const resumed: StoredImportBatch = {
        ...existing,
        status: 'processing',
        processingLeaseOwner: leaseOwner,
        processingLeaseUntilMs: nowMs + IMPORT_LEASE_TTL_MS,
        updatedAtIso: nowIso,
      };
      tx.set(batchRef, stripUndefined({ ...resumed }));
      return { kind: 'acquired' as const, batch: resumed };
    });

    if (leaseOutcome.kind === 'error') {
      return {
        ok: false,
        code: leaseOutcome.code,
        statusCode: leaseOutcome.statusCode,
        message: leaseOutcome.message,
      };
    }

    if (leaseOutcome.kind === 'already_completed') {
      return {
        ok: true,
        value: {
          batch: leaseOutcome.batch,
          linkedParentsCount: leaseOutcome.batch.linkedParentsCount,
          chunksCommitted: 0,
          chunksSkipped: leaseOutcome.batch.totalChunks,
          provisionedStudents: [],
        },
      };
    }

    let currentBatch: StoredImportBatch = leaseOutcome.batch;
    const provisionedStudents: CommitStudentImportOutput['provisionedStudents'] = [];
    let chunksCommitted = 0;
    let chunksSkipped = 0;

    // Helper to record failure cleanly & release lease while preserving committed chunks
    const finalizeFailure = async (params: {
      chunkIndex: number;
      chunkRows: CommitStudentImportInput['rows'];
      code: string;
      statusCode: number;
      message: string;
    }): Promise<AtomicFailure & { details: ImportJobFailureDetails }> => {
      const failedRowNumbers = params.chunkRows.map((r) => r.rowNumber ?? r.rowIndex + 1);
      const failNowIso = new Date().toISOString();
      const failAuditId = generateRandomId('aud');

      const updatedBatch = await this.db.runTransaction(async (tx) => {
        const snap = await tx.get(batchRef);
        const latest = snap.exists ? (snap.data() as StoredImportBatch) : currentBatch;
        // Defense-in-depth: never overwrite an active lease held by another worker
        if (
          latest.processingLeaseOwner &&
          latest.processingLeaseOwner !== leaseOwner &&
          typeof latest.processingLeaseUntilMs === 'number' &&
          latest.processingLeaseUntilMs > Date.now()
        ) {
          return latest;
        }
        const nextStatus: StoredImportBatch['status'] =
          latest.importedCount > 0 ? 'partially_completed' : 'failed';
        const remainingRowsCount = Math.max(0, latest.totalRows - latest.importedCount);

        const nextBatch: StoredImportBatch = {
          ...latest,
          status: nextStatus,
          failedRowsCount: params.chunkRows.length,
          remainingRowsCount,
          currentChunkIndex: params.chunkIndex,
          lastErrorCode: params.code,
          lastErrorMessage: params.message,
          lastErrorChunkIndex: params.chunkIndex,
          failedRowNumbers,
          processingLeaseOwner: undefined,
          processingLeaseUntilMs: undefined,
          updatedAtIso: failNowIso,
        };
        tx.set(batchRef, stripUndefined({ ...nextBatch }));
        tx.set(
          this.auditLogRef(input.schoolId, failAuditId),
          stripUndefined({
            id: failAuditId,
            schoolId: input.schoolId,
            actorRole: 'school_admin',
            actorName: input.committedByName,
            action:
              nextStatus === 'partially_completed'
                ? 'Student roster import partially completed'
                : 'Student roster import failed',
            entityType: 'student_import',
            timestampLabel: input.auditTimestampLabel,
            summary: `Import ${input.batchId} (${input.fileName}): ${nextBatch.importedCount}/${nextBatch.totalRows} row(s) committed through chunk ${nextBatch.lastCommittedChunkIndex}; chunk ${params.chunkIndex} failed (${params.code}: ${params.message}).`,
            createdAtMs: Date.now(),
          })
        );
        return nextBatch;
      });

      return {
        ok: false,
        code: params.code,
        statusCode: params.statusCode,
        message: params.message,
        details: {
          batch: updatedBatch,
          failedChunkIndex: params.chunkIndex,
          failedRowsCount: params.chunkRows.length,
          failedRowNumbers,
        },
      };
    };

    // Step 2: Process chunks sequentially with atomic per-chunk checkpointing
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const startOffset = chunkIndex * IMPORT_CHUNK_SIZE;
      const chunk = input.rows.slice(startOffset, startOffset + IMPORT_CHUNK_SIZE);

      // Non-production test injection hook to verify real mid-batch failure & recovery
      if (process.env.NODE_ENV !== 'production' && input.failBeforeChunkIndex === chunkIndex) {
        return finalizeFailure({
          chunkIndex,
          chunkRows: chunk,
          code: 'INJECTED_CHUNK_FAILURE',
          statusCode: 503,
          message: `Simulated failure before committing chunk ${chunkIndex}.`,
        });
      }

      try {
        const chunkOutcome = await this.db.runTransaction(async (tx) => {
          const chunkRef = this.importChunkRef(input.schoolId, input.batchId, chunkIndex);
          // Phase 1: Read batch doc and chunk checkpoint FIRST
          const [latestBatchSnap, chunkSnap] = await Promise.all([
            tx.get(batchRef),
            tx.get(chunkRef),
          ]);
          const latestBatch = latestBatchSnap.exists
            ? (latestBatchSnap.data() as StoredImportBatch)
            : currentBatch;

          // Verify lease ownership hasn't been lost (defense-in-depth)
          if (
            latestBatch.processingLeaseOwner &&
            latestBatch.processingLeaseOwner !== leaseOwner &&
            typeof latestBatch.processingLeaseUntilMs === 'number' &&
            latestBatch.processingLeaseUntilMs > Date.now()
          ) {
            return {
              ok: false as const,
              code: 'IMPORT_IN_PROGRESS',
              statusCode: 409,
              message: 'Import lease is held by another concurrent request.',
            };
          }

          // Idempotency guarantee: NEVER re-process an already committed chunk
          if (chunkSnap.exists) {
            return {
              ok: true as const,
              skipped: true as const,
              batch: latestBatch,
              chunkProvisioned: [] as CommitStudentImportOutput['provisionedStudents'],
              chunkLinked: 0,
            };
          }

          // Phase 1b: Read all uniqueness locks and mobile indexes for this chunk
          const codeLockRefs = chunk.map((r) =>
            this.admissionCodeLockRef(input.schoolId, r.admission.admissionCode.toLowerCase())
          );
          const usernameLockRefs = chunk.map((r) =>
            this.studentUsernameLockRef(input.schoolId, r.admission.username.toLowerCase())
          );
          const uniqueMobileHashes = Array.from(
            new Set(chunk.map((r) => r.admission.parentMobileBlindIndex))
          );

          const [codeLockSnaps, usernameLockSnaps, mobileIndexSnaps, parentLockSnaps] =
            await Promise.all([
              Promise.all(codeLockRefs.map((ref) => tx.get(ref))),
              Promise.all(usernameLockRefs.map((ref) => tx.get(ref))),
              Promise.all(
                uniqueMobileHashes.map((h) => tx.get(this.admissionMobileIndexRef(input.schoolId, h)))
              ),
              Promise.all(
                uniqueMobileHashes.map((h) => tx.get(this.parentMobileLockRef(input.schoolId, h)))
              ),
            ]);

          for (let i = 0; i < codeLockSnaps.length; i += 1) {
            if (codeLockSnaps[i].exists) {
              const code = chunk[i].admission.admissionCode;
              return {
                ok: false as const,
                code: 'DUPLICATE_ADMISSION_EXISTING',
                statusCode: 409,
                message: `Admission ID "${code}" already exists in this school.`,
              };
            }
          }
          for (let i = 0; i < usernameLockSnaps.length; i += 1) {
            if (usernameLockSnaps[i].exists) {
              const username = chunk[i].admission.username;
              return {
                ok: false as const,
                code: 'DUPLICATE_USERNAME',
                statusCode: 409,
                message: `Student username "${username}" is already assigned in this school.`,
              };
            }
          }

          const mobileStudentIds = new Map<string, string[]>();
          const parentUidByMobile = new Map<string, string>();
          uniqueMobileHashes.forEach((h, idx) => {
            const idxSnap = mobileIndexSnaps[idx];
            const existingIds = idxSnap.exists
              ? ((idxSnap.data() as { studentIds?: string[] }).studentIds ?? [])
              : [];
            mobileStudentIds.set(h, [...existingIds]);

            const pLock = parentLockSnaps[idx];
            if (pLock.exists) {
              const pUid = (pLock.data() as { parentUid?: string }).parentUid;
              if (pUid) parentUidByMobile.set(h, pUid);
            }
          });

          // Phase 2: ALL writes after reads (atomic with chunk checkpoint + batch progress)
          const chunkProvisioned: CommitStudentImportOutput['provisionedStudents'] = [];
          const chunkRowIds: string[] = [];
          let chunkLinked = 0;
          const chunkNowMs = Date.now();
          const chunkNowIso = new Date(chunkNowMs).toISOString();

          for (const row of chunk) {
            const usernameLower = row.admission.username.toLowerCase();
            const admissionCodeLower = row.admission.admissionCode.toLowerCase();
            const admission: StoredStudentAdmission = {
              ...row.admission,
              admissionCodeLower,
              displayNameLower: row.admission.displayName.toLowerCase(),
              username: usernameLower,
              userId: row.provisionUserUid,
            };

            tx.set(this.admissionCodeLockRef(input.schoolId, admissionCodeLower), {
              schoolId: input.schoolId,
              studentId: admission.studentId,
              parentMobileBlindIndex: admission.parentMobileBlindIndex,
              createdAtIso: input.nowIso,
            });

            tx.set(this.studentUsernameLockRef(input.schoolId, usernameLower), {
              schoolId: input.schoolId,
              studentId: admission.studentId,
              userId: row.provisionUserUid,
              createdAtIso: input.nowIso,
            });

            tx.set(
              this.studentRef(input.schoolId, admission.studentId),
              stripUndefined({ ...admission })
            );

            const studentAccount: StoredUserAccount = {
              uid: row.provisionUserUid,
              schoolId: input.schoolId,
              role: 'student',
              displayName: admission.displayName,
              firstName: admission.firstName,
              username: usernameLower,
              passwordHash: row.provisionPasswordHash,
              isActive: true,
              tokenVersion: 1,
              isSyntheticDemo: admission.isSyntheticDemo,
              studentId: admission.studentId,
              createdAtIso: input.nowIso,
              updatedAtIso: input.nowIso,
            };
            tx.set(
              this.userRef(input.schoolId, studentAccount.uid),
              stripUndefined({ ...studentAccount })
            );
            tx.set(this.userDirectoryRef(studentAccount.uid), {
              schoolId: input.schoolId,
              role: 'student',
              updatedAtMs: chunkNowMs,
            });

            tx.set(
              this.studentMetaRef(input.schoolId, admission.studentId),
              stripUndefined({
                studentId: admission.studentId,
                schoolId: input.schoolId,
                username: usernameLower,
                passwordHashAlgorithm: 'scrypt',
                studentCanChangePassword: false,
                parentManagedOnly: true,
                resetCount: 0,
                updatedAtIso: input.nowIso,
              })
            );

            const list = mobileStudentIds.get(admission.parentMobileBlindIndex) ?? [];
            if (!list.includes(admission.studentId)) list.push(admission.studentId);
            mobileStudentIds.set(admission.parentMobileBlindIndex, list);

            const existingParentUid = parentUidByMobile.get(admission.parentMobileBlindIndex);
            if (existingParentUid) {
              const linkId = `${existingParentUid}_${admission.studentId}`;
              tx.set(this.parentChildLinkRef(input.schoolId, existingParentUid, admission.studentId), {
                id: linkId,
                schoolId: input.schoolId,
                parentId: existingParentUid,
                parentUid: existingParentUid,
                studentId: admission.studentId,
                relationship: admission.relationship,
                verificationStatus: 'school_approved',
                approvedAt: input.nowIso.slice(0, 10),
              });
              chunkLinked += 1;
            }

            chunkRowIds.push(row.rowId);
            chunkProvisioned.push({
              studentId: admission.studentId,
              admissionId: admission.admissionCode,
              displayName: admission.displayName,
              username: usernameLower,
              className: admission.className,
              sectionName: admission.sectionName,
            });
          }

          for (const [mobileHash, studentIds] of mobileStudentIds.entries()) {
            tx.set(this.admissionMobileIndexRef(input.schoolId, mobileHash), {
              schoolId: input.schoolId,
              mobileBlindIndex: mobileHash,
              studentIds,
              updatedAtIso: chunkNowIso,
            });
          }

          const chunkRecord: StoredImportChunk = {
            batchId: input.batchId,
            schoolId: input.schoolId,
            chunkIndex,
            rowStartIndex: startOffset,
            rowEndIndex: startOffset + chunk.length - 1,
            rowCount: chunk.length,
            rowIds: chunkRowIds,
            contentFingerprint: fingerprint,
            linkedParentsCount: chunkLinked,
            committedAtIso: chunkNowIso,
          };
          tx.set(chunkRef, stripUndefined({ ...chunkRecord }));

          const nextCommittedChunks = Array.from(
            new Set([...latestBatch.committedChunks, chunkIndex])
          ).sort((a, b) => a - b);
          const nextImportedCount = latestBatch.importedCount + chunk.length;
          const nextLinkedCount = latestBatch.linkedParentsCount + chunkLinked;
          const nextBatch: StoredImportBatch = {
            ...latestBatch,
            importedCount: nextImportedCount,
            linkedParentsCount: nextLinkedCount,
            remainingRowsCount: Math.max(0, latestBatch.totalRows - nextImportedCount),
            committedChunks: nextCommittedChunks,
            lastCommittedChunkIndex: nextCommittedChunks[nextCommittedChunks.length - 1] ?? -1,
            currentChunkIndex: chunkIndex + 1,
            failedRowsCount: 0,
            processingLeaseOwner: leaseOwner,
            processingLeaseUntilMs: chunkNowMs + IMPORT_LEASE_TTL_MS,
            updatedAtIso: chunkNowIso,
          };
          tx.set(batchRef, stripUndefined({ ...nextBatch }));

          return {
            ok: true as const,
            skipped: false as const,
            batch: nextBatch,
            chunkProvisioned,
            chunkLinked,
          };
        });

        if (!chunkOutcome.ok) {
          // Never wipe another concurrent worker's active lease on IMPORT_IN_PROGRESS
          if (chunkOutcome.code === 'IMPORT_IN_PROGRESS') {
            return {
              ok: false,
              code: chunkOutcome.code,
              statusCode: chunkOutcome.statusCode,
              message: chunkOutcome.message,
            };
          }
          return finalizeFailure({
            chunkIndex,
            chunkRows: chunk,
            code: chunkOutcome.code,
            statusCode: chunkOutcome.statusCode,
            message: chunkOutcome.message,
          });
        }

        currentBatch = chunkOutcome.batch;
        if (chunkOutcome.skipped) {
          chunksSkipped += 1;
        } else {
          provisionedStudents.push(...chunkOutcome.chunkProvisioned);
          chunksCommitted += 1;
        }
      } catch (err) {
        return finalizeFailure({
          chunkIndex,
          chunkRows: chunk,
          code: 'CHUNK_COMMIT_ERROR',
          statusCode: 500,
          message:
            err instanceof Error
              ? err.message
              : `Unexpected error while committing chunk ${chunkIndex}.`,
        });
      }
    }

    // Step 3: Finalize completed import job and append audit log (only if we still own the lease)
    const completeNowMs = Date.now();
    const completeNowIso = new Date(completeNowMs).toISOString();
    const completionOutcome = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(batchRef);
      const latest = snap.exists ? (snap.data() as StoredImportBatch) : currentBatch;
      if (
        latest.processingLeaseOwner &&
        latest.processingLeaseOwner !== leaseOwner &&
        typeof latest.processingLeaseUntilMs === 'number' &&
        latest.processingLeaseUntilMs > completeNowMs
      ) {
        return {
          ok: false as const,
          code: 'IMPORT_IN_PROGRESS',
          statusCode: 409,
          message: 'Import lease is held by another concurrent request.',
        };
      }
      const done: StoredImportBatch = {
        ...latest,
        status: 'completed',
        failedRowsCount: 0,
        remainingRowsCount: Math.max(0, latest.totalRows - latest.importedCount),
        currentChunkIndex: latest.totalChunks,
        lastErrorCode: undefined,
        lastErrorMessage: undefined,
        lastErrorChunkIndex: undefined,
        failedRowNumbers: undefined,
        processingLeaseOwner: undefined,
        processingLeaseUntilMs: undefined,
        updatedAtIso: completeNowIso,
        committedAtIso: completeNowIso,
      };
      tx.set(batchRef, stripUndefined({ ...done }));
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: 'school_admin',
          actorName: input.committedByName,
          action: 'Imported official student roster',
          entityType: 'student_import',
          timestampLabel: input.auditTimestampLabel,
          summary: `Import ${input.batchId} (${input.fileName}): completed ${done.importedCount}/${done.totalRows} student(s) (${chunksCommitted} chunk(s) committed, ${chunksSkipped} skipped) for ${input.academicYear}; auto-linked ${done.linkedParentsCount} to existing parent accounts.`,
          createdAtMs: completeNowMs,
        })
      );
      return { ok: true as const, batch: done };
    });

    if (!completionOutcome.ok) {
      return {
        ok: false,
        code: completionOutcome.code,
        statusCode: completionOutcome.statusCode,
        message: completionOutcome.message,
      };
    }

    return {
      ok: true,
      value: {
        batch: completionOutcome.batch,
        linkedParentsCount: completionOutcome.batch.linkedParentsCount,
        chunksCommitted,
        chunksSkipped,
        provisionedStudents,
      },
    };
  }

  // --- OTP Challenges & Registration Tokens ---

  async createOtpChallenge(challenge: StoredOtpChallenge): Promise<void> {
    await this.challengeRef(challenge.challengeId).set(stripUndefined({ ...challenge }));
  }

  async getOtpChallenge(challengeId: string): Promise<StoredOtpChallenge | null> {
    const snap = await this.challengeRef(challengeId).get();
    return snap.exists ? (snap.data() as StoredOtpChallenge) : null;
  }

  async mutateOtpChallengeAtomic<T>(
    challengeId: string,
    mutator: (current: StoredOtpChallenge | null) => {
      next?: StoredOtpChallenge | null;
      registrationToken?: StoredRegistrationToken;
      result: T;
    }
  ): Promise<T> {
    const ref = this.challengeRef(challengeId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists ? (snap.data() as StoredOtpChallenge) : null;
      const outcome = mutator(current);

      if (outcome.next === null) {
        tx.delete(ref);
      } else if (outcome.next !== undefined) {
        tx.set(ref, stripUndefined({ ...outcome.next }));
      }
      if (outcome.registrationToken) {
        tx.set(
          this.regTokenRef(outcome.registrationToken.tokenHash),
          stripUndefined({ ...outcome.registrationToken })
        );
      }

      return outcome.result;
    });
  }

  async createRegistrationToken(token: StoredRegistrationToken): Promise<void> {
    await this.regTokenRef(token.tokenHash).set(stripUndefined({ ...token }));
  }

  async consumeRegistrationTokenForParentRegistrationAtomic(
    input: CompleteParentRegistrationInput
  ): Promise<AtomicOutcome<CompleteParentRegistrationOutput>> {
    return this.db.runTransaction(async (tx) => {
      // 1. Read registration token first
      const regRef = this.regTokenRef(input.tokenHash);
      const regSnap = await tx.get(regRef);
      const regToken = regSnap.exists ? (regSnap.data() as StoredRegistrationToken) : null;

      if (
        !regToken ||
        regToken.consumed ||
        regToken.purpose !== 'parent_registration' ||
        input.nowMs > regToken.expiresAtMs
      ) {
        return {
          ok: false,
          code: 'INVALID_TOKEN',
          statusCode: 401,
          message: 'Verification session expired. Please verify your mobile again.',
        };
      }

      const { schoolId, mobileBlindIndex } = regToken;

      // 2. Read parentMobileLock and admissionMobileIndex in parallel
      const parentLockRef = this.parentMobileLockRef(schoolId, mobileBlindIndex);
      const mobileIdxRef = this.admissionMobileIndexRef(schoolId, mobileBlindIndex);
      const [parentLockSnap, mobileIdxSnap] = await Promise.all([
        tx.get(parentLockRef),
        tx.get(mobileIdxRef),
      ]);

      if (parentLockSnap.exists) {
        tx.set(regRef, { ...regToken, consumed: true });
        return {
          ok: false,
          code: 'DUPLICATE_PARENT',
          statusCode: 409,
          message:
            'An account is already registered for this mobile number. Please sign in or use Forgot Password.',
        };
      }

      const studentIds = mobileIdxSnap.exists
        ? ((mobileIdxSnap.data() as { studentIds?: string[] }).studentIds ?? [])
        : [];

      if (studentIds.length === 0) {
        tx.set(regRef, { ...regToken, consumed: true });
        return {
          ok: false,
          code: 'NOT_ELIGIBLE',
          statusCode: 403,
          message: 'No eligible student admission records found for registration.',
        };
      }

      // 3. Read all eligible student documents
      const studentSnaps = await Promise.all(
        studentIds.map((id) => tx.get(this.studentRef(schoolId, id)))
      );
      const eligibleStudents = studentSnaps
        .filter((s) => s.exists)
        .map((s) => s.data() as StoredStudentAdmission)
        .filter((s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex);

      if (eligibleStudents.length === 0) {
        tx.set(regRef, { ...regToken, consumed: true });
        return {
          ok: false,
          code: 'NOT_ELIGIBLE',
          statusCode: 403,
          message: 'No eligible student admission records found for registration.',
        };
      }

      // Check existing student user docs and username locks before any writes
      const [existingStuUserSnaps, usernameLockSnaps] = await Promise.all([
        Promise.all(
          eligibleStudents.map((stu) =>
            stu.userId ? tx.get(this.userRef(schoolId, stu.userId)) : Promise.resolve(null)
          )
        ),
        Promise.all(
          eligibleStudents.map((stu) =>
            tx.get(this.studentUsernameLockRef(schoolId, stu.username.toLowerCase()))
          )
        ),
      ]);

      for (let i = 0; i < eligibleStudents.length; i += 1) {
        const student = eligibleStudents[i];
        const existingStuSnap = existingStuUserSnaps[i];
        const lockSnap = usernameLockSnaps[i];
        if ((!existingStuSnap || !existingStuSnap.exists) && lockSnap.exists) {
          const lockData = lockSnap.data() as { studentId?: string };
          if (lockData.studentId && lockData.studentId !== student.studentId) {
            return {
              ok: false,
              code: 'DUPLICATE_USERNAME',
              statusCode: 409,
              message: `Student username "${student.username}" is already assigned to another student in this school.`,
            };
          }
        }
      }

      // 4. All reads complete — execute atomic writes
      tx.set(regRef, { ...regToken, consumed: true });

      const displayName =
        input.displayNameOverride || eligibleStudents[0].parentName || 'Parent Account';
      const parentAccount: StoredUserAccount = {
        uid: input.parentUid,
        schoolId,
        role: 'parent',
        displayName,
        firstName: deriveFirstName(displayName),
        mobileBlindIndex,
        mobileMasked: eligibleStudents[0].parentMobileMasked,
        passwordHash: input.parentPasswordHash,
        isActive: true,
        tokenVersion: 1,
        isSyntheticDemo: eligibleStudents.some((s) => s.isSyntheticDemo),
        createdAtIso: input.nowIso,
        updatedAtIso: input.nowIso,
      };

      tx.set(parentLockRef, {
        schoolId,
        parentUid: parentAccount.uid,
        createdAtIso: input.nowIso,
      });
      tx.set(this.userRef(schoolId, parentAccount.uid), stripUndefined({ ...parentAccount }));
      tx.set(this.userDirectoryRef(parentAccount.uid), {
        schoolId,
        role: 'parent',
        updatedAtMs: input.nowMs,
      });

      const updatedStudents: StoredStudentAdmission[] = [];
      for (let i = 0; i < eligibleStudents.length; i += 1) {
        const student = eligibleStudents[i];
        const existingStuSnap = existingStuUserSnaps[i];

        if (!existingStuSnap || !existingStuSnap.exists) {
          const prov = input.buildStudentProvision(student);
          const studentAccount: StoredUserAccount = {
            uid: prov.uid,
            schoolId: student.schoolId,
            role: 'student',
            displayName: student.displayName,
            firstName: student.firstName,
            username: student.username.toLowerCase(),
            passwordHash: prov.passwordHash,
            isActive: true,
            tokenVersion: 1,
            isSyntheticDemo: student.isSyntheticDemo,
            studentId: student.studentId,
            createdAtIso: input.nowIso,
            updatedAtIso: input.nowIso,
          };
          tx.set(this.userRef(schoolId, studentAccount.uid), stripUndefined({ ...studentAccount }));
          tx.set(this.studentUsernameLockRef(schoolId, student.username.toLowerCase()), {
            schoolId,
            studentId: student.studentId,
            userId: studentAccount.uid,
            createdAtIso: input.nowIso,
          });
          tx.set(this.userDirectoryRef(studentAccount.uid), {
            schoolId,
            role: 'student',
            updatedAtMs: input.nowMs,
          });
          const updatedStu = { ...student, userId: studentAccount.uid };
          tx.set(this.studentRef(schoolId, student.studentId), stripUndefined({ ...updatedStu }));
          tx.set(
            this.studentMetaRef(schoolId, student.studentId),
            stripUndefined({
              studentId: student.studentId,
              schoolId: student.schoolId,
              username: student.username.toLowerCase(),
              passwordHashAlgorithm: 'scrypt',
              studentCanChangePassword: false,
              parentManagedOnly: true,
              resetCount: 0,
              updatedAtIso: input.nowIso,
            })
          );
          updatedStudents.push(updatedStu);
        } else {
          updatedStudents.push(student);
        }

        const linkId = `${parentAccount.uid}_${student.studentId}`;
        tx.set(this.parentChildLinkRef(schoolId, parentAccount.uid, student.studentId), {
          id: linkId,
          schoolId,
          parentId: parentAccount.uid,
          parentUid: parentAccount.uid,
          studentId: student.studentId,
          relationship: student.relationship,
          verificationStatus: 'school_approved',
          approvedAt: input.nowIso.slice(0, 10),
        });
      }

      const session: StoredSessionRecord = {
        tokenHash: input.sessionTokenHash,
        uid: parentAccount.uid,
        schoolId,
        role: 'parent',
        tokenVersion: parentAccount.tokenVersion,
        expiresAtMs: input.sessionExpiresAtMs,
        createdAtMs: input.nowMs,
      };
      tx.set(this.sessionRef(session.tokenHash), stripUndefined({ ...session }));

      tx.set(
        this.auditLogRef(schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId,
          actorRole: 'parent',
          actorName: parentAccount.displayName,
          action: 'Completed verified parent registration',
          entityType: 'parent_link',
          timestampLabel: input.auditTimestampLabel,
          summary: `Linked parent account to ${updatedStudents.length} eligible student record(s) after OTP verification.`,
          createdAtMs: input.nowMs,
        })
      );

      return {
        ok: true,
        value: {
          parentAccount,
          linkedStudents: updatedStudents,
          session,
        },
      };
    });
  }

  async consumeRegistrationTokenForPasswordResetAtomic(
    input: CompletePasswordResetInput
  ): Promise<AtomicOutcome<{ parentAccount: StoredUserAccount }>> {
    const outcome = await this.db.runTransaction(async (tx) => {
      const regRef = this.regTokenRef(input.tokenHash);
      const regSnap = await tx.get(regRef);
      const regToken = regSnap.exists ? (regSnap.data() as StoredRegistrationToken) : null;

      if (
        !regToken ||
        regToken.consumed ||
        regToken.purpose !== 'password_reset' ||
        input.nowMs > regToken.expiresAtMs
      ) {
        return {
          ok: false as const,
          code: 'INVALID_TOKEN',
          statusCode: 401,
          message: 'Verification session expired. Request a new code.',
        };
      }

      const parentLockSnap = await tx.get(
        this.parentMobileLockRef(regToken.schoolId, regToken.mobileBlindIndex)
      );
      const parentUid = parentLockSnap.exists
        ? (parentLockSnap.data() as { parentUid?: string }).parentUid
        : undefined;

      if (!parentUid) {
        tx.set(regRef, { ...regToken, consumed: true });
        return {
          ok: false as const,
          code: 'RESET_FAILED',
          statusCode: 400,
          message: 'Unable to reset password for this account.',
        };
      }

      const parentRef = this.userRef(regToken.schoolId, parentUid);
      const parentSnap = await tx.get(parentRef);
      if (!parentSnap.exists) {
        tx.set(regRef, { ...regToken, consumed: true });
        return {
          ok: false as const,
          code: 'RESET_FAILED',
          statusCode: 400,
          message: 'Unable to reset password for this account.',
        };
      }

      const parent = parentSnap.data() as StoredUserAccount;
      tx.set(regRef, { ...regToken, consumed: true });

      if (!parent.isActive || parent.role !== 'parent') {
        return {
          ok: false as const,
          code: 'RESET_FAILED',
          statusCode: 400,
          message: 'Unable to reset password for this account.',
        };
      }

      const updatedParent: StoredUserAccount = {
        ...parent,
        passwordHash: input.newPasswordHash,
        tokenVersion: parent.tokenVersion + 1,
        updatedAtIso: input.nowIso,
      };
      tx.set(parentRef, stripUndefined({ ...updatedParent }));

      tx.set(
        this.auditLogRef(parent.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: parent.schoolId,
          actorRole: 'parent',
          actorName: parent.displayName,
          action: 'Reset parent password',
          entityType: 'credential_reset',
          timestampLabel: input.auditTimestampLabel,
          summary: 'Parent password updated after OTP verification; prior sessions revoked.',
          createdAtMs: input.nowMs,
        })
      );

      return { ok: true as const, value: { parentAccount: updatedParent } };
    });

    if (outcome.ok) {
      await this.deleteSessionsForUser(
        outcome.value.parentAccount.uid,
        outcome.value.parentAccount.schoolId
      );
    }

    return outcome;
  }

  // --- Sessions & Revocation ---

  async createSession(session: StoredSessionRecord): Promise<void> {
    await this.sessionRef(session.tokenHash).set(stripUndefined({ ...session }));
  }

  async getSession(tokenHash: string): Promise<StoredSessionRecord | null> {
    const snap = await this.sessionRef(tokenHash).get();
    return snap.exists ? (snap.data() as StoredSessionRecord) : null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.sessionRef(tokenHash).delete();
  }

  private async deleteSessionsForUser(uid: string, schoolId: string): Promise<void> {
    const snap = await this.db
      .collection('authSessions')
      .where('uid', '==', uid)
      .where('schoolId', '==', schoolId)
      .get();
    if (snap.empty) return;
    const batch = this.db.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
  }

  async revokeAllUserSessionsAtomic(uid: string, schoolId: string): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      const ref = this.userRef(schoolId, uid);
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const user = snap.data() as StoredUserAccount;
      tx.set(ref, stripUndefined({ ...user, tokenVersion: user.tokenVersion + 1 }));
    });
    await this.deleteSessionsForUser(uid, schoolId);
  }

  // --- Student Password Reset ---

  async resetStudentPasswordAtomic(
    input: ResetStudentPasswordInput
  ): Promise<AtomicOutcome<ResetStudentPasswordOutput>> {
    const outcome = await this.db.runTransaction(async (tx) => {
      const studentRef = this.studentRef(input.actorSchoolId, input.studentId);
      const linkRef = this.parentChildLinkRef(
        input.actorSchoolId,
        input.actorUid,
        input.studentId
      );
      const metaRef = this.studentMetaRef(input.actorSchoolId, input.studentId);

      const [studentSnap, linkSnap, metaSnap] = await Promise.all([
        tx.get(studentRef),
        tx.get(linkRef),
        tx.get(metaRef),
      ]);

      if (!studentSnap.exists) {
        return {
          ok: false as const,
          code: 'STUDENT_NOT_FOUND',
          statusCode: 404,
          message: 'Student record was not found.',
        };
      }

      const student = studentSnap.data() as StoredStudentAdmission;
      if (student.schoolId !== input.actorSchoolId || !linkSnap.exists) {
        return {
          ok: false as const,
          code: 'UNAUTHORIZED_LINK',
          statusCode: 403,
          message: 'You are not authorized to reset credentials for this student.',
        };
      }

      const link = linkSnap.data() as ParentChildLinkRecord;
      if (
        link.schoolId !== input.actorSchoolId ||
        link.parentUid !== input.actorUid ||
        link.verificationStatus !== 'school_approved'
      ) {
        return {
          ok: false as const,
          code: 'UNAUTHORIZED_LINK',
          statusCode: 403,
          message: 'You are not authorized to reset credentials for this student.',
        };
      }

      const enrollmentStatus = student.enrollmentStatus ?? 'active';
      if (
        enrollmentStatus === 'transferred' ||
        enrollmentStatus === 'withdrawn' ||
        enrollmentStatus === 'graduated'
      ) {
        return {
          ok: false as const,
          code: 'STUDENT_INACTIVE',
          statusCode: 409,
          message: `Credentials cannot be issued or reset while student status is "${enrollmentStatus}". Contact the school office.`,
        };
      }

      const existingUserSnap = student.userId
        ? await tx.get(this.userRef(student.schoolId, student.userId))
        : null;

      if (!existingUserSnap || !existingUserSnap.exists) {
        const usernameLockSnap = await tx.get(
          this.studentUsernameLockRef(student.schoolId, student.username.toLowerCase())
        );
        if (usernameLockSnap.exists) {
          const lockData = usernameLockSnap.data() as { studentId?: string };
          if (lockData.studentId && lockData.studentId !== student.studentId) {
            return {
              ok: false as const,
              code: 'DUPLICATE_USERNAME',
              statusCode: 409,
              message: `Student username "${student.username}" is already assigned to another student in this school.`,
            };
          }
        }
      }

      let studentAccount: StoredUserAccount;
      let updatedStudent: StoredStudentAdmission = student;

      if (!existingUserSnap || !existingUserSnap.exists) {
        studentAccount = {
          uid: input.newStudentUidIfMissing,
          schoolId: student.schoolId,
          role: 'student',
          displayName: student.displayName,
          firstName: student.firstName,
          username: student.username.toLowerCase(),
          passwordHash: input.newPasswordHash,
          isActive: true,
          tokenVersion: 2,
          isSyntheticDemo: student.isSyntheticDemo,
          studentId: student.studentId,
          createdAtIso: input.nowIso,
          updatedAtIso: input.nowIso,
        };
        updatedStudent = { ...student, userId: studentAccount.uid };
        tx.set(studentRef, stripUndefined({ ...updatedStudent }));
      } else {
        const prev = existingUserSnap.data() as StoredUserAccount;
        studentAccount = {
          ...prev,
          passwordHash: input.newPasswordHash,
          tokenVersion: prev.tokenVersion + 1,
          updatedAtIso: input.nowIso,
        };
      }

      tx.set(
        this.userRef(student.schoolId, studentAccount.uid),
        stripUndefined({ ...studentAccount })
      );
      if (!existingUserSnap || !existingUserSnap.exists) {
        tx.set(this.studentUsernameLockRef(student.schoolId, student.username.toLowerCase()), {
          schoolId: student.schoolId,
          studentId: student.studentId,
          userId: studentAccount.uid,
          createdAtIso: input.nowIso,
        });
      }
      tx.set(this.userDirectoryRef(studentAccount.uid), {
        schoolId: student.schoolId,
        role: 'student',
        updatedAtMs: input.nowMs,
      });

      const prevMeta = metaSnap.exists ? (metaSnap.data() as StudentCredentialMeta) : null;
      const isFirstIssuance = !prevMeta?.initialCredentialIssued && (prevMeta?.resetCount ?? 0) === 0;
      const meta: StudentCredentialMeta = {
        studentId: student.studentId,
        schoolId: student.schoolId,
        username: student.username.toLowerCase(),
        passwordHashAlgorithm: 'scrypt',
        studentCanChangePassword: false,
        parentManagedOnly: true,
        initialCredentialIssued: true,
        resetCount: (prevMeta?.resetCount ?? 0) + 1,
        lastResetAtIso: input.nowIso,
        lastResetByUid: input.actorUid,
        updatedAtIso: input.nowIso,
      };
      tx.set(metaRef, stripUndefined({ ...meta }));

      tx.set(
        this.studentHistoryRef(input.actorSchoolId, `hst-${input.auditLogId}`),
        stripUndefined({
          id: `hst-${input.auditLogId}`,
          schoolId: input.actorSchoolId,
          studentId: student.studentId,
          eventType: isFirstIssuance ? 'credential_issued' : 'credential_reset',
          reason: isFirstIssuance
            ? 'Initial one-time student password issued by verified parent'
            : 'Student password reset by verified parent; prior sessions revoked',
          changedFields: ['credentialMeta'],
          actorUid: input.actorUid,
          actorRole: input.actorRole,
          actorName: input.actorName,
          createdAtIso: input.nowIso,
          createdAtMs: input.nowMs,
        })
      );

      tx.set(
        this.auditLogRef(input.actorSchoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.actorSchoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: isFirstIssuance
            ? 'Issued initial student password'
            : 'Reset linked student password',
          entityType: 'credential_reset',
          timestampLabel: input.auditTimestampLabel,
          summary: `Generated a new one-time password for student ${student.admissionCode} (${student.username}); prior sessions revoked.`,
          createdAtMs: input.nowMs,
        })
      );

      return {
        ok: true as const,
        value: { student: updatedStudent, studentAccount, meta },
      };
    });

    if (outcome.ok) {
      await this.deleteSessionsForUser(
        outcome.value.studentAccount.uid,
        outcome.value.student.schoolId
      );
    }

    return outcome;
  }

  // --- Rate Limits & Failed Logins ---

  async checkAndIncrementRateLimitAtomic(
    bucketKey: string,
    limit: number,
    windowMs: number,
    nowMs: number
  ): Promise<{ allowed: boolean; count: number }> {
    const ref = this.rateLimitRef(bucketKey);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const existing = snap.exists
        ? (snap.data() as { count: number; windowStartMs: number })
        : null;

      if (!existing || nowMs - existing.windowStartMs > windowMs) {
        tx.set(ref, { count: 1, windowStartMs: nowMs, updatedAtMs: nowMs });
        return { allowed: true, count: 1 };
      }

      if (existing.count >= limit) {
        return { allowed: false, count: existing.count };
      }

      const nextCount = existing.count + 1;
      tx.set(ref, { count: nextCount, windowStartMs: existing.windowStartMs, updatedAtMs: nowMs });
      return { allowed: true, count: nextCount };
    });
  }

  async getFailedLogin(lockKey: string): Promise<FailedLoginRecord | null> {
    const snap = await this.failedLoginRef(lockKey).get();
    if (!snap.exists) return null;
    const data = snap.data() as { count?: number; lockedUntilMs?: number };
    return {
      count: data.count ?? 0,
      lockedUntilMs: data.lockedUntilMs ?? 0,
    };
  }

  async recordFailedLoginAtomic(
    lockKey: string,
    maxFailed: number,
    lockoutMs: number,
    nowMs: number
  ): Promise<FailedLoginRecord> {
    const ref = this.failedLoginRef(lockKey);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const lock = snap.exists ? (snap.data() as FailedLoginRecord) : null;
      const nextCount = (lock && lock.lockedUntilMs <= nowMs ? 0 : lock?.count ?? 0) + 1;
      const record: FailedLoginRecord = {
        count: nextCount,
        lockedUntilMs: nextCount >= maxFailed ? nowMs + lockoutMs : 0,
      };
      tx.set(ref, { ...record, updatedAtMs: nowMs });
      return record;
    });
  }

  async clearFailedLogin(lockKey: string): Promise<void> {
    await this.failedLoginRef(lockKey).delete();
  }

  // --- Audit Logs ---

  async appendAuditLog(entry: AuditLogWithTimestamp): Promise<AuditLogEntry> {
    const createdAtMs = entry.createdAtMs ?? Date.now();
    await this.auditLogRef(entry.schoolId, entry.id).set(
      stripUndefined({ ...entry, createdAtMs })
    );
    return {
      id: entry.id,
      schoolId: entry.schoolId,
      actorRole: entry.actorRole,
      actorName: entry.actorName,
      action: entry.action,
      entityType: entry.entityType,
      timestampLabel: entry.timestampLabel,
      summary: entry.summary,
    };
  }

  async listAuditLogs(schoolId: string, limit = 100): Promise<AuditLogEntry[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    const snap = await this.schoolRef(schoolId)
      .collection('auditLogs')
      .orderBy('createdAtMs', 'desc')
      .limit(safeLimit)
      .get();

    return snap.docs.map((d) => {
      const data = d.data() as AuditLogWithTimestamp;
      return {
        id: data.id,
        schoolId: data.schoolId,
        actorRole: data.actorRole,
        actorName: data.actorName,
        action: data.action,
        entityType: data.entityType,
        timestampLabel: data.timestampLabel,
        summary: data.summary,
      };
    });
  }

  async listAuditLogsPaginated(query: AuditLogPageQuery): Promise<PageResult<AuditLogEntry>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    let ref: FirebaseFirestore.Query = this.schoolRef(query.schoolId).collection('auditLogs');
    if (query.entityType) {
      ref = ref.where('entityType', '==', query.entityType);
    }
    ref = ref.orderBy('createdAtMs', 'desc');
    if (query.cursor) {
      const cursorSnap = await this.auditLogRef(query.schoolId, query.cursor).get();
      if (cursorSnap.exists) {
        ref = ref.startAfter(cursorSnap);
      }
    }
    const snap = await ref.limit(pageSize + 1).get();
    const hasMore = snap.docs.length > pageSize;
    const docs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const items = docs.map((d) => {
      const data = d.data() as AuditLogWithTimestamp;
      return {
        id: data.id,
        schoolId: data.schoolId,
        actorRole: data.actorRole,
        actorName: data.actorName,
        action: data.action,
        entityType: data.entityType,
        timestampLabel: data.timestampLabel,
        summary: data.summary,
      };
    });
    return {
      items,
      hasMore,
      nextCursor: hasMore && docs.length > 0 ? docs[docs.length - 1].id : null,
    };
  }

  /**
   * Non-production helper that bulk-writes synthetic student admission records in safe
   * Firestore WriteBatch chunks (<= 400 ops/batch) to verify 5,000+ student scale & pagination.
   */
  async seedSyntheticScaleStudents(
    schoolId: string,
    count: number,
    options?: { startIndex?: number; classCount?: number }
  ): Promise<{ created: number; batchesCommitted: number }> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Synthetic scale seeding is strictly forbidden in production.');
    }

    const startIndex = options?.startIndex ?? 1;
    const classNames = ['Class I', 'Class II', 'Class III', 'Class IV', 'Class V', 'Class VI', 'Class VII', 'Class VIII', 'Class IX', 'Class X', 'Class XI', 'Class XII'];
    const sections = ['Section A', 'Section B', 'Section C', 'Section D'];
    const firstNames = ['Aarav', 'Ananya', 'Ishaan', 'Diya', 'Rohan', 'Sohini', 'Arjun', 'Riya', 'Kabir', 'Meera'];
    const lastNames = ['Sen', 'Das', 'Ghosh', 'Roy', 'Bose', 'Mitra', 'Dutta', 'Pal', 'Saha', 'Chatterjee'];
    const nowIso = new Date().toISOString();

    // 2 writes per student (student doc + admissionCodeLock) -> 180 students/batch = 360 ops (< 500)
    const BATCH_STUDENTS = 180;
    let created = 0;
    let batchesCommitted = 0;

    for (let offset = 0; offset < count; offset += BATCH_STUDENTS) {
      const sliceSize = Math.min(BATCH_STUDENTS, count - offset);
      const batch = this.db.batch();

      for (let i = 0; i < sliceSize; i += 1) {
        const seq = startIndex + offset + i;
        const padded = String(seq).padStart(5, '0');
        const clsIdx = seq % (options?.classCount ?? classNames.length);
        const secIdx = Math.floor(seq / classNames.length) % sections.length;
        const className = classNames[clsIdx];
        const sectionName = sections[secIdx];
        const classId = `cls-${clsIdx + 1}${sections[secIdx].slice(-1).toLowerCase()}`;
        const fName = firstNames[seq % firstNames.length];
        const lName = lastNames[Math.floor(seq / firstNames.length) % lastNames.length];
        const displayName = `${fName} ${lName} ${padded} (Synthetic)`;
        const admissionCode = `SYN-2026-${padded}`;
        const studentId = `stu-syn-${padded}`;
        // Every 2 consecutive students share a synthetic family mobile (2,500 families for 5,000 students)
        const familyNum = Math.floor((seq - 1) / 2);
        const mob10 = `9${String(100000000 + familyNum).slice(0, 9)}`;
        const mobHash = computeMobileBlindIndex(schoolId, toIndianE164(mob10));

        batch.set(this.studentRef(schoolId, studentId), {
          studentId,
          schoolId,
          admissionCode,
          admissionCodeLower: admissionCode.toLowerCase(),
          username: `${fName.toLowerCase()}.${lName.toLowerCase()}.${padded}`,
          displayName,
          displayNameLower: displayName.toLowerCase(),
          firstName: fName,
          classId,
          className,
          sectionName,
          rollNumber: (Math.floor(seq / (classNames.length * sections.length)) % 50) + 1,
          academicYear: '2026-27',
          parentMobileBlindIndex: mobHash,
          parentMobileMasked: maskIndianMobile(mob10),
          relationship: seq % 2 === 0 ? 'mother' : 'father',
          isSyntheticDemo: true,
          createdAtIso: nowIso,
        });

        batch.set(this.admissionCodeLockRef(schoolId, admissionCode.toLowerCase()), {
          schoolId,
          studentId,
          parentMobileBlindIndex: mobHash,
          createdAtIso: nowIso,
        });

        created += 1;
      }

      await batch.commit();
      batchesCommitted += 1;
    }

    return { created, batchesCommitted };
  }

  /**
   * Idempotently seeds clearly marked synthetic demo schools & student admission records.
   * Strictly for local emulator/development — NEVER invoked when NODE_ENV === 'production'.
   */
  async seedSyntheticDemo(): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Synthetic demo seeding is strictly forbidden in production.');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const primarySnap = await this.schoolRef(DEMO_SCHOOL.id).get();
    if (!primarySnap.exists) {
      await this.schoolRef(DEMO_SCHOOL.id).set({
        id: DEMO_SCHOOL.id,
        name: DEMO_SCHOOL.name,
        shortName: DEMO_SCHOOL.shortName,
        academicYear: '2026-27',
        isDemoInstance: true,
      });

      const demoMobile10 = normalizeIndianMobile(DEMO_SYNTHETIC_PARENT_MOBILE)!;
      const demoMobileHash = computeMobileBlindIndex(DEMO_SCHOOL.id, toIndianE164(demoMobile10));
      const demoMobileMasked = maskIndianMobile(demoMobile10);
      const studentIds: string[] = [];

      const batch = this.db.batch();
      for (const stu of DEMO_STUDENTS) {
        studentIds.push(stu.id);
        batch.set(this.studentRef(DEMO_SCHOOL.id, stu.id), {
          studentId: stu.id,
          schoolId: DEMO_SCHOOL.id,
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
        batch.set(this.admissionCodeLockRef(DEMO_SCHOOL.id, stu.admissionCode.toLowerCase()), {
          schoolId: DEMO_SCHOOL.id,
          studentId: stu.id,
          parentMobileBlindIndex: demoMobileHash,
          createdAtIso: nowIso,
        });
      }

      batch.set(this.admissionMobileIndexRef(DEMO_SCHOOL.id, demoMobileHash), {
        schoolId: DEMO_SCHOOL.id,
        mobileBlindIndex: demoMobileHash,
        studentIds,
        updatedAtIso: nowIso,
      });

      const seedLogId = generateRandomId('aud');
      batch.set(this.auditLogRef(DEMO_SCHOOL.id, seedLogId), {
        id: seedLogId,
        schoolId: DEMO_SCHOOL.id,
        actorRole: 'super_admin',
        actorName: 'System Seed (Synthetic Demo)',
        action: 'Initialized synthetic admission roster',
        entityType: 'auth',
        timestampLabel: 'Demo seed',
        summary:
          'Loaded 2 fictional student admission records into Firestore Emulator for Phase 2B testing (no live credentials stored).',
        createdAtMs: nowMs,
      });

      await batch.commit();
    }

    const secondarySnap = await this.schoolRef(DEMO_SECONDARY_SCHOOL_ID).get();
    if (!secondarySnap.exists) {
      await this.schoolRef(DEMO_SECONDARY_SCHOOL_ID).set({
        id: DEMO_SECONDARY_SCHOOL_ID,
        name: 'Northstar Academy (Second Tenant Demo)',
        shortName: 'Northstar Academy',
        academicYear: '2026-27',
        isDemoInstance: true,
      });

      const otherMobileHash = computeMobileBlindIndex(
        DEMO_SECONDARY_SCHOOL_ID,
        toIndianE164('9000008877')
      );
      const batch = this.db.batch();
      batch.set(this.studentRef(DEMO_SECONDARY_SCHOOL_ID, 'stu-northstar-01'), {
        studentId: 'stu-northstar-01',
        schoolId: DEMO_SECONDARY_SCHOOL_ID,
        admissionCode: 'NSA-2026-0011',
        admissionCodeLower: 'nsa-2026-0011',
        username: 'vda-x9t427',
        displayName: 'Riya Das (Demo)',
        displayNameLower: 'riya das (demo)',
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
      batch.set(
        this.admissionCodeLockRef(DEMO_SECONDARY_SCHOOL_ID, 'nsa-2026-0011'),
        {
          schoolId: DEMO_SECONDARY_SCHOOL_ID,
          studentId: 'stu-northstar-01',
          parentMobileBlindIndex: otherMobileHash,
          createdAtIso: nowIso,
        }
      );
      batch.set(this.admissionMobileIndexRef(DEMO_SECONDARY_SCHOOL_ID, otherMobileHash), {
        schoolId: DEMO_SECONDARY_SCHOOL_ID,
        mobileBlindIndex: otherMobileHash,
        studentIds: ['stu-northstar-01'],
        updatedAtIso: nowIso,
      });
      await batch.commit();
    }

    // Optional env-configured initial school_admin account (idempotent via atomic bootstrap lock)
    const envAdminPass = process.env.VDA_ADMIN_BOOTSTRAP_PASSWORD?.trim();
    if (envAdminPass && envAdminPass.length >= 10) {
      await this.claimInitialAdminAtomic({
        schoolId: DEMO_SCHOOL.id,
        hasEnvOverride: false,
        account: {
          uid: 'usr-env-admin-vda',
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
        },
        session: {
          tokenHash: sha256Hex(`seed-noop-${generateRandomId('s')}`),
          uid: 'usr-env-admin-vda',
          schoolId: DEMO_SCHOOL.id,
          role: 'school_admin',
          tokenVersion: 1,
          expiresAtMs: nowMs, // Immediately expired — no reusable token created by seed
          createdAtMs: nowMs,
        },
        auditLog: {
          id: generateRandomId('aud'),
          schoolId: DEMO_SCHOOL.id,
          actorRole: 'super_admin',
          actorName: 'Env Bootstrap',
          action: 'Provisioned env-configured school_admin',
          entityType: 'auth',
          timestampLabel: 'Env seed',
          summary: 'Provisioned initial school_admin from VDA_ADMIN_BOOTSTRAP_PASSWORD.',
          createdAtMs: nowMs,
        },
      });
    }
  }

  // --- Phase 2C: School Profile, Academic Years, Classes (hotspot-free count()), Subjects ---

  async updateSchoolProfileAtomic(
    input: UpdateSchoolProfileInput
  ): Promise<AtomicOutcome<StoredSchoolRecord>> {
    return this.db.runTransaction(async (tx) => {
      const ref = this.schoolRef(input.schoolId);
      const snap = await tx.get(ref);
      if (!snap.exists) {
        return {
          ok: false,
          code: 'SCHOOL_NOT_FOUND',
          statusCode: 404,
          message: 'School record was not found.',
        };
      }
      const updated: StoredSchoolRecord = {
        ...(snap.data() as StoredSchoolRecord),
        ...input.patch,
        updatedAtIso: input.nowIso,
        updatedByUid: input.actorUid,
      };
      tx.set(ref, stripUndefined({ ...updated }));
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Updated school profile & settings',
          entityType: 'school_settings',
          timestampLabel: input.auditTimestampLabel,
          summary: `Updated school settings fields: ${Object.keys(input.patch).join(', ')}.`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: updated };
    });
  }

  async listAcademicYears(schoolId: string): Promise<StoredAcademicYear[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('academicYears')
      .orderBy('label', 'desc')
      .limit(50)
      .get();
    return snap.docs.map((d) => d.data() as StoredAcademicYear);
  }

  async getAcademicYear(schoolId: string, yearId: string): Promise<StoredAcademicYear | null> {
    const snap = await this.academicYearRef(schoolId, yearId).get();
    return snap.exists ? (snap.data() as StoredAcademicYear) : null;
  }

  async createAcademicYearAtomic(
    input: CreateAcademicYearInput
  ): Promise<AtomicOutcome<StoredAcademicYear>> {
    return this.db.runTransaction(async (tx) => {
      const dupSnap = await tx.get(
        this.schoolRef(input.year.schoolId)
          .collection('academicYears')
          .where('label', '==', input.year.label)
          .limit(1)
      );
      if (!dupSnap.empty) {
        return {
          ok: false,
          code: 'DUPLICATE_ACADEMIC_YEAR',
          statusCode: 409,
          message: `Academic year ${input.year.label} already exists for this school.`,
        };
      }
      tx.set(
        this.academicYearRef(input.year.schoolId, input.year.id),
        stripUndefined({ ...input.year })
      );
      tx.set(
        this.auditLogRef(input.year.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.year.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Created academic year',
          entityType: 'academic_year',
          timestampLabel: input.auditTimestampLabel,
          summary: `Created academic year ${input.year.label} (${input.year.startDateIso} to ${input.year.endDateIso}).`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: input.year };
    });
  }

  async updateAcademicYearAtomic(
    input: UpdateAcademicYearInput
  ): Promise<AtomicOutcome<StoredAcademicYear>> {
    return this.db.runTransaction(async (tx) => {
      const ref = this.academicYearRef(input.schoolId, input.yearId);
      const [snap, activeSnap, schoolSnap] = await Promise.all([
        tx.get(ref),
        input.patch.status === 'active'
          ? tx.get(
              this.schoolRef(input.schoolId)
                .collection('academicYears')
                .where('status', '==', 'active')
                .limit(10)
            )
          : Promise.resolve(null),
        input.patch.status === 'active' ? tx.get(this.schoolRef(input.schoolId)) : Promise.resolve(null),
      ]);
      if (!snap.exists) {
        return {
          ok: false,
          code: 'ACADEMIC_YEAR_NOT_FOUND',
          statusCode: 404,
          message: 'Academic year was not found.',
        };
      }
      const existing = snap.data() as StoredAcademicYear;
      if (existing.status === 'archived') {
        return {
          ok: false,
          code: 'ACADEMIC_YEAR_ARCHIVED',
          statusCode: 409,
          message: 'Archived academic years are read-only and cannot be modified.',
        };
      }
      const next: StoredAcademicYear = {
        ...existing,
        ...input.patch,
        isDefault:
          input.patch.status === 'active'
            ? true
            : input.patch.status === 'archived'
            ? false
            : existing.isDefault,
        updatedAtIso: input.nowIso,
        updatedByUid: input.actorUid,
      };
      if (activeSnap) {
        for (const doc of activeSnap.docs) {
          if (doc.id !== input.yearId) {
            const yr = doc.data() as StoredAcademicYear;
            tx.set(
              doc.ref,
              stripUndefined({
                ...yr,
                status: 'archived',
                isDefault: false,
                updatedAtIso: input.nowIso,
                updatedByUid: input.actorUid,
              })
            );
          }
        }
      }
      if (schoolSnap && schoolSnap.exists) {
        const s = schoolSnap.data() as StoredSchoolRecord;
        tx.set(
          this.schoolRef(input.schoolId),
          stripUndefined({
            ...s,
            academicYear: next.label,
            activeAcademicYearId: next.id,
            updatedAtIso: input.nowIso,
            updatedByUid: input.actorUid,
          })
        );
      }
      tx.set(ref, stripUndefined({ ...next }));
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action:
            input.patch.status === 'active'
              ? `Activated academic year ${next.label}`
              : input.patch.status === 'archived'
              ? `Archived academic year ${next.label}`
              : `Updated academic year ${next.label}`,
          entityType: 'academic_year',
          timestampLabel: input.auditTimestampLabel,
          summary: `Academic year ${next.label} status is now ${next.status}.`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: next };
    });
  }

  async listClasses(schoolId: string, academicYearId?: string): Promise<StoredClassSection[]> {
    let q: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('classes');
    if (academicYearId) {
      q = q.where('academicYearId', '==', academicYearId);
    }
    const snap = await q.limit(200).get();
    return snap.docs
      .map((d) => d.data() as StoredClassSection)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async getClass(schoolId: string, classId: string): Promise<StoredClassSection | null> {
    const snap = await this.classRef(schoolId, classId).get();
    return snap.exists ? (snap.data() as StoredClassSection) : null;
  }

  async saveClassAtomic(
    schoolId: string,
    cls: StoredClassSection,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<StoredClassSection>> {
    if (cls.schoolId !== schoolId) {
      return {
        ok: false,
        code: 'CROSS_SCHOOL_DENIED',
        statusCode: 403,
        message: 'Class record schoolId does not match target school.',
      };
    }
    return this.db.runTransaction(async (tx) => {
      const [yearSnap, teacherSnap] = await Promise.all([
        tx.get(this.academicYearRef(schoolId, cls.academicYearId)),
        cls.classTeacherUid
          ? tx.get(this.userRef(schoolId, cls.classTeacherUid))
          : Promise.resolve(null),
      ]);
      if (!yearSnap.exists || (yearSnap.data() as StoredAcademicYear).schoolId !== schoolId) {
        return {
          ok: false,
          code: 'ACADEMIC_YEAR_NOT_FOUND',
          statusCode: 404,
          message: 'Academic year was not found in this school.',
        };
      }
      if ((yearSnap.data() as StoredAcademicYear).status === 'archived') {
        return {
          ok: false,
          code: 'ACADEMIC_YEAR_ARCHIVED',
          statusCode: 409,
          message: 'Archived academic years are read-only and cannot modify classes.',
        };
      }
      if (cls.classTeacherUid) {
        const teacher = teacherSnap?.exists
          ? (teacherSnap.data() as StoredUserAccount)
          : null;
        const teacherStatus = teacher
          ? teacher.accountStatus ?? (teacher.isActive ? 'active' : 'deactivated')
          : null;
        if (
          !teacher ||
          teacher.schoolId !== schoolId ||
          teacher.role !== 'teacher' ||
          !teacher.isActive ||
          teacherStatus !== 'active'
        ) {
          return {
            ok: false,
            code: 'INVALID_CLASS_TEACHER',
            statusCode: 400,
            message: 'Assigned class teacher must be an active teacher in this school.',
          };
        }
      }
      tx.set(this.classRef(schoolId, cls.id), stripUndefined({ ...cls }));
      tx.set(
        this.auditLogRef(schoolId, audit.id),
        stripUndefined({ ...audit, createdAtMs: audit.createdAtMs ?? Date.now() })
      );
      return { ok: true, value: cls };
    });
  }

  /**
   * Hotspot-free exact active headcount via Firestore server-side count() aggregation
   * backed by composite index (academicYear, enrollmentStatus, classId, sectionName).
   */
  async countActiveStudentsInClass(params: {
    schoolId: string;
    academicYear: string;
    classId: string;
    sectionName: string;
  }): Promise<number> {
    const agg = await this.schoolRef(params.schoolId)
      .collection('students')
      .where('academicYear', '==', params.academicYear)
      .where('enrollmentStatus', '==', 'active')
      .where('classId', '==', params.classId)
      .where('sectionName', '==', params.sectionName)
      .count()
      .get();
    return agg.data().count;
  }

  async listSubjects(schoolId: string): Promise<StoredSubject[]> {
    const snap = await this.schoolRef(schoolId).collection('subjects').limit(200).get();
    return snap.docs
      .map((d) => d.data() as StoredSubject)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getSubject(schoolId: string, subjectId: string): Promise<StoredSubject | null> {
    const snap = await this.subjectRef(schoolId, subjectId).get();
    return snap.exists ? (snap.data() as StoredSubject) : null;
  }

  async saveSubjectAtomic(
    schoolId: string,
    subject: StoredSubject,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<StoredSubject>> {
    if (subject.schoolId !== schoolId) {
      return {
        ok: false,
        code: 'CROSS_SCHOOL_DENIED',
        statusCode: 403,
        message: 'Subject record schoolId does not match target school.',
      };
    }
    return this.db.runTransaction(async (tx) => {
      const uniqueClassIds = Array.from(new Set(subject.classIds ?? []));
      const [dupSnap, existingSubSnap, targetYearSnap, ...classSnaps] = await Promise.all([
        tx.get(
          this.schoolRef(schoolId)
            .collection('subjects')
            .where('code', '==', subject.code)
            .limit(2)
        ),
        tx.get(this.subjectRef(schoolId, subject.id)),
        subject.academicYearId
          ? tx.get(this.academicYearRef(schoolId, subject.academicYearId))
          : Promise.resolve(null),
        ...uniqueClassIds.map((cid) => tx.get(this.classRef(schoolId, cid))),
      ]);

      if (dupSnap.docs.some((d) => d.id !== subject.id)) {
        return {
          ok: false,
          code: 'DUPLICATE_SUBJECT_CODE',
          statusCode: 409,
          message: `Subject code "${subject.code}" already exists in this school.`,
        };
      }

      const prevYearId = existingSubSnap.exists
        ? (existingSubSnap.data() as StoredSubject).academicYearId
        : undefined;
      const classYears = classSnaps
        .filter((cs) => cs.exists)
        .map((cs) => (cs.data() as StoredClassSection).academicYearId);
      const extraYearIds = Array.from(
        new Set(
          [prevYearId, ...classYears].filter(
            (id): id is string => Boolean(id) && id !== subject.academicYearId
          )
        )
      );
      const extraYearSnaps =
        extraYearIds.length > 0
          ? await Promise.all(extraYearIds.map((yid) => tx.get(this.academicYearRef(schoolId, yid))))
          : [];
      const yearMap = new Map<string, StoredAcademicYear>();
      if (targetYearSnap?.exists) {
        yearMap.set(targetYearSnap.id, targetYearSnap.data() as StoredAcademicYear);
      }
      for (const snap of extraYearSnaps) {
        if (snap.exists) yearMap.set(snap.id, snap.data() as StoredAcademicYear);
      }

      if (prevYearId && yearMap.get(prevYearId)?.status === 'archived') {
        return {
          ok: false,
          code: 'ACADEMIC_YEAR_ARCHIVED',
          statusCode: 409,
          message: 'Subjects scoped to an archived academic year are read-only.',
        };
      }
      if (subject.academicYearId) {
        const targetYear = yearMap.get(subject.academicYearId);
        if (!targetYear || targetYear.schoolId !== schoolId) {
          return {
            ok: false,
            code: 'ACADEMIC_YEAR_NOT_FOUND',
            statusCode: 404,
            message: 'Academic year was not found in this school.',
          };
        }
        if (targetYear.status === 'archived') {
          return {
            ok: false,
            code: 'ACADEMIC_YEAR_ARCHIVED',
            statusCode: 409,
            message: 'Subjects cannot be linked to an archived academic year.',
          };
        }
      }
      for (let i = 0; i < uniqueClassIds.length; i += 1) {
        const cs = classSnaps[i];
        if (!cs.exists || (cs.data() as StoredClassSection).schoolId !== schoolId) {
          return {
            ok: false,
            code: 'INVALID_CLASS_REFERENCE',
            statusCode: 400,
            message: `Referenced class "${uniqueClassIds[i]}" does not exist in this school.`,
          };
        }
        const cls = cs.data() as StoredClassSection;
        if (subject.academicYearId && cls.academicYearId !== subject.academicYearId) {
          return {
            ok: false,
            code: 'CLASS_ACADEMIC_YEAR_MISMATCH',
            statusCode: 400,
            message: `Referenced class "${cls.displayName}" does not belong to the selected academic year.`,
          };
        }
        if (yearMap.get(cls.academicYearId)?.status === 'archived') {
          return {
            ok: false,
            code: 'ACADEMIC_YEAR_ARCHIVED',
            statusCode: 409,
            message: `Referenced class "${cls.displayName}" belongs to an archived academic year.`,
          };
        }
      }

      tx.set(this.subjectRef(schoolId, subject.id), stripUndefined({ ...subject }));
      tx.set(
        this.auditLogRef(schoolId, audit.id),
        stripUndefined({ ...audit, createdAtMs: audit.createdAtMs ?? Date.now() })
      );
      return { ok: true, value: subject };
    });
  }

  // --- Phase 2C: Teacher Assignments ---

  async listTeacherAssignments(
    schoolId: string,
    teacherUid: string
  ): Promise<StoredTeacherAssignment[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('teacherAssignments')
      .where('teacherUid', '==', teacherUid)
      .limit(50)
      .get();
    return snap.docs
      .map((d) => d.data() as StoredTeacherAssignment)
      .sort((a, b) => a.classId.localeCompare(b.classId));
  }

  async replaceTeacherAssignmentsAtomic(
    input: UpsertTeacherAssignmentsInput
  ): Promise<AtomicOutcome<StoredTeacherAssignment[]>> {
    return this.db.runTransaction(async (tx) => {
      const seenClassIds = new Set<string>();
      for (const a of input.assignments) {
        if (seenClassIds.has(a.classId)) {
          return {
            ok: false,
            code: 'DUPLICATE_CLASS_ASSIGNMENT',
            statusCode: 400,
            message: `Class "${a.classId}" appears more than once in this assignment update.`,
          };
        }
        seenClassIds.add(a.classId);
      }

      const [teacherSnap, existingSnap] = await Promise.all([
        tx.get(this.userRef(input.schoolId, input.teacherUid)),
        tx.get(
          this.schoolRef(input.schoolId)
            .collection('teacherAssignments')
            .where('teacherUid', '==', input.teacherUid)
            .limit(50)
        ),
      ]);
      if (!teacherSnap.exists) {
        return {
          ok: false,
          code: 'TEACHER_NOT_FOUND',
          statusCode: 404,
          message: 'Active teacher account not found in this school.',
        };
      }
      const teacher = teacherSnap.data() as StoredUserAccount;
      if (teacher.schoolId !== input.schoolId || teacher.role !== 'teacher') {
        return {
          ok: false,
          code: 'TEACHER_NOT_FOUND',
          statusCode: 404,
          message: 'Active teacher account not found in this school.',
        };
      }
      if (!teacher.isActive || (teacher.accountStatus && teacher.accountStatus !== 'active')) {
        return {
          ok: false,
          code: 'TEACHER_INACTIVE',
          statusCode: 409,
          message: 'Inactive or suspended teachers cannot receive new class assignments.',
        };
      }

      // Collect all referenced doc IDs and read everything upfront (Firestore tx rule)
      const prevClassIds = existingSnap.docs.map((d) => (d.data() as StoredTeacherAssignment).classId);
      const classIdsToRead = Array.from(
        new Set([...prevClassIds, ...input.assignments.map((a) => a.classId)])
      );
      const yearIdsToRead = Array.from(
        new Set(input.assignments.filter((a) => a.isActive).map((a) => a.academicYearId))
      );
      const subjectIdsToRead = Array.from(
        new Set(
          input.assignments
            .filter((a) => a.isActive)
            .flatMap((a) => a.subjectIds)
        )
      );

      const [classSnaps, yearSnaps, subjectSnaps] = await Promise.all([
        Promise.all(classIdsToRead.map((id) => tx.get(this.classRef(input.schoolId, id)))),
        Promise.all(yearIdsToRead.map((id) => tx.get(this.academicYearRef(input.schoolId, id)))),
        Promise.all(subjectIdsToRead.map((id) => tx.get(this.subjectRef(input.schoolId, id)))),
      ]);

      const classMap = new Map<string, StoredClassSection>();
      classIdsToRead.forEach((id, i) => {
        if (classSnaps[i].exists) classMap.set(id, classSnaps[i].data() as StoredClassSection);
      });
      const yearMap = new Map<string, StoredAcademicYear>();
      yearIdsToRead.forEach((id, i) => {
        if (yearSnaps[i].exists) yearMap.set(id, yearSnaps[i].data() as StoredAcademicYear);
      });
      const subjectMap = new Map<string, StoredSubject>();
      subjectIdsToRead.forEach((id, i) => {
        if (subjectSnaps[i].exists) subjectMap.set(id, subjectSnaps[i].data() as StoredSubject);
      });

      // Validate all active assignments before writing anything
      for (const a of input.assignments) {
        if (!a.isActive) continue;
        const year = yearMap.get(a.academicYearId);
        if (!year || year.schoolId !== input.schoolId) {
          return {
            ok: false,
            code: 'ACADEMIC_YEAR_NOT_FOUND',
            statusCode: 404,
            message: `Academic year "${a.academicYearId}" was not found in this school.`,
          };
        }
        if (year.status === 'archived') {
          return {
            ok: false,
            code: 'ACADEMIC_YEAR_ARCHIVED',
            statusCode: 409,
            message: `Academic year "${year.label}" is archived and cannot accept teacher assignments.`,
          };
        }
        const cls = classMap.get(a.classId);
        if (!cls || cls.schoolId !== input.schoolId) {
          return {
            ok: false,
            code: 'CLASS_NOT_FOUND',
            statusCode: 404,
            message: `Class "${a.classId}" was not found in this school.`,
          };
        }
        if (cls.isActive === false) {
          return {
            ok: false,
            code: 'CLASS_INACTIVE',
            statusCode: 409,
            message: `Class "${cls.displayName}" is inactive and cannot accept assignments.`,
          };
        }
        if (cls.academicYearId !== a.academicYearId) {
          return {
            ok: false,
            code: 'CLASS_ACADEMIC_YEAR_MISMATCH',
            statusCode: 400,
            message: `Class "${cls.displayName}" does not belong to academic year "${year.label}".`,
          };
        }
        if (cls.sectionName.trim().toLowerCase() !== a.sectionName.trim().toLowerCase()) {
          return {
            ok: false,
            code: 'SECTION_MISMATCH',
            statusCode: 400,
            message: `Section "${a.sectionName}" does not match class "${cls.displayName}".`,
          };
        }
        for (const subId of a.subjectIds) {
          const sub = subjectMap.get(subId);
          if (!sub || sub.schoolId !== input.schoolId) {
            return {
              ok: false,
              code: 'SUBJECT_NOT_FOUND',
              statusCode: 404,
              message: `Subject "${subId}" was not found in this school.`,
            };
          }
          if (sub.isActive === false) {
            return {
              ok: false,
              code: 'SUBJECT_INACTIVE',
              statusCode: 409,
              message: `Subject "${sub.name}" is inactive and cannot be assigned.`,
            };
          }
          if (sub.academicYearId && sub.academicYearId !== a.academicYearId) {
            return {
              ok: false,
              code: 'SUBJECT_ACADEMIC_YEAR_MISMATCH',
              statusCode: 400,
              message: `Subject "${sub.name}" belongs to a different academic year.`,
            };
          }
          if (sub.classIds && sub.classIds.length > 0 && !sub.classIds.includes(a.classId)) {
            return {
              ok: false,
              code: 'SUBJECT_CLASS_MISMATCH',
              statusCode: 400,
              message: `Subject "${sub.name}" is not mapped to class "${cls.displayName}".`,
            };
          }
        }
      }

      const incomingByClass = new Map(input.assignments.map((a) => [a.classId, a]));
      const incomingIds = new Set(input.assignments.map((a) => `${input.teacherUid}_${a.classId}`));

      for (const doc of existingSnap.docs) {
        if (!incomingIds.has(doc.id)) {
          const prev = doc.data() as StoredTeacherAssignment;
          tx.set(
            doc.ref,
            stripUndefined({
              ...prev,
              isActive: false,
              isClassTeacher: false,
              updatedAtIso: input.nowIso,
              updatedByUid: input.actorUid,
            })
          );
          const prevCls = classMap.get(prev.classId);
          if (prevCls && prevCls.classTeacherUid === input.teacherUid) {
            const nextCls: StoredClassSection = {
              ...prevCls,
              classTeacherUid: undefined,
              updatedAtIso: input.nowIso,
            };
            classMap.set(prev.classId, nextCls);
            tx.set(this.classRef(input.schoolId, prev.classId), stripUndefined({ ...nextCls }));
          }
        }
      }

      const saved: StoredTeacherAssignment[] = [];
      for (const a of input.assignments) {
        const id = `${input.teacherUid}_${a.classId}`;
        const uniqueSubjectIds = Array.from(new Set(a.subjectIds));
        const record: StoredTeacherAssignment = {
          ...a,
          id,
          schoolId: input.schoolId,
          teacherUid: input.teacherUid,
          subjectIds: uniqueSubjectIds,
          isClassTeacher: a.isActive ? a.isClassTeacher : false,
          updatedAtIso: input.nowIso,
          updatedByUid: input.actorUid,
        };
        tx.set(
          this.teacherAssignmentRef(input.schoolId, input.teacherUid, a.classId),
          stripUndefined({ ...record })
        );
        saved.push(record);

        const cls = classMap.get(a.classId);
        if (cls) {
          if (record.isActive && record.isClassTeacher && cls.classTeacherUid !== input.teacherUid) {
            const nextCls: StoredClassSection = {
              ...cls,
              classTeacherUid: input.teacherUid,
              updatedAtIso: input.nowIso,
            };
            classMap.set(a.classId, nextCls);
            tx.set(this.classRef(input.schoolId, a.classId), stripUndefined({ ...nextCls }));
          } else if (
            (!record.isActive || !record.isClassTeacher) &&
            cls.classTeacherUid === input.teacherUid &&
            incomingByClass.has(a.classId)
          ) {
            const nextCls: StoredClassSection = {
              ...cls,
              classTeacherUid: undefined,
              updatedAtIso: input.nowIso,
            };
            classMap.set(a.classId, nextCls);
            tx.set(this.classRef(input.schoolId, a.classId), stripUndefined({ ...nextCls }));
          }
        }
      }

      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Updated teacher class assignments',
          entityType: 'teacher_assignment',
          timestampLabel: input.auditTimestampLabel,
          summary: `Updated ${saved.filter((x) => x.isActive).length} active assignment(s) for ${teacher.displayName}.`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: saved };
    });
  }

  // --- Phase 2C: Official Student Create, Audited Corrections (with atomic lock swaps), Lifecycle ---

  async createStudentAtomic(
    input: CreateStudentAtomicInput
  ): Promise<AtomicOutcome<StoredStudentAdmission>> {
    const schoolId = input.admission.schoolId;
    const codeLower = input.admission.admissionCode.toLowerCase();
    const userLower = input.admission.username.toLowerCase();

    return this.db.runTransaction(async (tx) => {
      const codeLockRef = this.admissionCodeLockRef(schoolId, codeLower);
      const userLockRef = this.studentUsernameLockRef(schoolId, userLower);
      const mobileIdxRef = this.admissionMobileIndexRef(
        schoolId,
        input.admission.parentMobileBlindIndex
      );

      const [codeLockSnap, userLockSnap, mobileIdxSnap] = await Promise.all([
        tx.get(codeLockRef),
        tx.get(userLockRef),
        tx.get(mobileIdxRef),
      ]);

      if (codeLockSnap.exists) {
        return {
          ok: false,
          code: 'DUPLICATE_ADMISSION_CODE',
          statusCode: 409,
          message: `Admission code "${input.admission.admissionCode}" already exists in this school.`,
        };
      }
      if (userLockSnap.exists) {
        return {
          ok: false,
          code: 'DUPLICATE_USERNAME',
          statusCode: 409,
          message: `Student username "${input.admission.username}" is already assigned in this school.`,
        };
      }

      const studentUser: StoredUserAccount = {
        uid: input.provisionUserUid,
        schoolId,
        role: 'student',
        displayName: input.admission.displayName,
        firstName: input.admission.firstName,
        username: userLower,
        passwordHash: input.provisionPasswordHash,
        isActive: true,
        tokenVersion: 1,
        isSyntheticDemo: input.admission.isSyntheticDemo,
        studentId: input.admission.studentId,
        createdAtIso: input.nowIso,
        updatedAtIso: input.nowIso,
      };
      const admissionRecord: StoredStudentAdmission = {
        ...input.admission,
        userId: studentUser.uid,
        admissionCodeLower: codeLower,
        displayNameLower: input.admission.displayName.toLowerCase(),
        username: userLower,
        enrollmentStatus: 'active',
        updatedAtIso: input.nowIso,
        updatedByUid: input.actorUid,
      };

      const existingIds = mobileIdxSnap.exists
        ? Array.isArray((mobileIdxSnap.data() as { studentIds?: string[] }).studentIds)
          ? [...(mobileIdxSnap.data() as { studentIds: string[] }).studentIds]
          : []
        : [];
      if (!existingIds.includes(admissionRecord.studentId)) {
        existingIds.push(admissionRecord.studentId);
      }

      tx.set(codeLockRef, {
        schoolId,
        studentId: admissionRecord.studentId,
        parentMobileBlindIndex: admissionRecord.parentMobileBlindIndex,
        createdAtIso: input.nowIso,
      });
      tx.set(userLockRef, {
        schoolId,
        studentId: admissionRecord.studentId,
        userId: studentUser.uid,
        createdAtIso: input.nowIso,
      });
      tx.set(mobileIdxRef, {
        schoolId,
        mobileBlindIndex: admissionRecord.parentMobileBlindIndex,
        studentIds: existingIds,
        updatedAtIso: input.nowIso,
      });
      tx.set(this.userRef(schoolId, studentUser.uid), stripUndefined({ ...studentUser }));
      tx.set(this.userDirectoryRef(studentUser.uid), {
        schoolId,
        role: 'student',
        updatedAtMs: input.nowMs,
      });
      tx.set(
        this.studentRef(schoolId, admissionRecord.studentId),
        stripUndefined({ ...admissionRecord })
      );
      tx.set(
        this.studentMetaRef(schoolId, admissionRecord.studentId),
        stripUndefined({
          studentId: admissionRecord.studentId,
          schoolId,
          username: userLower,
          passwordHashAlgorithm: 'scrypt',
          studentCanChangePassword: false,
          parentManagedOnly: true,
          initialCredentialIssued: false,
          resetCount: 0,
          updatedAtIso: input.nowIso,
        })
      );
      tx.set(
        this.studentHistoryRef(schoolId, input.historyEventId),
        stripUndefined({
          id: input.historyEventId,
          schoolId,
          studentId: admissionRecord.studentId,
          eventType: 'created',
          reason: 'Created official student admission record',
          changedFields: [
            'admissionCode',
            'displayName',
            'classId',
            'sectionName',
            'rollNumber',
            'academicYear',
          ],
          after: {
            admissionCode: admissionRecord.admissionCode,
            displayName: admissionRecord.displayName,
            className: admissionRecord.className,
            sectionName: admissionRecord.sectionName,
            rollNumber: admissionRecord.rollNumber,
            academicYear: admissionRecord.academicYear,
            enrollmentStatus: 'active',
          },
          actorUid: input.actorUid,
          actorRole: input.actorRole,
          actorName: input.actorName,
          createdAtIso: input.nowIso,
          createdAtMs: input.nowMs,
        })
      );
      tx.set(
        this.auditLogRef(schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Created official student record',
          entityType: 'student_profile',
          timestampLabel: input.auditTimestampLabel,
          summary: `Created student ${admissionRecord.displayName} (${admissionRecord.admissionCode}) in ${admissionRecord.className} - ${admissionRecord.sectionName}.`,
          createdAtMs: input.nowMs,
        })
      );

      return { ok: true, value: admissionRecord };
    });
  }

  async updateStudentOfficialAtomic(
    input: UpdateStudentOfficialInput
  ): Promise<AtomicOutcome<{ student: StoredStudentAdmission; historyEvent: StoredStudentHistoryEvent }>> {
    return this.db.runTransaction(async (tx) => {
      const studentRef = this.studentRef(input.schoolId, input.studentId);
      const [studentSnap, idemSnap] = await Promise.all([
        tx.get(studentRef),
        input.idempotencyKey
          ? tx.get(
              this.schoolRef(input.schoolId)
                .collection('studentHistory')
                .where('studentId', '==', input.studentId)
                .where('idempotencyKey', '==', input.idempotencyKey)
                .limit(1)
            )
          : Promise.resolve(null),
      ]);

      if (!studentSnap.exists) {
        return {
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          statusCode: 404,
          message: 'Student record was not found in this school.',
        };
      }
      const student = studentSnap.data() as StoredStudentAdmission;
      if (idemSnap && !idemSnap.empty) {
        return {
          ok: true,
          value: { student, historyEvent: idemSnap.docs[0].data() as StoredStudentHistoryEvent },
        };
      }

      const oldCodeLower = (student.admissionCodeLower ?? student.admissionCode.toLowerCase());
      const nextCodeLower = input.patch.admissionCode
        ? input.patch.admissionCode.toLowerCase()
        : oldCodeLower;
      const codeChanging = nextCodeLower !== oldCodeLower;

      const oldMobileIdx = student.parentMobileBlindIndex;
      const nextMobileIdx = input.patch.parentMobileBlindIndex ?? oldMobileIdx;
      const mobileChanging = nextMobileIdx !== oldMobileIdx;

      // Read all locks, mobile index docs, and user doc BEFORE any write
      const [
        newCodeLockSnap,
        oldMobileSnap,
        newMobileSnap,
        stuUserSnap,
      ] = await Promise.all([
        codeChanging
          ? tx.get(this.admissionCodeLockRef(input.schoolId, nextCodeLower))
          : Promise.resolve(null),
        mobileChanging
          ? tx.get(this.admissionMobileIndexRef(input.schoolId, oldMobileIdx))
          : Promise.resolve(null),
        mobileChanging
          ? tx.get(this.admissionMobileIndexRef(input.schoolId, nextMobileIdx))
          : Promise.resolve(null),
        student.userId ? tx.get(this.userRef(input.schoolId, student.userId)) : Promise.resolve(null),
      ]);

      if (newCodeLockSnap?.exists) {
        const d = newCodeLockSnap.data() as { studentId?: string };
        if (d.studentId && d.studentId !== student.studentId) {
          return {
            ok: false,
            code: 'DUPLICATE_ADMISSION_CODE',
            statusCode: 409,
            message: `Admission code "${input.patch.admissionCode}" is already assigned to another student.`,
          };
        }
      }

      const before: Record<string, string | number | boolean | null> = {};
      const after: Record<string, string | number | boolean | null> = {};
      const changedFields: string[] = [];
      const safeKeys: Array<keyof typeof input.patch> = [
        'admissionCode',
        'displayName',
        'classId',
        'className',
        'sectionName',
        'rollNumber',
        'academicYear',
        'parentMobileMasked',
        'parentName',
        'relationship',
        'admissionDateIso',
      ];
      for (const k of safeKeys) {
        const nextVal = input.patch[k];
        if (nextVal === undefined) continue;
        const prevVal = (student as unknown as Record<string, unknown>)[k];
        if (prevVal !== nextVal) {
          changedFields.push(k);
          before[k] = (prevVal ?? null) as string | number | boolean | null;
          after[k] = nextVal as string | number | boolean | null;
        }
      }

      const updated: StoredStudentAdmission = {
        ...student,
        ...input.patch,
        admissionCodeLower: nextCodeLower,
        displayNameLower: (input.patch.displayName ?? student.displayName).toLowerCase(),
        // Student usernames (VDA-XXXXXX) are permanent and never modified after provisioning.
        username: student.username.toLowerCase(),
        lastCorrectionReason: input.correctionReason,
        updatedAtIso: input.nowIso,
        updatedByUid: input.actorUid,
      };

      // Execute atomic lock swaps and updates
      if (codeChanging) {
        tx.delete(this.admissionCodeLockRef(input.schoolId, oldCodeLower));
        tx.set(this.admissionCodeLockRef(input.schoolId, nextCodeLower), {
          schoolId: input.schoolId,
          studentId: student.studentId,
          parentMobileBlindIndex: nextMobileIdx,
          createdAtIso: input.nowIso,
        });
      } else if (mobileChanging) {
        tx.set(this.admissionCodeLockRef(input.schoolId, oldCodeLower), {
          schoolId: input.schoolId,
          studentId: student.studentId,
          parentMobileBlindIndex: nextMobileIdx,
          createdAtIso: input.nowIso,
        });
      }

      if (mobileChanging) {
        if (oldMobileSnap?.exists) {
          const prevList = Array.isArray((oldMobileSnap.data() as { studentIds?: string[] }).studentIds)
            ? (oldMobileSnap.data() as { studentIds: string[] }).studentIds.filter(
                (id) => id !== student.studentId
              )
            : [];
          if (prevList.length === 0) {
            tx.delete(this.admissionMobileIndexRef(input.schoolId, oldMobileIdx));
          } else {
            tx.set(this.admissionMobileIndexRef(input.schoolId, oldMobileIdx), {
              schoolId: input.schoolId,
              mobileBlindIndex: oldMobileIdx,
              studentIds: prevList,
              updatedAtIso: input.nowIso,
            });
          }
        }
        const nextList = newMobileSnap?.exists &&
          Array.isArray((newMobileSnap.data() as { studentIds?: string[] }).studentIds)
          ? [...(newMobileSnap.data() as { studentIds: string[] }).studentIds]
          : [];
        if (!nextList.includes(student.studentId)) nextList.push(student.studentId);
        tx.set(this.admissionMobileIndexRef(input.schoolId, nextMobileIdx), {
          schoolId: input.schoolId,
          mobileBlindIndex: nextMobileIdx,
          studentIds: nextList,
          updatedAtIso: input.nowIso,
        });
      }

      tx.set(studentRef, stripUndefined({ ...updated }));

      if (stuUserSnap?.exists && student.userId) {
        const stuUser = stuUserSnap.data() as StoredUserAccount;
        tx.set(
          this.userRef(input.schoolId, student.userId),
          stripUndefined({
            ...stuUser,
            displayName: updated.displayName,
            firstName: updated.firstName,
            updatedAtIso: input.nowIso,
          })
        );
      }

      const historyEvent: StoredStudentHistoryEvent = {
        id: input.historyEventId,
        schoolId: input.schoolId,
        studentId: updated.studentId,
        eventType: 'profile_corrected',
        reason: input.correctionReason,
        changedFields,
        before,
        after,
        idempotencyKey: input.idempotencyKey,
        actorUid: input.actorUid,
        actorRole: input.actorRole,
        actorName: input.actorName,
        createdAtIso: input.nowIso,
        createdAtMs: input.nowMs,
      };
      tx.set(this.studentHistoryRef(input.schoolId, historyEvent.id), stripUndefined({ ...historyEvent }));
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Corrected official student record',
          entityType: 'student_profile',
          timestampLabel: input.auditTimestampLabel,
          summary: `${updated.admissionCode}: updated [${changedFields.join(', ') || 'no changes'}] — reason: ${input.correctionReason}`,
          createdAtMs: input.nowMs,
        })
      );

      return { ok: true, value: { student: updated, historyEvent } };
    });
  }

  async transitionStudentLifecycleAtomic(
    input: StudentLifecycleTransitionInput
  ): Promise<AtomicOutcome<{ student: StoredStudentAdmission; historyEvent: StoredStudentHistoryEvent }>> {
    const outcome = await this.db.runTransaction(async (tx) => {
      const studentRef = this.studentRef(input.schoolId, input.studentId);
      const [studentSnap, idemSnap] = await Promise.all([
        tx.get(studentRef),
        input.idempotencyKey
          ? tx.get(
              this.schoolRef(input.schoolId)
                .collection('studentHistory')
                .where('studentId', '==', input.studentId)
                .where('idempotencyKey', '==', input.idempotencyKey)
                .limit(1)
            )
          : Promise.resolve(null),
      ]);

      if (!studentSnap.exists) {
        return {
          ok: false as const,
          code: 'STUDENT_NOT_FOUND',
          statusCode: 404,
          message: 'Student record was not found in this school.',
        };
      }
      const student = studentSnap.data() as StoredStudentAdmission;
      if (idemSnap && !idemSnap.empty) {
        return {
          ok: true as const,
          value: { student, historyEvent: idemSnap.docs[0].data() as StoredStudentHistoryEvent },
          revokeUid: null as string | null,
        };
      }

      const stuUserSnap = student.userId
        ? await tx.get(this.userRef(input.schoolId, student.userId))
        : null;

      const prevStatus = student.enrollmentStatus ?? 'active';
      const nextStatus =
        input.action === 'transfer'
          ? 'transferred'
          : input.action === 'withdraw'
          ? 'withdrawn'
          : input.action === 'graduate'
          ? 'graduated'
          : 'active';

      const updated: StoredStudentAdmission = {
        ...student,
        enrollmentStatus: nextStatus,
        exitDateIso: nextStatus === 'active' ? undefined : input.effectiveDateIso,
        transferDestinationSchool:
          nextStatus === 'transferred' ? input.transferDestinationSchool : undefined,
        exitReason: nextStatus === 'active' ? undefined : input.reason,
        lastCorrectionReason: input.reason,
        updatedAtIso: input.nowIso,
        updatedByUid: input.actorUid,
      };
      tx.set(studentRef, stripUndefined({ ...updated }));

      let revokeUid: string | null = null;
      if (stuUserSnap?.exists && student.userId) {
        const stuUser = stuUserSnap.data() as StoredUserAccount;
        if (
          nextStatus === 'transferred' ||
          nextStatus === 'withdrawn' ||
          nextStatus === 'graduated'
        ) {
          tx.set(
            this.userRef(input.schoolId, student.userId),
            stripUndefined({
              ...stuUser,
              isActive: false,
              tokenVersion: stuUser.tokenVersion + 1,
              updatedAtIso: input.nowIso,
            })
          );
          revokeUid = student.userId;
        } else if (nextStatus === 'active') {
          tx.set(
            this.userRef(input.schoolId, student.userId),
            stripUndefined({ ...stuUser, isActive: true, updatedAtIso: input.nowIso })
          );
        }
      }

      const eventType =
        input.action === 'transfer'
          ? 'transferred'
          : input.action === 'withdraw'
          ? 'withdrawn'
          : input.action === 'graduate'
          ? 'graduated'
          : 'reactivated';

      const historyEvent: StoredStudentHistoryEvent = {
        id: input.historyEventId,
        schoolId: input.schoolId,
        studentId: updated.studentId,
        eventType,
        reason: input.reason,
        changedFields: ['enrollmentStatus'],
        before: { enrollmentStatus: prevStatus },
        after: {
          enrollmentStatus: nextStatus,
          effectiveDateIso: input.effectiveDateIso,
          transferDestinationSchool: updated.transferDestinationSchool ?? null,
        },
        idempotencyKey: input.idempotencyKey,
        actorUid: input.actorUid,
        actorRole: input.actorRole,
        actorName: input.actorName,
        createdAtIso: input.nowIso,
        createdAtMs: input.nowMs,
      };
      tx.set(this.studentHistoryRef(input.schoolId, historyEvent.id), stripUndefined({ ...historyEvent }));
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: `Student status: ${prevStatus} → ${nextStatus}`,
          entityType: 'student_lifecycle',
          timestampLabel: input.auditTimestampLabel,
          summary: `${updated.admissionCode} (${updated.displayName}) transitioned to ${nextStatus} effective ${input.effectiveDateIso}. Reason: ${input.reason}`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true as const, value: { student: updated, historyEvent }, revokeUid };
    });

    if (outcome.ok && outcome.revokeUid) {
      await this.deleteSessionsForUser(outcome.revokeUid, input.schoolId);
    }
    if (!outcome.ok) return outcome;
    return { ok: true, value: outcome.value };
  }

  async reassignStudentsClassAtomic(
    input: ReassignStudentsClassInput
  ): Promise<AtomicOutcome<{ updatedCount: number; skippedAlreadyApplied: number }>> {
    const uniqueIds = Array.from(new Set(input.studentIds));
    return this.db.runTransaction(async (tx) => {
      const snaps = await Promise.all(
        uniqueIds.map((id) => tx.get(this.studentRef(input.schoolId, id)))
      );
      for (let i = 0; i < uniqueIds.length; i += 1) {
        if (!snaps[i].exists) {
          return {
            ok: false,
            code: 'STUDENT_NOT_FOUND',
            statusCode: 404,
            message: `Student record "${uniqueIds[i]}" was not found in this school.`,
          };
        }
      }

      let appliedSet = new Set<string>();
      if (input.idempotencyKey) {
        const idemSnap = await tx.get(
          this.schoolRef(input.schoolId)
            .collection('studentHistory')
            .where('idempotencyKey', '==', input.idempotencyKey)
            .limit(60)
        );
        appliedSet = new Set(
          idemSnap.docs.map((d) => (d.data() as StoredStudentHistoryEvent).studentId)
        );
      }

      let updatedCount = 0;
      let skippedAlreadyApplied = 0;
      for (let i = 0; i < uniqueIds.length; i += 1) {
        const student = snaps[i].data() as StoredStudentAdmission;
        if (appliedSet.has(student.studentId)) {
          skippedAlreadyApplied += 1;
          continue;
        }
        const before = {
          classId: student.classId,
          className: student.className,
          sectionName: student.sectionName,
          academicYear: student.academicYear,
        };
        const updated: StoredStudentAdmission = {
          ...student,
          classId: input.targetClassId,
          className: input.targetClassName,
          sectionName: input.targetSectionName,
          academicYear: input.targetAcademicYear,
          lastCorrectionReason: input.reason,
          updatedAtIso: input.nowIso,
          updatedByUid: input.actorUid,
        };
        tx.set(this.studentRef(input.schoolId, student.studentId), stripUndefined({ ...updated }));
        const eventId = input.historyEventIdFactory(student.studentId);
        tx.set(
          this.studentHistoryRef(input.schoolId, eventId),
          stripUndefined({
            id: eventId,
            schoolId: input.schoolId,
            studentId: student.studentId,
            eventType: 'class_reassigned',
            reason: input.reason,
            changedFields: ['classId', 'className', 'sectionName', 'academicYear'],
            before,
            after: {
              classId: input.targetClassId,
              className: input.targetClassName,
              sectionName: input.targetSectionName,
              academicYear: input.targetAcademicYear,
            },
            idempotencyKey: input.idempotencyKey,
            actorUid: input.actorUid,
            actorRole: input.actorRole,
            actorName: input.actorName,
            createdAtIso: input.nowIso,
            createdAtMs: input.nowMs,
          })
        );
        updatedCount += 1;
      }

      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Bulk reassigned student class',
          entityType: 'student_lifecycle',
          timestampLabel: input.auditTimestampLabel,
          summary: `Moved ${updatedCount} student(s) to ${input.targetClassName} - ${input.targetSectionName} (${input.targetAcademicYear}); skipped ${skippedAlreadyApplied}.`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: { updatedCount, skippedAlreadyApplied } };
    });
  }

  async listStudentHistoryPaginated(
    query: StudentHistoryPageQuery
  ): Promise<PageResult<StoredStudentHistoryEvent>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    let ref: FirebaseFirestore.Query = this.schoolRef(query.schoolId)
      .collection('studentHistory')
      .where('studentId', '==', query.studentId)
      .orderBy('createdAtMs', 'desc');
    if (query.cursor) {
      const cursorSnap = await this.studentHistoryRef(query.schoolId, query.cursor).get();
      if (cursorSnap.exists) ref = ref.startAfter(cursorSnap);
    }
    const snap = await ref.limit(pageSize + 1).get();
    const hasMore = snap.docs.length > pageSize;
    const docs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    return {
      items: docs.map((d) => d.data() as StoredStudentHistoryEvent),
      hasMore,
      nextCursor: hasMore && docs.length > 0 ? docs[docs.length - 1].id : null,
    };
  }

  async listAllParentsForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentChildLinkRecord[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('parentChildLinks')
      .where('studentId', '==', studentId)
      .limit(20)
      .get();
    return snap.docs.map((d) => d.data() as ParentChildLinkRecord);
  }

  async revokeParentLinkAtomic(
    input: RevokeParentLinkInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>> {
    return this.db.runTransaction(async (tx) => {
      const ref = this.schoolRef(input.schoolId).collection('parentChildLinks').doc(input.linkId);
      const snap = await tx.get(ref);
      if (!snap.exists) {
        return {
          ok: false,
          code: 'LINK_NOT_FOUND',
          statusCode: 404,
          message: 'Parent-child link was not found in this school.',
        };
      }
      const link = snap.data() as ParentChildLinkRecord;
      const updated: ParentChildLinkRecord = {
        ...link,
        verificationStatus: 'revoked',
        revokedAtIso: input.nowIso,
        revokedByUid: input.actorUid,
        revokeReason: input.reason,
      };
      tx.set(ref, stripUndefined({ ...updated }));
      tx.set(
        this.studentHistoryRef(input.schoolId, input.historyEventId),
        stripUndefined({
          id: input.historyEventId,
          schoolId: input.schoolId,
          studentId: updated.studentId,
          eventType: 'parent_revoked',
          reason: input.reason,
          changedFields: ['parentChildLinks'],
          before: { verificationStatus: link.verificationStatus },
          after: { verificationStatus: 'revoked', parentUid: updated.parentUid },
          actorUid: input.actorUid,
          actorRole: input.actorRole,
          actorName: input.actorName,
          createdAtIso: input.nowIso,
          createdAtMs: input.nowMs,
        })
      );
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Revoked parent-child link',
          entityType: 'parent_link',
          timestampLabel: input.auditTimestampLabel,
          summary: `Revoked link ${updated.id} — reason: ${input.reason}`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: updated };
    });
  }

  async revokeStaffSessionsWithAudit(params: {
    schoolId: string;
    targetUid: string;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<{ revoked: true }>> {
    const snap = await this.userRef(params.schoolId, params.targetUid).get();
    if (!snap.exists) {
      return {
        ok: false,
        code: 'STAFF_NOT_FOUND',
        statusCode: 404,
        message: 'Staff account was not found in this school.',
      };
    }
    const target = snap.data() as StoredUserAccount;
    if (target.role === 'parent' || target.role === 'student') {
      return {
        ok: false,
        code: 'STAFF_NOT_FOUND',
        statusCode: 404,
        message: 'Staff account was not found in this school.',
      };
    }
    await this.revokeAllUserSessionsAtomic(target.uid, params.schoolId);
    await this.appendAuditLog(params.audit);
    return { ok: true, value: { revoked: true } };
  }

  async listParentsPaginated(query: ParentPageQuery): Promise<PageResult<StoredUserAccount>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    let ref: FirebaseFirestore.Query = this.schoolRef(query.schoolId)
      .collection('users')
      .where('role', '==', 'parent');
    if (query.isActive !== undefined) {
      ref = ref.where('isActive', '==', query.isActive);
    }
    if (query.accountStatus) {
      ref = ref.where('accountStatus', '==', query.accountStatus);
    }
    ref = ref.orderBy('createdAtIso', 'desc');
    if (query.cursor) {
      const cursorSnap = await this.userRef(query.schoolId, query.cursor).get();
      if (cursorSnap.exists) {
        ref = ref.startAfter(cursorSnap);
      }
    }
    const snap = await ref.limit(pageSize + 1).get();
    const docs = snap.docs;
    const hasMore = docs.length > pageSize;
    const pageDocs = hasMore ? docs.slice(0, pageSize) : docs;
    return {
      items: pageDocs.map((d) => d.data() as StoredUserAccount),
      nextCursor: hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1].id : null,
      hasMore,
    };
  }

  async listAllLinksForParent(
    schoolId: string,
    parentUid: string
  ): Promise<ParentChildLinkRecord[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('parentChildLinks')
      .where('parentUid', '==', parentUid)
      .limit(50)
      .get();
    return snap.docs.map((d) => d.data() as ParentChildLinkRecord);
  }

  async updateParentAccountStatusAtomic(
    input: UpdateParentAccountStatusInput
  ): Promise<AtomicOutcome<StoredUserAccount>> {
    const outcome = await this.db.runTransaction(async (tx) => {
      const userRef = this.userRef(input.schoolId, input.parentUid);
      const snap = await tx.get(userRef);
      if (!snap.exists) {
        return {
          ok: false as const,
          code: 'PARENT_NOT_FOUND',
          statusCode: 404,
          message: 'Parent account was not found in this school.',
        };
      }
      const prev = snap.data() as StoredUserAccount;
      if (prev.schoolId !== input.schoolId || prev.role !== 'parent') {
        return {
          ok: false as const,
          code: 'PARENT_NOT_FOUND',
          statusCode: 404,
          message: 'Parent account was not found in this school.',
        };
      }
      const nextIsActive = input.accountStatus === 'active';
      const shouldRevoke = !nextIsActive || prev.accountStatus !== input.accountStatus;
      const updated: StoredUserAccount = {
        ...prev,
        accountStatus: input.accountStatus,
        isActive: nextIsActive,
        statusReason: input.statusReason,
        tokenVersion: shouldRevoke ? prev.tokenVersion + 1 : prev.tokenVersion,
        updatedAtIso: input.nowIso,
      };
      tx.set(userRef, stripUndefined({ ...updated }));
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: `Parent account status: ${prev.accountStatus ?? 'active'} → ${input.accountStatus}`,
          entityType: 'account_status',
          timestampLabel: input.auditTimestampLabel,
          summary: `Updated parent ${prev.displayName} (${prev.mobileMasked ?? prev.uid}) to ${input.accountStatus}. Reason: ${input.statusReason}`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true as const, value: updated, shouldRevoke: !nextIsActive };
    });
    if (outcome.ok && outcome.shouldRevoke) {
      await this.deleteSessionsForUser(input.parentUid, input.schoolId);
    }
    if (!outcome.ok) return outcome;
    return { ok: true, value: outcome.value };
  }

  async approveParentLinkAtomic(
    input: ApproveParentLinkInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>> {
    return this.db.runTransaction(async (tx) => {
      const linkRef = this.schoolRef(input.schoolId).collection('parentChildLinks').doc(input.linkId);
      const linkSnap = await tx.get(linkRef);
      if (!linkSnap.exists) {
        return {
          ok: false,
          code: 'LINK_NOT_FOUND',
          statusCode: 404,
          message: 'Parent-child link was not found in this school.',
        };
      }
      const link = linkSnap.data() as ParentChildLinkRecord;
      if (link.schoolId !== input.schoolId) {
        return {
          ok: false,
          code: 'LINK_NOT_FOUND',
          statusCode: 404,
          message: 'Parent-child link was not found in this school.',
        };
      }
      const [parentSnap, studentSnap] = await Promise.all([
        tx.get(this.userRef(input.schoolId, link.parentUid)),
        tx.get(this.studentRef(input.schoolId, link.studentId)),
      ]);
      if (!parentSnap.exists || !studentSnap.exists) {
        return {
          ok: false,
          code: 'LINK_TARGET_NOT_FOUND',
          statusCode: 404,
          message: 'Linked parent or student record was not found in this school.',
        };
      }
      const parent = parentSnap.data() as StoredUserAccount;
      const student = studentSnap.data() as StoredStudentAdmission;
      if (parent.role !== 'parent' || parent.schoolId !== input.schoolId || student.schoolId !== input.schoolId) {
        return {
          ok: false,
          code: 'CROSS_SCHOOL_DENIED',
          statusCode: 403,
          message: 'Parent and student must belong to the same school.',
        };
      }

      const updated: ParentChildLinkRecord = {
        ...link,
        verificationStatus: 'school_approved',
        approvedAt: input.nowIso,
        revokedAtIso: undefined,
        revokedByUid: undefined,
        revokeReason: undefined,
      };
      tx.set(linkRef, stripUndefined({ ...updated }));
      tx.set(
        this.studentHistoryRef(input.schoolId, input.historyEventId),
        stripUndefined({
          id: input.historyEventId,
          schoolId: input.schoolId,
          studentId: updated.studentId,
          eventType: 'parent_linked',
          reason: input.note?.trim() || 'School administrator approved parent-child link.',
          changedFields: ['parentChildLinks'],
          before: { verificationStatus: link.verificationStatus },
          after: { verificationStatus: 'school_approved', parentUid: updated.parentUid },
          actorUid: input.actorUid,
          actorRole: input.actorRole,
          actorName: input.actorName,
          createdAtIso: input.nowIso,
          createdAtMs: input.nowMs,
        })
      );
      tx.set(
        this.auditLogRef(input.schoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.schoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Approved parent-child link',
          entityType: 'parent_link',
          timestampLabel: input.auditTimestampLabel,
          summary: `Approved link ${updated.id} (${parent.displayName} → ${student.admissionCode}).${input.note ? ` Note: ${input.note}` : ''}`,
          createdAtMs: input.nowMs,
        })
      );
      return { ok: true, value: updated };
    });
  }

  // --- Phase 3A: Schedule Configs, Timetables, Revision History, Calendar Events & Notifications ---

  async getScheduleConfig(
    schoolId: string,
    academicYearId: string
  ): Promise<ScheduleConfigDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('scheduleConfigs')
      .doc(academicYearId)
      .get();
    return snap.exists ? (snap.data() as ScheduleConfigDTO) : null;
  }

  async saveScheduleConfigAtomic(
    config: ScheduleConfigDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<ScheduleConfigDTO>> {
    const ref = this.schoolRef(config.schoolId)
      .collection('scheduleConfigs')
      .doc(config.academicYearId);
    const createdAtMs = audit.createdAtMs ?? Date.now();
    await this.db.runTransaction(async (tx) => {
      tx.set(ref, stripUndefined({ ...config }));
      tx.set(
        this.auditLogRef(config.schoolId, audit.id),
        stripUndefined({ ...audit, createdAtMs })
      );
    });
    return { ok: true, value: config };
  }

  async listTimetables(schoolId: string, academicYearId?: string): Promise<TimetableDTO[]> {
    let ref: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('timetables');
    if (academicYearId) {
      ref = ref.where('academicYearId', '==', academicYearId);
    }
    const snap = await ref.get();
    return snap.docs
      .map((d) => d.data() as TimetableDTO)
      .sort((a, b) => a.classDisplayName.localeCompare(b.classDisplayName));
  }

  async getTimetable(schoolId: string, classId: string): Promise<TimetableDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('timetables').doc(classId).get();
    return snap.exists ? (snap.data() as TimetableDTO) : null;
  }

  async saveTimetableAtomic(params: {
    timetable: TimetableDTO;
    historyEntry: TimetableHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<TimetableDTO>> {
    const school = this.schoolRef(params.timetable.schoolId);
    const ttRef = school.collection('timetables').doc(params.timetable.classId);
    const histRef = school.collection('timetableHistory').doc(params.historyEntry.id);
    const createdAtMs = params.audit.createdAtMs ?? Date.now();
    await this.db.runTransaction(async (tx) => {
      tx.set(ttRef, stripUndefined({ ...params.timetable }));
      tx.set(histRef, stripUndefined({ ...params.historyEntry }));
      tx.set(
        this.auditLogRef(params.timetable.schoolId, params.audit.id),
        stripUndefined({ ...params.audit, createdAtMs })
      );
    });
    return { ok: true, value: params.timetable };
  }

  async listTimetableHistory(
    schoolId: string,
    classId: string,
    limit = 25
  ): Promise<TimetableHistoryEntryDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    const snap = await this.schoolRef(schoolId)
      .collection('timetableHistory')
      .where('classId', '==', classId)
      .orderBy('version', 'desc')
      .limit(safeLimit)
      .get();
    return snap.docs.map((d) => d.data() as TimetableHistoryEntryDTO);
  }

  async listCalendarEvents(params: {
    schoolId: string;
    academicYearId?: string;
    status?: CalendarEventStatus;
    eventType?: CalendarEventType;
  }): Promise<CalendarEventDTO[]> {
    let ref: FirebaseFirestore.Query = this.schoolRef(params.schoolId).collection('calendarEvents');
    if (params.academicYearId) {
      ref = ref.where('academicYearId', '==', params.academicYearId);
    }
    if (params.status) {
      ref = ref.where('status', '==', params.status);
    }
    if (params.eventType) {
      ref = ref.where('eventType', '==', params.eventType);
    }
    ref = ref.orderBy('startDateIso', 'asc');
    const snap = await ref.get();
    return snap.docs.map((d) => d.data() as CalendarEventDTO);
  }

  async getCalendarEvent(schoolId: string, eventId: string): Promise<CalendarEventDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('calendarEvents').doc(eventId).get();
    return snap.exists ? (snap.data() as CalendarEventDTO) : null;
  }

  async saveCalendarEventAtomic(
    event: CalendarEventDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<CalendarEventDTO>> {
    const ref = this.schoolRef(event.schoolId).collection('calendarEvents').doc(event.id);
    const createdAtMs = audit.createdAtMs ?? Date.now();
    await this.db.runTransaction(async (tx) => {
      tx.set(ref, stripUndefined({ ...event }));
      tx.set(
        this.auditLogRef(event.schoolId, audit.id),
        stripUndefined({ ...audit, createdAtMs })
      );
    });
    return { ok: true, value: event };
  }

  async deleteCalendarEventAtomic(
    schoolId: string,
    eventId: string,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<{ deleted: true }>> {
    const ref = this.schoolRef(schoolId).collection('calendarEvents').doc(eventId);
    const createdAtMs = audit.createdAtMs ?? Date.now();
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        return {
          ok: false as const,
          code: 'EVENT_NOT_FOUND',
          statusCode: 404,
          message: 'Calendar event was not found.',
        };
      }
      tx.delete(ref);
      tx.set(
        this.auditLogRef(schoolId, audit.id),
        stripUndefined({ ...audit, createdAtMs })
      );
      return { ok: true as const, value: { deleted: true as const } };
    });
  }

  async listApprovedParentsForClasses(
    schoolId: string,
    classIds: string[]
  ): Promise<Array<{ parentUid: string; studentIds: string[] }>> {
    const school = this.schoolRef(schoolId);
    const activeStudentIds = new Set<string>();
    if (classIds.length === 0) {
      const stuSnap = await school
        .collection('students')
        .where('enrollmentStatus', '==', 'active')
        .select('classId')
        .get();
      for (const doc of stuSnap.docs) activeStudentIds.add(doc.id);
    } else {
      // Chunk `in` queries to respect Firestore's 30-element `in` limit
      for (let i = 0; i < classIds.length; i += 30) {
        const chunk = classIds.slice(i, i + 30);
        const stuSnap = await school
          .collection('students')
          .where('classId', 'in', chunk)
          .where('enrollmentStatus', '==', 'active')
          .select('classId')
          .get();
        for (const doc of stuSnap.docs) activeStudentIds.add(doc.id);
      }
    }

    if (activeStudentIds.size === 0) return [];

    const byParent = new Map<string, Set<string>>();
    const stuList = Array.from(activeStudentIds);
    for (let i = 0; i < stuList.length; i += 30) {
      const chunk = stuList.slice(i, i + 30);
      const linkSnap = await school
        .collection('parentChildLinks')
        .where('studentId', 'in', chunk)
        .where('verificationStatus', '==', 'school_approved')
        .get();
      for (const doc of linkSnap.docs) {
        const link = doc.data() as ParentChildLinkRecord;
        if (!byParent.has(link.parentUid)) {
          byParent.set(link.parentUid, new Set());
        }
        byParent.get(link.parentUid)!.add(link.studentId);
      }
    }

    return Array.from(byParent.entries()).map(([parentUid, studentSet]) => ({
      parentUid,
      studentIds: Array.from(studentSet),
    }));
  }

  async getNotificationPreferences(
    schoolId: string,
    uid: string
  ): Promise<NotificationPreferences | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('notificationPreferences')
      .doc(uid)
      .get();
    return snap.exists ? (snap.data() as NotificationPreferences) : null;
  }

  async saveNotificationPreferences(
    schoolId: string,
    uid: string,
    prefs: NotificationPreferences
  ): Promise<NotificationPreferences> {
    await this.schoolRef(schoolId)
      .collection('notificationPreferences')
      .doc(uid)
      .set(stripUndefined({ ...prefs }));
    return prefs;
  }

  async createNotificationsDeduplicated(
    notifications: PersistedNotificationDTO[]
  ): Promise<{ createdCount: number; skippedDuplicates: number }> {
    let createdCount = 0;
    let skippedDuplicates = 0;
    // Check existence in chunks and commit only missing deterministic doc IDs (<= 200 ops/batch)
    const CHUNK_SIZE = 200;
    for (let i = 0; i < notifications.length; i += CHUNK_SIZE) {
      const slice = notifications.slice(i, i + CHUNK_SIZE);
      const refs = slice.map((n) =>
        this.schoolRef(n.schoolId).collection('notifications').doc(n.id)
      );
      const snaps = await this.db.getAll(...refs);
      const batch = this.db.batch();
      let pendingWrites = 0;
      for (let j = 0; j < slice.length; j += 1) {
        if (snaps[j].exists) {
          skippedDuplicates += 1;
          continue;
        }
        batch.set(refs[j], stripUndefined({ ...slice[j] }));
        pendingWrites += 1;
        createdCount += 1;
      }
      if (pendingWrites > 0) {
        await batch.commit();
      }
    }
    return { createdCount, skippedDuplicates };
  }

  async listNotificationsForUser(
    schoolId: string,
    recipientUid: string,
    limit = 50
  ): Promise<PersistedNotificationDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    const snap = await this.schoolRef(schoolId)
      .collection('notifications')
      .where('recipientUid', '==', recipientUid)
      .orderBy('createdAtIso', 'desc')
      .limit(safeLimit)
      .get();
    return snap.docs.map((d) => d.data() as PersistedNotificationDTO);
  }

  async markNotificationRead(
    schoolId: string,
    recipientUid: string,
    notificationId: string,
    readAtIso: string
  ): Promise<PersistedNotificationDTO | null> {
    const ref = this.schoolRef(schoolId).collection('notifications').doc(notificationId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const existing = snap.data() as PersistedNotificationDTO;
      if (existing.recipientUid !== recipientUid) return null;
      const next: PersistedNotificationDTO = {
        ...existing,
        isRead: true,
        readAt: existing.readAt ?? readAtIso,
      };
      tx.update(ref, { isRead: true, readAt: next.readAt });
      return next;
    });
  }

  // --- Phase 3B: Homework & Assignments ---

  async listHomework(params: {
    schoolId: string;
    classId?: string;
    classIds?: string[];
    subjectId?: string;
    teacherUid?: string;
    status?: HomeworkStatus;
    statuses?: HomeworkStatus[];
    limit?: number;
  }): Promise<HomeworkDTO[]> {
    const safeLimit = Math.min(Math.max(1, params.limit ?? 100), MAX_PAGE_SIZE);
    const col = this.schoolRef(params.schoolId).collection('homework');
    const results: HomeworkDTO[] = [];

    if (params.classIds && params.classIds.length > 0) {
      const uniqueClasses = Array.from(new Set(params.classIds));
      for (let i = 0; i < uniqueClasses.length; i += 30) {
        const chunk = uniqueClasses.slice(i, i + 30);
        let q: FirebaseFirestore.Query = col.where('classId', 'in', chunk);
        if (params.status) q = q.where('status', '==', params.status);
        else if (params.statuses && params.statuses.length > 0) {
          q = q.where('status', 'in', params.statuses.slice(0, 10));
        }
        const snap = await q.orderBy('dueDateIso', 'asc').limit(safeLimit).get();
        for (const doc of snap.docs) results.push(doc.data() as HomeworkDTO);
      }
    } else {
      let q: FirebaseFirestore.Query = col;
      if (params.classId) {
        q = q.where('classId', '==', params.classId);
        if (params.status) q = q.where('status', '==', params.status);
        else if (params.statuses && params.statuses.length > 0) {
          q = q.where('status', 'in', params.statuses.slice(0, 10));
        }
      } else if (params.subjectId) {
        q = q.where('subjectId', '==', params.subjectId);
        if (params.status) q = q.where('status', '==', params.status);
        else if (params.statuses && params.statuses.length > 0) {
          q = q.where('status', 'in', params.statuses.slice(0, 10));
        }
      } else if (params.teacherUid) {
        q = q.where('teacherUid', '==', params.teacherUid);
      } else if (params.status) {
        q = q.where('status', '==', params.status);
      } else if (params.statuses && params.statuses.length > 0) {
        q = q.where('status', 'in', params.statuses.slice(0, 10));
      }
      const snap = await q.orderBy('dueDateIso', 'asc').limit(safeLimit).get();
      for (const doc of snap.docs) results.push(doc.data() as HomeworkDTO);
    }

    return results
      .filter((hw) => {
        if (params.subjectId && hw.subjectId !== params.subjectId) return false;
        if (params.teacherUid && hw.teacherUid !== params.teacherUid) return false;
        if (params.status && hw.status !== params.status) return false;
        if (params.statuses && !params.statuses.includes(hw.status)) return false;
        return true;
      })
      .sort((a, b) => a.dueDateIso.localeCompare(b.dueDateIso) || b.updatedAtIso.localeCompare(a.updatedAtIso))
      .slice(0, safeLimit);
  }

  async getHomework(schoolId: string, homeworkId: string): Promise<HomeworkDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('homework').doc(homeworkId).get();
    return snap.exists ? (snap.data() as HomeworkDTO) : null;
  }

  async saveHomeworkAtomic(params: {
    homework: HomeworkDTO;
    historyEntry: HomeworkHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<HomeworkDTO>> {
    const school = this.schoolRef(params.homework.schoolId);
    const hwRef = school.collection('homework').doc(params.homework.id);
    const histRef = school.collection('homeworkHistory').doc(params.historyEntry.id);
    const audRef = this.auditLogRef(params.homework.schoolId, params.audit.id);
    await this.db.runTransaction(async (tx) => {
      tx.set(hwRef, stripUndefined({ ...params.homework }));
      tx.set(histRef, stripUndefined({ ...params.historyEntry }));
      tx.set(audRef, stripUndefined({ ...params.audit, createdAtMs: params.audit.createdAtMs ?? Date.now() }));
    });
    return { ok: true, value: params.homework };
  }

  async listHomeworkHistory(
    schoolId: string,
    homeworkId: string,
    limit = 50
  ): Promise<HomeworkHistoryEntryDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    const snap = await this.schoolRef(schoolId)
      .collection('homeworkHistory')
      .where('homeworkId', '==', homeworkId)
      .orderBy('version', 'desc')
      .limit(safeLimit)
      .get();
    return snap.docs.map((d) => d.data() as HomeworkHistoryEntryDTO);
  }

  async saveHomeworkAttachmentBlob(params: {
    schoolId: string;
    attachmentId: string;
    homeworkId: string;
    mimeType: string;
    bytes: Buffer;
  }): Promise<void> {
    // Store verified binary in <= 480 KB base64 chunks (stays well beneath Firestore's 1 MiB doc limit)
    const CHUNK_BYTES = 360 * 1024;
    const totalChunks = Math.max(1, Math.ceil(params.bytes.byteLength / CHUNK_BYTES));
    const metaRef = this.schoolRef(params.schoolId)
      .collection('homeworkAttachmentBlobs')
      .doc(params.attachmentId);
    const batch = this.db.batch();
    batch.set(metaRef, {
      attachmentId: params.attachmentId,
      homeworkId: params.homeworkId,
      mimeType: params.mimeType,
      sizeBytes: params.bytes.byteLength,
      totalChunks,
    });
    for (let i = 0; i < totalChunks; i += 1) {
      const slice = params.bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
      batch.set(metaRef.collection('chunks').doc(String(i)), {
        index: i,
        dataBase64: slice.toString('base64'),
      });
    }
    await batch.commit();
  }

  async getHomeworkAttachmentBlob(
    schoolId: string,
    attachmentId: string
  ): Promise<Buffer | null> {
    const metaRef = this.schoolRef(schoolId)
      .collection('homeworkAttachmentBlobs')
      .doc(attachmentId);
    const metaSnap = await metaRef.get();
    if (!metaSnap.exists) return null;
    const chunksSnap = await metaRef.collection('chunks').orderBy('index', 'asc').get();
    if (chunksSnap.empty) return null;
    const parts = chunksSnap.docs.map((d) => Buffer.from(String(d.data().dataBase64 || ''), 'base64'));
    return Buffer.concat(parts);
  }

  async deleteHomeworkAttachmentBlob(schoolId: string, attachmentId: string): Promise<void> {
    const metaRef = this.schoolRef(schoolId)
      .collection('homeworkAttachmentBlobs')
      .doc(attachmentId);
    const chunksSnap = await metaRef.collection('chunks').get();
    const batch = this.db.batch();
    for (const d of chunksSnap.docs) batch.delete(d.ref);
    batch.delete(metaRef);
    await batch.commit();
  }

  async upsertHomeworkTracking(
    schoolId: string,
    tracking: ParentHomeworkTrackingDTO
  ): Promise<ParentHomeworkTrackingDTO> {
    const docId = `${tracking.studentId}_${tracking.homeworkId}`;
    await this.schoolRef(schoolId)
      .collection('homeworkTracking')
      .doc(docId)
      .set(stripUndefined({ ...tracking, schoolId }));
    return tracking;
  }

  async listHomeworkTrackingForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentHomeworkTrackingDTO[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('homeworkTracking')
      .where('studentId', '==', studentId)
      .orderBy('updatedAtIso', 'desc')
      .limit(MAX_PAGE_SIZE)
      .get();
    return snap.docs.map((d) => {
      const data = d.data() as ParentHomeworkTrackingDTO;
      return {
        homeworkId: data.homeworkId,
        studentId: data.studentId,
        status: data.status,
        parentNote: data.parentNote,
        updatedAtIso: data.updatedAtIso,
        updatedByUid: data.updatedByUid,
      };
    });
  }

  async getHomeworkTracking(
    schoolId: string,
    studentId: string,
    homeworkId: string
  ): Promise<ParentHomeworkTrackingDTO | null> {
    const docId = `${studentId}_${homeworkId}`;
    const snap = await this.schoolRef(schoolId).collection('homeworkTracking').doc(docId).get();
    if (!snap.exists) return null;
    const data = snap.data() as ParentHomeworkTrackingDTO;
    return {
      homeworkId: data.homeworkId,
      studentId: data.studentId,
      status: data.status,
      parentNote: data.parentNote,
      updatedAtIso: data.updatedAtIso,
      updatedByUid: data.updatedByUid,
    };
  }

  // --- Phase 3C: Grading Config, Assessments, Marks, History, Corrections & Report Cards ---

  async getGradingConfig(
    schoolId: string,
    academicYearId: string
  ): Promise<GradingConfigDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('gradingConfigs')
      .doc(academicYearId)
      .get();
    return snap.exists ? (snap.data() as GradingConfigDTO) : null;
  }

  async saveGradingConfigAtomic(
    config: GradingConfigDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<GradingConfigDTO>> {
    const batch = this.db.batch();
    batch.set(
      this.schoolRef(config.schoolId).collection('gradingConfigs').doc(config.academicYearId),
      stripUndefined({ ...config })
    );
    batch.set(
      this.auditLogRef(config.schoolId, audit.id),
      stripUndefined({ ...audit })
    );
    await batch.commit();
    return { ok: true, value: config };
  }

  async listAssessments(params: {
    schoolId: string;
    academicYearId?: string;
    termId?: AssessmentTermId;
    classId?: string;
    classIds?: string[];
    subjectId?: string;
    teacherUid?: string;
    status?: AssessmentStatus;
    limit?: number;
  }): Promise<AssessmentDTO[]> {
    const safeLimit = Math.min(Math.max(1, params.limit ?? 100), 200);
    const col = this.schoolRef(params.schoolId).collection('assessments');
    const results: AssessmentDTO[] = [];

    if (params.classIds && params.classIds.length > 0 && !params.classId) {
      const unique = Array.from(new Set(params.classIds));
      for (let i = 0; i < unique.length; i += 30) {
        const chunk = unique.slice(i, i + 30);
        let q: FirebaseFirestore.Query = col.where('classId', 'in', chunk);
        if (params.status) q = q.where('status', '==', params.status);
        const snap = await q.limit(safeLimit).get();
        results.push(...snap.docs.map((d) => d.data() as AssessmentDTO));
      }
    } else {
      let q: FirebaseFirestore.Query = col;
      if (params.classId) {
        q = q.where('classId', '==', params.classId);
        if (params.termId) q = q.where('termId', '==', params.termId);
        else if (params.status) q = q.where('status', '==', params.status);
      } else if (params.teacherUid) {
        q = q.where('teacherUid', '==', params.teacherUid);
      } else if (params.academicYearId) {
        q = q.where('academicYearId', '==', params.academicYearId);
        if (params.status) q = q.where('status', '==', params.status);
      }
      const snap = await q.limit(safeLimit).get();
      results.push(...snap.docs.map((d) => d.data() as AssessmentDTO));
    }

    return results
      .filter((a) => {
        if (params.academicYearId && a.academicYearId !== params.academicYearId) return false;
        if (params.termId && a.termId !== params.termId) return false;
        if (params.classId && a.classId !== params.classId) return false;
        if (params.subjectId && a.subjectId !== params.subjectId) return false;
        if (params.teacherUid && a.teacherUid !== params.teacherUid) return false;
        if (params.status && a.status !== params.status) return false;
        return true;
      })
      .sort((a, b) => b.assessmentDateIso.localeCompare(a.assessmentDateIso) || b.updatedAtIso.localeCompare(a.updatedAtIso))
      .slice(0, safeLimit);
  }

  async getAssessment(schoolId: string, assessmentId: string): Promise<AssessmentDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('assessments').doc(assessmentId).get();
    return snap.exists ? (snap.data() as AssessmentDTO) : null;
  }

  async saveAssessmentAtomic(params: {
    assessment: AssessmentDTO;
    historyEntry: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<AssessmentDTO>> {
    const batch = this.db.batch();
    batch.set(
      this.schoolRef(params.assessment.schoolId).collection('assessments').doc(params.assessment.id),
      stripUndefined({ ...params.assessment })
    );
    batch.set(
      this.schoolRef(params.assessment.schoolId).collection('assessmentHistory').doc(params.historyEntry.id),
      stripUndefined({ ...params.historyEntry })
    );
    batch.set(
      this.auditLogRef(params.assessment.schoolId, params.audit.id),
      stripUndefined({ ...params.audit })
    );
    await batch.commit();
    return { ok: true, value: params.assessment };
  }

  async listAssessmentHistory(
    schoolId: string,
    assessmentId: string,
    limit = 60
  ): Promise<AssessmentHistoryEntryDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    const snap = await this.schoolRef(schoolId)
      .collection('assessmentHistory')
      .where('assessmentId', '==', assessmentId)
      .orderBy('version', 'desc')
      .limit(safeLimit)
      .get();
    return snap.docs.map((d) => d.data() as AssessmentHistoryEntryDTO);
  }

  async listMarksForAssessment(
    schoolId: string,
    assessmentId: string
  ): Promise<AssessmentMarkEntryDTO[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('assessmentMarks')
      .where('assessmentId', '==', assessmentId)
      .orderBy('rollNumber', 'asc')
      .limit(200)
      .get();
    return snap.docs.map((d) => d.data() as AssessmentMarkEntryDTO);
  }

  async listMarksForStudent(
    schoolId: string,
    studentId: string
  ): Promise<AssessmentMarkEntryDTO[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('assessmentMarks')
      .where('studentId', '==', studentId)
      .orderBy('updatedAtIso', 'desc')
      .limit(200)
      .get();
    return snap.docs.map((d) => d.data() as AssessmentMarkEntryDTO);
  }

  async saveAssessmentMarksAtomic(params: {
    assessment: AssessmentDTO;
    entries: AssessmentMarkEntryDTO[];
    historyEntry: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<AssessmentDTO>> {
    const batch = this.db.batch();
    const marksCol = this.schoolRef(params.assessment.schoolId).collection('assessmentMarks');
    for (const entry of params.entries) {
      batch.set(
        marksCol.doc(`${params.assessment.id}_${entry.studentId}`),
        stripUndefined({ ...entry })
      );
    }
    batch.set(
      this.schoolRef(params.assessment.schoolId).collection('assessments').doc(params.assessment.id),
      stripUndefined({ ...params.assessment })
    );
    batch.set(
      this.schoolRef(params.assessment.schoolId).collection('assessmentHistory').doc(params.historyEntry.id),
      stripUndefined({ ...params.historyEntry })
    );
    batch.set(
      this.auditLogRef(params.assessment.schoolId, params.audit.id),
      stripUndefined({ ...params.audit })
    );
    await batch.commit();
    return { ok: true, value: params.assessment };
  }

  async createResultCorrectionAtomic(
    request: ResultCorrectionRequestDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<ResultCorrectionRequestDTO>> {
    const batch = this.db.batch();
    batch.set(
      this.schoolRef(request.schoolId).collection('resultCorrections').doc(request.id),
      stripUndefined({ ...request })
    );
    batch.set(
      this.auditLogRef(request.schoolId, audit.id),
      stripUndefined({ ...audit })
    );
    await batch.commit();
    return { ok: true, value: request };
  }

  async getResultCorrection(
    schoolId: string,
    requestId: string
  ): Promise<ResultCorrectionRequestDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('resultCorrections')
      .doc(requestId)
      .get();
    return snap.exists ? (snap.data() as ResultCorrectionRequestDTO) : null;
  }

  async listResultCorrections(params: {
    schoolId: string;
    status?: CorrectionRequestStatus;
    requestedByUid?: string;
    limit?: number;
  }): Promise<ResultCorrectionRequestDTO[]> {
    const safeLimit = Math.min(Math.max(1, params.limit ?? 100), MAX_PAGE_SIZE);
    let q: FirebaseFirestore.Query = this.schoolRef(params.schoolId).collection('resultCorrections');
    if (params.requestedByUid) {
      q = q.where('requestedByUid', '==', params.requestedByUid).orderBy('createdAtIso', 'desc');
    } else if (params.status) {
      q = q.where('status', '==', params.status).orderBy('createdAtIso', 'desc');
    }
    const snap = await q.limit(safeLimit).get();
    return snap.docs
      .map((d) => d.data() as ResultCorrectionRequestDTO)
      .filter((r) => (!params.status || r.status === params.status) && (!params.requestedByUid || r.requestedByUid === params.requestedByUid))
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
      .slice(0, safeLimit);
  }

  async resolveResultCorrectionAtomic(params: {
    request: ResultCorrectionRequestDTO;
    updatedAssessment?: AssessmentDTO;
    updatedMark?: AssessmentMarkEntryDTO;
    historyEntry?: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<ResultCorrectionRequestDTO>> {
    const batch = this.db.batch();
    batch.set(
      this.schoolRef(params.request.schoolId).collection('resultCorrections').doc(params.request.id),
      stripUndefined({ ...params.request })
    );
    if (params.updatedMark) {
      batch.set(
        this.schoolRef(params.request.schoolId)
          .collection('assessmentMarks')
          .doc(`${params.updatedMark.assessmentId}_${params.updatedMark.studentId}`),
        stripUndefined({ ...params.updatedMark })
      );
    }
    if (params.updatedAssessment) {
      batch.set(
        this.schoolRef(params.request.schoolId)
          .collection('assessments')
          .doc(params.updatedAssessment.id),
        stripUndefined({ ...params.updatedAssessment })
      );
    }
    if (params.historyEntry) {
      batch.set(
        this.schoolRef(params.request.schoolId)
          .collection('assessmentHistory')
          .doc(params.historyEntry.id),
        stripUndefined({ ...params.historyEntry })
      );
    }
    batch.set(
      this.auditLogRef(params.request.schoolId, params.audit.id),
      stripUndefined({ ...params.audit })
    );
    await batch.commit();
    return { ok: true, value: params.request };
  }

  async saveReportCardAtomic(params: {
    reportCard: ReportCardDTO;
    pdfBytes?: Buffer;
    supersededIds?: string[];
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<ReportCardDTO>> {
    const rcCol = this.schoolRef(params.reportCard.schoolId).collection('reportCards');
    const batch = this.db.batch();
    if (params.supersededIds) {
      for (const oldId of params.supersededIds) {
        batch.update(rcCol.doc(oldId), { status: 'superseded' });
      }
    }
    batch.set(rcCol.doc(params.reportCard.id), stripUndefined({ ...params.reportCard }));
    if (params.pdfBytes) {
      const CHUNK_BYTES = 360 * 1024;
      const totalChunks = Math.max(1, Math.ceil(params.pdfBytes.byteLength / CHUNK_BYTES));
      const metaRef = this.schoolRef(params.reportCard.schoolId)
        .collection('reportCardBlobs')
        .doc(params.reportCard.id);
      batch.set(metaRef, {
        reportCardId: params.reportCard.id,
        sizeBytes: params.pdfBytes.byteLength,
        totalChunks,
      });
      for (let i = 0; i < totalChunks; i += 1) {
        const slice = params.pdfBytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
        batch.set(metaRef.collection('chunks').doc(String(i)), {
          index: i,
          dataBase64: slice.toString('base64'),
        });
      }
    }
    batch.set(
      this.auditLogRef(params.reportCard.schoolId, params.audit.id),
      stripUndefined({ ...params.audit })
    );
    await batch.commit();
    return { ok: true, value: params.reportCard };
  }

  async getReportCard(schoolId: string, reportCardId: string): Promise<ReportCardDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('reportCards').doc(reportCardId).get();
    return snap.exists ? (snap.data() as ReportCardDTO) : null;
  }

  async listReportCards(params: {
    schoolId: string;
    classId?: string;
    termId?: AssessmentTermId;
    studentId?: string;
    studentIds?: string[];
    status?: ReportCardStatus;
    limit?: number;
  }): Promise<ReportCardDTO[]> {
    const safeLimit = Math.min(Math.max(1, params.limit ?? 100), 200);
    const col = this.schoolRef(params.schoolId).collection('reportCards');
    const results: ReportCardDTO[] = [];

    if (params.studentIds && params.studentIds.length > 0 && !params.studentId) {
      const unique = Array.from(new Set(params.studentIds));
      for (let i = 0; i < unique.length; i += 30) {
        const chunk = unique.slice(i, i + 30);
        let q: FirebaseFirestore.Query = col.where('studentId', 'in', chunk);
        if (params.status) q = q.where('status', '==', params.status);
        const snap = await q.limit(safeLimit).get();
        results.push(...snap.docs.map((d) => d.data() as ReportCardDTO));
      }
    } else {
      let q: FirebaseFirestore.Query = col;
      if (params.studentId) {
        q = q.where('studentId', '==', params.studentId);
        if (params.status) q = q.where('status', '==', params.status);
      } else if (params.classId) {
        q = q.where('classId', '==', params.classId);
        if (params.termId) q = q.where('termId', '==', params.termId);
      }
      const snap = await q.limit(safeLimit).get();
      results.push(...snap.docs.map((d) => d.data() as ReportCardDTO));
    }

    return results
      .filter((rc) => {
        if (params.classId && rc.classId !== params.classId) return false;
        if (params.termId && rc.termId !== params.termId) return false;
        if (params.studentId && rc.studentId !== params.studentId) return false;
        if (params.status && rc.status !== params.status) return false;
        return true;
      })
      .sort((a, b) => b.generatedAtIso.localeCompare(a.generatedAtIso) || a.rollNumber - b.rollNumber)
      .slice(0, safeLimit);
  }

  async getReportCardPdfBlob(schoolId: string, reportCardId: string): Promise<Buffer | null> {
    const metaRef = this.schoolRef(schoolId).collection('reportCardBlobs').doc(reportCardId);
    const metaSnap = await metaRef.get();
    if (!metaSnap.exists) return null;
    const chunksSnap = await metaRef.collection('chunks').orderBy('index', 'asc').get();
    if (chunksSnap.empty) return null;
    const parts = chunksSnap.docs.map((d) => Buffer.from(String(d.data().dataBase64 || ''), 'base64'));
    return Buffer.concat(parts);
  }
}
