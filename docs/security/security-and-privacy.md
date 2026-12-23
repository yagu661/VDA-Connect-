# VDA Connect — Security & Privacy Foundation

## Implemented & Verified in Phase 1
- Zero hardcoded credentials, API keys, service accounts, or signing keys.
- Client-side Zod schemas (`packages/validation/index.ts`) prohibiting self-selection of privileged roles (`super_admin`, `school_admin`, `teacher`, `accountant`), enforcing strict 24-hour `HH:MM` times, valid ISO calendar dates, `verifiedByRole` on verified exam schedules, and required `correctionReason` on attendance edits.
- Pure business-logic guards (`packages/business-logic/index.ts`) for:
  - Multi-school `schoolId` isolation.
  - Teacher access scoped strictly to assigned classes, subjects, and students (`canTeacherAccessClass`, `canTeacherAccessStudent`, `canTeacherRecordAttendance`).
  - School-approved parent-child access (`canParentAccessStudent`).
  - Student self-only record access (`canStudentAccessOwnRecord`) and parent-only student password reset policy (`canInitiateStudentPasswordReset`).
  - Verified-only exam countdown evaluation with strict calendar-date checking.
  - Strict `HH:MM` quiet-hours evaluation (invalid inputs fail open instead of silently treating as midnight).
- Draft Firestore security rules (`firebase/firestore.rules`) enforcing default-deny, `schoolId` tenant isolation, `super_admin` escalation prevention on `users`, assigned-class teacher scoping for `students`/`attendance`/`homework`/`results`, immutable attendance identity fields with required `correctionReason` and no deletes, published-only student/parent reads on `results`, audience-scoped `notices`, server-only writes on `fees`/`payments`/`receipts`/`parentChildLinks`/`teacherAssignments`/`auditLogs`.
- Draft Firebase Storage security rules (`firebase/storage.rules`) enforcing safe MIME allowlists (blocking SVG/HTML active content), file-size limits (20 MB study materials, 5 MB branding), `resource == null` on `create` to prevent overwriting existing files via upload, and uploader-ownership checks with immutable `uploadedByUid` on updates/deletes.
- Keyboard `Escape` handling on `AnimatedModal` and `SplashScreen`, plus `maxLength` bound on sample greeting name input.
- Strictly synthetic demonstration records — zero real student data.
- Live Firebase Emulator rules suite (`npm run test:rules`, `firebase.json`, `vitest.emulator.config.ts`, `tests/emulator/securityRules.test.ts`) configured and verified against both Firestore and Storage emulators.

## Known Transitive Dependency Advisory (Non-Runtime)
- `bun audit` reported 1 high advisory in transitive devDependency `plist@3.1.1` (`@capacitor/cli@8.7.2 > plist`, `GHSA-rwwr-mcmf-whxp`, fixed in `plist >= 5.0.1`). `@capacitor/cli@8.7.2` pins `"plist": "^3.1.0"` and is a build-time CLI tool **not** included in the production web bundle (`dist/`). Monitor upstream Capacitor 8 CLI updates and upgrade when published.

## Required Before Production Deployment
- Live Firebase project provisioning, custom claims enforcement, and App Check.
- Cloud Functions for:
  - Authorized parent mobile lookup + OTP verification (never trust client-supplied phone numbers).
  - Random student credential generation & parent-only reset flow (no plaintext password storage).
  - Server-side payment gateway webhook verification & receipt generation.
  - Automated FCM push notification delivery respecting quiet hours and deduplication keys.
- Re-run `npm run test:rules` in CI whenever rules or Cloud Functions change, plus add integration tests for Cloud Functions once implemented in Phase 2+.
- Formal written authorization from Vaishno Devi Academy High School (or licensing school).
- Legal & privacy review addressing applicable child-data obligations under India's **Digital Personal Data Protection (DPDP)** framework. Security rules alone do not constitute legal compliance.
