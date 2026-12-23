# VDA Connect — Phase 1 Architecture Overview

**Status**: Foundation documented and web preview implemented. Backend services (Firebase Auth, Firestore, Storage, Cloud Functions, FCM) are **not** connected in Phase 1.

## Product Direction
- Independent multi-school management platform (not a modification of any existing school app).
- Demonstrated using **Vaishno Devi Academy High School, Krishnapur, West Bengal, India** as an **unofficial preview** with strictly **synthetic records**.
- Every school-owned record carries a verified `schoolId` for multi-tenant isolation.

## Package Separation
- `packages/design-tokens`: Centralized brand palette, light/dark tokens, spacing, radii, typography, motion timing budgets.
- `packages/types`: Multi-school domain types (`School`, `UserProfile`, `StudentRecord`, `ParentRecord`, `ParentChildLink`, `TeacherRecord`, `TimetableSlot`, `HomeworkItem`, `ExamSchedule`, `NotificationItem`, `FeeSummaryPreview`, `AuditLogEntry`, `BookLoaderPhase`).
- `packages/validation`: Zod validation schemas guarding Indian mobile OTP formats, strong passwords, multi-school queries, and privileged role escalation.
- `packages/business-logic`: Pure functions for RBAC permissions, approved parent-child access checks, verified-only exam countdowns, personalized greetings, quiet hours, and INR formatting.
- `packages/ui`: Reusable React UI primitives, preserved `SchoolEmblem`, `VdaConnectLogoMark`, Framer Motion transitions, and the deterministic `BookLoader`.
- `packages/synthetic-data`: Clearly fictional demo records.
- `src/`: Responsive Vite + React web application shell, splash screen, role previews, notification centre preview, motion lab, design system docs, and architecture overview.
- `firebase/`: Draft Firestore/Storage rules, indexes, and client config template.
- `capacitor.config.ts`: Capacitor 8 (`^8.7.2`) configuration foundation targeting `dist/` (compatible with Node.js `>= 22.0.0`; native Android/iOS projects not yet generated).

## Offline Access Foundation (Planned for Phase 6)
- Previously viewed timetable, notices, and homework will be cached inside permission-scoped storage.
- Offline caches must clear immediately on sign-out or role switch and never bypass backend authorization rules.
