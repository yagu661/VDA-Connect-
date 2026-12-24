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

## Implementation Status Matrix
- **Implemented (Phase 2B)**: Firebase Admin SDK init & production fail-closed checks, `FirestoreAuthRepository`, chunked atomic imports (`IMPORT_CHUNK_SIZE=50`), O(batch) lock lookups, `studentUsernameLocks`, cursor-paginated admin routes (`/api/admin/students`, `/api/admin/staff`, `/api/admin/audit-logs`), multi-parent linking APIs, `firebase/firestore.indexes.json` composite indexes, server-only Firestore rules for all lock/auth collections, hardened `HttpOnly; Secure; SameSite=None; Partitioned` cookies + CSRF checks, and Firestore Emulator tests (including 5,000 synthetic students).
- **Documented only**: Scheduled TTL cleanup job for expired sessions/challenges, async background import worker queue, and Phase 3+ scaling designs (attendance, notices, homework, timetables, results).
- **Still needs testing before production**: Live Firebase project deployment & deployed composite index verification, real network/latency/cold-start load testing (5,000 concurrent logins/searches — emulator timings do NOT equal production contention or billable latency), live TRAI DLT SMS delivery, App Check enforcement, written school authorization, and DPDP legal review.

## Scope Boundary
Phase 2B covers persistent authentication storage, backend reliability, and foundational 5,000-student scaling primitives only. Live SMS delivery, production Firebase deployment, real student onboarding, attendance, homework, fees, messaging, and push notifications remain deferred.
