import crypto from 'crypto';
import type { AuditLogEntry, StudentCredentialMeta } from '../packages/types';
import {
  DEFAULT_PAGE_SIZE,
  IMPORT_CHUNK_SIZE,
  IMPORT_LEASE_TTL_MS,
  MAX_PAGE_SIZE,
  type AtomicFailure,
  type AtomicOutcome,
  type AtomicResult,
  type AuditLogPageQuery,
  type AuditLogWithTimestamp,
  type AuthRepository,
  type ClaimInitialAdminInput,
  type CommitStudentImportInput,
  type CommitStudentImportOutput,
  type CompleteParentRegistrationInput,
  type CompleteParentRegistrationOutput,
  type CompletePasswordResetInput,
  type CreateStaffAccountInput,
  type ExistingAdmissionLockSummary,
  type FailedLoginRecord,
  type ImportJobFailureDetails,
  type LinkParentToStudentInput,
  type PageResult,
  type ParentChildLinkRecord,
  type ResetStudentPasswordInput,
  type ResetStudentPasswordOutput,
  type StaffPageQuery,
  type StudentPageQuery,
  type UpdateStaffAccountInput,
} from './authRepository';
import {
  createSeededAuthStore,
  type AuthDataStore,
  type StoredImportBatch,
  type StoredImportChunk,
  type StoredOtpChallenge,
  type StoredRegistrationToken,
  type StoredSchoolRecord,
  type StoredSessionRecord,
  type StoredStudentAdmission,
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

    if (input.patch.role !== undefined) target.role = input.patch.role;
    if (input.patch.isActive !== undefined) target.isActive = input.patch.isActive;
    if (input.patch.displayName !== undefined) {
      target.displayName = input.patch.displayName;
      target.firstName = input.patch.firstName ?? deriveFirstName(input.patch.displayName);
    }
    if (input.patch.department !== undefined) target.department = input.patch.department;

    if (prevRole !== target.role || prevActive !== target.isActive) {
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
        prevActive && !target.isActive
          ? 'Deactivated staff account'
          : prevRole !== target.role
          ? 'Updated staff role'
          : 'Updated staff account',
      entityType: prevActive !== target.isActive ? 'account_status' : 'role',
      timestampLabel: input.auditTimestampLabel,
      summary: `${target.displayName} (${target.email || target.uid}): role ${prevRole} → ${target.role}, active ${prevActive} → ${target.isActive}.`,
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
    const meta: StudentCredentialMeta = {
      studentId: student.studentId,
      schoolId: student.schoolId,
      username: student.username,
      passwordHashAlgorithm: 'scrypt',
      studentCanChangePassword: false,
      parentManagedOnly: true,
      resetCount: (prevMeta?.resetCount ?? 0) + 1,
      lastResetAtIso: input.nowIso,
      lastResetByUid: input.actorUid,
      updatedAtIso: input.nowIso,
    };
    this.store.studentCredentialMeta.set(student.studentId, meta);

    this.store.auditLogs.unshift({
      id: input.auditLogId,
      schoolId: input.actorSchoolId,
      actorRole: input.actorRole,
      actorName: input.actorName,
      action: 'Reset linked student password',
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
}
