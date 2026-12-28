# VDA Connect — Phase 2A/2B Authentication Architecture

## Why Phone-OTP + Password Requires a Hybrid Backend Architecture
Firebase Phone Authentication (`signInWithPhoneNumber`) issues a passwordless phone credential and does **not** natively support signing in afterward with `mobileNumber + password`. To deliver the exact VDA Connect parent experience safely without storing plaintext OTPs or passwords, Phase 2A/2B implements a **server-verified hybrid authentication architecture** backed by **persistent Firestore transactions via the Firebase Admin SDK**.

## Authentication Flow & Security Primitives
1. **Enumeration-Safe Eligibility Check**
   - Parent submits `schoolId` and 10-digit Indian mobile number (`+91`).
   - Backend normalizes to E.164 and computes a keyed **HMAC-SHA256 blind index** (`schoolId::+91XXXXXXXXXX`) using `AUTH_PHONE_INDEX_SECRET`.
   - Lookup runs strictly against school-scoped official admission records (`/schools/{schoolId}/admissionMobileIndex/{mobileHash}` — server-only, client read/write denied).
   - Responses are uniform whether or not the mobile exists, preventing arbitrary number probing.

2. **Provider-Agnostic OTP Delivery & Verification**
   - Generates a CSPRNG 6-digit OTP (`crypto.randomInt`), stores ONLY a **salted `scrypt` hash** (`N=16384, r=8, p=1`), never plaintext.
   - For OTP resends, stores the verified E.164 destination strictly as an **AES-256-GCM authenticated ciphertext** (`AUTH_OTP_ENCRYPTION_KEY`) bound via AAD to `(schoolId, challengeId, purpose)`—never a plaintext number and never a placeholder sent to an SMS gateway. Both `otpHash` and `encryptedMobileDestination` are wiped immediately when a challenge is verified, expired, or locked out.
   - Enforces: 5-minute TTL (checked in-app, never relying solely on Firestore TTL), max 5 verification attempts (challenge consumed on exhaustion), 60-second resend cooldown, max 3 resends, and atomic per-IP + per-mobile rate limiting.
   - Uses an explicit `SmsOtpProvider` adapter (`server/smsProvider.ts`). When `SMS_PROVIDER` / `SMS_API_KEY` / DLT template env vars are absent, the server reports `provider_not_configured` honestly instead of simulating real SMS delivery.

3. **Password Creation, Atomic Locking & Verified Child Linking**
   - Successful OTP verification runs inside a Firestore transaction to consume the challenge, wipe secrets, and issue a short-lived (10 min), single-use opaque `registrationToken` (stored hashed via HMAC-SHA256 in `/authRegistrationTokens/{tokenHash}`).
   - Completing registration runs atomically: verifies token, checks `/schools/{schoolId}/parentMobileLocks/{mobileHash}` to prevent concurrent duplicate parent accounts, creates the `parent` account with a salted `scrypt` hash, provisions missing student accounts (CSPRNG scrypt-hashed passwords), writes `school_approved` `parentChildLinks`, issues a persistent hashed session, and appends an immutable `auditLogs` entry.

4. **Persistent Sessions, Cookie Hardening & Revocation**
   - Opaque random session tokens are stored **hashed** in `/authSessions/{tokenHash}` alongside `uid`, `schoolId`, `role`, `tokenVersion`, `createdAtMs`, and `expiresAtMs`.
   - Sessions survive server restarts when running against Firestore or Firestore Emulator.
   - Emitted via `HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=28800` cookie (`vda_session`) for iframe-compatible browser sessions, with `Origin` vs `X-Forwarded-Host`/`Host` or `X-Requested-With: VDA-Connect` CSRF enforcement on cookie-authenticated mutations.
   - Explicit `Authorization: Bearer` tokens remain supported for mobile/API/test clients.
   - Tokens are **never** stored in `localStorage` or `sessionStorage`.
   - Logout deletes the session document; password resets, role changes, and deactivations atomically increment `tokenVersion` and purge user sessions.

5. **Independent Student Accounts & Parent-Only Password Resets**
   - Students are provisioned exclusively from school-authorized records (never public signup).
   - Initial passwords are generated with CSPRNG (14 chars, policy-compliant) and stored strictly as salted `scrypt` hashes.
   - Students cannot change or reset their own password (`403 STUDENT_PASSWORD_LOCKED`).
   - Only the authenticated, `school_approved` linked parent in the same `schoolId` may trigger a student password reset. Reset runs in a Firestore transaction, increments `tokenVersion` (immediately revoking prior student sessions), records an audit log entry, and returns the new password **once**.

6. **Admin Account Tools & Atomic CSV / XLSX Imports**
   - Roles preserved: `super_admin`, `school_admin`, `teacher`, `student`, `parent`, `accountant`.
   - One-time initial admin bootstrap is locked atomically via `/schools/{schoolId}/bootstrapLock/initial`.
   - Staff emails are uniquely locked per school via `/schools/{schoolId}/staffEmailLocks/{sha256(emailLower)}`.
   - Roster importer supports `.csv` and `.xlsx` (`read-excel-file/node`, max 5 MB / 1,000 rows, ZIP signature verification, formula-injection neutralization), performs dry-run validation, and commits atomically with `/schools/{schoolId}/admissionCodeLocks/{sha256(admissionCodeLower)}`.

## Phase 2B Persistence & Production Fail-Closed Separation
- **`server/firebaseAdmin.ts`**: Centralized Firebase Admin SDK initialization supporting service-account env vars, `FIREBASE_USE_ADC=true`, and local `FIRESTORE_EMULATOR_HOST` (strictly forbidden in production).
- **`server/authRepository.ts`**: Async atomic repository contract.
- **`server/firestoreAuthRepository.ts`**: Production-grade transactional Firestore implementation.
- **`server/inMemoryAuthRepository.ts`**: Non-persistent preview/unit-test adapter; throws immediately when `NODE_ENV=production`.
- **Production fail-closed startup**: When `NODE_ENV=production`, startup halts with exit code 1 if `AUTH_STORAGE_MODE=memory`, `FIRESTORE_EMULATOR_HOST`, missing/placeholder Firebase Admin credentials, or missing/weak/placeholder `AUTH_PHONE_INDEX_SECRET`, `AUTH_SESSION_SECRET`, or `AUTH_OTP_ENCRYPTION_KEY` are detected. Ephemeral key fallbacks are strictly forbidden in production.

## 5,000-Student Capacity, Pagination & Concurrency Architecture (Phase 2B)
- **Full-school & multi-tenant readiness**: All collections remain tenant-scoped under `/schools/{schoolId}/...` with no hardcoded cap below 5,000+ students. `parentChildLinks/{parentUid}_{studentId}` supports **many-to-many** relationships (multiple verified parents linked to the same student, and multiple children linked to one parent). `parentMobileLocks/{mobileHash}` keeps one parent account per verified mobile number per school.
- **Cursor pagination (zero unbounded reads)**:
  - `GET /api/admin/students` (`schoolId`, `classId`, `sectionName`, `academicYear`, `search`, `searchField=name|admissionCode`, `limit` default 25 / max 100, `cursor`). Internal `parentMobileBlindIndex` hashes are stripped before response.
  - `GET /api/admin/staff` (`schoolId`, `role`, `isActive`, `limit`, `cursor`).
  - `GET /api/admin/audit-logs` (`schoolId`, `entityType`, `limit`, `cursor`).
  - `POST /api/admin/parent-links` & `GET /api/admin/students/:studentId/parents` (admin-only, `schoolId`-scoped multi-parent link management).
  - `GET /api/admin/students/imports`, `GET /api/admin/students/imports/:importId`, and `POST /api/admin/students/import/:importId/resume` (admin-only, `schoolId`-scoped resumable import job inspection and recovery).
- **O(batch) uniqueness checks & resumable chunked atomic imports**:
  - Import validation and commit replace full-collection scans with `db.getAll` lookups in chunks of 100 against `admissionCodeLocks` and `studentUsernameLocks`.
  - Commits execute in chunked Firestore transactions of `IMPORT_CHUNK_SIZE = 50` rows (<= 402 writes max per transaction including `chunks/{chunkIndex}` and `importBatches/{batchId}`, safely below Firestore's 500-operation ceiling).
  - Each import job stores a deterministic SHA-256 `contentFingerprint`, row counts (`totalRows`, `importedCount`, `failedRowsCount`, `remainingRowsCount`), committed chunk indices, `status` (`pending | processing | partially_completed | completed | failed`), timestamps, and error codes/row numbers — with **no student PII** in metadata.
  - A 60-second atomic processing lease prevents concurrent resume calls from processing the same chunk twice (`409 IMPORT_IN_PROGRESS`). Reusing an import ID with modified file contents is rejected (`409 IMPORT_FINGERPRINT_MISMATCH`), and already committed chunk checkpoints are skipped idempotently across restarts.
  - Single HTTP uploads remain capped at `MAX_IMPORT_ROWS = 1000` (5 MB max) so onboarding 5,000 students runs cleanly in 5 × 1,000-row batches without blocking the Node.js event loop on synchronous `scrypt` hashing.
- **Avoiding single-document write hotspots**:
  - Phase 2B avoids global counters, single-document user registries, and single-document rate-limit buckets. Sessions (`/authSessions/{tokenHash}`), challenges (`/authChallenges/{id}`), rate limits (`/authRateLimits/{sha256(bucketKey)}`), failed logins (`/authFailedLogins/{sha256(lockKey)}`), and lock documents are partitioned per user/token/mobile/email/admission code.
- **O(1) login lookups**:
  - Parents resolve via `parentMobileLocks/{mobileBlindIndex}`.
  - Staff resolve via `staffEmailLocks/{sha256(emailLower)}`.
  - Students resolve via `studentUsernameLocks/{sha256(usernameLower)}` (with query fallback).

## Documented Only — Deferred Phase 3+ Concurrency Considerations
The following modules are **not implemented in Phase 2B**; when built in Phase 3+, they must follow these non-hotspot patterns:
- **Daily attendance**: Store one document per `(classId, dateIso, studentId)` (or per-class session doc without overwriting unrelated classes) so morning roll call across 80–120 sections does not contend on a single school document.
- **Notices & homework publication**: Store immutable notice/homework docs with `classId` / `audience` targeting and paginated queries instead of embedding arrays into a single feed document. Use server-side fan-out queues for push notifications.
- **Timetables & published results**: Serve read-heavy class timetables and published result cards via immutable documents / cached CDN endpoints with composite indexes (`studentId + isPublished`).
- **Bulk onboarding workers**: For 5,000+ row single-file uploads, introduce an asynchronous background job queue so HTTP requests do not wait on thousands of `scrypt` derivations.

## Phase 2C — School Administration, Student Lifecycle & Dual Auth Portal
- **Dual Parent + Student Authentication**: Preserves independent login for both verified parents and provisioned students. Student accounts are provisioned with unusable CSPRNG `scrypt` hashes (`initialCredentialIssued: false`, zero plaintext at rest) until a currently `school_approved` linked parent generates/resets a one-time password shown once in memory. Students may read `GET /api/student/profile` but cannot change or reset their own password (`403`).
- **Server-Derived Tenant & Role Scoping**: `AuthService.resolveAuthorizedSchoolId(actor, requestedSchoolId)` derives tenant scope from the verified session. Non-`super_admin` mismatches return `403 CROSS_SCHOOL_DENIED`; client-supplied roles and `schoolId` values are never trusted.
- **Hotspot-Free Class Counts**: Class/section documents avoid mutable single-document `studentCount` counters. Exact active enrollment counts are computed via Firestore indexed `.count().get()` aggregation on `(academicYear, enrollmentStatus, classId, sectionName)` with a 30-second in-memory cache invalidated on student/import/class mutations.
- **Student Record Integrity & Lifecycle**: Official edits require `correctionReason`, support `idempotencyKey`, atomically swap uniqueness locks (`admissionCodeLocks`, `studentUsernameLocks`, `admissionMobileIndex`), append immutable `studentHistory` events, and log to `auditLogs`. Transfers/withdrawals revoke active student sessions, block login (`401`), and block parent resets (`409 STUDENT_INACTIVE`). Bulk class reassignment is capped at 50 students per transaction.
- **Live Parent-Child Revocation**: Parent links support `verificationStatus: 'school_approved' | 'pending_review' | 'revoked'`. Revoked links are retained for audit history and immediately cut off reads and student credential resets.
- **Staff Lifecycle & Teacher Assignments**: Supports `accountStatus: 'active' | 'suspended' | 'deactivated'` with mandatory reasons for suspension/deactivation, immediate session invalidation, explicit session revocation (`POST /api/admin/staff/:uid/revoke-sessions`), and teacher class/subject assignments (`GET/PUT /api/admin/teachers/:uid/assignments`).

## Phase 2C-1 — Permanent `VDA-XXXXXX` Student Usernames & Academic Record Integrity
- **CSPRNG Non-Predictable Format**: Every newly provisioned student (single create and CSV/XLSX bulk import) receives a random `VDA-XXXXXX` username using `crypto.randomInt` over the 32-character unambiguous alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (excluding `I, O, 0, 1`, yielding > 1.07 billion combinations).
- **Collision-Free Allocation**: `allocateUniqueVdaUsernames` verifies candidates against both the in-batch set and `studentUsernameLocks` via batched lookups; `createStudent` retries up to 10 times on concurrent `DUPLICATE_USERNAME` lock collisions without ever overwriting an existing owner.
- **Immutability & Case-Insensitive Login**: Usernames are stored lowercased inside `studentUsernameLocks` and user records so both `VDA-R7K293` and `vda-r7k293` authenticate identically, formatted uppercase in API responses and UI. Attempting to modify a student's `username` via official student edits returns `400 USERNAME_IMMUTABLE`.
- **Archived Academic Year Protection**: Once an academic year reaches `archived`, all edits to the year itself, its classes/sections, and year-scoped subjects are blocked (`409 ACADEMIC_YEAR_ARCHIVED`).
- **School Branding & Academic Settings**: `logoUrl` strictly allows `https://` URLs or safe relative non-SVG paths (rejecting `javascript:`, `data:`, `vbscript:`, and `.svg`). `academicSettings` captures optional `schoolCode`, `gradingScale`, `workingDaysPerWeek`, and `defaultClassCapacity`.
- **Phase 2C-1 Security Hardening**: Direct client writes to `/schools/{schoolId}/users/{userId}` are denied (`allow write: if false;`); `/schools/{schoolId}/studentHistory/{eventId}` is the canonical school-scoped path (with legacy nested path default-denied); `createClass`/`updateClass` validate `classTeacherUid` (active teacher in same school) and duplicate grade+section names; `createSubject`/`updateSubject` validate `classIds[]` existence, school scope, matching `academicYearId`, and non-archived year locks both in `AuthService` and inside repository transactions; composite indexes match all `studentHistory`, `listStaffAccountsPaginated`, and `listStudentsPaginated` query shapes.

## Phase 2C-2 — Parent-Only Access, Lifecycle Hardening, Parent Operations & Teacher Workspace
- **Final Parent-Only Access Policy**: `INDEPENDENT_STUDENT_LOGIN_ENABLED` is locked to `false` in `packages/business-logic`. Students cannot log in (`POST /api/auth/login/student`), inspect self-profiles (`GET /api/student/profile`), change passwords, or have student passwords reset by parents (`POST /api/parent/students/:id/reset-password`) — all return `403 STUDENT_LOGIN_DISABLED`. Existing `student` session tokens are deleted and rejected during `authenticateToken`. Legacy student user records and permanent `VDA-XXXXXX` username locks are preserved safely without enabling login.
- **Graduated Student Lifecycle Enforcement**: Transitioning a student to `transferred`, `withdrawn`, or `graduated` atomically sets `isActive: false`, increments `tokenVersion`, deletes active sessions, preserves historical records & `studentHistory` events, and blocks `resetStudentPasswordAtomic` with `409 STUDENT_INACTIVE`. Parents retain read-only visibility with clear enrollment status indicators.
- **Academic Integrity & Class-Teacher Synchronization**: `replaceTeacherAssignmentsAtomic` validates active teacher status, unique `classId`, non-archived academic year, active class, case-insensitive section match, and active year/class-compatible subjects — and atomically synchronizes `classes.classTeacherUid` inside the same Firestore transaction. `createStudent`, `updateStudentOfficial`, and `reassignStudentsClass` validate student class/section/year bindings against active classes and non-archived years (`requireExistingClass: true` on bulk reassign and whenever explicit `classId` is supplied).
- **Parent Directory, Suspension & Link Approval**:
  - `GET /api/admin/parents` — Cursor-paginated, school-scoped parent directory (reusing existing `users` composite indexes; strips `passwordHash` and `mobileBlindIndex`).
  - `GET /api/admin/parents/:parentUid` — Parent profile and full linked-student history (approved, pending, revoked).
  - `PATCH /api/admin/parents/:parentUid` — Audited status lifecycle (`active | suspended | deactivated`); suspending/deactivating bumps `tokenVersion` and revokes all active sessions immediately.
  - `PATCH /api/admin/parent-links/:linkId/approve` — Atomically approves a `pending_review` same-school link to `school_approved` with `studentHistory` and `auditLogs` entries.
  - `GET /api/parent/children` — Enriched with safe read-only academic context (`classTeacherName` display name only with zero teacher email/mobile/uid leak, and `subjects: [{ name, code }]` mapped to `student.classId`).
- **Centralized Authorization Matrix & Strictly Scoped Read-Only Teacher Workspace**:
  - Documented in `docs/security/authorization-matrix.md` and enforced via `server/authorization.ts` (`assertTeacherRole`, `assertTeacherAssignedToClass`, `sanitizeTeacherStudentRow`).
  - `ROLE_PERMISSION_MATRIX.student` is `[]`; `ROLE_PERMISSION_MATRIX.teacher` grants `view_teacher_workspace` and `view_assigned_class_roster`.
  - Endpoints (strictly scoped to verified `actor.uid` and `actor.schoolId`; non-teachers return `403 TEACHER_ONLY`, unassigned or cross-school classes return `403 CLASS_ACCESS_DENIED`):
    - `GET /api/teacher/me/profile`
    - `GET /api/teacher/me/assignments`
    - `GET /api/teacher/classes/:classId`
    - `GET /api/teacher/classes/:classId/students` (strips parent PII, blind indexes, internal IDs, and exit/correction reasons).
  - Aligned with Firestore rule helper `isTeacherAssignedToClass(schoolId, classId)` using deterministic ID `${teacherUid}_${classId}`.

## Implementation Status Matrix
- **Implemented (Phase 2B/2C/2C-1/2C-2)**: Firebase Admin SDK init & production fail-closed checks, `FirestoreAuthRepository`, chunked resumable imports (`IMPORT_CHUNK_SIZE=50`) with admin history/inspect/resume UI, O(batch) lock lookups, parent-only access enforcement (`INDEPENDENT_STUDENT_LOGIN_ENABLED = false`), graduated student session revocation, school profile/academic years/classes/subjects CRUD with cross-entity validation & class-teacher sync, hotspot-free `.count()` aggregations, student record corrections/lifecycle/history/bulk reassignment, parent directory/status/link approval & enriched read-only child context, live parent-link revocation, staff status & teacher assignments, read-only teacher workspace & centralized authorization matrix, server-only Firestore rules, composite indexes, and unit/HTTP tests.
- **Documented only**: Scheduled TTL cleanup job for expired sessions/challenges, async background import worker queue, and Phase 3+ scaling designs (attendance, notices, homework, timetables, results).
- **Still needs testing before production**: Executing the 22 Firebase Emulator tests in CI (`npm run test:rules` via `.github/workflows/firebase-emulator-verify.yml` — Java 21 is unavailable in this local container), live Firebase project deployment & deployed composite index verification, real network/latency/cold-start load testing (5,000 concurrent logins/searches — emulator timings do NOT equal production contention or billable latency), live TRAI DLT SMS delivery, App Check enforcement, written school authorization, and DPDP legal review.

## Scope Boundary
Phase 2C-2 covers persistent authentication, parent-only access policy, school administration, academic structure, staff/teacher assignments, parent directory & link approvals, read-only teacher workspace, official student lifecycle management, and resumable roster imports only. Attendance, homework, fees, payments, messaging, push notifications, live SMS delivery, production deployment, and real student/parent PII remain deferred to Phase 3+.
