# VDA Connect — Database & Multi-School Schema Plan

Every tenant record sits beneath `/schools/{schoolId}/...` (or carries an immutable `schoolId` field) so records from different schools can never mix.

## Top-Level Server-Only Authentication Collections (Phase 2B)
Client SDK access is explicitly denied (`allow read, write: if false;`) on all of these collections. Only the backend Firebase Admin SDK reads/writes them:

1. `/authSessions/{tokenHash}` — Hashed opaque session tokens (`uid`, `schoolId`, `role`, `tokenVersion`, `createdAtMs`, `expiresAtMs`).
2. `/authRegistrationTokens/{tokenHash}` — Short-lived single-use post-OTP tokens (`schoolId`, `purpose`, `mobileBlindIndex`, `expiresAtMs`, `consumed`).
3. `/authChallenges/{challengeId}` — OTP challenge records (`schoolId`, `purpose`, `mobileBlindIndex`, `isEligibleTarget`, salted `scrypt` `otpHash`, AES-256-GCM+AAD `encryptedMobileDestination`, attempt/resend counters, expiry, `consumed`). Secrets are wiped on consume/expiry/lockout.
4. `/authRateLimits/{sha256(bucketKey)}` — Fixed-window atomic rate-limit counters (`count`, `windowStartMs`, `updatedAtMs`).
5. `/authFailedLogins/{sha256(lockKey)}` — Failed login counters and temporary lockouts (`count`, `lockedUntilMs`, `updatedAtMs`).
6. `/authUserDirectory/{uid}` — Lightweight pointer (`schoolId`, `role`, `updatedAtMs`) enabling O(1) school-scoped user lookups by `uid`.

## School-Scoped Subcollections (`/schools/{schoolId}/...`)
1. `schools/{schoolId}` — School metadata, academic years, timezone, branding asset paths.
2. `users/{uid}` — Account records and roles (`super_admin`, `school_admin`, `teacher`, `student`, `parent`, `accountant`), salted `scrypt` `passwordHash`, `isActive`, `tokenVersion`, `mobileBlindIndex` (parents), `username` (students), `email` (staff).
3. `students/{studentId}` — School-issued admission code (`admissionCode`, `admissionCodeLower`), generated username, normalized search field (`displayNameLower`), class/section (`classId`, `sectionName`, `rollNumber`, `academicYear`), `parentMobileBlindIndex`, masked mobile, and linkage to `userId`.
4. `admissionMobileIndex/{mobileBlindIndex}` *(server-only)* — Maps school-scoped blind mobile index to eligible `studentIds[]` for O(1) transactional eligibility lookups.
5. `parentMobileLocks/{mobileBlindIndex}` *(server-only)* — Atomic uniqueness lock preventing concurrent duplicate parent registrations per `(schoolId, mobileBlindIndex)`.
6. `staffEmailLocks/{sha256(emailLower)}` *(server-only)* — Atomic uniqueness lock preventing duplicate staff emails per school.
7. `admissionCodeLocks/{sha256(admissionCodeLower)}` *(server-only)* — Atomic uniqueness lock preventing duplicate admission IDs during concurrent roster imports and enabling O(batch) `db.getAll` import validation.
8. `studentUsernameLocks/{sha256(usernameLower)}` *(server-only)* — Atomic uniqueness lock preventing duplicate student usernames and enabling O(1) student login lookups.
9. `bootstrapLock/initial` *(server-only)* — Atomic one-time lock sealing initial `school_admin` setup per school.
10. `studentCredentialMeta/{studentId}` *(server-only)* — Non-secret password policy metadata (`resetCount`, `lastResetAtIso`, `parentManagedOnly: true`).
11. `parentChildLinks/{parentUid}_{studentId}` — School-approved **many-to-many** parent-to-student relationship documents supporting both multiple children per parent and multiple verified parents (e.g., mother + father with distinct mobiles) per student (`verificationStatus: 'school_approved' | 'pending_review'`). Server-write only.
12. `importBatches/{batchId}` — Persistent, school-scoped resumable import job metadata (`contentFingerprint`, `status`, `totalRows`, `totalChunks`, `importedCount`, `failedRowsCount`, `remainingRowsCount`, `committedChunks`, `lastCommittedChunkIndex`, `currentChunkIndex`, processing lease, timestamps, and error metadata — no student PII; admin read, server write). Nested `importBatches/{batchId}/chunks/{chunkIndex}` *(server-only)* stores atomic per-chunk completion checkpoints (`rowStartIndex`, `rowEndIndex`, `rowCount`, deterministic `rowIds`, `contentFingerprint`, `committedAtIso`).
13. `teachers` & `teacherAssignments` — Active teacher-to-class assignments (`/schools/{schoolId}/teacherAssignments/{teacherUid}_{classId}`), managed exclusively by backend/Admin SDK.
14. `classes`, `sections`, `subjects`, `academicYears`, `timetables` *(Phase 3+).*
15. `attendance` — Daily roll-call documents with immutable identity fields, no deletes, required `correctionReason` on updates, and assigned-teacher write scoping *(Phase 3+).*
16. `homework`, `exams`, `results`, `fees`, `payments`, `receipts`, `notices`, `notifications` *(Phase 3+).*
17. `auditLogs/{logId}` — Append-only audit trail indexed by `(createdAtMs DESC)` and `(entityType ASC, createdAtMs DESC)` for auth events, bootstrap claims, credential resets, imports, multi-parent links, and role changes.

## Composite Indexes (`firebase/firestore.indexes.json`)
- **`students`**: `(classId, sectionName, rollNumber)`, `(academicYear, classId, rollNumber)`, `(academicYear, classId, sectionName, rollNumber)`, `(classId, displayNameLower)`, `(academicYear, displayNameLower)`, `(academicYear, classId, displayNameLower)`, `(academicYear, admissionCodeLower)`.
- **`users`**: `(role, createdAtIso DESC)`, `(role, isActive, createdAtIso DESC)`, `(role, email)`, `(role, username)`.
- **`parentChildLinks`**: `(parentUid, verificationStatus, approvedAt DESC)`, `(studentId, verificationStatus)`.
- **`authSessions`**: `(uid, schoolId, expiresAtMs)`.
- **`auditLogs`**: `(entityType, createdAtMs DESC)`.
- **Phase 3+ reserved indexes**: `notifications`, `homework`, `exams`, `attendance`, `teacherAssignments`, `results`.
