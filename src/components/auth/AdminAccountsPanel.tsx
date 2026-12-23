import React, { useCallback, useEffect, useState } from 'react';
import {
  UserPlus,
  Upload,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Download,
  History,
  Power,
  FileSpreadsheet,
} from 'lucide-react';
import { Avatar, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  AuditLogEntry,
  AuthSessionUser,
  StaffAccountSummary,
  StudentImportCommitResult,
  StudentImportValidationReport,
  UserRole,
} from '@packages/types';
import { ApiClientError, arrayBufferToBase64, authApi, type AuthPublicStatus } from './authApi';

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

type AdminTab = 'staff' | 'import' | 'audit';

const SAMPLE_CSV_CONTENT = [
  'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
  'DEMO-2026-0901,Kabir Chatterjee,Class VI,Section A,12,9000007123,2026-27,Sujit Chatterjee,father',
  'DEMO-2026-0902,Meera Ghosh,Class VI,Section A,15,9000007124,2026-27,Anindita Ghosh,mother',
].join('\n');

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  school_admin: 'School Admin',
  teacher: 'Teacher',
  accountant: 'Accountant',
  parent: 'Parent',
  student: 'Student',
};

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
  const [adminTab, setAdminTab] = useState<AdminTab>('staff');

  // Bootstrap setup state (shown strictly when no env passcode or admin exists yet)
  const [bootName, setBootName] = useState('');
  const [bootEmail, setBootEmail] = useState('');
  const [bootPassword, setBootPassword] = useState('');
  const [bootConfirm, setBootConfirm] = useState('');
  const [bootBusy, setBootBusy] = useState(false);
  const [bootError, setBootError] = useState('');

  // Staff manager state
  const [staffList, setStaffList] = useState<StaffAccountSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState('');
  const [actionBanner, setActionBanner] = useState('');

  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<UserRole>('teacher');
  const [newStaffCode, setNewStaffCode] = useState('');
  const [newStaffDept, setNewStaffDept] = useState('');
  const [newStaffPassword, setNewStaffPassword] = useState('');
  const [creatingStaff, setCreatingStaff] = useState(false);

  // CSV / XLSX import state
  const [importYear, setImportYear] = useState(academicYear || '2026-27');
  const [selectedFile, setSelectedFile] = useState<{ fileName: string; fileBase64: string } | null>(null);
  const [validationReport, setValidationReport] = useState<StudentImportValidationReport | null>(null);
  const [commitResult, setCommitResult] = useState<StudentImportCommitResult | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');

  const isAdmin = sessionUser?.role === 'school_admin' || sessionUser?.role === 'super_admin';

  const loadAdminData = useCallback(async () => {
    if (!accessToken || !isAdmin) return;
    setLoadingData(true);
    setDataError('');
    try {
      const [staffRes, logsRes] = await Promise.all([
        authApi.listStaff(accessToken, schoolId),
        authApi.listAuditLogs(accessToken, schoolId),
      ]);
      setStaffList(staffRes.staff);
      setAuditLogs(logsRes.logs);
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Unable to load school accounts.');
    } finally {
      setLoadingData(false);
    }
  }, [accessToken, isAdmin, schoolId]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  useEffect(() => {
    if (academicYear) setImportYear(academicYear);
  }, [academicYear]);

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

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setDataError('');
    setActionBanner('');
    setCreatingStaff(true);
    try {
      const res = await authApi.createStaff(accessToken, {
        schoolId,
        displayName: newStaffName,
        email: newStaffEmail,
        role: newStaffRole,
        employeeCode: newStaffCode || undefined,
        department: newStaffDept || undefined,
        initialPassword: newStaffPassword,
      });
      setActionBanner(`Created ${ROLE_LABELS[res.staff.role]} account for ${res.staff.displayName}.`);
      setNewStaffName('');
      setNewStaffEmail('');
      setNewStaffCode('');
      setNewStaffDept('');
      setNewStaffPassword('');
      await loadAdminData();
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Could not create staff account.');
    } finally {
      setCreatingStaff(false);
    }
  };

  const handleToggleActive = async (member: StaffAccountSummary) => {
    if (!accessToken) return;
    setDataError('');
    setActionBanner('');
    try {
      await authApi.updateStaff(accessToken, member.uid, { isActive: !member.isActive });
      setActionBanner(
        `${member.displayName} is now ${!member.isActive ? 'active' : 'deactivated (sessions revoked)'}.`
      );
      await loadAdminData();
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Could not update account status.');
    }
  };

  const handleRoleChange = async (member: StaffAccountSummary, nextRole: UserRole) => {
    if (!accessToken || nextRole === member.role) return;
    setDataError('');
    setActionBanner('');
    try {
      await authApi.updateStaff(accessToken, member.uid, { role: nextRole });
      setActionBanner(`Updated role for ${member.displayName} to ${ROLE_LABELS[nextRole]}.`);
      await loadAdminData();
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Could not change account role.');
    }
  };

  const handleDownloadSampleCsv = () => {
    const blob = new Blob([SAMPLE_CSV_CONTENT], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'vda-connect-student-import-sample.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError('');
    setValidationReport(null);
    setCommitResult(null);
    const file = e.target.files?.[0];
    if (!file) {
      setSelectedFile(null);
      return;
    }

    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.csv') && !lower.endsWith('.xlsx')) {
      setImportError('Choose a .csv or .xlsx spreadsheet file.');
      setSelectedFile(null);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setImportError('File exceeds the 5 MB limit.');
      setSelectedFile(null);
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const payload = {
        fileName: file.name,
        fileBase64: arrayBufferToBase64(buffer),
      };
      setSelectedFile(payload);

      if (accessToken) {
        setImportBusy(true);
        const report = await authApi.validateStudentImport(accessToken, {
          schoolId,
          academicYear: importYear,
          ...payload,
        });
        setValidationReport(report);
      }
    } catch (err) {
      setImportError(err instanceof ApiClientError ? err.message : 'Failed to validate roster file.');
    } finally {
      setImportBusy(false);
    }
  };

  const handleRevalidate = async () => {
    if (!accessToken || !selectedFile) return;
    setImportError('');
    setCommitResult(null);
    setImportBusy(true);
    try {
      const report = await authApi.validateStudentImport(accessToken, {
        schoolId,
        academicYear: importYear,
        ...selectedFile,
      });
      setValidationReport(report);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const handleCommitImport = async () => {
    if (!accessToken || !selectedFile || !validationReport?.canCommit) return;
    setImportError('');
    setImportBusy(true);
    try {
      const result = await authApi.commitStudentImport(accessToken, {
        schoolId,
        academicYear: importYear,
        ...selectedFile,
      });
      setCommitResult(result);
      setValidationReport(null);
      setSelectedFile(null);
      await loadAdminData();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import commit failed.');
    } finally {
      setImportBusy(false);
    }
  };

  // First-run inline admin setup when no env password or admin account is present yet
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
              No administrator account is configured for this preview school yet. Claim this one-time setup to explore staff management and CSV/XLSX roster imports. The setup locks immediately after creation.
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

  if (!isAdmin) {
    return (
      <Card className="p-8 text-center max-w-xl space-y-3">
        <div className="h-11 w-11 rounded-2xl bg-surface-subtle text-ink-muted flex items-center justify-center mx-auto">
          <ShieldCheck className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="font-display text-lg font-semibold text-ink">Administrator sign-in required</h2>
        <p className="text-sm text-ink-secondary">
          Staff account provisioning, role assignments, account deactivation, and official student imports are restricted strictly to authenticated school administrators for this tenant.
        </p>
        <div className="pt-2">
          <Button onClick={onNavigateSignIn}>Go to Staff Sign In</Button>
        </div>
      </Card>
    );
  }

  const assignableRoles: UserRole[] =
    sessionUser.role === 'super_admin'
      ? ['teacher', 'accountant', 'school_admin', 'super_admin']
      : ['teacher', 'accountant', 'school_admin'];

  return (
    <div className="space-y-5">
      {/* Sub-tabs */}
      <div
        role="tablist"
        aria-label="Administrator account tools"
        className="inline-flex flex-wrap items-center p-1 rounded-xl bg-surface-subtle gap-1"
      >
        {(
          [
            { id: 'staff', label: 'Staff Accounts', icon: UserPlus },
            { id: 'import', label: 'Student Import (CSV / XLSX)', icon: FileSpreadsheet },
            { id: 'audit', label: 'Audit Logs', icon: History },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = adminTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setAdminTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors min-h-[36px] whitespace-nowrap ${
                active ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {actionBanner && (
        <div role="status" className="rounded-xl bg-success-soft text-success text-xs font-medium px-4 py-3 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionBanner}</span>
        </div>
      )}

      {dataError && (
        <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-4 py-3 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{dataError}</span>
        </div>
      )}

      {adminTab === 'staff' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Create Staff Form */}
          <Card className="p-5 lg:col-span-5 space-y-4">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">Add school staff account</h3>
              <p className="text-xs text-ink-secondary mt-0.5">
                Passwords are salted and hashed with scrypt on the server.
                {sessionUser.role !== 'super_admin' && ' Only super administrators can grant super_admin.'}
              </p>
            </div>
            <form onSubmit={handleCreateStaff} className="space-y-3.5">
              <Input
                label="Full name"
                value={newStaffName}
                onChange={(e) => setNewStaffName(e.target.value)}
                placeholder="e.g. Rituparna Ghosh"
                required
              />
              <Input
                label="School email"
                type="email"
                value={newStaffEmail}
                onChange={(e) => setNewStaffEmail(e.target.value)}
                placeholder="name@school.invalid"
                required
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="staff-role-select" className="text-xs font-medium text-ink-secondary">
                    Role
                  </label>
                  <select
                    id="staff-role-select"
                    value={newStaffRole}
                    onChange={(e) => setNewStaffRole(e.target.value as UserRole)}
                    className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink focus:border-primary"
                  >
                    {assignableRoles.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
                <Input
                  label="Employee code"
                  value={newStaffCode}
                  onChange={(e) => setNewStaffCode(e.target.value)}
                  placeholder="Optional"
                />
              </div>
              <Input
                label="Department"
                value={newStaffDept}
                onChange={(e) => setNewStaffDept(e.target.value)}
                placeholder="e.g. Mathematics"
              />
              <Input
                label="Temporary initial password"
                type="password"
                autoComplete="new-password"
                value={newStaffPassword}
                onChange={(e) => setNewStaffPassword(e.target.value)}
                placeholder="Min 10 chars, upper, lower, digit"
                required
              />
              <Button type="submit" disabled={creatingStaff} className="w-full" leftIcon={<UserPlus className="h-4 w-4" />}>
                {creatingStaff ? 'Creating…' : 'Create staff account'}
              </Button>
            </form>
          </Card>

          {/* Staff Table */}
          <Card className="p-5 lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-semibold text-ink">Authorized staff directory</h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  Scoped to <span className="font-mono">{schoolId}</span>
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void loadAdminData()} disabled={loadingData}>
                Refresh
              </Button>
            </div>

            {staffList.length === 0 ? (
              <EmptyState
                title="No staff accounts loaded"
                description="Add a teacher, accountant, or administrator using the form on the left."
              />
            ) : (
              <div className="divide-y divide-line">
                {staffList.map((member) => {
                  const isSelf = member.uid === sessionUser.uid;
                  const canEdit =
                    !isSelf &&
                    (sessionUser.role === 'super_admin' || member.role !== 'super_admin');
                  return (
                    <div key={member.uid} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar
                          initials={member.displayName.slice(0, 2)}
                          size={36}
                          tone={member.isActive ? 'blue' : 'navy'}
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-ink truncate">
                            {member.displayName} {isSelf && <span className="text-xs text-ink-muted">(you)</span>}
                          </p>
                          <p className="text-xs text-ink-muted truncate">
                            {member.email}
                            {member.department ? ` · ${member.department}` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          aria-label={`Role for ${member.displayName}`}
                          value={member.role}
                          disabled={!canEdit}
                          onChange={(e) => void handleRoleChange(member, e.target.value as UserRole)}
                          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink disabled:opacity-60"
                        >
                          {assignableRoles.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                        <Button
                          variant={member.isActive ? 'secondary' : 'primary'}
                          size="sm"
                          disabled={!canEdit}
                          leftIcon={<Power className="h-3.5 w-3.5" />}
                          onClick={() => void handleToggleActive(member)}
                        >
                          {member.isActive ? 'Deactivate' : 'Reactivate'}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      )}

      {adminTab === 'import' && (
        <div className="space-y-5">
          <Card className="p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold text-ink">
                  Import official student records
                </h3>
                <p className="text-xs text-ink-secondary mt-0.5">
                  Accepts <span className="font-mono">.csv</span> and <span className="font-mono">.xlsx</span> (max 5 MB, 1,000 rows). Every row is validated before committing—checking duplicates, conflicting parent mobiles, and school/academic-year scope.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Download className="h-3.5 w-3.5" />}
                onClick={handleDownloadSampleCsv}
              >
                Sample CSV
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <Input
                label="Academic year"
                value={importYear}
                onChange={(e) => setImportYear(e.target.value)}
                placeholder="2026-27"
                hint="All rows must match this session."
              />
              <div className="sm:col-span-2 flex flex-col gap-1.5">
                <label htmlFor="roster-file-input" className="text-xs font-medium text-ink-secondary">
                  Student roster spreadsheet (.csv or .xlsx)
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    id="roster-file-input"
                    type="file"
                    accept=".csv,.xlsx"
                    onChange={(e) => void handleFileChange(e)}
                    className="block w-full text-xs text-ink-secondary file:mr-3 file:h-9 file:px-3.5 file:rounded-lg file:border file:border-line file:bg-surface-subtle file:text-xs file:font-medium file:text-ink hover:file:bg-line/60 file:cursor-pointer"
                  />
                  {selectedFile && (
                    <Button variant="secondary" size="sm" onClick={() => void handleRevalidate()} disabled={importBusy}>
                      Re-validate
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {importError && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-4 py-3 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{importError}</span>
              </div>
            )}

            {commitResult && (
              <div role="status" className="rounded-xl border border-line bg-success-soft/70 p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-success">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Batch committed — {commitResult.importedCount} student account(s) provisioned
                </div>
                <p className="text-xs text-ink-secondary">
                  Batch ID <span className="font-mono">{commitResult.batchId}</span> · Auto-linked{' '}
                  {commitResult.linkedParentsCount} to existing verified parent accounts · Recorded in audit log{' '}
                  <span className="font-mono">{commitResult.auditLogId}</span>. Student initial passwords are stored strictly as salted scrypt hashes and issued only through the linked parent account.
                </p>
              </div>
            )}
          </Card>

          {validationReport && (
            <Card className="p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="font-display text-sm font-semibold text-ink">
                    Validation preview — {validationReport.fileName}
                  </h4>
                  <p className="text-xs text-ink-secondary mt-0.5 tabular-nums">
                    {validationReport.totalRows} rows ·{' '}
                    <span className="text-success font-medium">{validationReport.validRowsCount} valid</span> ·{' '}
                    <span className={validationReport.errorCount > 0 ? 'text-danger font-medium' : 'text-ink-muted'}>
                      {validationReport.errorCount} blocking errors
                    </span>
                  </p>
                </div>
                <Button
                  leftIcon={<Upload className="h-4 w-4" />}
                  disabled={!validationReport.canCommit || importBusy}
                  onClick={() => void handleCommitImport()}
                >
                  {importBusy ? 'Committing…' : `Commit ${validationReport.validRowsCount} student(s)`}
                </Button>
              </div>

              <div className="overflow-x-auto border border-line rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-subtle text-ink-secondary border-b border-line">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Row</th>
                      <th className="py-2.5 px-3 font-medium">Admission ID</th>
                      <th className="py-2.5 px-3 font-medium">Student</th>
                      <th className="py-2.5 px-3 font-medium">Class</th>
                      <th className="py-2.5 px-3 font-medium">Generated Username</th>
                      <th className="py-2.5 px-3 font-medium">Parent Mobile</th>
                      <th className="py-2.5 px-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {validationReport.previewRows.map((row) => (
                      <tr key={row.rowNumber} className="bg-surface">
                        <td className="py-2.5 px-3 tabular-nums text-ink-muted">{row.rowNumber}</td>
                        <td className="py-2.5 px-3 font-mono text-ink">{row.admissionId || '—'}</td>
                        <td className="py-2.5 px-3 font-medium text-ink">{row.fullName || '—'}</td>
                        <td className="py-2.5 px-3 text-ink-secondary">
                          {row.className} {row.sectionName}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-ink-secondary">
                          {row.generatedUsername || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-ink-secondary">{row.parentMobile}</td>
                        <td className="py-2.5 px-3">
                          {row.status === 'error' ? (
                            <span className="text-danger font-medium">
                              {row.issues.map((i) => i.message).join(' ')}
                            </span>
                          ) : (
                            <span className="text-success font-medium">Valid</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {adminTab === 'audit' && (
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">Immutable account audit trail</h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Every role assignment, deactivation, password reset, and roster import is logged for school accountability.
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void loadAdminData()}>
              Refresh
            </Button>
          </div>
          {auditLogs.length === 0 ? (
            <EmptyState
              title="No audit events yet"
              description="Administrative actions for this school will appear here chronologically."
            />
          ) : (
            <div className="divide-y divide-line">
              {auditLogs.map((log) => (
                <div key={log.id} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-sm font-medium text-ink">{log.action}</p>
                    <p className="text-xs text-ink-secondary">{log.summary}</p>
                    <p className="text-[11px] text-ink-muted">
                      {log.actorName} ({ROLE_LABELS[log.actorRole]})
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-ink-muted whitespace-nowrap shrink-0">
                    {log.timestampLabel}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
