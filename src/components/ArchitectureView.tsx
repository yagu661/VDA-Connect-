import React from 'react';
import { ShieldAlert, Layers, Database, Smartphone } from 'lucide-react';
import { Card } from '@packages/ui';

const PHASE_ROADMAP = [
  {
    phase: 'Phase 1',
    title: 'Foundation, branding, design system, motion & architecture',
    status: 'Completed & verified',
    tone: 'text-success',
  },
  {
    phase: 'Phase 2A',
    title: 'Secure authentication architecture, OTP parent registration, student resets & CSV/XLSX imports',
    status: 'Foundation implemented (awaiting live SMS & cloud credentials)',
    tone: 'text-primary',
  },
  {
    phase: 'Phase 3',
    title: 'Student & parent core operations (timetable, calendar, attendance, homework)',
    status: 'Planned',
    tone: 'text-ink-muted',
  },
  {
    phase: 'Phase 4',
    title: 'Teacher features, academic progress charts & digital student ID',
    status: 'Planned',
    tone: 'text-ink-muted',
  },
  {
    phase: 'Phase 5',
    title: 'Fee centre, server-verified payments, digital receipts & parent-teacher chat',
    status: 'Planned',
    tone: 'text-ink-muted',
  },
  {
    phase: 'Phase 6',
    title: 'FCM push notifications, automated exam countdowns, global search & offline sync',
    status: 'Planned',
    tone: 'text-ink-muted',
  },
  {
    phase: 'Phase 7',
    title: 'Security review, full QA testing, performance tuning & release preparation',
    status: 'Planned',
    tone: 'text-ink-muted',
  },
];

const PACKAGE_STRUCTURE = [
  { path: 'packages/design-tokens', role: 'Centralized color, spacing, radius, typography & motion tokens' },
  { path: 'packages/types', role: 'Multi-school TypeScript domain models scoped with schoolId' },
  { path: 'packages/validation', role: 'Reusable Zod schemas (mobile OTP, password policy, role guards)' },
  { path: 'packages/business-logic', role: 'RBAC matrix, parent-child isolation, verified exam countdowns, quiet hours' },
  { path: 'packages/ui', role: 'Reusable UI primitives, SchoolEmblem, MotionPrimitives & BookLoader' },
  { path: 'packages/synthetic-data', role: 'Clearly fictional demonstration data only' },
  { path: 'firebase/', role: 'Draft Firestore/Storage rules, indexes & config template (not live)' },
  { path: 'docs/', role: 'Architecture, database schema, security/DPDP & Capacitor roadmap' },
];

export function ArchitectureView() {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-medium text-ink-muted">
          Honest separation between implemented, configured, documented, and planned work
        </p>
        <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-ink">
          Architecture & Roadmap
        </h1>
        <p className="text-sm text-ink-secondary max-w-2xl">
          Multi-school ready architecture with strict separation of concerns, zero fake live integrations, and clear Phase 2–7 boundaries.
        </p>
      </div>

      {/* Platform status */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="p-5 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
            Web Application
          </div>
          <p className="text-xs text-success font-medium">Implemented & built (Vite + React)</p>
          <p className="text-xs text-ink-secondary">
            Responsive dashboard previews, light/dark themes, opening-book loader, and notification preview UI.
          </p>
        </Card>

        <Card className="p-5 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Smartphone className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            Android & iOS (Capacitor 8)
          </div>
          <p className="text-xs text-ink-muted font-medium">Configuration template only (^8.7.2)</p>
          <p className="text-xs text-ink-secondary">
            <span className="font-mono">capacitor.config.ts</span> is aligned with Capacitor 8 (<span className="font-mono">^8.7.2</span>). Native Xcode/Gradle projects have not been built in this environment.
          </p>
        </Card>

        <Card className="p-5 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Database className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            Firebase Backend
          </div>
          <p className="text-xs text-ink-muted font-medium">Draft rules & templates only</p>
          <p className="text-xs text-ink-secondary">
            No live Firebase project, Auth, Firestore, or FCM push delivery is connected during Phase 1.
          </p>
        </Card>
      </div>

      {/* Workspace structure */}
      <Card className="p-5 sm:p-6">
        <h2 className="font-display text-base font-semibold text-ink mb-4">
          Modular package structure
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-line text-xs font-medium text-ink-muted">
                <th className="py-2.5 pr-4">Path</th>
                <th className="py-2.5">Responsibility</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line text-sm">
              {PACKAGE_STRUCTURE.map((item) => (
                <tr key={item.path}>
                  <td className="py-3 pr-4 font-mono text-xs text-primary whitespace-nowrap">
                    {item.path}
                  </td>
                  <td className="py-3 text-ink-secondary text-xs sm:text-sm">{item.role}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Phased roadmap */}
      <Card className="p-5 sm:p-6">
        <h2 className="font-display text-base font-semibold text-ink mb-4">
          Phased delivery plan
        </h2>
        <div className="divide-y divide-line">
          {PHASE_ROADMAP.map((row) => (
            <div key={row.phase} className="py-3 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4">
              <div className="min-w-0">
                <span className="font-mono text-xs font-semibold text-primary mr-2">
                  {row.phase}
                </span>
                <span className="text-sm text-ink">{row.title}</span>
              </div>
              <span className={`text-xs font-medium whitespace-nowrap ${row.tone}`}>
                {row.status}
              </span>
            </div>
          ))}
        </div>
      </Card>

      {/* Honest Security & Legal Disclaimer */}
      <Card className="p-5 sm:p-6 flex items-start gap-3.5 bg-surface-subtle/50">
        <ShieldAlert className="h-5 w-5 text-warning shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 text-xs text-ink-secondary leading-relaxed">
          <p className="text-sm font-semibold text-ink">
            Security, authorization & DPDP disclaimer
          </p>
          <p>
            Draft Firestore and Storage security rules in <span className="font-mono">firebase/</span> enforce school-level isolation (<span className="font-mono">schoolId</span>), prevent privileged role self-assignment, and restrict parent-child access. Security rules alone do not constitute legal compliance: production deployment requires written school authorization and a formal privacy/legal review addressing applicable child-data obligations under India’s Digital Personal Data Protection (DPDP) framework.
          </p>
        </div>
      </Card>
    </div>
  );
}
