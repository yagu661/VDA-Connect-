# VDA Connect — Security & Privacy Foundation

## Implemented in Phase 1
- Zero hardcoded credentials, API keys, service accounts, or signing keys.
- Client-side Zod schemas prohibiting self-selection of privileged roles (`super_admin`, `school_admin`, `teacher`, `accountant`).
- Pure business-logic guards for `schoolId` isolation, approved parent-child access, parent-only student password reset policy, and verified-only exam countdown evaluation.
- Draft Firestore and Firebase Storage security rules (`firebase/firestore.rules`, `firebase/storage.rules`) enforcing default-deny, tenant isolation, and immutable audit logs.
- Strictly synthetic demonstration records — zero real student data.

## Required Before Production Deployment
- Live Firebase project provisioning, custom claims enforcement, and App Check.
- Cloud Functions for:
  - Authorized parent mobile lookup + OTP verification (never trust client-supplied phone numbers).
  - Random student credential generation & parent-only reset flow (no plaintext password storage).
  - Server-side payment gateway webhook verification & receipt generation.
  - Automated FCM push notification delivery respecting quiet hours and deduplication keys.
- Automated Firestore Emulator security-rules test suite.
- Formal written authorization from Vaishno Devi Academy High School (or licensing school).
- Legal & privacy review addressing applicable child-data obligations under India's **Digital Personal Data Protection (DPDP)** framework. Security rules alone do not constitute legal compliance.
