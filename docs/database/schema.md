# VDA Connect — Database & Multi-School Schema Plan

Every collection sits beneath `/schools/{schoolId}/...` (or carries an immutable `schoolId` field) so records from different schools can never mix.

## Planned Entities
1. `schools` — School metadata, academic years, timezone, branding asset paths.
2. `users` — Role assignments (`super_admin`, `school_admin`, `teacher`, `student`, `parent`, `accountant`) managed exclusively via backend custom claims + admin documents.
3. `students` — School-issued admission code, generated username, class/section, attendance summaries, and non-plaintext credential policy flags.
4. `parents` — Verified registered mobile reference and linked child references.
5. `parentChildLinks` — School-approved parent-to-student relationship documents (`verificationStatus: 'school_approved' | 'pending_review'`).
6. `teachers` — Assigned classes, sections, and subjects only.
7. `classes`, `sections`, `subjects`, `academicYears`, `timetables`.
8. `attendance` — Daily roll-call documents with immutable correction audit references.
9. `homework` — Class/section assignments and submission states.
10. `exams` — Schedules containing explicit `isAdminVerified` and `verifiedByRole` flags. Countdown notifications **must** reject unverified draft dates.
11. `results` — Marks entries released strictly after administrator approval.
12. `fees`, `payments`, `receipts` — Financial ledger written strictly by server-verified payment webhooks / Cloud Functions (never frontend payment-success screens).
13. `notices` — Audience-scoped announcements.
14. `notifications` — In-app history with `dedupeKey`, category, destination route, read/unread state, and `recipientUid`.
15. `auditLogs` — Append-only audit trail for attendance edits, fee changes, exam date verification, parent linking, and role changes.
