import crypto from 'crypto';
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
  createSeededAuthStore,
  type AuthDataStore,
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
 * VDA Connect — In-Memory AuthRepository (Preview & Unit Tests ONLY)
 *
 * Strictly disallowed in production (`NODE_ENV === 'production'`).
 */

function deriveFirstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName.trim();
}

function cloneChallenge(c: StoredOtpChallenge): StoredOtpChallenge {
  return {
    ...c,
    otpHash: c.otpHash ? { ...c.otpHash } : null,
    encryptedMobileDestination: c.encryptedMobileDestination
      ? { ...c.encryptedMobileDestination }
      : null,
  };
}

export class InMemoryAuthRepository implements AuthRepository {
  readonly store: AuthDataStore;

  constructor(options?: { store?: AuthDataStore; seedSyntheticDemo?: boolean }) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'InMemoryAuthRepository is strictly forbidden when NODE_ENV=production. Use FirestoreAuthRepository.'
      );
    }
    this.store = options?.store ?? createSeededAuthStore({ seedSyntheticDemo: options?.seedSyntheticDemo });
  }

  async listSchools(): Promise<StoredSchoolRecord[]> {
    return Array.from(this.store.schools.values()).map((s) => ({ ...s }));
  }

  async getSchool(schoolId: string): Promise<StoredSchoolRecord | null> {
    const s = this.store.schools.get(schoolId);
    return s ? { ...s } : null;
  }

  async hasSchool(schoolId: string): Promise<boolean> {
    return this.store.schools.has(schoolId);
  }

  async isBootstrapClaimed(schoolId: string): Promise<boolean> {
    return this.store.claimedBootstrapSchools.has(schoolId);
  }

  async hasAnyAdmin(schoolId: string): Promise<boolean> {
    return Array.from(this.store.users.values()).some(
      (u) => u.schoolId === schoolId && (u.role === 'school_admin' || u.role === 'super_admin')
    );
  }

  async claimInitialAdminAtomic(
    input: ClaimInitialAdminInput
  ): Promise<AtomicOutcome<{ account: StoredUserAccount; session: StoredSessionRecord }>> {
    if (!this.store.schools.has(input.schoolId)) {
      return {
        ok: false,
        code: 'SCHOOL_NOT_FOUND',
        statusCode: 404,
        message: 'School identifier was not found.',
      };
    }

    const existingAdmin = Array.from(this.store.users.values()).some(
      (u) =>
        u.schoolId === input.schoolId &&
        (u.role === 'school_admin' || u.role === 'super_admin')
    );

    if (
      input.hasEnvOverride ||
      existingAdmin ||
      this.store.claimedBootstrapSchools.has(input.schoolId)
    ) {
      return {
        ok: false,
        code: 'BOOTSTRAP_LOCKED',
        statusCode: 409,
        message: 'Initial administrator setup is already complete and locked for this school.',
      };
    }

    const accountCopy: StoredUserAccount = {
      ...input.account,
      passwordHash: { ...input.account.passwordHash },
    };
    const sessionCopy: StoredSessionRecord = { ...input.session };

    this.store.users.set(accountCopy.uid, accountCopy);
    this.store.claimedBootstrapSchools.add(input.schoolId);
    this.store.sessions.set(sessionCopy.tokenHash, sessionCopy);
    this.store.auditLogs.unshift({
      id: input.auditLog.id,
      schoolId: input.auditLog.schoolId,
      actorRole: input.auditLog.actorRole,
      actorName: input.auditLog.actorName,
      action: input.auditLog.action,
      entityType: input.auditLog.entityType,
      timestampLabel: input.auditLog.timestampLabel,
      summary: input.auditLog.summary,
    });

    return { ok: true, value: { account: accountCopy, session: sessionCopy } };
  }

  async getUserByUid(uid: string, schoolId?: string): Promise<StoredUserAccount | null> {
    const u = this.store.users.get(uid);
    if (!u) return null;
    if (schoolId && u.schoolId !== schoolId) return null;
    return { ...u, passwordHash: { ...u.passwordHash } };
  }

  async findParentByMobileIndex(
    schoolId: string,
    mobileBlindIndex: string
  ): Promise<StoredUserAccount | null> {
    const u = Array.from(this.store.users.values()).find(
      (x) => x.schoolId === schoolId && x.role === 'parent' && x.mobileBlindIndex === mobileBlindIndex
    );
    return u ? { ...u, passwordHash: { ...u.passwordHash } } : null;
  }

  async findStudentByUsername(
    schoolId: string,
    usernameLower: string
  ): Promise<StoredUserAccount | null> {
    const u = Array.from(this.store.users.values()).find(
      (x) =>
        x.schoolId === schoolId &&
        x.role === 'student' &&
        x.username?.toLowerCase() === usernameLower
    );
    return u ? { ...u, passwordHash: { ...u.passwordHash } } : null;
  }

  async findStaffByEmail(
    schoolId: string,
    emailLower: string
  ): Promise<StoredUserAccount | null> {
    const u = Array.from(this.store.users.values()).find(
      (x) =>
        x.schoolId === schoolId &&
        x.role !== 'parent' &&
        x.role !== 'student' &&
        x.email?.toLowerCase() === emailLower
    );
    return u ? { ...u, passwordHash: { ...u.passwordHash } } : null;
  }

  async listStaffAccounts(schoolId: string): Promise<StoredUserAccount[]> {
    return Array.from(this.store.users.values())
      .filter((u) => u.schoolId === schoolId && u.role !== 'parent' && u.role !== 'student')
      .slice(0, MAX_PAGE_SIZE)
      .map((u) => ({ ...u, passwordHash: { ...u.passwordHash } }));
  }

  async listStaffAccountsPaginated(
    query: StaffPageQuery
  ): Promise<PageResult<StoredUserAccount>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    let list = Array.from(this.store.users.values()).filter(
      (u) => u.schoolId === query.schoolId && u.role !== 'parent' && u.role !== 'student'
    );
    if (query.role) list = list.filter((u) => u.role === query.role);
    if (query.isActive !== undefined) list = list.filter((u) => u.isActive === query.isActive);
    if (query.accountStatus) {
      list = list.filter(
        (u) => (u.accountStatus ?? (u.isActive ? 'active' : 'deactivated')) === query.accountStatus
      );
    }
    list.sort((a, b) => (a.email || a.uid).localeCompare(b.email || b.uid) || a.uid.localeCompare(b.uid));

    const startIdx = query.cursor
      ? list.findIndex((u) => u.uid === query.cursor) + 1
      : 0;
    const safeStart = Math.max(0, startIdx);
    const slice = list.slice(safeStart, safeStart + pageSize + 1);
    const hasMore = slice.length > pageSize;
    const items = (hasMore ? slice.slice(0, pageSize) : slice).map((u) => ({
      ...u,
      passwordHash: { ...u.passwordHash },
    }));
    return {
      items,
      hasMore,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].uid : null,
    };
  }

  async createStaffAccountAtomic(
    input: CreateStaffAccountInput
  ): Promise<AtomicOutcome<StoredUserAccount>> {
    const emailLower = input.account.email?.toLowerCase() ?? '';
    const duplicate = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === input.account.schoolId && u.email?.toLowerCase() === emailLower
    );
    if (duplicate) {
      return {
        ok: false,
        code: 'DUPLICATE_EMAIL',
        statusCode: 409,
        message: 'A staff account with this email already exists in this school.',
      };
    }

    const accountCopy: StoredUserAccount = {
      ...input.account,
      passwordHash: { ...input.account.passwordHash },
    };
    this.store.users.set(accountCopy.uid, accountCopy);
    this.store.auditLogs.unshift({
      id: input.auditLog.id,
      schoolId: input.auditLog.schoolId,
      actorRole: input.auditLog.actorRole,
      actorName: input.auditLog.actorName,
      action: input.auditLog.action,
      entityType: input.auditLog.entityType,
      timestampLabel: input.auditLog.timestampLabel,
      summary: input.auditLog.summary,
    });

    return { ok: true, value: accountCopy };
  }

  async updateStaffAccountAtomic(
    input: UpdateStaffAccountInput
  ): Promise<AtomicOutcome<StoredUserAccount>> {
    const target = this.store.users.get(input.targetUid);
    if (!target || target.role === 'parent' || target.role === 'student') {
      return {
        ok: false,
        code: 'STAFF_NOT_FOUND',
        statusCode: 404,
        message: 'Staff account was not found.',
      };
    }

    if (!input.canManage(target)) {
      return {
        ok: false,
        code: 'ACCOUNT_MANAGEMENT_DENIED',
        statusCode: 403,
        message: 'You are not authorized to modify this account.',
      };
    }

    if (input.patch.role && !input.canAssign(target, input.patch.role)) {
      return {
        ok: false,
        code: 'ROLE_ESCALATION_DENIED',
        statusCode: 403,
        message: 'You do not have permission to assign this role.',
      };
    }

    const prevRole = target.role;
    const prevActive = target.isActive;
    const prevStatus = target.accountStatus ?? (prevActive ? 'active' : 'deactivated');

    if (input.patch.role !== undefined) target.role = input.patch.role;
    if (input.patch.accountStatus !== undefined) {
      target.accountStatus = input.patch.accountStatus;
      target.isActive = input.patch.accountStatus === 'active';
      target.statusReason = input.patch.statusReason ?? target.statusReason;
      if (input.patch.accountStatus === 'suspended') {
        target.suspendedAtIso = input.nowIso;
      } else if (input.patch.accountStatus === 'deactivated') {
        target.deactivatedAtIso = input.nowIso;
      } else {
        target.statusReason = undefined;
      }
    } else if (input.patch.isActive !== undefined) {
      target.isActive = input.patch.isActive;
      target.accountStatus = input.patch.isActive ? 'active' : 'deactivated';
      if (input.patch.statusReason !== undefined) {
        target.statusReason = input.patch.statusReason;
      }
    }
    if (input.patch.displayName !== undefined) {
      target.displayName = input.patch.displayName;
      target.firstName = input.patch.firstName ?? deriveFirstName(input.patch.displayName);
    }
    if (input.patch.department !== undefined) target.department = input.patch.department;
    if (input.patch.employeeCode !== undefined) target.employeeCode = input.patch.employeeCode;
    if (input.patch.qualification !== undefined) target.qualification = input.patch.qualification;
    if (input.patch.contactMasked !== undefined) target.contactMasked = input.patch.contactMasked;

    const nextStatus = target.accountStatus ?? (target.isActive ? 'active' : 'deactivated');
    if (prevRole !== target.role || prevActive !== target.isActive || prevStatus !== nextStatus) {
      target.tokenVersion += 1;
      for (const [tokenHash, session] of this.store.sessions.entries()) {
        if (session.uid === target.uid && session.schoolId === target.schoolId) {
          this.store.sessions.delete(tokenHash);
        }
      }
    }
    target.updatedAtIso = input.nowIso;

    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: target.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action:
        prevStatus !== nextStatus
          ? `Changed staff status to ${nextStatus}`
          : prevRole !== target.role
          ? 'Updated staff role'
          : 'Updated staff account',
      entityType: prevStatus !== nextStatus ? 'account_status' : 'role',
      timestampLabel: input.auditTimestampLabel,
      summary: `${target.displayName} (${target.email || target.uid}): role ${prevRole} → ${target.role}, status ${prevStatus} → ${nextStatus}${input.patch.statusReason ? ` (reason: ${input.patch.statusReason})` : ''}.`,
    });

    return { ok: true, value: { ...target, passwordHash: { ...target.passwordHash } } };
  }

  async listStudentsByParentMobile(
    schoolId: string,
    mobileBlindIndex: string
  ): Promise<StoredStudentAdmission[]> {
    return Array.from(this.store.students.values())
      .filter((s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex)
      .map((s) => ({ ...s }));
  }

  async listStudentsBySchool(schoolId: string): Promise<StoredStudentAdmission[]> {
    return Array.from(this.store.students.values())
      .filter((s) => s.schoolId === schoolId)
      .map((s) => ({ ...s }));
  }

  async listStudentsPaginated(
    query: StudentPageQuery
  ): Promise<PageResult<StoredStudentAdmission>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    const searchLower = query.search?.trim().toLowerCase() || '';
    const searchField = query.searchField ?? 'name';

    let list = Array.from(this.store.students.values()).filter(
      (s) => s.schoolId === query.schoolId
    );
    if (query.classId) list = list.filter((s) => s.classId === query.classId);
    if (query.sectionName) list = list.filter((s) => s.sectionName === query.sectionName);
    if (query.academicYear) list = list.filter((s) => s.academicYear === query.academicYear);
    if (query.enrollmentStatus) {
      list = list.filter(
        (s) => (s.enrollmentStatus ?? 'active') === query.enrollmentStatus
      );
    }
    if (searchLower) {
      list = list.filter((s) =>
        searchField === 'admissionCode'
          ? (s.admissionCodeLower ?? s.admissionCode.toLowerCase()).startsWith(searchLower)
          : (s.displayNameLower ?? s.displayName.toLowerCase()).startsWith(searchLower)
      );
    }

    list.sort((a, b) => {
      const ka =
        searchField === 'admissionCode'
          ? (a.admissionCodeLower ?? a.admissionCode.toLowerCase())
          : (a.displayNameLower ?? a.displayName.toLowerCase());
      const kb =
        searchField === 'admissionCode'
          ? (b.admissionCodeLower ?? b.admissionCode.toLowerCase())
          : (b.displayNameLower ?? b.displayName.toLowerCase());
      return ka.localeCompare(kb) || a.studentId.localeCompare(b.studentId);
    });

    const startIdx = query.cursor
      ? list.findIndex((s) => s.studentId === query.cursor) + 1
      : 0;
    const safeStart = Math.max(0, startIdx);
    const slice = list.slice(safeStart, safeStart + pageSize + 1);
    const hasMore = slice.length > pageSize;
    const items = (hasMore ? slice.slice(0, pageSize) : slice).map((s) => ({ ...s }));
    return {
      items,
      hasMore,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].studentId : null,
    };
  }

  async lookupExistingAdmissionsByCodes(
    schoolId: string,
    admissionCodesLower: string[]
  ): Promise<Map<string, ExistingAdmissionLockSummary>> {
    const wanted = new Set(admissionCodesLower.map((c) => c.toLowerCase()));
    const result = new Map<string, ExistingAdmissionLockSummary>();
    for (const s of this.store.students.values()) {
      if (s.schoolId !== schoolId) continue;
      const lower = s.admissionCodeLower ?? s.admissionCode.toLowerCase();
      if (wanted.has(lower)) {
        result.set(lower, {
          admissionCodeLower: lower,
          studentId: s.studentId,
          parentMobileBlindIndex: s.parentMobileBlindIndex,
        });
      }
    }
    return result;
  }

  async lookupExistingStudentUsernames(
    schoolId: string,
    usernamesLower: string[]
  ): Promise<Set<string>> {
    const wanted = new Set(usernamesLower.map((u) => u.toLowerCase()));
    const found = new Set<string>();
    for (const s of this.store.students.values()) {
      if (s.schoolId !== schoolId) continue;
      const lower = s.username.toLowerCase();
      if (wanted.has(lower)) found.add(lower);
    }
    return found;
  }

  async getStudent(studentId: string, schoolId?: string): Promise<StoredStudentAdmission | null> {
    const s = this.store.students.get(studentId);
    if (!s) return null;
    if (schoolId && s.schoolId !== schoolId) return null;
    return { ...s };
  }

  async getStudentCredentialMeta(
    studentId: string,
    schoolId?: string
  ): Promise<StudentCredentialMeta | null> {
    const meta = this.store.studentCredentialMeta.get(studentId);
    if (!meta) return null;
    if (schoolId && meta.schoolId !== schoolId) return null;
    return { ...meta };
  }

  async listApprovedParentLinks(
    schoolId: string,
    parentUid: string
  ): Promise<ParentChildLinkRecord[]> {
    return Array.from(this.store.parentChildLinks.values())
      .filter(
        (l) =>
          l.schoolId === schoolId &&
          l.parentUid === parentUid &&
          l.verificationStatus === 'school_approved'
      )
      .map((l) => ({ ...l }));
  }

  async listApprovedParentsForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentChildLinkRecord[]> {
    return Array.from(this.store.parentChildLinks.values())
      .filter(
        (l) =>
          l.schoolId === schoolId &&
          l.studentId === studentId &&
          l.verificationStatus === 'school_approved'
      )
      .map((l) => ({ ...l }));
  }

  async linkApprovedParentToStudentAtomic(
    input: LinkParentToStudentInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>> {
    const parent = this.store.users.get(input.parentUid);
    if (!parent || parent.schoolId !== input.schoolId || parent.role !== 'parent') {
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
    const student = this.store.students.get(input.studentId);
    if (!student || student.schoolId !== input.schoolId) {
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
    this.store.parentChildLinks.set(linkId, record);
    if (input.historyEventId) {
      this.store.studentHistory.unshift({
        id: input.historyEventId,
        schoolId: input.schoolId,
        studentId: student.studentId,
        eventType: 'parent_linked',
        reason: `Verified parent linked (${input.relationship})`,
        changedFields: ['parentChildLinks'],
        after: { parentUid: input.parentUid, relationship: input.relationship, verificationStatus: 'school_approved' },
        actorUid: input.actorUid ?? 'admin',
        actorRole: input.actorRole,
        actorName: input.actorName,
        createdAtIso: input.nowIso,
        createdAtMs: input.nowMs,
      });
    }
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Linked approved parent to student',
      entityType: 'parent_link',
      timestampLabel: input.auditTimestampLabel,
      summary: `Linked parent ${input.parentUid} (${input.relationship}) to student ${student.admissionCode}.`,
    });
    return { ok: true, value: { ...record } };
  }

  async getImportBatch(
    schoolId: string,
    batchId: string
  ): Promise<StoredImportBatch | null> {
    const batch = this.store.importBatches.get(batchId);
    if (!batch || batch.schoolId !== schoolId) return null;
    return {
      ...batch,
      committedChunks: [...batch.committedChunks],
      failedRowNumbers: batch.failedRowNumbers ? [...batch.failedRowNumbers] : undefined,
    };
  }

  async listImportBatches(
    schoolId: string,
    limit = DEFAULT_PAGE_SIZE
  ): Promise<StoredImportBatch[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    return Array.from(this.store.importBatches.values())
      .filter((b) => b.schoolId === schoolId)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
      .slice(0, safeLimit)
      .map((batch) => ({
        ...batch,
        committedChunks: [...batch.committedChunks],
        failedRowNumbers: batch.failedRowNumbers ? [...batch.failedRowNumbers] : undefined,
      }));
  }

  private computeFallbackFingerprint(input: CommitStudentImportInput): string {
    const canonical = input.rows
      .map(
        (r) =>
          `${r.rowIndex}|${r.admission.admissionCode.toLowerCase()}|${r.admission.displayName.toLowerCase()}|${r.admission.className}|${r.admission.sectionName}|${r.admission.rollNumber}|${r.admission.parentMobileBlindIndex}|${r.admission.academicYear}`
      )
      .join('\n');
    return crypto
      .createHash('sha256')
      .update(`${input.schoolId}::${input.academicYear}::${canonical}`)
      .digest('hex');
  }

  async acquireImportLeaseAtomic(
    input: AcquireImportLeaseInput
  ): Promise<AcquireImportLeaseResult> {
    const existing = this.store.importBatches.get(input.batchId);
    if (!existing) return { kind: 'not_found' };
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = input.nowIso ?? new Date(nowMs).toISOString();
    if (existing.schoolId !== input.schoolId) {
      return {
        kind: 'error',
        code: 'CROSS_SCHOOL_DENIED',
        statusCode: 403,
        message: 'Import job does not belong to this school.',
      };
    }
    if (existing.contentFingerprint !== input.contentFingerprint) {
      return {
        kind: 'error',
        code: 'IMPORT_FINGERPRINT_MISMATCH',
        statusCode: 409,
        message:
          'This import ID is already bound to different file contents. Start a new import for a modified file.',
        batch: { ...existing, committedChunks: [...existing.committedChunks] },
      };
    }
    if (existing.status === 'completed') {
      return {
        kind: 'already_completed',
        batch: { ...existing, committedChunks: [...existing.committedChunks] },
      };
    }
    if (
      existing.status === 'processing' &&
      typeof existing.processingLeaseUntilMs === 'number' &&
      existing.processingLeaseUntilMs > nowMs &&
      existing.processingLeaseOwner !== input.leaseOwner
    ) {
      return {
        kind: 'error',
        code: 'IMPORT_IN_PROGRESS',
        statusCode: 409,
        message:
          'This import job is currently being processed by another request. Please wait and retry.',
      };
    }
    const resumed: StoredImportBatch = {
      ...existing,
      committedChunks: [...existing.committedChunks],
      failedRowNumbers: existing.failedRowNumbers ? [...existing.failedRowNumbers] : undefined,
      status: 'processing',
      processingLeaseOwner: input.leaseOwner,
      processingLeaseUntilMs: nowMs + IMPORT_LEASE_TTL_MS,
      updatedAtIso: nowIso,
    };
    this.store.importBatches.set(input.batchId, {
      ...resumed,
      committedChunks: [...resumed.committedChunks],
    });
    return {
      kind: 'acquired',
      batch: resumed,
      previousStatus: existing.status,
    };
  }

  async releaseImportLeaseAtomic(input: ReleaseImportLeaseInput): Promise<void> {
    const existing = this.store.importBatches.get(input.batchId);
    if (!existing) return;
    if (existing.processingLeaseOwner !== input.leaseOwner) return;
    if (existing.status !== 'processing') return;
    this.store.importBatches.set(input.batchId, {
      ...existing,
      committedChunks: [...existing.committedChunks],
      status:
        input.previousStatus === 'processing'
          ? existing.importedCount > 0
            ? 'partially_completed'
            : 'failed'
          : input.previousStatus,
      processingLeaseOwner: undefined,
      processingLeaseUntilMs: undefined,
      updatedAtIso: input.nowIso ?? new Date().toISOString(),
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
    const leaseOwner = input.leaseOwner || `lease-${crypto.randomBytes(6).toString('hex')}`;
    const nowMs = Date.now();
    const nowIso = input.nowIso || new Date(nowMs).toISOString();

    const cloneBatch = (b: StoredImportBatch): StoredImportBatch => ({
      ...b,
      committedChunks: [...b.committedChunks],
      failedRowNumbers: b.failedRowNumbers ? [...b.failedRowNumbers] : undefined,
    });

    const existing = this.store.importBatches.get(input.batchId);
    let currentBatch: StoredImportBatch;
    if (!existing) {
      currentBatch = {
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
      this.store.importBatches.set(input.batchId, cloneBatch(currentBatch));
    } else {
      if (existing.schoolId !== input.schoolId) {
        return {
          ok: false,
          code: 'CROSS_SCHOOL_DENIED',
          statusCode: 403,
          message: 'Import job does not belong to this school.',
        };
      }
      if (existing.contentFingerprint !== fingerprint) {
        return {
          ok: false,
          code: 'IMPORT_FINGERPRINT_MISMATCH',
          statusCode: 409,
          message:
            'This import ID is already bound to different file contents. Start a new import for a modified file.',
        };
      }
      if (existing.status === 'completed') {
        return {
          ok: true,
          value: {
            batch: cloneBatch(existing),
            linkedParentsCount: existing.linkedParentsCount,
            chunksCommitted: 0,
            chunksSkipped: existing.totalChunks,
            provisionedStudents: [],
          },
        };
      }
      if (
        existing.status === 'processing' &&
        typeof existing.processingLeaseUntilMs === 'number' &&
        existing.processingLeaseUntilMs > nowMs &&
        existing.processingLeaseOwner !== leaseOwner
      ) {
        return {
          ok: false,
          code: 'IMPORT_IN_PROGRESS',
          statusCode: 409,
          message:
            'This import job is currently being processed by another request. Please wait and retry.',
        };
      }
      currentBatch = {
        ...cloneBatch(existing),
        status: 'processing',
        processingLeaseOwner: leaseOwner,
        processingLeaseUntilMs: nowMs + IMPORT_LEASE_TTL_MS,
        updatedAtIso: nowIso,
      };
      this.store.importBatches.set(input.batchId, cloneBatch(currentBatch));
    }

    const finalizeFailure = (params: {
      chunkIndex: number;
      chunkRows: CommitStudentImportInput['rows'];
      code: string;
      statusCode: number;
      message: string;
    }): AtomicFailure & { details: ImportJobFailureDetails } => {
      const failedRowNumbers = params.chunkRows.map((r) => r.rowNumber ?? r.rowIndex + 1);
      const latest = this.store.importBatches.get(input.batchId) ?? currentBatch;
      const nextStatus: StoredImportBatch['status'] =
        latest.importedCount > 0 ? 'partially_completed' : 'failed';
      const nextBatch: StoredImportBatch = {
        ...cloneBatch(latest),
        status: nextStatus,
        failedRowsCount: params.chunkRows.length,
        remainingRowsCount: Math.max(0, latest.totalRows - latest.importedCount),
        currentChunkIndex: params.chunkIndex,
        lastErrorCode: params.code,
        lastErrorMessage: params.message,
        lastErrorChunkIndex: params.chunkIndex,
        failedRowNumbers,
        processingLeaseOwner: undefined,
        processingLeaseUntilMs: undefined,
        updatedAtIso: new Date().toISOString(),
      };
      this.store.importBatches.set(input.batchId, cloneBatch(nextBatch));
      this.store.auditLogs.unshift({
        id: `aud-${crypto.randomBytes(6).toString('hex')}`,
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
      });
      return {
        ok: false,
        code: params.code,
        statusCode: params.statusCode,
        message: params.message,
        details: {
          batch: cloneBatch(nextBatch),
          failedChunkIndex: params.chunkIndex,
          failedRowsCount: params.chunkRows.length,
          failedRowNumbers,
        },
      };
    };

    const provisionedStudents: CommitStudentImportOutput['provisionedStudents'] = [];
    let chunksCommitted = 0;
    let chunksSkipped = 0;

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const startOffset = chunkIndex * IMPORT_CHUNK_SIZE;
      const chunk = input.rows.slice(startOffset, startOffset + IMPORT_CHUNK_SIZE);

      if (process.env.NODE_ENV !== 'production' && input.failBeforeChunkIndex === chunkIndex) {
        return finalizeFailure({
          chunkIndex,
          chunkRows: chunk,
          code: 'INJECTED_CHUNK_FAILURE',
          statusCode: 503,
          message: `Simulated failure before committing chunk ${chunkIndex}.`,
        });
      }

      const chunkKey = `${input.schoolId}::${input.batchId}::${chunkIndex}`;
      if (this.store.importChunks.has(chunkKey)) {
        chunksSkipped += 1;
        continue;
      }

      // Check uniqueness across admission codes and usernames before mutating store
      for (const row of chunk) {
        const codeLower = row.admission.admissionCode.toLowerCase();
        const codeConflict = Array.from(this.store.students.values()).find(
          (s) => s.schoolId === input.schoolId && s.admissionCode.toLowerCase() === codeLower
        );
        if (codeConflict) {
          return finalizeFailure({
            chunkIndex,
            chunkRows: chunk,
            code: 'DUPLICATE_ADMISSION_EXISTING',
            statusCode: 409,
            message: `Admission ID "${row.admission.admissionCode}" already exists in this school.`,
          });
        }

        const usernameLower = row.admission.username.toLowerCase();
        const userConflict = Array.from(this.store.students.values()).find(
          (s) => s.schoolId === input.schoolId && s.username.toLowerCase() === usernameLower
        );
        if (userConflict) {
          return finalizeFailure({
            chunkIndex,
            chunkRows: chunk,
            code: 'DUPLICATE_USERNAME',
            statusCode: 409,
            message: `Student username "${row.admission.username}" is already assigned in this school.`,
          });
        }
      }

      const chunkNowMs = Date.now();
      const chunkNowIso = new Date(chunkNowMs).toISOString();
      const chunkRowIds: string[] = [];
      let chunkLinked = 0;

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
        this.store.students.set(admission.studentId, admission);

        const stuAccount: StoredUserAccount = {
          uid: row.provisionUserUid,
          schoolId: input.schoolId,
          role: 'student',
          displayName: admission.displayName,
          firstName: admission.firstName,
          username: usernameLower,
          passwordHash: { ...row.provisionPasswordHash },
          isActive: true,
          tokenVersion: 1,
          isSyntheticDemo: admission.isSyntheticDemo,
          studentId: admission.studentId,
          createdAtIso: input.nowIso,
          updatedAtIso: input.nowIso,
        };
        this.store.users.set(stuAccount.uid, stuAccount);

        this.store.studentCredentialMeta.set(admission.studentId, {
          studentId: admission.studentId,
          schoolId: input.schoolId,
          username: usernameLower,
          passwordHashAlgorithm: 'scrypt',
          studentCanChangePassword: false,
          parentManagedOnly: true,
          resetCount: 0,
          updatedAtIso: input.nowIso,
        });

        const existingParent = Array.from(this.store.users.values()).find(
          (u) =>
            u.schoolId === input.schoolId &&
            u.role === 'parent' &&
            u.mobileBlindIndex === admission.parentMobileBlindIndex
        );
        if (existingParent) {
          const linkId = `${existingParent.uid}_${admission.studentId}`;
          this.store.parentChildLinks.set(linkId, {
            id: linkId,
            schoolId: input.schoolId,
            parentId: existingParent.uid,
            parentUid: existingParent.uid,
            studentId: admission.studentId,
            relationship: admission.relationship,
            verificationStatus: 'school_approved',
            approvedAt: input.nowIso.slice(0, 10),
          });
          chunkLinked += 1;
        }

        chunkRowIds.push(row.rowId);
        provisionedStudents.push({
          studentId: admission.studentId,
          admissionId: admission.admissionCode,
          displayName: admission.displayName,
          username: usernameLower,
          className: admission.className,
          sectionName: admission.sectionName,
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
      this.store.importChunks.set(chunkKey, chunkRecord);

      const latest = this.store.importBatches.get(input.batchId) ?? currentBatch;
      const nextCommittedChunks = Array.from(
        new Set([...latest.committedChunks, chunkIndex])
      ).sort((a, b) => a - b);
      const nextImportedCount = latest.importedCount + chunk.length;
      const nextLinkedCount = latest.linkedParentsCount + chunkLinked;
      currentBatch = {
        ...cloneBatch(latest),
        importedCount: nextImportedCount,
        linkedParentsCount: nextLinkedCount,
        remainingRowsCount: Math.max(0, latest.totalRows - nextImportedCount),
        committedChunks: nextCommittedChunks,
        lastCommittedChunkIndex: nextCommittedChunks[nextCommittedChunks.length - 1] ?? -1,
        currentChunkIndex: chunkIndex + 1,
        failedRowsCount: 0,
        processingLeaseOwner: leaseOwner,
        processingLeaseUntilMs: chunkNowMs + IMPORT_LEASE_TTL_MS,
        updatedAtIso: chunkNowIso,
      };
      this.store.importBatches.set(input.batchId, cloneBatch(currentBatch));
      chunksCommitted += 1;
    }

    const completeNowIso = new Date().toISOString();
    const latest = this.store.importBatches.get(input.batchId) ?? currentBatch;
    const done: StoredImportBatch = {
      ...cloneBatch(latest),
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
    this.store.importBatches.set(input.batchId, cloneBatch(done));

    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: 'school_admin',
      actorName: input.committedByName,
      action: 'Imported official student roster',
      entityType: 'student_import',
      timestampLabel: input.auditTimestampLabel,
      summary: `Import ${input.batchId} (${input.fileName}): completed ${done.importedCount}/${done.totalRows} student(s) (${chunksCommitted} chunk(s) committed, ${chunksSkipped} skipped) for ${input.academicYear}; auto-linked ${done.linkedParentsCount} to existing parent accounts.`,
    });

    return {
      ok: true,
      value: {
        batch: cloneBatch(done),
        linkedParentsCount: done.linkedParentsCount,
        chunksCommitted,
        chunksSkipped,
        provisionedStudents,
      },
    };
  }

  async createOtpChallenge(challenge: StoredOtpChallenge): Promise<void> {
    this.store.challenges.set(challenge.challengeId, cloneChallenge(challenge));
  }

  async getOtpChallenge(challengeId: string): Promise<StoredOtpChallenge | null> {
    const c = this.store.challenges.get(challengeId);
    return c ? cloneChallenge(c) : null;
  }

  async mutateOtpChallengeAtomic<T>(
    challengeId: string,
    mutator: (current: StoredOtpChallenge | null) => {
      next?: StoredOtpChallenge | null;
      registrationToken?: StoredRegistrationToken;
      result: T;
    }
  ): Promise<T> {
    const existing = this.store.challenges.get(challengeId);
    const outcome = mutator(existing ? cloneChallenge(existing) : null);
    if (outcome.next === null) {
      this.store.challenges.delete(challengeId);
    } else if (outcome.next !== undefined) {
      this.store.challenges.set(challengeId, cloneChallenge(outcome.next));
    }
    if (outcome.registrationToken) {
      this.store.registrationTokens.set(outcome.registrationToken.tokenHash, {
        ...outcome.registrationToken,
      });
    }
    return outcome.result;
  }

  async createRegistrationToken(token: StoredRegistrationToken): Promise<void> {
    this.store.registrationTokens.set(token.tokenHash, { ...token });
  }

  async consumeRegistrationTokenForParentRegistrationAtomic(
    input: CompleteParentRegistrationInput
  ): Promise<AtomicOutcome<CompleteParentRegistrationOutput>> {
    const regToken = this.store.registrationTokens.get(input.tokenHash);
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

    const duplicateParent = Array.from(this.store.users.values()).find(
      (u) => u.schoolId === schoolId && u.role === 'parent' && u.mobileBlindIndex === mobileBlindIndex
    );
    if (duplicateParent) {
      regToken.consumed = true;
      return {
        ok: false,
        code: 'DUPLICATE_PARENT',
        statusCode: 409,
        message:
          'An account is already registered for this mobile number. Please sign in or use Forgot Password.',
      };
    }

    const eligibleStudents = Array.from(this.store.students.values()).filter(
      (s) => s.schoolId === schoolId && s.parentMobileBlindIndex === mobileBlindIndex
    );
    if (eligibleStudents.length === 0) {
      regToken.consumed = true;
      return {
        ok: false,
        code: 'NOT_ELIGIBLE',
        statusCode: 403,
        message: 'No eligible student admission records found for registration.',
      };
    }

    regToken.consumed = true;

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
      passwordHash: { ...input.parentPasswordHash },
      isActive: true,
      tokenVersion: 1,
      isSyntheticDemo: eligibleStudents.some((s) => s.isSyntheticDemo),
      createdAtIso: input.nowIso,
      updatedAtIso: input.nowIso,
    };
    this.store.users.set(parentAccount.uid, parentAccount);

    for (const student of eligibleStudents) {
      if (!student.userId || !this.store.users.has(student.userId)) {
        const prov = input.buildStudentProvision(student);
        const studentAccount: StoredUserAccount = {
          uid: prov.uid,
          schoolId: student.schoolId,
          role: 'student',
          displayName: student.displayName,
          firstName: student.firstName,
          username: student.username,
          passwordHash: { ...prov.passwordHash },
          isActive: true,
          tokenVersion: 1,
          isSyntheticDemo: student.isSyntheticDemo,
          studentId: student.studentId,
          createdAtIso: input.nowIso,
          updatedAtIso: input.nowIso,
        };
        this.store.users.set(studentAccount.uid, studentAccount);
        student.userId = studentAccount.uid;
        this.store.studentCredentialMeta.set(student.studentId, {
          studentId: student.studentId,
          schoolId: student.schoolId,
          username: student.username,
          passwordHashAlgorithm: 'scrypt',
          studentCanChangePassword: false,
          parentManagedOnly: true,
          resetCount: 0,
          updatedAtIso: input.nowIso,
        });
      }

      const linkId = `${parentAccount.uid}_${student.studentId}`;
      this.store.parentChildLinks.set(linkId, {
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
    this.store.sessions.set(session.tokenHash, session);

    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId,
      actorRole: 'parent',
      actorName: parentAccount.displayName,
      action: 'Completed verified parent registration',
      entityType: 'parent_link',
      timestampLabel: input.auditTimestampLabel,
      summary: `Linked parent account to ${eligibleStudents.length} eligible student record(s) after OTP verification.`,
    });

    return {
      ok: true,
      value: {
        parentAccount: { ...parentAccount, passwordHash: { ...parentAccount.passwordHash } },
        linkedStudents: eligibleStudents.map((s) => ({ ...s })),
        session,
      },
    };
  }

  async consumeRegistrationTokenForPasswordResetAtomic(
    input: CompletePasswordResetInput
  ): Promise<AtomicOutcome<{ parentAccount: StoredUserAccount }>> {
    const regToken = this.store.registrationTokens.get(input.tokenHash);
    if (
      !regToken ||
      regToken.consumed ||
      regToken.purpose !== 'password_reset' ||
      input.nowMs > regToken.expiresAtMs
    ) {
      return {
        ok: false,
        code: 'INVALID_TOKEN',
        statusCode: 401,
        message: 'Verification session expired. Request a new code.',
      };
    }

    regToken.consumed = true;

    const parent = Array.from(this.store.users.values()).find(
      (u) =>
        u.schoolId === regToken.schoolId &&
        u.role === 'parent' &&
        u.mobileBlindIndex === regToken.mobileBlindIndex &&
        u.isActive
    );
    if (!parent) {
      return {
        ok: false,
        code: 'RESET_FAILED',
        statusCode: 400,
        message: 'Unable to reset password for this account.',
      };
    }

    parent.passwordHash = { ...input.newPasswordHash };
    parent.tokenVersion += 1;
    parent.updatedAtIso = input.nowIso;

    for (const [tokenHash, session] of this.store.sessions.entries()) {
      if (session.uid === parent.uid && session.schoolId === parent.schoolId) {
        this.store.sessions.delete(tokenHash);
      }
    }

    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: parent.schoolId,
      actorRole: 'parent',
      actorName: parent.displayName,
      action: 'Reset parent password',
      entityType: 'credential_reset',
      timestampLabel: input.auditTimestampLabel,
      summary: 'Parent password updated after OTP verification; prior sessions revoked.',
    });

    return { ok: true, value: { parentAccount: { ...parent } } };
  }

  async createSession(session: StoredSessionRecord): Promise<void> {
    this.store.sessions.set(session.tokenHash, { ...session });
  }

  async getSession(tokenHash: string): Promise<StoredSessionRecord | null> {
    const s = this.store.sessions.get(tokenHash);
    return s ? { ...s } : null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    this.store.sessions.delete(tokenHash);
  }

  async revokeAllUserSessionsAtomic(uid: string, schoolId: string): Promise<void> {
    const user = this.store.users.get(uid);
    if (user && user.schoolId === schoolId) {
      user.tokenVersion += 1;
    }
    for (const [tokenHash, session] of this.store.sessions.entries()) {
      if (session.uid === uid && session.schoolId === schoolId) {
        this.store.sessions.delete(tokenHash);
      }
    }
  }

  async resetStudentPasswordAtomic(
    input: ResetStudentPasswordInput
  ): Promise<AtomicOutcome<ResetStudentPasswordOutput>> {
    const student = this.store.students.get(input.studentId);
    if (!student) {
      return {
        ok: false,
        code: 'STUDENT_NOT_FOUND',
        statusCode: 404,
        message: 'Student record was not found.',
      };
    }

    if (student.schoolId !== input.actorSchoolId) {
      return {
        ok: false,
        code: 'UNAUTHORIZED_LINK',
        statusCode: 403,
        message: 'You are not authorized to reset credentials for this student.',
      };
    }

    const linkId = `${input.actorUid}_${student.studentId}`;
    const link = this.store.parentChildLinks.get(linkId);
    if (
      !link ||
      link.schoolId !== input.actorSchoolId ||
      link.parentUid !== input.actorUid ||
      link.verificationStatus !== 'school_approved'
    ) {
      return {
        ok: false,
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
        ok: false,
        code: 'STUDENT_INACTIVE',
        statusCode: 409,
        message: `Credentials cannot be issued or reset while student status is "${enrollmentStatus}". Contact the school office.`,
      };
    }

    let studentAccount = student.userId ? this.store.users.get(student.userId) : undefined;
    if (!studentAccount) {
      studentAccount = {
        uid: input.newStudentUidIfMissing,
        schoolId: student.schoolId,
        role: 'student',
        displayName: student.displayName,
        firstName: student.firstName,
        username: student.username,
        passwordHash: { ...input.newPasswordHash },
        isActive: true,
        tokenVersion: 2,
        isSyntheticDemo: student.isSyntheticDemo,
        studentId: student.studentId,
        createdAtIso: input.nowIso,
        updatedAtIso: input.nowIso,
      };
      this.store.users.set(studentAccount.uid, studentAccount);
      student.userId = studentAccount.uid;
    } else {
      studentAccount.passwordHash = { ...input.newPasswordHash };
      studentAccount.isActive = true;
      studentAccount.tokenVersion += 1;
      studentAccount.updatedAtIso = input.nowIso;
    }

    // Remove existing active student sessions explicitly as well
    for (const [tokenHash, session] of this.store.sessions.entries()) {
      if (session.uid === studentAccount.uid && session.schoolId === student.schoolId) {
        this.store.sessions.delete(tokenHash);
      }
    }

    const prevMeta = this.store.studentCredentialMeta.get(student.studentId);
    const isFirstIssuance = !prevMeta?.initialCredentialIssued && (prevMeta?.resetCount ?? 0) === 0;
    const meta: StudentCredentialMeta = {
      studentId: student.studentId,
      schoolId: student.schoolId,
      username: student.username,
      passwordHashAlgorithm: 'scrypt',
      studentCanChangePassword: false,
      parentManagedOnly: true,
      initialCredentialIssued: true,
      resetCount: (prevMeta?.resetCount ?? 0) + 1,
      lastResetAtIso: input.nowIso,
      lastResetByUid: input.actorUid,
      updatedAtIso: input.nowIso,
    };
    this.store.studentCredentialMeta.set(student.studentId, meta);

    this.store.studentHistory.unshift({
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
    });

    this.store.auditLogs.unshift({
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
    });

    return {
      ok: true,
      value: {
        student: { ...student },
        studentAccount: { ...studentAccount },
        meta: { ...meta },
      },
    };
  }

  async checkAndIncrementRateLimitAtomic(
    bucketKey: string,
    limit: number,
    windowMs: number,
    nowMs: number
  ): Promise<{ allowed: boolean; count: number }> {
    const existing = this.store.rateLimits.get(bucketKey);
    if (!existing || nowMs - existing.windowStartMs > windowMs) {
      this.store.rateLimits.set(bucketKey, { count: 1, windowStartMs: nowMs });
      return { allowed: true, count: 1 };
    }
    if (existing.count >= limit) {
      return { allowed: false, count: existing.count };
    }
    existing.count += 1;
    return { allowed: true, count: existing.count };
  }

  async getFailedLogin(lockKey: string): Promise<FailedLoginRecord | null> {
    const r = this.store.failedLogins.get(lockKey);
    return r ? { ...r } : null;
  }

  async recordFailedLoginAtomic(
    lockKey: string,
    maxFailed: number,
    lockoutMs: number,
    nowMs: number
  ): Promise<FailedLoginRecord> {
    const lock = this.store.failedLogins.get(lockKey);
    const nextCount = (lock && lock.lockedUntilMs <= nowMs ? 0 : lock?.count ?? 0) + 1;
    const record: FailedLoginRecord = {
      count: nextCount,
      lockedUntilMs: nextCount >= maxFailed ? nowMs + lockoutMs : 0,
    };
    this.store.failedLogins.set(lockKey, record);
    return record;
  }

  async clearFailedLogin(lockKey: string): Promise<void> {
    this.store.failedLogins.delete(lockKey);
  }

  async appendAuditLog(entry: AuditLogWithTimestamp): Promise<AuditLogEntry> {
    const clean: AuditLogEntry = {
      id: entry.id,
      schoolId: entry.schoolId,
      actorRole: entry.actorRole,
      actorName: entry.actorName,
      action: entry.action,
      entityType: entry.entityType,
      timestampLabel: entry.timestampLabel,
      summary: entry.summary,
    };
    this.store.auditLogs.unshift(clean);
    return clean;
  }

  async listAuditLogs(schoolId: string, limit = 100): Promise<AuditLogEntry[]> {
    return this.store.auditLogs
      .filter((l) => l.schoolId === schoolId)
      .slice(0, Math.min(Math.max(1, limit), MAX_PAGE_SIZE));
  }

  async listAuditLogsPaginated(query: AuditLogPageQuery): Promise<PageResult<AuditLogEntry>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    let list = this.store.auditLogs.filter((l) => l.schoolId === query.schoolId);
    if (query.entityType) {
      list = list.filter((l) => l.entityType === query.entityType);
    }
    const startIdx = query.cursor ? list.findIndex((l) => l.id === query.cursor) + 1 : 0;
    const safeStart = Math.max(0, startIdx);
    const slice = list.slice(safeStart, safeStart + pageSize + 1);
    const hasMore = slice.length > pageSize;
    const items = hasMore ? slice.slice(0, pageSize) : slice;
    return {
      items,
      hasMore,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
    };
  }

  // --- Phase 2C: School Profile, Academic Years, Classes, Subjects ---

  async updateSchoolProfileAtomic(
    input: UpdateSchoolProfileInput
  ): Promise<AtomicOutcome<StoredSchoolRecord>> {
    const existing = this.store.schools.get(input.schoolId);
    if (!existing) {
      return {
        ok: false,
        code: 'SCHOOL_NOT_FOUND',
        statusCode: 404,
        message: 'School record was not found.',
      };
    }
    const updated: StoredSchoolRecord = {
      ...existing,
      ...input.patch,
      updatedAtIso: input.nowIso,
      updatedByUid: input.actorUid,
    };
    this.store.schools.set(input.schoolId, updated);
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Updated school profile & settings',
      entityType: 'school_settings',
      timestampLabel: input.auditTimestampLabel,
      summary: `Updated school settings fields: ${Object.keys(input.patch).join(', ')}.`,
    });
    return { ok: true, value: { ...updated } };
  }

  async listAcademicYears(schoolId: string): Promise<StoredAcademicYear[]> {
    return Array.from(this.store.academicYears.values())
      .filter((y) => y.schoolId === schoolId)
      .sort((a, b) => b.label.localeCompare(a.label))
      .map((y) => ({ ...y }));
  }

  async getAcademicYear(schoolId: string, yearId: string): Promise<StoredAcademicYear | null> {
    const y = this.store.academicYears.get(`${schoolId}:${yearId}`);
    return y ? { ...y } : null;
  }

  async createAcademicYearAtomic(
    input: CreateAcademicYearInput
  ): Promise<AtomicOutcome<StoredAcademicYear>> {
    const key = `${input.year.schoolId}:${input.year.id}`;
    const duplicate = Array.from(this.store.academicYears.values()).some(
      (y) =>
        y.schoolId === input.year.schoolId &&
        y.label.toLowerCase() === input.year.label.toLowerCase()
    );
    if (duplicate) {
      return {
        ok: false,
        code: 'DUPLICATE_ACADEMIC_YEAR',
        statusCode: 409,
        message: `Academic year ${input.year.label} already exists for this school.`,
      };
    }
    this.store.academicYears.set(key, { ...input.year });
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.year.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Created academic year',
      entityType: 'academic_year',
      timestampLabel: input.auditTimestampLabel,
      summary: `Created academic year ${input.year.label} (${input.year.startDateIso} to ${input.year.endDateIso}).`,
    });
    return { ok: true, value: { ...input.year } };
  }

  async updateAcademicYearAtomic(
    input: UpdateAcademicYearInput
  ): Promise<AtomicOutcome<StoredAcademicYear>> {
    const key = `${input.schoolId}:${input.yearId}`;
    const existing = this.store.academicYears.get(key);
    if (!existing) {
      return {
        ok: false,
        code: 'ACADEMIC_YEAR_NOT_FOUND',
        statusCode: 404,
        message: 'Academic year was not found.',
      };
    }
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
    if (input.patch.status === 'active') {
      for (const [k, yr] of this.store.academicYears.entries()) {
        if (yr.schoolId === input.schoolId && yr.id !== input.yearId && yr.status === 'active') {
          this.store.academicYears.set(k, {
            ...yr,
            status: 'archived',
            isDefault: false,
            updatedAtIso: input.nowIso,
            updatedByUid: input.actorUid,
          });
        }
      }
      const school = this.store.schools.get(input.schoolId);
      if (school) {
        school.academicYear = next.label;
        school.activeAcademicYearId = next.id;
        school.updatedAtIso = input.nowIso;
        school.updatedByUid = input.actorUid;
      }
    }
    this.store.academicYears.set(key, next);
    this.store.auditLogs.unshift({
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
    });
    return { ok: true, value: { ...next } };
  }

  async listClasses(schoolId: string, academicYearId?: string): Promise<StoredClassSection[]> {
    return Array.from(this.store.classes.values())
      .filter((c) => c.schoolId === schoolId && (!academicYearId || c.academicYearId === academicYearId))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((c) => ({ ...c }));
  }

  async getClass(schoolId: string, classId: string): Promise<StoredClassSection | null> {
    const c = this.store.classes.get(`${schoolId}:${classId}`);
    return c ? { ...c } : null;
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
    const year = this.store.academicYears.get(`${schoolId}:${cls.academicYearId}`);
    if (!year || year.schoolId !== schoolId) {
      return {
        ok: false,
        code: 'ACADEMIC_YEAR_NOT_FOUND',
        statusCode: 404,
        message: 'Academic year was not found in this school.',
      };
    }
    if (year.status === 'archived') {
      return {
        ok: false,
        code: 'ACADEMIC_YEAR_ARCHIVED',
        statusCode: 409,
        message: 'Archived academic years are read-only and cannot modify classes.',
      };
    }
    if (cls.classTeacherUid) {
      const teacher = this.store.users.get(cls.classTeacherUid);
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
    this.store.classes.set(`${schoolId}:${cls.id}`, { ...cls });
    await this.appendAuditLog(audit);
    return { ok: true, value: { ...cls } };
  }

  async countActiveStudentsInClass(params: {
    schoolId: string;
    academicYear: string;
    classId: string;
    sectionName: string;
  }): Promise<number> {
    let count = 0;
    for (const s of this.store.students.values()) {
      if (
        s.schoolId === params.schoolId &&
        s.academicYear === params.academicYear &&
        (s.enrollmentStatus ?? 'active') === 'active' &&
        s.classId === params.classId &&
        s.sectionName === params.sectionName
      ) {
        count += 1;
      }
    }
    return count;
  }

  async listSubjects(schoolId: string): Promise<StoredSubject[]> {
    return Array.from(this.store.subjects.values())
      .filter((s) => s.schoolId === schoolId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((s) => ({ ...s }));
  }

  async getSubject(schoolId: string, subjectId: string): Promise<StoredSubject | null> {
    const s = this.store.subjects.get(`${schoolId}:${subjectId}`);
    return s ? { ...s } : null;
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
    const duplicateCode = Array.from(this.store.subjects.values()).some(
      (s) =>
        s.schoolId === schoolId &&
        s.id !== subject.id &&
        s.code.toLowerCase() === subject.code.toLowerCase()
    );
    if (duplicateCode) {
      return {
        ok: false,
        code: 'DUPLICATE_SUBJECT_CODE',
        statusCode: 409,
        message: `Subject code "${subject.code}" already exists in this school.`,
      };
    }
    const existing = this.store.subjects.get(`${schoolId}:${subject.id}`);
    if (existing?.academicYearId) {
      const prevYear = this.store.academicYears.get(`${schoolId}:${existing.academicYearId}`);
      if (prevYear?.status === 'archived') {
        return {
          ok: false,
          code: 'ACADEMIC_YEAR_ARCHIVED',
          statusCode: 409,
          message: 'Subjects scoped to an archived academic year are read-only.',
        };
      }
    }
    if (subject.academicYearId) {
      const targetYear = this.store.academicYears.get(`${schoolId}:${subject.academicYearId}`);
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
    for (const cid of Array.from(new Set(subject.classIds ?? []))) {
      const cls = this.store.classes.get(`${schoolId}:${cid}`);
      if (!cls || cls.schoolId !== schoolId) {
        return {
          ok: false,
          code: 'INVALID_CLASS_REFERENCE',
          statusCode: 400,
          message: `Referenced class "${cid}" does not exist in this school.`,
        };
      }
      if (subject.academicYearId && cls.academicYearId !== subject.academicYearId) {
        return {
          ok: false,
          code: 'CLASS_ACADEMIC_YEAR_MISMATCH',
          statusCode: 400,
          message: `Referenced class "${cls.displayName}" does not belong to the selected academic year.`,
        };
      }
      const clsYear = this.store.academicYears.get(`${schoolId}:${cls.academicYearId}`);
      if (clsYear?.status === 'archived') {
        return {
          ok: false,
          code: 'ACADEMIC_YEAR_ARCHIVED',
          statusCode: 409,
          message: `Referenced class "${cls.displayName}" belongs to an archived academic year.`,
        };
      }
    }
    this.store.subjects.set(`${schoolId}:${subject.id}`, { ...subject });
    await this.appendAuditLog(audit);
    return { ok: true, value: { ...subject } };
  }

  // --- Phase 2C: Teacher Assignments ---

  async listTeacherAssignments(
    schoolId: string,
    teacherUid: string
  ): Promise<StoredTeacherAssignment[]> {
    return Array.from(this.store.teacherAssignments.values())
      .filter((a) => a.schoolId === schoolId && a.teacherUid === teacherUid)
      .sort((a, b) => a.classId.localeCompare(b.classId))
      .map((a) => ({ ...a, subjectIds: [...a.subjectIds] }));
  }

  async replaceTeacherAssignmentsAtomic(
    input: UpsertTeacherAssignmentsInput
  ): Promise<AtomicOutcome<StoredTeacherAssignment[]>> {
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

    const teacher = this.store.users.get(input.teacherUid);
    if (!teacher || teacher.schoolId !== input.schoolId || teacher.role !== 'teacher') {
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

    // Validate every active assignment before mutating state
    for (const a of input.assignments) {
      if (!a.isActive) continue;
      const year = this.store.academicYears.get(`${input.schoolId}:${a.academicYearId}`);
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
      const cls = this.store.classes.get(`${input.schoolId}:${a.classId}`);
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
        const sub = this.store.subjects.get(`${input.schoolId}:${subId}`);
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

    const incomingIds = new Set(input.assignments.map((a) => `${input.teacherUid}_${a.classId}`));
    for (const [key, existing] of this.store.teacherAssignments.entries()) {
      if (
        existing.schoolId === input.schoolId &&
        existing.teacherUid === input.teacherUid &&
        !incomingIds.has(existing.id)
      ) {
        this.store.teacherAssignments.set(key, {
          ...existing,
          isActive: false,
          isClassTeacher: false,
          updatedAtIso: input.nowIso,
          updatedByUid: input.actorUid,
        });
        const prevClsKey = `${input.schoolId}:${existing.classId}`;
        const prevCls = this.store.classes.get(prevClsKey);
        if (prevCls && prevCls.classTeacherUid === input.teacherUid) {
          this.store.classes.set(prevClsKey, {
            ...prevCls,
            classTeacherUid: undefined,
            updatedAtIso: input.nowIso,
          });
        }
      }
    }

    const saved: StoredTeacherAssignment[] = [];
    for (const a of input.assignments) {
      const id = `${input.teacherUid}_${a.classId}`;
      const record: StoredTeacherAssignment = {
        ...a,
        id,
        schoolId: input.schoolId,
        teacherUid: input.teacherUid,
        subjectIds: Array.from(new Set(a.subjectIds)),
        isClassTeacher: a.isActive ? a.isClassTeacher : false,
        updatedAtIso: input.nowIso,
        updatedByUid: input.actorUid,
      };
      this.store.teacherAssignments.set(`${input.schoolId}:${id}`, record);
      saved.push({ ...record, subjectIds: [...record.subjectIds] });

      const clsKey = `${input.schoolId}:${a.classId}`;
      const cls = this.store.classes.get(clsKey);
      if (cls) {
        if (record.isActive && record.isClassTeacher) {
          this.store.classes.set(clsKey, {
            ...cls,
            classTeacherUid: input.teacherUid,
            updatedAtIso: input.nowIso,
          });
        } else if (cls.classTeacherUid === input.teacherUid) {
          this.store.classes.set(clsKey, {
            ...cls,
            classTeacherUid: undefined,
            updatedAtIso: input.nowIso,
          });
        }
      }
    }

    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Updated teacher class assignments',
      entityType: 'teacher_assignment',
      timestampLabel: input.auditTimestampLabel,
      summary: `Updated ${saved.filter((x) => x.isActive).length} active assignment(s) for ${teacher.displayName}.`,
    });
    return { ok: true, value: saved };
  }

  // --- Phase 2C: Official Student Create, Audited Corrections, Lifecycle & Bulk Reassign ---

  async createStudentAtomic(
    input: CreateStudentAtomicInput
  ): Promise<AtomicOutcome<StoredStudentAdmission>> {
    const codeLower = input.admission.admissionCode.toLowerCase();
    const userLower = input.admission.username.toLowerCase();

    for (const s of this.store.students.values()) {
      if (s.schoolId !== input.admission.schoolId) continue;
      if ((s.admissionCodeLower ?? s.admissionCode.toLowerCase()) === codeLower) {
        return {
          ok: false,
          code: 'DUPLICATE_ADMISSION_CODE',
          statusCode: 409,
          message: `Admission code "${input.admission.admissionCode}" already exists in this school.`,
        };
      }
      if (s.username.toLowerCase() === userLower) {
        return {
          ok: false,
          code: 'DUPLICATE_USERNAME',
          statusCode: 409,
          message: `Student username "${input.admission.username}" is already assigned in this school.`,
        };
      }
    }

    const studentUser: StoredUserAccount = {
      uid: input.provisionUserUid,
      schoolId: input.admission.schoolId,
      role: 'student',
      displayName: input.admission.displayName,
      firstName: input.admission.firstName,
      username: userLower,
      passwordHash: { ...input.provisionPasswordHash },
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

    this.store.users.set(studentUser.uid, studentUser);
    this.store.students.set(admissionRecord.studentId, admissionRecord);
    this.store.studentCredentialMeta.set(admissionRecord.studentId, {
      studentId: admissionRecord.studentId,
      schoolId: admissionRecord.schoolId,
      username: userLower,
      passwordHashAlgorithm: 'scrypt',
      studentCanChangePassword: false,
      parentManagedOnly: true,
      initialCredentialIssued: false,
      resetCount: 0,
      updatedAtIso: input.nowIso,
    });
    this.store.studentHistory.unshift({
      id: input.historyEventId,
      schoolId: admissionRecord.schoolId,
      studentId: admissionRecord.studentId,
      eventType: 'created',
      reason: 'Created official student admission record',
      changedFields: ['admissionCode', 'displayName', 'classId', 'sectionName', 'rollNumber', 'academicYear'],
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
    });
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: admissionRecord.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Created official student record',
      entityType: 'student_profile',
      timestampLabel: input.auditTimestampLabel,
      summary: `Created student ${admissionRecord.displayName} (${admissionRecord.admissionCode}) in ${admissionRecord.className} - ${admissionRecord.sectionName}.`,
    });

    return { ok: true, value: { ...admissionRecord } };
  }

  async updateStudentOfficialAtomic(
    input: UpdateStudentOfficialInput
  ): Promise<AtomicOutcome<{ student: StoredStudentAdmission; historyEvent: StoredStudentHistoryEvent }>> {
    const student = this.store.students.get(input.studentId);
    if (!student || student.schoolId !== input.schoolId) {
      return {
        ok: false,
        code: 'STUDENT_NOT_FOUND',
        statusCode: 404,
        message: 'Student record was not found in this school.',
      };
    }

    if (input.idempotencyKey) {
      const prior = this.store.studentHistory.find(
        (h) =>
          h.schoolId === input.schoolId &&
          h.studentId === input.studentId &&
          h.idempotencyKey === input.idempotencyKey
      );
      if (prior) {
        return { ok: true, value: { student: { ...student }, historyEvent: { ...prior } } };
      }
    }

    if (input.patch.admissionCode) {
      const nextCodeLower = input.patch.admissionCode.toLowerCase();
      for (const other of this.store.students.values()) {
        if (
          other.schoolId === input.schoolId &&
          other.studentId !== student.studentId &&
          (other.admissionCodeLower ?? other.admissionCode.toLowerCase()) === nextCodeLower
        ) {
          return {
            ok: false,
            code: 'DUPLICATE_ADMISSION_CODE',
            statusCode: 409,
            message: `Admission code "${input.patch.admissionCode}" is already assigned to another student.`,
          };
        }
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
      admissionCodeLower: (input.patch.admissionCode ?? student.admissionCode).toLowerCase(),
      displayNameLower: (input.patch.displayName ?? student.displayName).toLowerCase(),
      username: student.username.toLowerCase(),
      lastCorrectionReason: input.correctionReason,
      updatedAtIso: input.nowIso,
      updatedByUid: input.actorUid,
    };
    this.store.students.set(updated.studentId, updated);

    if (updated.userId) {
      const stuUser = this.store.users.get(updated.userId);
      if (stuUser) {
        if (input.patch.displayName) {
          stuUser.displayName = updated.displayName;
          stuUser.firstName = updated.firstName;
        }
        stuUser.updatedAtIso = input.nowIso;
      }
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
    this.store.studentHistory.unshift(historyEvent);
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Corrected official student record',
      entityType: 'student_profile',
      timestampLabel: input.auditTimestampLabel,
      summary: `${updated.admissionCode}: updated [${changedFields.join(', ') || 'no changes'}] — reason: ${input.correctionReason}`,
    });
    return { ok: true, value: { student: { ...updated }, historyEvent: { ...historyEvent } } };
  }

  async transitionStudentLifecycleAtomic(
    input: StudentLifecycleTransitionInput
  ): Promise<AtomicOutcome<{ student: StoredStudentAdmission; historyEvent: StoredStudentHistoryEvent }>> {
    const student = this.store.students.get(input.studentId);
    if (!student || student.schoolId !== input.schoolId) {
      return {
        ok: false,
        code: 'STUDENT_NOT_FOUND',
        statusCode: 404,
        message: 'Student record was not found in this school.',
      };
    }

    if (input.idempotencyKey) {
      const prior = this.store.studentHistory.find(
        (h) =>
          h.schoolId === input.schoolId &&
          h.studentId === input.studentId &&
          h.idempotencyKey === input.idempotencyKey
      );
      if (prior) {
        return { ok: true, value: { student: { ...student }, historyEvent: { ...prior } } };
      }
    }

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
    this.store.students.set(updated.studentId, updated);

    // Revoke student sessions immediately on exit (transfer / withdraw / graduate)
    if (updated.userId) {
      const stuUser = this.store.users.get(updated.userId);
      if (stuUser) {
        if (
          nextStatus === 'transferred' ||
          nextStatus === 'withdrawn' ||
          nextStatus === 'graduated'
        ) {
          stuUser.isActive = false;
          stuUser.tokenVersion += 1;
          for (const [tokenHash, session] of this.store.sessions.entries()) {
            if (session.uid === stuUser.uid && session.schoolId === input.schoolId) {
              this.store.sessions.delete(tokenHash);
            }
          }
        } else if (nextStatus === 'active') {
          stuUser.isActive = true;
        }
        stuUser.updatedAtIso = input.nowIso;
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
    this.store.studentHistory.unshift(historyEvent);
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: `Student status: ${prevStatus} → ${nextStatus}`,
      entityType: 'student_lifecycle',
      timestampLabel: input.auditTimestampLabel,
      summary: `${updated.admissionCode} (${updated.displayName}) transitioned to ${nextStatus} effective ${input.effectiveDateIso}. Reason: ${input.reason}`,
    });
    return { ok: true, value: { student: { ...updated }, historyEvent: { ...historyEvent } } };
  }

  async reassignStudentsClassAtomic(
    input: ReassignStudentsClassInput
  ): Promise<AtomicOutcome<{ updatedCount: number; skippedAlreadyApplied: number }>> {
    const uniqueIds = Array.from(new Set(input.studentIds));
    const records: StoredStudentAdmission[] = [];
    for (const id of uniqueIds) {
      const s = this.store.students.get(id);
      if (!s || s.schoolId !== input.schoolId) {
        return {
          ok: false,
          code: 'STUDENT_NOT_FOUND',
          statusCode: 404,
          message: `Student record "${id}" was not found in this school.`,
        };
      }
      records.push(s);
    }

    let updatedCount = 0;
    let skippedAlreadyApplied = 0;
    for (const s of records) {
      if (input.idempotencyKey) {
        const applied = this.store.studentHistory.some(
          (h) =>
            h.schoolId === input.schoolId &&
            h.studentId === s.studentId &&
            h.idempotencyKey === input.idempotencyKey
        );
        if (applied) {
          skippedAlreadyApplied += 1;
          continue;
        }
      }
      const before = {
        classId: s.classId,
        className: s.className,
        sectionName: s.sectionName,
        academicYear: s.academicYear,
      };
      s.classId = input.targetClassId;
      s.className = input.targetClassName;
      s.sectionName = input.targetSectionName;
      s.academicYear = input.targetAcademicYear;
      s.lastCorrectionReason = input.reason;
      s.updatedAtIso = input.nowIso;
      s.updatedByUid = input.actorUid;
      updatedCount += 1;

      this.store.studentHistory.unshift({
        id: input.historyEventIdFactory(s.studentId),
        schoolId: input.schoolId,
        studentId: s.studentId,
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
      });
    }

    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Bulk reassigned student class',
      entityType: 'student_lifecycle',
      timestampLabel: input.auditTimestampLabel,
      summary: `Moved ${updatedCount} student(s) to ${input.targetClassName} - ${input.targetSectionName} (${input.targetAcademicYear}); skipped ${skippedAlreadyApplied}.`,
    });
    return { ok: true, value: { updatedCount, skippedAlreadyApplied } };
  }

  async listStudentHistoryPaginated(
    query: StudentHistoryPageQuery
  ): Promise<PageResult<StoredStudentHistoryEvent>> {
    const pageSize = Math.min(Math.max(1, query.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    const list = this.store.studentHistory
      .filter((h) => h.schoolId === query.schoolId && h.studentId === query.studentId)
      .sort((a, b) => b.createdAtMs - a.createdAtMs || a.id.localeCompare(b.id));
    const startIdx = query.cursor ? list.findIndex((h) => h.id === query.cursor) + 1 : 0;
    const safeStart = Math.max(0, startIdx);
    const slice = list.slice(safeStart, safeStart + pageSize + 1);
    const hasMore = slice.length > pageSize;
    const items = (hasMore ? slice.slice(0, pageSize) : slice).map((h) => ({ ...h }));
    return {
      items,
      hasMore,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
    };
  }

  async listAllParentsForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentChildLinkRecord[]> {
    return Array.from(this.store.parentChildLinks.values())
      .filter((l) => l.schoolId === schoolId && l.studentId === studentId)
      .map((l) => ({ ...l }));
  }

  async revokeParentLinkAtomic(
    input: RevokeParentLinkInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>> {
    const link = this.store.parentChildLinks.get(input.linkId);
    if (!link || link.schoolId !== input.schoolId) {
      return {
        ok: false,
        code: 'LINK_NOT_FOUND',
        statusCode: 404,
        message: 'Parent-child link was not found in this school.',
      };
    }
    const updated: ParentChildLinkRecord = {
      ...link,
      verificationStatus: 'revoked',
      revokedAtIso: input.nowIso,
      revokedByUid: input.actorUid,
      revokeReason: input.reason,
    };
    this.store.parentChildLinks.set(input.linkId, updated);
    this.store.studentHistory.unshift({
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
    });
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Revoked parent-child link',
      entityType: 'parent_link',
      timestampLabel: input.auditTimestampLabel,
      summary: `Revoked link ${updated.id} — reason: ${input.reason}`,
    });
    return { ok: true, value: { ...updated } };
  }

  async revokeStaffSessionsWithAudit(params: {
    schoolId: string;
    targetUid: string;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<{ revoked: true }>> {
    const target = this.store.users.get(params.targetUid);
    if (!target || target.schoolId !== params.schoolId || target.role === 'parent' || target.role === 'student') {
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
    let list = Array.from(this.store.users.values()).filter(
      (u) => u.schoolId === query.schoolId && u.role === 'parent'
    );
    if (query.isActive !== undefined) {
      list = list.filter((u) => u.isActive === query.isActive);
    }
    if (query.accountStatus) {
      list = list.filter((u) => (u.accountStatus ?? 'active') === query.accountStatus);
    }
    list.sort((a, b) => {
      const cmp = b.createdAtIso.localeCompare(a.createdAtIso);
      return cmp !== 0 ? cmp : b.uid.localeCompare(a.uid);
    });
    let startIdx = 0;
    if (query.cursor) {
      const idx = list.findIndex((u) => u.uid === query.cursor);
      if (idx >= 0) startIdx = idx + 1;
    }
    const sliced = list.slice(startIdx, startIdx + pageSize + 1);
    const hasMore = sliced.length > pageSize;
    const items = hasMore ? sliced.slice(0, pageSize) : sliced;
    return {
      items: items.map((u) => ({ ...u })),
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].uid : null,
      hasMore,
    };
  }

  async listAllLinksForParent(
    schoolId: string,
    parentUid: string
  ): Promise<ParentChildLinkRecord[]> {
    return Array.from(this.store.parentChildLinks.values())
      .filter((l) => l.schoolId === schoolId && l.parentUid === parentUid)
      .map((l) => ({ ...l }));
  }

  async updateParentAccountStatusAtomic(
    input: UpdateParentAccountStatusInput
  ): Promise<AtomicOutcome<StoredUserAccount>> {
    const prev = this.store.users.get(input.parentUid);
    if (!prev || prev.schoolId !== input.schoolId || prev.role !== 'parent') {
      return {
        ok: false,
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
    this.store.users.set(updated.uid, updated);
    if (!nextIsActive) {
      for (const [tokenHash, session] of this.store.sessions.entries()) {
        if (session.uid === updated.uid && session.schoolId === input.schoolId) {
          this.store.sessions.delete(tokenHash);
        }
      }
    }
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: `Parent account status: ${prev.accountStatus ?? 'active'} → ${input.accountStatus}`,
      entityType: 'account_status',
      timestampLabel: input.auditTimestampLabel,
      summary: `Updated parent ${prev.displayName} (${prev.mobileMasked ?? prev.uid}) to ${input.accountStatus}. Reason: ${input.statusReason}`,
    });
    return { ok: true, value: { ...updated } };
  }

  async approveParentLinkAtomic(
    input: ApproveParentLinkInput
  ): Promise<AtomicOutcome<ParentChildLinkRecord>> {
    const link = this.store.parentChildLinks.get(input.linkId);
    if (!link || link.schoolId !== input.schoolId) {
      return {
        ok: false,
        code: 'LINK_NOT_FOUND',
        statusCode: 404,
        message: 'Parent-child link was not found in this school.',
      };
    }
    const parent = this.store.users.get(link.parentUid);
    const student = this.store.students.get(link.studentId);
    if (!parent || !student) {
      return {
        ok: false,
        code: 'LINK_TARGET_NOT_FOUND',
        statusCode: 404,
        message: 'Linked parent or student record was not found in this school.',
      };
    }
    if (
      parent.role !== 'parent' ||
      parent.schoolId !== input.schoolId ||
      student.schoolId !== input.schoolId
    ) {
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
    this.store.parentChildLinks.set(input.linkId, updated);
    this.store.studentHistory.unshift({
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
    });
    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.schoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Approved parent-child link',
      entityType: 'parent_link',
      timestampLabel: input.auditTimestampLabel,
      summary: `Approved link ${updated.id} (${parent.displayName} → ${student.admissionCode}).${input.note ? ` Note: ${input.note}` : ''}`,
    });
    return { ok: true, value: { ...updated } };
  }

  // --- Phase 3A: Schedule Configs, Timetables, Revision History, Calendar Events & Notifications ---

  async getScheduleConfig(
    schoolId: string,
    academicYearId: string
  ): Promise<ScheduleConfigDTO | null> {
    const found = this.store.scheduleConfigs.get(`${schoolId}:${academicYearId}`);
    return found ? structuredClone(found) : null;
  }

  async saveScheduleConfigAtomic(
    config: ScheduleConfigDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<ScheduleConfigDTO>> {
    this.store.scheduleConfigs.set(`${config.schoolId}:${config.academicYearId}`, structuredClone(config));
    await this.appendAuditLog(audit);
    return { ok: true, value: structuredClone(config) };
  }

  async listTimetables(schoolId: string, academicYearId?: string): Promise<TimetableDTO[]> {
    return Array.from(this.store.timetables.values())
      .filter((t) => t.schoolId === schoolId && (!academicYearId || t.academicYearId === academicYearId))
      .sort((a, b) => a.classDisplayName.localeCompare(b.classDisplayName))
      .map((t) => structuredClone(t));
  }

  async getTimetable(schoolId: string, classId: string): Promise<TimetableDTO | null> {
    const found = this.store.timetables.get(`${schoolId}:${classId}`);
    return found ? structuredClone(found) : null;
  }

  async saveTimetableAtomic(params: {
    timetable: TimetableDTO;
    historyEntry: TimetableHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<TimetableDTO>> {
    const key = `${params.timetable.schoolId}:${params.timetable.classId}`;
    this.store.timetables.set(key, structuredClone(params.timetable));
    this.store.timetableHistory.unshift(structuredClone(params.historyEntry));
    await this.appendAuditLog(params.audit);
    return { ok: true, value: structuredClone(params.timetable) };
  }

  async listTimetableHistory(
    schoolId: string,
    classId: string,
    limit = 25
  ): Promise<TimetableHistoryEntryDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    return this.store.timetableHistory
      .filter((h) => h.schoolId === schoolId && h.classId === classId)
      .sort((a, b) => b.version - a.version)
      .slice(0, safeLimit)
      .map((h) => structuredClone(h));
  }

  async listCalendarEvents(params: {
    schoolId: string;
    academicYearId?: string;
    status?: CalendarEventStatus;
    eventType?: CalendarEventType;
  }): Promise<CalendarEventDTO[]> {
    return Array.from(this.store.calendarEvents.values())
      .filter((ev) => {
        if (ev.schoolId !== params.schoolId) return false;
        if (params.academicYearId && ev.academicYearId !== params.academicYearId) return false;
        if (params.status && ev.status !== params.status) return false;
        if (params.eventType && ev.eventType !== params.eventType) return false;
        return true;
      })
      .sort((a, b) => a.startDateIso.localeCompare(b.startDateIso))
      .map((ev) => structuredClone(ev));
  }

  async getCalendarEvent(schoolId: string, eventId: string): Promise<CalendarEventDTO | null> {
    const found = this.store.calendarEvents.get(`${schoolId}:${eventId}`);
    return found ? structuredClone(found) : null;
  }

  async saveCalendarEventAtomic(
    event: CalendarEventDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<CalendarEventDTO>> {
    this.store.calendarEvents.set(`${event.schoolId}:${event.id}`, structuredClone(event));
    await this.appendAuditLog(audit);
    return { ok: true, value: structuredClone(event) };
  }

  async deleteCalendarEventAtomic(
    schoolId: string,
    eventId: string,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<{ deleted: true }>> {
    const key = `${schoolId}:${eventId}`;
    if (!this.store.calendarEvents.has(key)) {
      return {
        ok: false,
        code: 'EVENT_NOT_FOUND',
        statusCode: 404,
        message: 'Calendar event was not found.',
      };
    }
    this.store.calendarEvents.delete(key);
    await this.appendAuditLog(audit);
    return { ok: true, value: { deleted: true } };
  }

  async listApprovedParentsForClasses(
    schoolId: string,
    classIds: string[]
  ): Promise<Array<{ parentUid: string; studentIds: string[] }>> {
    const classSet = new Set(classIds);
    const activeStudentIds = new Set<string>();
    for (const stu of this.store.students.values()) {
      if (stu.schoolId !== schoolId) continue;
      if ((stu.enrollmentStatus ?? 'active') !== 'active') continue;
      if (classSet.size === 0 || classSet.has(stu.classId)) {
        activeStudentIds.add(stu.studentId);
      }
    }

    const byParent = new Map<string, Set<string>>();
    for (const link of this.store.parentChildLinks.values()) {
      if (link.schoolId !== schoolId) continue;
      if (link.verificationStatus !== 'school_approved') continue;
      if (!activeStudentIds.has(link.studentId)) continue;
      const parent = this.store.users.get(link.parentUid);
      if (!parent || parent.schoolId !== schoolId || parent.role !== 'parent' || !parent.isActive) {
        continue;
      }
      if (!byParent.has(link.parentUid)) {
        byParent.set(link.parentUid, new Set());
      }
      byParent.get(link.parentUid)!.add(link.studentId);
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
    const found = this.store.notificationPreferences.get(`${schoolId}:${uid}`);
    return found ? structuredClone(found) : null;
  }

  async saveNotificationPreferences(
    schoolId: string,
    uid: string,
    prefs: NotificationPreferences
  ): Promise<NotificationPreferences> {
    this.store.notificationPreferences.set(`${schoolId}:${uid}`, structuredClone(prefs));
    return structuredClone(prefs);
  }

  async createNotificationsDeduplicated(
    notifications: PersistedNotificationDTO[]
  ): Promise<{ createdCount: number; skippedDuplicates: number }> {
    let createdCount = 0;
    let skippedDuplicates = 0;
    for (const notif of notifications) {
      const key = `${notif.schoolId}:${notif.id}`;
      if (this.store.notifications.has(key)) {
        skippedDuplicates += 1;
        continue;
      }
      this.store.notifications.set(key, structuredClone(notif));
      createdCount += 1;
    }
    return { createdCount, skippedDuplicates };
  }

  async listNotificationsForUser(
    schoolId: string,
    recipientUid: string,
    limit = 50
  ): Promise<PersistedNotificationDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    return Array.from(this.store.notifications.values())
      .filter((n) => n.schoolId === schoolId && n.recipientUid === recipientUid)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
      .slice(0, safeLimit)
      .map((n) => structuredClone(n));
  }

  async markNotificationRead(
    schoolId: string,
    recipientUid: string,
    notificationId: string,
    readAtIso: string
  ): Promise<PersistedNotificationDTO | null> {
    const key = `${schoolId}:${notificationId}`;
    const existing = this.store.notifications.get(key);
    if (!existing || existing.recipientUid !== recipientUid) return null;
    const updated: PersistedNotificationDTO = {
      ...existing,
      isRead: true,
      readAt: existing.readAt ?? readAtIso,
    };
    this.store.notifications.set(key, updated);
    return structuredClone(updated);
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
    const classSet = params.classIds ? new Set(params.classIds) : null;
    const statusSet = params.statuses ? new Set(params.statuses) : null;
    return Array.from(this.store.homework.values())
      .filter((hw) => {
        if (hw.schoolId !== params.schoolId) return false;
        if (params.classId && hw.classId !== params.classId) return false;
        if (classSet && !classSet.has(hw.classId)) return false;
        if (params.subjectId && hw.subjectId !== params.subjectId) return false;
        if (params.teacherUid && hw.teacherUid !== params.teacherUid) return false;
        if (params.status && hw.status !== params.status) return false;
        if (statusSet && !statusSet.has(hw.status)) return false;
        return true;
      })
      .sort((a, b) => a.dueDateIso.localeCompare(b.dueDateIso) || b.updatedAtIso.localeCompare(a.updatedAtIso))
      .slice(0, safeLimit)
      .map((hw) => structuredClone(hw));
  }

  async getHomework(schoolId: string, homeworkId: string): Promise<HomeworkDTO | null> {
    const found = this.store.homework.get(`${schoolId}:${homeworkId}`);
    return found ? structuredClone(found) : null;
  }

  async saveHomeworkAtomic(params: {
    homework: HomeworkDTO;
    historyEntry: HomeworkHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<HomeworkDTO>> {
    this.store.homework.set(`${params.homework.schoolId}:${params.homework.id}`, structuredClone(params.homework));
    this.store.homeworkHistory.unshift(structuredClone(params.historyEntry));
    await this.appendAuditLog(params.audit);
    return { ok: true, value: structuredClone(params.homework) };
  }

  async listHomeworkHistory(
    schoolId: string,
    homeworkId: string,
    limit = 50
  ): Promise<HomeworkHistoryEntryDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    return this.store.homeworkHistory
      .filter((h) => h.schoolId === schoolId && h.homeworkId === homeworkId)
      .sort((a, b) => b.version - a.version || b.createdAtIso.localeCompare(a.createdAtIso))
      .slice(0, safeLimit)
      .map((h) => structuredClone(h));
  }

  async saveHomeworkAttachmentBlob(params: {
    schoolId: string;
    attachmentId: string;
    homeworkId: string;
    mimeType: string;
    bytes: Buffer;
  }): Promise<void> {
    this.store.homeworkAttachmentBlobs.set(
      `${params.schoolId}:${params.attachmentId}`,
      Buffer.from(params.bytes)
    );
  }

  async getHomeworkAttachmentBlob(
    schoolId: string,
    attachmentId: string
  ): Promise<Buffer | null> {
    const buf = this.store.homeworkAttachmentBlobs.get(`${schoolId}:${attachmentId}`);
    return buf ? Buffer.from(buf) : null;
  }

  async deleteHomeworkAttachmentBlob(schoolId: string, attachmentId: string): Promise<void> {
    this.store.homeworkAttachmentBlobs.delete(`${schoolId}:${attachmentId}`);
  }

  async upsertHomeworkTracking(
    schoolId: string,
    tracking: ParentHomeworkTrackingDTO
  ): Promise<ParentHomeworkTrackingDTO> {
    const key = `${schoolId}:${tracking.studentId}:${tracking.homeworkId}`;
    this.store.homeworkTracking.set(key, structuredClone(tracking));
    return structuredClone(tracking);
  }

  async listHomeworkTrackingForStudent(
    schoolId: string,
    studentId: string
  ): Promise<ParentHomeworkTrackingDTO[]> {
    const prefix = `${schoolId}:${studentId}:`;
    const items: ParentHomeworkTrackingDTO[] = [];
    for (const [k, v] of this.store.homeworkTracking.entries()) {
      if (k.startsWith(prefix)) {
        items.push(structuredClone(v));
      }
    }
    return items.sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
  }

  async getHomeworkTracking(
    schoolId: string,
    studentId: string,
    homeworkId: string
  ): Promise<ParentHomeworkTrackingDTO | null> {
    const found = this.store.homeworkTracking.get(`${schoolId}:${studentId}:${homeworkId}`);
    return found ? structuredClone(found) : null;
  }

  // --- Phase 3C: Grading Config, Assessments, Marks, History, Corrections & Report Cards ---

  async getGradingConfig(
    schoolId: string,
    academicYearId: string
  ): Promise<GradingConfigDTO | null> {
    const found = this.store.gradingConfigs.get(`${schoolId}:${academicYearId}`);
    return found ? structuredClone(found) : null;
  }

  async saveGradingConfigAtomic(
    config: GradingConfigDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<GradingConfigDTO>> {
    this.store.gradingConfigs.set(
      `${config.schoolId}:${config.academicYearId}`,
      structuredClone(config)
    );
    await this.appendAuditLog(audit);
    return { ok: true, value: structuredClone(config) };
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
    const classSet = params.classIds ? new Set(params.classIds) : null;
    const rows: AssessmentDTO[] = [];
    for (const a of this.store.assessments.values()) {
      if (a.schoolId !== params.schoolId) continue;
      if (params.academicYearId && a.academicYearId !== params.academicYearId) continue;
      if (params.termId && a.termId !== params.termId) continue;
      if (params.classId && a.classId !== params.classId) continue;
      if (classSet && !classSet.has(a.classId)) continue;
      if (params.subjectId && a.subjectId !== params.subjectId) continue;
      if (params.teacherUid && a.teacherUid !== params.teacherUid) continue;
      if (params.status && a.status !== params.status) continue;
      rows.push(structuredClone(a));
    }
    return rows
      .sort((a, b) => b.assessmentDateIso.localeCompare(a.assessmentDateIso) || b.updatedAtIso.localeCompare(a.updatedAtIso))
      .slice(0, safeLimit);
  }

  async getAssessment(schoolId: string, assessmentId: string): Promise<AssessmentDTO | null> {
    const found = this.store.assessments.get(`${schoolId}:${assessmentId}`);
    return found ? structuredClone(found) : null;
  }

  async saveAssessmentAtomic(params: {
    assessment: AssessmentDTO;
    historyEntry: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<AssessmentDTO>> {
    this.store.assessments.set(
      `${params.assessment.schoolId}:${params.assessment.id}`,
      structuredClone(params.assessment)
    );
    this.store.assessmentHistory.unshift(structuredClone(params.historyEntry));
    await this.appendAuditLog(params.audit);
    return { ok: true, value: structuredClone(params.assessment) };
  }

  async listAssessmentHistory(
    schoolId: string,
    assessmentId: string,
    limit = 60
  ): Promise<AssessmentHistoryEntryDTO[]> {
    const safeLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE);
    return this.store.assessmentHistory
      .filter((h) => h.schoolId === schoolId && h.assessmentId === assessmentId)
      .sort((a, b) => b.version - a.version || b.createdAtIso.localeCompare(a.createdAtIso))
      .slice(0, safeLimit)
      .map((h) => structuredClone(h));
  }

  async listMarksForAssessment(
    schoolId: string,
    assessmentId: string
  ): Promise<AssessmentMarkEntryDTO[]> {
    const prefix = `${schoolId}:${assessmentId}:`;
    const rows: AssessmentMarkEntryDTO[] = [];
    for (const [k, v] of this.store.assessmentMarks.entries()) {
      if (k.startsWith(prefix)) rows.push(structuredClone(v));
    }
    return rows.sort((a, b) => a.rollNumber - b.rollNumber || a.studentName.localeCompare(b.studentName));
  }

  async listMarksForStudent(
    schoolId: string,
    studentId: string
  ): Promise<AssessmentMarkEntryDTO[]> {
    const rows: AssessmentMarkEntryDTO[] = [];
    for (const v of this.store.assessmentMarks.values()) {
      if (v.schoolId === schoolId && v.studentId === studentId) {
        rows.push(structuredClone(v));
      }
    }
    return rows.sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
  }

  async saveAssessmentMarksAtomic(params: {
    assessment: AssessmentDTO;
    entries: AssessmentMarkEntryDTO[];
    historyEntry: AssessmentHistoryEntryDTO;
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<AssessmentDTO>> {
    for (const entry of params.entries) {
      this.store.assessmentMarks.set(
        `${params.assessment.schoolId}:${params.assessment.id}:${entry.studentId}`,
        structuredClone(entry)
      );
    }
    this.store.assessments.set(
      `${params.assessment.schoolId}:${params.assessment.id}`,
      structuredClone(params.assessment)
    );
    this.store.assessmentHistory.unshift(structuredClone(params.historyEntry));
    await this.appendAuditLog(params.audit);
    return { ok: true, value: structuredClone(params.assessment) };
  }

  async createResultCorrectionAtomic(
    request: ResultCorrectionRequestDTO,
    audit: AuditLogWithTimestamp
  ): Promise<AtomicOutcome<ResultCorrectionRequestDTO>> {
    this.store.resultCorrections.set(
      `${request.schoolId}:${request.id}`,
      structuredClone(request)
    );
    await this.appendAuditLog(audit);
    return { ok: true, value: structuredClone(request) };
  }

  async getResultCorrection(
    schoolId: string,
    requestId: string
  ): Promise<ResultCorrectionRequestDTO | null> {
    const found = this.store.resultCorrections.get(`${schoolId}:${requestId}`);
    return found ? structuredClone(found) : null;
  }

  async listResultCorrections(params: {
    schoolId: string;
    status?: CorrectionRequestStatus;
    requestedByUid?: string;
    limit?: number;
  }): Promise<ResultCorrectionRequestDTO[]> {
    const safeLimit = Math.min(Math.max(1, params.limit ?? 100), MAX_PAGE_SIZE);
    const rows: ResultCorrectionRequestDTO[] = [];
    for (const r of this.store.resultCorrections.values()) {
      if (r.schoolId !== params.schoolId) continue;
      if (params.status && r.status !== params.status) continue;
      if (params.requestedByUid && r.requestedByUid !== params.requestedByUid) continue;
      rows.push(structuredClone(r));
    }
    return rows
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
    this.store.resultCorrections.set(
      `${params.request.schoolId}:${params.request.id}`,
      structuredClone(params.request)
    );
    if (params.updatedMark) {
      this.store.assessmentMarks.set(
        `${params.request.schoolId}:${params.updatedMark.assessmentId}:${params.updatedMark.studentId}`,
        structuredClone(params.updatedMark)
      );
    }
    if (params.updatedAssessment) {
      this.store.assessments.set(
        `${params.request.schoolId}:${params.updatedAssessment.id}`,
        structuredClone(params.updatedAssessment)
      );
    }
    if (params.historyEntry) {
      this.store.assessmentHistory.unshift(structuredClone(params.historyEntry));
    }
    await this.appendAuditLog(params.audit);
    return { ok: true, value: structuredClone(params.request) };
  }

  async saveReportCardAtomic(params: {
    reportCard: ReportCardDTO;
    pdfBytes?: Buffer;
    supersededIds?: string[];
    audit: AuditLogWithTimestamp;
  }): Promise<AtomicOutcome<ReportCardDTO>> {
    if (params.supersededIds) {
      for (const oldId of params.supersededIds) {
        const key = `${params.reportCard.schoolId}:${oldId}`;
        const existing = this.store.reportCards.get(key);
        if (existing && existing.status === 'published') {
          this.store.reportCards.set(key, { ...existing, status: 'superseded' });
        }
      }
    }
    this.store.reportCards.set(
      `${params.reportCard.schoolId}:${params.reportCard.id}`,
      structuredClone(params.reportCard)
    );
    if (params.pdfBytes) {
      this.store.reportCardBlobs.set(
        `${params.reportCard.schoolId}:${params.reportCard.id}`,
        Buffer.from(params.pdfBytes)
      );
    }
    await this.appendAuditLog(params.audit);
    return { ok: true, value: structuredClone(params.reportCard) };
  }

  async getReportCard(schoolId: string, reportCardId: string): Promise<ReportCardDTO | null> {
    const found = this.store.reportCards.get(`${schoolId}:${reportCardId}`);
    return found ? structuredClone(found) : null;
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
    const idSet = params.studentIds ? new Set(params.studentIds) : null;
    const rows: ReportCardDTO[] = [];
    for (const rc of this.store.reportCards.values()) {
      if (rc.schoolId !== params.schoolId) continue;
      if (params.classId && rc.classId !== params.classId) continue;
      if (params.termId && rc.termId !== params.termId) continue;
      if (params.studentId && rc.studentId !== params.studentId) continue;
      if (idSet && !idSet.has(rc.studentId)) continue;
      if (params.status && rc.status !== params.status) continue;
      rows.push(structuredClone(rc));
    }
    return rows
      .sort((a, b) => b.generatedAtIso.localeCompare(a.generatedAtIso) || a.rollNumber - b.rollNumber)
      .slice(0, safeLimit);
  }

  async getReportCardPdfBlob(schoolId: string, reportCardId: string): Promise<Buffer | null> {
    const buf = this.store.reportCardBlobs.get(`${schoolId}:${reportCardId}`);
    return buf ? Buffer.from(buf) : null;
  }
}
