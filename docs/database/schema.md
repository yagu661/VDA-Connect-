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
1. `schools/{schoolId}` — School metadata, academic years, timezone, validated `logoUrl` (HTTPS or safe relative non-SVG path), and `academicSettings` (`schoolCode`, `gradingScale`, `workingDaysPerWeek`, `defaultClassCapacity`).
2. `users/{uid}` *(read: self/same-school admin; write: server-only)* — Account records and roles (`super_admin`, `school_admin`, `teacher`, `student`, `parent`, `accountant`), salted `scrypt` `passwordHash`, `isActive`, `accountStatus`, `tokenVersion`, `mobileBlindIndex` (parents), permanent lowercased `username` key for `VDA-XXXXXX` login (students), `email` (staff). All mutations execute strictly via trusted backend Admin SDK transactions to keep locks (`staffEmailLocks`, `studentUsernameLocks`, `parentMobileLocks`) and session revocation atomic.
3. `students/{studentId}` — School-issued admission code (`admissionCode`, `admissionCodeLower`), permanent CSPRNG `VDA-XXXXXX` username (stored lowercase for unique lock & case-insensitive login, displayed uppercase), normalized search field (`displayNameLower`), class/section (`classId`, `sectionName`, `rollNumber`, `academicYear`), `parentMobileBlindIndex`, masked mobile, and linkage to `userId`.
4. `admissionMobileIndex/{mobileBlindIndex}` *(server-only)* — Maps school-scoped blind mobile index to eligible `studentIds[]` for O(1) transactional eligibility lookups.
5. `parentMobileLocks/{mobileBlindIndex}` *(server-only)* — Atomic uniqueness lock preventing concurrent duplicate parent registrations per `(schoolId, mobileBlindIndex)`.
6. `staffEmailLocks/{sha256(emailLower)}` *(server-only)* — Atomic uniqueness lock preventing duplicate staff emails per school.
7. `admissionCodeLocks/{sha256(admissionCodeLower)}` *(server-only)* — Atomic uniqueness lock preventing duplicate admission IDs during concurrent roster imports and enabling O(batch) `db.getAll` import validation.
8. `studentUsernameLocks/{sha256(usernameLower)}` *(server-only)* — Atomic uniqueness lock preventing duplicate student usernames and enabling O(1) student login lookups.
9. `bootstrapLock/initial` *(server-only)* — Atomic one-time lock sealing initial `school_admin` setup per school.
10. `studentCredentialMeta/{studentId}` *(server-only)* — Non-secret password policy metadata (`resetCount`, `lastResetAtIso`, `parentManagedOnly: true`). Historical credential records are preserved safely while `INDEPENDENT_STUDENT_LOGIN_ENABLED = false` blocks all student logins and resets.
11. `parentChildLinks/{parentUid}_{studentId}` — School-approved **many-to-many** parent-to-student relationship documents supporting multiple children per parent and multiple verified parents per student (`verificationStatus: 'school_approved' | 'pending_review' | 'revoked'`, `approvedAt`, `revokedAtIso`, `revokedByUid`, `revokeReason`). Server-write only. Admin approval (`PATCH /api/admin/parent-links/:linkId/approve`) transitions `pending_review` to `school_approved` atomically with `studentHistory` and `auditLogs` entries.
12. `importBatches/{batchId}` — Persistent, school-scoped resumable import job metadata (`contentFingerprint`, `status`, `totalRows`, `totalChunks`, `importedCount`, `failedRowsCount`, `remainingRowsCount`, `committedChunks`, `lastCommittedChunkIndex`, `currentChunkIndex`, processing lease, timestamps, and error metadata — no student PII; admin read, server write). Nested `importBatches/{batchId}/chunks/{chunkIndex}` *(server-only)* stores atomic per-chunk completion checkpoints.
13. `teachers` & `teacherAssignments` — Active teacher-to-class/subject assignments (`/schools/{schoolId}/teacherAssignments/{teacherUid}_{classId}`), managed exclusively by backend/Admin SDK *(Phase 2C / 2C-2).* Atomic replacement validates active teacher status, unique `classId`, non-archived academic year, active class, matching section, and valid active subjects, and synchronizes `classes.classTeacherUid` inside the same transaction. Used directly by both `server/authorization.ts` and Firestore rule helper `isTeacherAssignedToClass(schoolId, classId)`.
14. `academicYears`, `classes`, `subjects` *(Phase 2C / 2C-1 / 2C-2 — server-write only, read by school members).* Archived academic years are strictly immutable (including metadata, linked classes, and year-scoped subjects). `classes` omits mutable `studentCount` fields; active counts use indexed `.count().get()` aggregations. `subjects` supports optional `academicYearId`, `classIds[]`, `isElective`, and `combinationGroup`. Student creation, correction, and bulk reassignment validate class/section/year bindings against active classes and non-archived years.
15. `studentHistory/{eventId}` *(canonical school-scoped path; Phase 2C — admin read, server write-only)* — Append-only audit & lifecycle event history (`created`, `profile_corrected`, `class_reassigned`, `transferred`, `withdrawn`, `graduated`, `reactivated`, `parent_linked`, `parent_revoked`, `credential_issued`, `credential_reset`) with `studentId`, `reason`, `changedFields`, `before`/`after` snapshots, and optional `idempotencyKey`. Stored directly under `/schools/{schoolId}/studentHistory/{eventId}` so multi-student bulk-reassignment idempotency queries stay strictly tenant-scoped without `collectionGroup` queries. The legacy nested path `students/{studentId}/studentHistory/{eventId}` is denied by default-deny.
16. `attendance`, `timetables`, `homework`, `exams`, `results`, `fees`, `payments`, `receipts`, `notices`, `notifications` *(Phase 3+).*
17. `auditLogs/{logId}` — Append-only audit trail indexed by `(createdAtMs DESC)` and `(entityType ASC, createdAtMs DESC)` for school settings, academic years, classes/subjects, student corrections/lifecycle, parent links, staff status/roles, credential resets, and imports.

## Composite Indexes (`firebase/firestore.indexes.json`)
- **`students`**: Complete coverage across every filter + sort combination produced by `listStudentsPaginated` (`academicYear`, `enrollmentStatus`, `classId`, `sectionName` × `displayNameLower`, `admissionCodeLower`, and `rollNumber` when `classId + sectionName` are set without search) plus `(academicYear, enrollmentStatus, classId, sectionName)` for `.count()` headcount aggregations and `(academicYear, classId, rollNumber)`.
- **`studentHistory`**: `(studentId, createdAtMs DESC)`, `(studentId, idempotencyKey)`.
- **`classes`**: `(academicYearId, isActive, displayName)`.
- **`subjects`**: `(academicYearId, isActive, name)`.
- **`users`**: `(role, createdAtIso DESC)`, `(role, isActive, createdAtIso DESC)`, `(role, accountStatus, createdAtIso DESC)`, `(role, isActive, accountStatus, createdAtIso DESC)`, `(role, email)`, `(role, username)`.
- **`parentChildLinks`**: `(parentUid, verificationStatus, approvedAt DESC)`, `(studentId, verificationStatus)`, `(studentId, linkedAtIso DESC)`. (Admin `listAllLinksForParent` uses single-field equality `parentUid == ...`; zero new composite indexes required in Phase 2C-2.)
- **`teacherAssignments`**: `(teacherUid, isActive)`, `(academicYearId, classId, isActive)`.
- **`authSessions`**: `(uid, schoolId, expiresAtMs)`.
- **`auditLogs`**: `(entityType, createdAtMs DESC)`.
- **Phase 3+ reserved indexes**: `notifications`, `homework`, `exams`, `attendance`, `results`.
