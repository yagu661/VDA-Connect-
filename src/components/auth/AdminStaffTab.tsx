import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  CheckCircle2,
  Edit3,
  Power,
  ShieldOff,
  UserPlus,
} from 'lucide-react';
import { AnimatedModal, Avatar, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  AcademicYearDTO,
  AuthSessionUser,
  ClassSectionDTO,
  StaffAccountStatus,
  StaffAccountSummary,
  SubjectDTO,
  UserRole,
} from '@packages/types';
import { authApi } from './authApi';

interface AdminStaffTabProps {
  accessToken: string;
  schoolId: string;
  sessionUser: AuthSessionUser;
  onStaffChanged: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  school_admin: 'School Admin',
  teacher: 'Teacher',
  accountant: 'Accountant',
  parent: 'Parent',
  student: 'Student',
};

const STATUS_BADGE: Record<StaffAccountStatus, string> = {
  active: 'bg-success-soft text-success',
  suspended: 'bg-warning-soft text-warning',
  deactivated: 'bg-danger-soft text-danger',
};

export function AdminStaffTab({
  accessToken,
  schoolId,
  sessionUser,
  onStaffChanged,
}: AdminStaffTabProps) {
  const [staffList, setStaffList] = useState<StaffAccountSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Filters
  const [roleFilter, setRoleFilter] = useState<UserRole | ''>('');
  const [statusFilter, setStatusFilter] = useState<StaffAccountStatus | ''>('');

  // Create form
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('teacher');
  const [newCode, setNewCode] = useState('');
  const [newDept, setNewDept] = useState('');
  const [newQual, setNewQual] = useState('');
  const [newMobile, setNewMobile] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit profile modal
  const [editTarget, setEditTarget] = useState<StaffAccountSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editDept, setEditDept] = useState('');
  const [editCode, setEditCode] = useState('');
  const [editQual, setEditQual] = useState('');
  const [editMobile, setEditMobile] = useState('');

  // Status transition modal (requires reason for suspended/deactivated)
  const [statusTarget, setStatusTarget] = useState<{
    member: StaffAccountSummary;
    nextStatus: StaffAccountStatus;
  } | null>(null);
  const [statusReason, setStatusReason] = useState('');

  // Teacher assignments modal
  const [assignTarget, setAssignTarget] = useState<StaffAccountSummary | null>(null);
  const [classes, setClasses] = useState<ClassSectionDTO[]>([]);
  const [subjects, setSubjects] = useState<SubjectDTO[]>([]);
  const [years, setYears] = useState<AcademicYearDTO[]>([]);
  const [draftAssignments, setDraftAssignments] = useState<
    Array<{
      classId: string;
      academicYearId: string;
      sectionName: string;
      subjectIds: string[];
      isClassTeacher: boolean;
      isActive: boolean;
    }>
  >([]);
  const [assignBusy, setAssignBusy] = useState(false);

  const assignableRoles: UserRole[] =
    sessionUser.role === 'super_admin'
      ? ['teacher', 'accountant', 'school_admin', 'super_admin']
      : ['teacher', 'accountant', 'school_admin'];

  const loadStaff = useCallback(
    async (cursor?: string | null) => {
      setLoading(true);
      setError('');
      try {
        const res = await authApi.listStaff(accessToken, schoolId, {
          role: roleFilter || undefined,
          accountStatus: statusFilter || undefined,
          limit: 25,
          cursor: cursor || undefined,
        });
        setStaffList((prev) => (cursor ? [...prev, ...res.staff] : res.staff));
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load staff directory.');
      } finally {
        setLoading(false);
      }
    },
    [accessToken, roleFilter, schoolId, statusFilter]
  );

  useEffect(() => {
    void loadStaff(null);
  }, [loadStaff]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setCreating(true);
    try {
      const res = await authApi.createStaff(accessToken, {
        schoolId,
        displayName: newName,
        email: newEmail,
        role: newRole,
        employeeCode: newCode || undefined,
        department: newDept || undefined,
        qualification: newQual || undefined,
        contactMobile: newMobile || undefined,
        initialPassword: newPassword,
      });
      setNotice(`Created ${ROLE_LABELS[res.staff.role]} account for ${res.staff.displayName}.`);
      setNewName('');
      setNewEmail('');
      setNewCode('');
      setNewDept('');
      setNewQual('');
      setNewMobile('');
      setNewPassword('');
      await loadStaff(null);
      onStaffChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create staff account.');
    } finally {
      setCreating(false);
    }
  };

  const handleRoleChange = async (member: StaffAccountSummary, nextRole: UserRole) => {
    if (nextRole === member.role) return;
    setError('');
    setNotice('');
    try {
      await authApi.updateStaff(accessToken, member.uid, { role: nextRole });
      setNotice(`Updated role for ${member.displayName} to ${ROLE_LABELS[nextRole]} (sessions revoked).`);
      await loadStaff(null);
      onStaffChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update role.');
    }
  };

  const handleRevokeSessions = async (member: StaffAccountSummary) => {
    setError('');
    setNotice('');
    try {
      await authApi.revokeStaffSessions(accessToken, member.uid, schoolId);
      setNotice(`Revoked all active sessions for ${member.displayName}.`);
      onStaffChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke sessions.');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setError('');
    setNotice('');
    try {
      await authApi.updateStaff(accessToken, editTarget.uid, {
        displayName: editName,
        department: editDept || undefined,
        employeeCode: editCode || undefined,
        qualification: editQual || undefined,
        contactMobile: editMobile || undefined,
      });
      setNotice(`Updated profile for ${editName}.`);
      setEditTarget(null);
      await loadStaff(null);
      onStaffChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update profile.');
    }
  };

  const handleConfirmStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusTarget) return;
    setError('');
    setNotice('');
    try {
      await authApi.updateStaff(accessToken, statusTarget.member.uid, {
        accountStatus: statusTarget.nextStatus,
        isActive: statusTarget.nextStatus === 'active',
        statusReason: statusReason.trim() || undefined,
      });
      setNotice(
        `${statusTarget.member.displayName} marked ${statusTarget.nextStatus}${
          statusTarget.nextStatus !== 'active' ? ' (active sessions revoked)' : ''
        }.`
      );
      setStatusTarget(null);
      setStatusReason('');
      await loadStaff(null);
      onStaffChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update staff status.');
    }
  };

  const openAssignmentsModal = async (member: StaffAccountSummary) => {
    setAssignTarget(member);
    setAssignBusy(true);
    setError('');
    try {
      const [aRes, cRes, sRes, yRes] = await Promise.all([
        authApi.listTeacherAssignments(accessToken, member.uid, schoolId),
        authApi.listClasses(accessToken, { schoolId }),
        authApi.listSubjects(accessToken, schoolId),
        authApi.listAcademicYears(accessToken, schoolId),
      ]);
      setClasses(cRes.classes.filter((c) => c.isActive));
      setSubjects(sRes.subjects.filter((s) => s.isActive));
      setYears(yRes.academicYears);
      setDraftAssignments(
        aRes.assignments.map((a) => ({
          classId: a.classId,
          academicYearId: a.academicYearId,
          sectionName: a.sectionName,
          subjectIds: a.subjectIds,
          isClassTeacher: a.isClassTeacher,
          isActive: a.isActive,
        }))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load teacher assignments.');
    } finally {
      setAssignBusy(false);
    }
  };

  const toggleClassAssignment = (cls: ClassSectionDTO) => {
    setDraftAssignments((prev) => {
      const exists = prev.find((a) => a.classId === cls.id);
      if (exists) return prev.filter((a) => a.classId !== cls.id);
      const yearId = cls.academicYearId || years[0]?.id || 'ay-2026-27';
      return [
        ...prev,
        {
          classId: cls.id,
          academicYearId: yearId,
          sectionName: cls.sectionName,
          subjectIds: [],
          isClassTeacher: false,
          isActive: true,
        },
      ];
    });
  };

  const toggleSubjectOnClass = (classId: string, subjectId: string) => {
    setDraftAssignments((prev) =>
      prev.map((a) => {
        if (a.classId !== classId) return a;
        const has = a.subjectIds.includes(subjectId);
        return {
          ...a,
          subjectIds: has ? a.subjectIds.filter((s) => s !== subjectId) : [...a.subjectIds, subjectId],
        };
      })
    );
  };

  const handleSaveAssignments = async () => {
    if (!assignTarget) return;
    setAssignBusy(true);
    setError('');
    setNotice('');
    try {
      await authApi.replaceTeacherAssignments(accessToken, assignTarget.uid, {
        schoolId,
        assignments: draftAssignments,
      });
      setNotice(`Saved class & subject assignments for ${assignTarget.displayName}.`);
      setAssignTarget(null);
      onStaffChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save assignments.');
    } finally {
      setAssignBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div role="status" className="rounded-xl bg-success-soft text-success text-xs font-medium px-4 py-3 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-4 py-3 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Create Staff Form */}
        <Card className="p-5 lg:col-span-4 space-y-4">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">Add school staff account</h3>
            <p className="text-xs text-ink-secondary mt-0.5">
              Salted scrypt passwords; non-super admins cannot grant <span className="font-mono">super_admin</span>.
            </p>
          </div>
          <form onSubmit={handleCreate} className="space-y-3">
            <Input label="Full name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Rituparna Ghosh" required />
            <Input label="School email" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="name@school.invalid" required />
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="stf-role" className="text-xs font-medium text-ink-secondary">Role</label>
                <select
                  id="stf-role"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className="h-10 rounded-[10px] border border-line bg-surface px-2.5 text-sm text-ink focus:border-primary"
                >
                  {assignableRoles.map((r) => (
                    <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                  ))}
                </select>
              </div>
              <Input label="Employee code" value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="Optional" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Department" value={newDept} onChange={(e) => setNewDept(e.target.value)} placeholder="Optional" />
              <Input label="Qualification" value={newQual} onChange={(e) => setNewQual(e.target.value)} placeholder="Optional" />
            </div>
            <Input label="Contact mobile (masked at rest)" type="tel" value={newMobile} onChange={(e) => setNewMobile(e.target.value)} placeholder="Optional 10 digits" />
            <Input
              label="Temporary initial password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Min 10 chars, upper, lower, digit"
              required
            />
            <Button type="submit" disabled={creating} className="w-full" leftIcon={<UserPlus className="h-4 w-4" />}>
              {creating ? 'Creating…' : 'Create staff account'}
            </Button>
          </form>
        </Card>

        {/* Directory Table */}
        <Card className="p-5 lg:col-span-8 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">Authorized staff directory</h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Scoped to <span className="font-mono">{schoolId}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter staff by role"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value as UserRole | '')}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
              >
                <option value="">All roles</option>
                {assignableRoles.map((r) => (
                  <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                ))}
              </select>
              <select
                aria-label="Filter staff by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as StaffAccountStatus | '')}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="deactivated">Deactivated</option>
              </select>
              <Button variant="secondary" size="sm" onClick={() => void loadStaff(null)} disabled={loading}>
                Refresh
              </Button>
            </div>
          </div>

          {staffList.length === 0 ? (
            <EmptyState
              title="No matching staff accounts"
              description="Adjust filters or create a new staff account."
            />
          ) : (
            <div className="divide-y divide-line">
              {staffList.map((member) => {
                const isSelf = member.uid === sessionUser.uid;
                const canEdit =
                  !isSelf && (sessionUser.role === 'super_admin' || member.role !== 'super_admin');
                const status: StaffAccountStatus =
                  member.accountStatus ?? (member.isActive ? 'active' : 'deactivated');

                return (
                  <div key={member.uid} className="py-3.5 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar
                          initials={member.displayName.slice(0, 2)}
                          size={36}
                          tone={status === 'active' ? 'blue' : 'navy'}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-sm font-medium text-ink truncate">
                              {member.displayName} {isSelf && <span className="text-xs text-ink-muted">(you)</span>}
                            </p>
                            <span className={`text-[10px] font-medium px-2 py-0.5 rounded-md capitalize ${STATUS_BADGE[status]}`}>
                              {status}
                            </span>
                          </div>
                          <p className="text-xs text-ink-muted truncate">
                            {member.email}
                            {member.department ? ` · ${member.department}` : ''}
                            {member.qualification ? ` · ${member.qualification}` : ''}
                            {member.contactMasked ? ` · ${member.contactMasked}` : ''}
                          </p>
                          {member.statusReason && status !== 'active' && (
                            <p className="text-[11px] text-warning mt-0.5">Reason: {member.statusReason}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <select
                          aria-label={`Role for ${member.displayName}`}
                          value={member.role}
                          disabled={!canEdit}
                          onChange={(e) => void handleRoleChange(member, e.target.value as UserRole)}
                          className="h-8 rounded-lg border border-line bg-surface px-2 text-xs text-ink disabled:opacity-60"
                        >
                          {assignableRoles.map((r) => (
                            <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                          ))}
                        </select>
                        {member.role === 'teacher' && (
                          <Button
                            variant="secondary"
                            size="sm"
                            leftIcon={<BookMarked className="h-3.5 w-3.5" />}
                            onClick={() => void openAssignmentsModal(member)}
                          >
                            Assign
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!canEdit}
                          leftIcon={<Edit3 className="h-3.5 w-3.5" />}
                          onClick={() => {
                            setEditTarget(member);
                            setEditName(member.displayName);
                            setEditDept(member.department || '');
                            setEditCode(member.employeeCode || '');
                            setEditQual(member.qualification || '');
                            setEditMobile('');
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!canEdit}
                          leftIcon={<ShieldOff className="h-3.5 w-3.5" />}
                          onClick={() => void handleRevokeSessions(member)}
                        >
                          Revoke
                        </Button>
                        {status === 'active' ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!canEdit}
                            leftIcon={<Power className="h-3.5 w-3.5" />}
                            onClick={() => {
                              setStatusReason('');
                              setStatusTarget({ member, nextStatus: 'suspended' });
                            }}
                          >
                            Suspend
                          </Button>
                        ) : (
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={!canEdit}
                            onClick={() => {
                              setStatusReason('');
                              setStatusTarget({ member, nextStatus: 'active' });
                            }}
                          >
                            Reactivate
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {hasMore && (
            <div className="pt-2 flex justify-center">
              <Button variant="secondary" size="sm" onClick={() => void loadStaff(nextCursor)} disabled={loading}>
                {loading ? 'Loading…' : 'Load more staff'}
              </Button>
            </div>
          )}
        </Card>
      </div>

      {/* Edit Staff Modal */}
      <AnimatedModal
        isOpen={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title="Edit Staff Profile"
      >
        <form onSubmit={handleSaveEdit} className="space-y-3">
          <Input label="Full name" value={editName} onChange={(e) => setEditName(e.target.value)} required />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Department" value={editDept} onChange={(e) => setEditDept(e.target.value)} />
            <Input label="Employee code" value={editCode} onChange={(e) => setEditCode(e.target.value)} />
          </div>
          <Input label="Qualification" value={editQual} onChange={(e) => setEditQual(e.target.value)} />
          <Input label="Replace contact mobile (optional)" type="tel" value={editMobile} onChange={(e) => setEditMobile(e.target.value)} placeholder="10 digits" />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditTarget(null)}>Cancel</Button>
            <Button type="submit">Save changes</Button>
          </div>
        </form>
      </AnimatedModal>

      {/* Status Change Modal */}
      <AnimatedModal
        isOpen={Boolean(statusTarget)}
        onClose={() => {
          setStatusTarget(null);
          setStatusReason('');
        }}
        title="Update Staff Account Status"
      >
        {statusTarget && (
          <form onSubmit={handleConfirmStatus} className="space-y-3.5">
            <p className="text-xs text-ink-secondary leading-relaxed">
              Update <strong className="text-ink">{statusTarget.member.displayName}</strong>’s account status. Suspended or deactivated accounts immediately lose all active sessions.
            </p>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="status-select" className="text-xs font-medium text-ink-secondary">Target status</label>
              <select
                id="status-select"
                value={statusTarget.nextStatus}
                onChange={(e) =>
                  setStatusTarget({ ...statusTarget, nextStatus: e.target.value as StaffAccountStatus })
                }
                className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended (temporary)</option>
                <option value="deactivated">Deactivated</option>
              </select>
            </div>
            <Input
              label={statusTarget.nextStatus === 'active' ? 'Reason (optional)' : 'Reason (required for audit log)'}
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="e.g. Leave of absence / role completed"
              required={statusTarget.nextStatus !== 'active'}
            />
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" onClick={() => setStatusTarget(null)}>Cancel</Button>
              <Button type="submit">Confirm status change</Button>
            </div>
          </form>
        )}
      </AnimatedModal>

      {/* Teacher Class/Subject Assignments Modal */}
      <AnimatedModal
        isOpen={Boolean(assignTarget)}
        onClose={() => setAssignTarget(null)}
        title={assignTarget ? `Assignments — ${assignTarget.displayName}` : 'Teacher Assignments'}
      >
        <div className="space-y-4 text-xs">
          {assignBusy ? (
            <p className="text-ink-muted">Loading classes and subjects…</p>
          ) : classes.length === 0 ? (
            <p className="text-ink-muted">Create classes in the School & Academics tab first.</p>
          ) : (
            <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
              {classes.map((cls) => {
                const current = draftAssignments.find((a) => a.classId === cls.id);
                return (
                  <div key={cls.id} className="rounded-xl border border-line p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 font-medium text-ink cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(current)}
                          onChange={() => toggleClassAssignment(cls)}
                        />
                        {cls.displayName} <span className="font-mono text-ink-muted">({cls.academicYearLabel})</span>
                      </label>
                      {current && (
                        <label className="flex items-center gap-1.5 text-[11px] text-ink-secondary cursor-pointer">
                          <input
                            type="checkbox"
                            checked={current.isClassTeacher}
                            onChange={(e) =>
                              setDraftAssignments((prev) =>
                                prev.map((a) =>
                                  a.classId === cls.id ? { ...a, isClassTeacher: e.target.checked } : a
                                )
                              )
                            }
                          />
                          Class teacher
                        </label>
                      )}
                    </div>
                    {current && subjects.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1 pl-5">
                        {subjects.map((sub) => (
                          <label key={sub.id} className="inline-flex items-center gap-1 text-[11px] text-ink-secondary cursor-pointer">
                            <input
                              type="checkbox"
                              checked={current.subjectIds.includes(sub.id)}
                              onChange={() => toggleSubjectOnClass(cls.id, sub.id)}
                            />
                            {sub.name}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setAssignTarget(null)}>Cancel</Button>
            <Button onClick={() => void handleSaveAssignments()} disabled={assignBusy || classes.length === 0}>
              Save assignments
            </Button>
          </div>
        </div>
      </AnimatedModal>
    </div>
  );
}
