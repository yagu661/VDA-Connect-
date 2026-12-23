# VDA Connect — Phase 2A Authentication Architecture

## Why Phone-OTP + Password Requires a Hybrid Backend Architecture
Firebase Phone Authentication (`signInWithPhoneNumber`) issues a passwordless phone credential and does **not** natively support signing in afterward with `mobileNumber + password`. To deliver the exact VDA Connect parent experience safely without storing plaintext OTPs or passwords, Phase 2A implements a **server-verified hybrid authentication architecture**:

1. **Enumeration-Safe Eligibility Check**
   - Parent submits `schoolId` and 10-digit Indian mobile number (`+91`).
   - Backend normalizes to E.164 and computes a keyed **HMAC-SHA256 blind index** (`schoolId::+91XXXXXXXXXX`) using `AUTH_PHONE_INDEX_SECRET`.
   - Lookup runs strictly against school-scoped official admission records (`admissionMobileIndex` — server-only, client read/write denied).
   - Responses are uniform whether or not the mobile exists, preventing arbitrary number probing.

2. **Provider-Agnostic OTP Delivery & Verification**
   - Generates a CSPRNG 6-digit OTP (`crypto.randomInt`), stores ONLY a **salted `scrypt` hash** (`N=16384, r=8, p=1`), never plaintext.
   - For OTP resends, stores the verified E.164 destination strictly as an **AES-256-GCM authenticated ciphertext** (`AUTH_OTP_ENCRYPTION_KEY`) bound via AAD to `(schoolId, challengeId, purpose)`—never a plaintext number and never a placeholder sent to an SMS gateway. Both `otpHash` and `encryptedMobileDestination` are wiped immediately when a challenge is verified, expired, or locked out.
   - Enforces: 5-minute TTL, max 5 verification attempts (challenge consumed on exhaustion), 60-second resend cooldown, max 3 resends, and per-IP + per-mobile rate limiting.
   - Uses an explicit `SmsOtpProvider` adapter (`server/smsProvider.ts`). When `SMS_PROVIDER` / `SMS_API_KEY` / DLT template env vars are absent, the server reports `provider_not_configured` honestly instead of simulating real SMS delivery.

3. **Password Creation & Verified Child Linking**
   - Successful OTP verification issues a short-lived (10 min), single-use opaque `registrationToken` (stored hashed via HMAC-SHA256).
   - Completing registration creates the `parent` account with a salted `scrypt` hash, prevents duplicate parent registrations for `(schoolId, mobileBlindIndex)`, atomically creates `school_approved` `parentChildLinks` matching `schoolId`, `parentUid`, and `studentId` for every eligible child, and appends an immutable `auditLogs` entry.
   - In live Firebase production (Phase 2B/deployment), this backend service will invoke the Firebase Admin SDK to create the corresponding Auth user (internal synthetic email `<parentUid>@phone.vda-connect.invalid` or custom-token login), set custom claims `{ role, schoolId }`, and persist documents under `/schools/{schoolId}/...`.

4. **Independent Student Accounts & Parent-Only Password Resets**
   - Students are provisioned exclusively from school-authorized records (never public signup).
   - Username derives from official student identity + admission suffix with deterministic collision resolution (`first.last.0142`, `.2`, etc.).
   - Initial passwords are generated with CSPRNG (14 chars, policy-compliant, visually ambiguous chars removed) and stored **exclusively** as salted `scrypt` hashes.
   - Students cannot change or reset their own password (`403 STUDENT_PASSWORD_LOCKED`).
   - Only the authenticated, `school_approved` linked parent in the same `schoolId` may trigger a student password reset. Reset rotates the hash, increments `tokenVersion` (immediately revoking prior student sessions), records an audit log entry, and returns the new password **once** over memory.

5. **Admin Account Tools & Safe CSV / XLSX Imports**
   - Roles preserved: `super_admin`, `school_admin`, `teacher`, `student`, `parent`, `accountant`.
   - `school_admin` cannot grant/edit `super_admin`, cannot change their own role or deactivate themselves, and cannot cross `schoolId` boundaries.
   - Roster importer supports `.csv` and `.xlsx` (via `read-excel-file/node`, max 5 MB / 1,000 rows, ZIP signature verification for `.xlsx`, formula-injection neutralization), performs dry-run validation detecting duplicates, conflicting parent mobiles, invalid fields, and school/academic-year mismatches before committing atomically.

## Current Readiness Status (Not Production-Ready Yet)
Authentication storage (`server/authStore.ts`) is currently an **in-memory reference store** for Phase 2A architecture verification. It resets on server restart and must be replaced with persistent Firestore/Admin SDK storage before any production pilot. Live SMS OTP delivery is likewise inactive until real provider credentials and a DLT-registered Indian SMS transport are wired.

## External Configuration Required for Live Production
- **Firebase Admin SDK** (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`) + deployed Firestore/Storage rules + App Check.
- **TRAI DLT-registered Indian SMS Gateway** (e.g., MSG91, Twilio, AWS SNS) configured via `SMS_PROVIDER`, `SMS_API_KEY`, `SMS_SENDER_ID`, and `SMS_DLT_TEMPLATE_ID`.
- **Persistent Secret Keys** (`AUTH_PHONE_INDEX_SECRET`, `AUTH_SESSION_SECRET`, `AUTH_OTP_ENCRYPTION_KEY`, optional `VDA_ADMIN_BOOTSTRAP_PASSWORD`).
- **Written school authorization & DPDP legal review** prior to loading any real student/parent records.

## Scope Boundary
Phase 2A stops at authentication, account lifecycle, staff role tools, and official student roster import foundations. Attendance tracking, homework, fee collection/payments, messaging, and production push notifications remain deferred to Phase 3+.
