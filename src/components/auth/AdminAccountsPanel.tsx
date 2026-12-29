import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Building2,
  CalendarDays,
  ClipboardList,
  Clock,
  FileSpreadsheet,
  GraduationCap,
  History,
  IndianRupee,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  AuditLogEntry,
  AuthSessionUser,
  StaffAccountSummary,
  UserRole,
} from '@packages/types';
import { authApi, type AuthPublicStatus } from './authApi';
import { AdminSchoolAcademicsTab } from './AdminSchoolAcademicsTab';
import { AdminStudentsTab } from './AdminStudentsTab';
import { AdminParentsTab } from './AdminParentsTab';
import { AdminImportsTab } from './AdminImportsTab';
import { AdminStaffTab } from './AdminStaffTab';
import { AdminTimetableTab } from './AdminTimetableTab';
import { AdminCalendarTab } from './AdminCalendarTab';
import { AdminHomeworkTab } from './AdminHomeworkTab';
import { AdminAcademicsReportsTab } from './AdminAcademicsReportsTab';
import { AdminFinanceDashboardTab } from './AdminFinanceDashboardTab';

interface AdminAccountsPanelProps {
  schoolId: string;
  academicYear: string;
  status: AuthPublicStatus | null;
  sessionUser: AuthSessionUser | null;
  accessToken: string | null;
  onAuthenticated: (user: AuthSessionUser, token: string) => void;
  onRefreshStatus: () => void;
  onNavigateSignIn: () => void;
}

type AdminTab = 'school' | 'timetable' | 'calendar' | 'homework' | 'academics' | 'finance' | 'students' | 'parents' | 'import' | 'staff' | 'audit';

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  school_admin: 'School Admin',
  teacher: 'Teacher',
  accountant: 'Accountant',
  parent: 'Parent',
  student: 'Student',
};

const AUDIT_ENTITY_TYPES: Array<{ value: '' | AuditLogEntry['entityType']; label: string }> = [
  { value: '', label: 'All events' },
  { value: 'school_settings', label: 'School settings' },
  { value: 'academic_year', label: 'Academic years' },
  { value: 'class_structure', label: 'Classes & subjects' },
  { value: 'student_profile', label: 'Student corrections' },
  { value: 'student_lifecycle', label: 'Student lifecycle' },
  { value: 'parent_link', label: 'Parent links' },
  { value: 'credential_reset', label: 'Student credentials' },
  { value: 'student_import', label: 'Roster imports' },
  { value: 'role', label: 'Staff roles' },
  { value: 'account_status', label: 'Account status' },
  { value: 'teacher_assignment', label: 'Teacher assignments' },
  { value: 'timetable', label: 'Timetables' },
  { value: 'calendar_event', label: 'Academic calendar' },
  { value: 'homework', label: 'Homework & assignments' },
  { value: 'assessment', label: 'Assessments & marks' },
  { value: 'report_card', label: 'Report cards' },
  { value: 'grading_config', label: 'Grading rules' },
  { value: 'fee_structure', label: 'Fee structures' },
  { value: 'fee_assignment', label: 'Fee assignments' },
  { value: 'invoice', label: 'Invoices' },
  { value: 'payment', label: 'Payments' },
  { value: 'concession', label: 'Concessions' },
  { value: 'late_fee', label: 'Late fees' },
  { value: 'refund', label: 'Refunds' },
  { value: 'receipt', label: 'Receipts' },
  { value: 'finance_settings', label: 'Finance settings' },
];

export function AdminAccountsPanel({
  schoolId,
  academicYear,
  status,
  sessionUser,
  accessToken,
  onAuthenticated,
  onRefreshStatus,
  onNavigateSignIn,
}: AdminAccountsPanelProps) {
  const [adminTab, setAdminTab] = useState<AdminTab>('school');

  // Bootstrap setup state (shown strictly when no env password or admin exists yet)
  const [bootName, setBootName] = useState('');
  const [bootEmail, setBootEmail] = useState('');
  const [bootPassword, setBootPassword] = useState('');
  const [bootConfirm, setBootConfirm] = useState('');
  const [bootBusy, setBootBusy] = useState(false);
  const [bootError, setBootError] = useState('');

  // Shared staff list for dropdowns (class teacher selection) + audit logs
  const [staffList, setStaffList] = useState<StaffAccountSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditCursor, setAuditCursor] = useState<string | null>(null);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [auditFilter, setAuditFilter] = useState<'' | AuditLogEntry['entityType']>('');
  const [auditLoading, setAuditLoading] = useState(false);

  const isAdmin = sessionUser?.role === 'school_admin' || sessionUser?.role === 'super_admin';
  const isAccountant = sessionUser?.role === 'accountant';

  const loadStaffSummary = useCallback(async () => {
    if (!accessToken || !isAdmin) return;
    try {
      const res = await authApi.listStaff(accessToken, schoolId, { limit: 100 });
      setStaffList(res.staff);
    } catch {
      // handled in staff tab
    }
  }, [accessToken, isAdmin, schoolId]);

  const loadAuditLogs = useCallback(
    async (cursor?: string | null) => {
      if (!accessToken || !isAdmin) return;
      setAuditLoading(true);
      try {
        const res = await authApi.listAuditLogs(accessToken, schoolId, {
          entityType: auditFilter || undefined,
          limit: 30,
          cursor: cursor || undefined,
        });
        setAuditLogs((prev) => (cursor ? [...prev, ...res.logs] : res.logs));
        setAuditCursor(res.nextCursor);
        setAuditHasMore(res.hasMore);
      } catch {
        // leave current logs intact
      } finally {
        setAuditLoading(false);
      }
    },
    [accessToken, auditFilter, isAdmin, schoolId]
  );

  useEffect(() => {
    void loadStaffSummary();
  }, [loadStaffSummary]);

  useEffect(() => {
    void loadAuditLogs(null);
  }, [loadAuditLogs]);

  const handleBootstrapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBootError('');
    setBootBusy(true);
    try {
      const res = await authApi.bootstrapAdmin({
        schoolId,
        displayName: bootName,
        email: bootEmail,
        password: bootPassword,
        confirmPassword: bootConfirm,
      });
      setBootPassword('');
      setBootConfirm('');
      onAuthenticated(res.user, res.accessToken);
      onRefreshStatus();
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Could not complete initial setup.');
    } finally {
      setBootBusy(false);
    }
  };

  if (!isAdmin && status?.adminBootstrapRequired) {
    return (
      <Card elevated className="p-6 max-w-xl">
        <div className="flex items-start gap-3 mb-5">
          <div className="h-10 w-10 rounded-xl bg-primary-soft text-primary flex items-center justify-center shrink-0">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="font-display text-lg font-semibold text-ink">
              Initial School Administrator Setup
            </h2>
            <p className="text-sm text-ink-secondary mt-1">
              No administrator account is configured for this preview school yet. Claim this one-time setup to explore school administration, student management, and resumable CSV/XLSX imports. The setup locks immediately after creation.
            </p>
          </div>
        </div>

        <form onSubmit={handleBootstrapSubmit} className="space-y-4">
          <Input
            label="Administrator full name"
            value={bootName}
            onChange={(e) => setBootName(e.target.value)}
            placeholder="e.g. Subhasis Roy (Demo)"
            required
          />
          <Input
            label="Official email address"
            type="email"
            autoComplete="username"
            value={bootEmail}
            onChange={(e) => setBootEmail(e.target.value)}
            placeholder="admin@example-school.invalid"
            required
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Password"
              type="password"
              autoComplete="new-password"
              value={bootPassword}
              onChange={(e) => setBootPassword(e.target.value)}
              placeholder="Min 10 characters"
              hint="Include uppercase, lowercase, and a number."
              required
            />
            <Input
              label="Confirm password"
              type="password"
              autoComplete="new-password"
              value={bootConfirm}
              onChange={(e) => setBootConfirm(e.target.value)}
              placeholder="Re-enter password"
              required
            />
          </div>

          {bootError && (
            <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{bootError}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button type="submit" disabled={bootBusy}>
              {bootBusy ? 'Creating account…' : 'Create initial admin account'}
            </Button>
            <Button type="button" variant="ghost" onClick={onNavigateSignIn}>
              Already configured? Sign in
            </Button>
          </div>
        </form>
      </Card>
    );
  }

  if ((!isAdmin && !isAccountant) || !accessToken || !sessionUser) {
    return (
      <Card className="p-8 text-center max-w-xl space-y-3">
        <div className="h-11 w-11 rounded-2xl bg-surface-subtle text-ink-muted flex items-center justify-center mx-auto">
          <ShieldCheck className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="font-display text-lg font-semibold text-ink">Administrator sign-in required</h2>
        <p className="text-sm text-ink-secondary">
          School settings, student records, staff role assignments, teacher class mapping, and resumable roster imports are restricted strictly to authenticated administrators for this school.
        </p>
        <div className="pt-2">
          <Button onClick={onNavigateSignIn}>Go to Staff Sign In</Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <div
        role="tablist"
        aria-label="School administration sections"
        className="inline-flex flex-wrap items-center p-1 rounded-xl bg-surface-subtle gap-1"
      >
        {(
          [
            { id: 'school', label: 'School & Academics', icon: Building2 },
            { id: 'timetable', label: 'Timetables', icon: Clock },
            { id: 'calendar', label: 'Academic Calendar', icon: CalendarDays },
            { id: 'homework', label: 'Homework', icon: ClipboardList },
            { id: 'academics', label: 'Assessments & Reports', icon: Award },
            { id: 'finance', label: 'Fees & Finance', icon: IndianRupee },
            { id: 'students', label: 'Students', icon: GraduationCap },
            { id: 'parents', label: 'Parents & Links', icon: Users },
            { id: 'import', label: 'Roster Imports', icon: FileSpreadsheet },
            { id: 'staff', label: 'Staff & Assignments', icon: UserPlus },
            { id: 'audit', label: 'Audit Logs', icon: History },
          ] as const
        ).filter((tab) => isAdmin || tab.id === 'finance').map((tab) => {
          const Icon = tab.icon;
          const active = adminTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setAdminTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors min-h-[38px] whitespace-nowrap ${
                active ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {isAdmin && adminTab === 'school' && (
        <AdminSchoolAcademicsTab
          accessToken={accessToken}
          schoolId={schoolId}
          staffList={staffList}
          onStructureChanged={() => {
            onRefreshStatus();
            void loadAuditLogs(null);
          }}
        />
      )}

      {isAdmin && adminTab === 'timetable' && (
        <AdminTimetableTab
          accessToken={accessToken}
          schoolId={schoolId}
          staffList={staffList}
          onDataChanged={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {isAdmin && adminTab === 'calendar' && (
        <AdminCalendarTab
          accessToken={accessToken}
          schoolId={schoolId}
          onDataChanged={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {isAdmin && adminTab === 'homework' && (
        <AdminHomeworkTab
          accessToken={accessToken}
          schoolId={schoolId}
          onDataChanged={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {isAdmin && adminTab === 'academics' && (
        <AdminAcademicsReportsTab
          accessToken={accessToken}
          schoolId={schoolId}
          onDataChanged={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {(adminTab === 'finance' || isAccountant) && (
        <AdminFinanceDashboardTab
          accessToken={accessToken}
          schoolId={schoolId}
          userRole={sessionUser.role}
          onDataChanged={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {isAdmin && adminTab === 'students' && (
        <AdminStudentsTab
          accessToken={accessToken}
          schoolId={schoolId}
          academicYear={academicYear}
          onDataChanged={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {isAdmin && adminTab === 'parents' && (
        <AdminParentsTab
          accessToken={accessToken}
          schoolId={schoolId}
          onDataChanged={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {isAdmin && adminTab === 'import' && (
        <AdminImportsTab
          accessToken={accessToken}
          schoolId={schoolId}
          academicYear={academicYear}
          onImportCommitted={() => {
            void loadAuditLogs(null);
          }}
        />
      )}

      {adminTab === 'staff' && (
        <AdminStaffTab
          accessToken={accessToken}
          schoolId={schoolId}
          sessionUser={sessionUser}
          onStaffChanged={() => {
            void loadStaffSummary();
            void loadAuditLogs(null);
          }}
        />
      )}

      {adminTab === 'audit' && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">Immutable school audit trail</h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Every setting update, student correction, lifecycle change, link revocation, role edit, credential reset, and import is logged chronologically.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Filter audit events by category"
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value as '' | AuditLogEntry['entityType'])}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
              >
                {AUDIT_ENTITY_TYPES.map((t) => (
                  <option key={t.value || 'all'} value={t.value}>{t.label}</option>
                ))}
              </select>
              <Button variant="secondary" size="sm" onClick={() => void loadAuditLogs(null)} disabled={auditLoading}>
                Refresh
              </Button>
            </div>
          </div>

          {auditLogs.length === 0 ? (
            <EmptyState
              title="No matching audit events"
              description="Administrative actions for this school appear here automatically."
            />
          ) : (
            <div className="divide-y divide-line">
              {auditLogs.map((log) => (
                <div key={log.id} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-sm font-medium text-ink">{log.action}</p>
                    <p className="text-xs text-ink-secondary">{log.summary}</p>
                    <p className="text-[11px] text-ink-muted">
                      {log.actorName} ({ROLE_LABELS[log.actorRole]}) · <span className="font-mono">{log.entityType}</span>
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-ink-muted whitespace-nowrap shrink-0">
                    {log.timestampLabel}
                  </span>
                </div>
              ))}
            </div>
          )}

          {auditHasMore && auditCursor && (
            <div className="flex justify-center pt-1">
              <Button variant="secondary" size="sm" onClick={() => void loadAuditLogs(auditCursor)} disabled={auditLoading}>
                {auditLoading ? 'Loading…' : 'Load older events'}
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
