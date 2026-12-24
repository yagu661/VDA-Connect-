import crypto from 'crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { DEMO_SCHOOL, DEMO_STUDENTS } from '../packages/synthetic-data';
import {
  maskIndianMobile,
  normalizeIndianMobile,
  toIndianE164,
} from '../packages/business-logic';
import type { AuditLogEntry, StudentCredentialMeta } from '../packages/types';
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
  DEMO_SECONDARY_SCHOOL_ID,
  DEMO_SYNTHETIC_PARENT_MOBILE,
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
      const updated: StoredUserAccount = { ...target };

      if (input.patch.role !== undefined) updated.role = input.patch.role;
      if (input.patch.isActive !== undefined) updated.isActive = input.patch.isActive;
      if (input.patch.displayName !== undefined) {
        updated.displayName = input.patch.displayName;
        updated.firstName = input.patch.firstName ?? deriveFirstName(input.patch.displayName);
      }
      if (input.patch.department !== undefined) updated.department = input.patch.department;

      const shouldRevoke = prevRole !== updated.role || prevActive !== updated.isActive;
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
            prevActive && !updated.isActive
              ? 'Deactivated staff account'
              : prevRole !== updated.role
              ? 'Updated staff role'
              : 'Updated staff account',
          entityType: prevActive !== updated.isActive ? 'account_status' : 'role',
          timestampLabel: input.auditTimestampLabel,
          summary: `${updated.displayName} (${updated.email || updated.uid}): role ${prevRole} → ${updated.role}, active ${prevActive} → ${updated.isActive}.`,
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

    // Step 3: Finalize completed import job and append audit log
    const completeNowMs = Date.now();
    const completeNowIso = new Date(completeNowMs).toISOString();
    const finalBatch = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(batchRef);
      const latest = snap.exists ? (snap.data() as StoredImportBatch) : currentBatch;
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
      return done;
    });

    return {
      ok: true,
      value: {
        batch: finalBatch,
        linkedParentsCount: finalBatch.linkedParentsCount,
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
      const meta: StudentCredentialMeta = {
        studentId: student.studentId,
        schoolId: student.schoolId,
        username: student.username.toLowerCase(),
        passwordHashAlgorithm: 'scrypt',
        studentCanChangePassword: false,
        parentManagedOnly: true,
        resetCount: (prevMeta?.resetCount ?? 0) + 1,
        lastResetAtIso: input.nowIso,
        lastResetByUid: input.actorUid,
        updatedAtIso: input.nowIso,
      };
      tx.set(metaRef, stripUndefined({ ...meta }));

      tx.set(
        this.auditLogRef(input.actorSchoolId, input.auditLogId),
        stripUndefined({
          id: input.auditLogId,
          schoolId: input.actorSchoolId,
          actorRole: input.actorRole,
          actorName: input.actorName,
          action: 'Reset linked student password',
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
        username: 'riya.das.0011',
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
}
