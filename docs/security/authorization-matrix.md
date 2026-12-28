# VDA Connect — Role & Authorization Matrix (Phase 2C-2)

Last updated: Phase 2C-2 Stage 4.  
Source of truth: `packages/business-logic/index.ts`, `server/authorization.ts`, `server/authService.ts`, and `firebase/firestore.rules`.

## Final Product Policy Decisions

1. **Parent-Only Access (`INDEPENDENT_STUDENT_LOGIN_ENABLED = false`)**:
   - Parents authenticate using their verified mobile account (`role: 'parent'`).
   - Students do **NOT** receive independent login accounts and **cannot** authenticate directly.
   - All student auth endpoints (`POST /api/auth/login/student`, `GET /api/student/profile`, `POST /api/student/password/change`, `POST /api/parent/students/:studentId/reset-password`) and any legacy `role === 'student'` session token are rejected server-side with `403 STUDENT_LOGIN_DISABLED`.
   - Historical student records, legacy credential records (if any), and permanent `VDA-XXXXXX` username locks are preserved safely without enabling login.
2. **Graduated Student Lifecycle**:
   - Transitioning a student to `graduated`, `transferred`, or `withdrawn` sets `isActive: false`, increments `tokenVersion`, deletes all active sessions, and blocks credential reset/issuance (`409 STUDENT_INACTIVE`).
   - Historical academic records and audit/history events are preserved; parents see read-only enrollment status clearly marked inactive/graduated.
3. **Never Trust Client Tenant or Role Inputs**:
   - Every server endpoint derives `schoolId` and `role` strictly from the verified session token.
   - Only `super_admin` may optionally pass `requestedSchoolId` (via `resolveAuthorizedSchoolId`); all other roles receive `403 CROSS_SCHOOL_DENIED` on mismatch.
   - Firestore client writes to `/schools/{schoolId}/users/{userId}` and `/schools/{schoolId}/studentHistory/{eventId}` are strictly denied (`allow write: if false`).

## Role Matrix

| Role | Scope | Allowed Actions & Endpoints | Explicitly Denied |
| --- | --- | --- | --- |
| `super_admin` | Platform-level; optional explicit `schoolId` override via `resolveAuthorizedSchoolId` | All `school_admin` actions across authorized schools, staff role assignment including `super_admin`, audit trail, parent directory & link governance | Bypassing server-side validation, mutating immutable `VDA-XXXXXX` usernames, enabling student login via request params |
| `school_admin` | Strictly own `actor.schoolId` | School profile/settings, academic years (archive-locked), classes/sections, subjects, staff CRUD/suspension/assignments, official student CRUD/corrections/lifecycle/history/reassignment, roster imports, parent directory/suspension/link approve & revoke, audit logs, RBAC matrix | Cross-school access (`403 CROSS_SCHOOL_DENIED`), assigning or managing `super_admin`, editing own account |
| `teacher` | Strictly own `actor.schoolId` + **actively assigned classes** (`teacherAssignments` where `isActive === true`) | `GET /api/teacher/me/profile`, `GET /api/teacher/me/assignments`, `GET /api/teacher/classes/:classId`, `GET /api/teacher/classes/:classId/students` (read-only, PII-minimized roster); planned Phase 3 attendance/homework/marks strictly for assigned classes | Unassigned classes (`403 CLASS_ACCESS_DENIED`), parent mobile/blind indexes, admin endpoints (`403`), modifying student official records |
| `parent` | Strictly own `actor.schoolId` + **`school_approved` linked children** | OTP registration/recovery, `GET /api/parent/children` (read-only safe academic context: class/section, year, enrollment status, class teacher display name, mapped subjects) | Modifying student identity/class/section, viewing unapproved/revoked/other-family children, student password reset while disabled (`403 STUDENT_LOGIN_DISABLED`), any admin/teacher endpoints |
| `accountant` | Strictly own `actor.schoolId` | Planned Phase 3 fee management & read-only audit scope (`manage_fees`, `view_audit_logs`) | Student official edits, parent link approval, staff role management, teacher workspace |
| `student` *(disabled)* | **No independent authentication** | None (`ROLE_PERMISSION_MATRIX.student = []`). Records exist as official student entities accessed by verified parents and authorized school staff. | Login, session use, profile endpoint, password change, password reset (`403 STUDENT_LOGIN_DISABLED`) |

## Firestore Security Rules Alignment

- `/schools/{schoolId}/users/{userId}`: `allow read` for self or school admin; `allow write: if false` (Admin SDK only).
- `/schools/{schoolId}/teacherAssignments/{assignmentId}`: verified via `isTeacherAssignedToClass(schoolId, classId)` using deterministic ID `${teacherUid}_${classId}` with `isActive == true`, matching `schoolId`, `teacherUid`, and `classId`.
- `/schools/{schoolId}/parentChildLinks/{linkId}`: verified via `isApprovedParentOf(schoolId, studentId)` requiring `verificationStatus == 'school_approved'`.
- `/schools/{schoolId}/studentHistory/{eventId}`: canonical path, admin read only, server-only immutable writes.
- Default deny (`match /{document=**} { allow read, write: if false; }`) governs all other paths.
