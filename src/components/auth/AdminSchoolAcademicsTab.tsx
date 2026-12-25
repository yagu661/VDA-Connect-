import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CalendarDays,
  BookOpen,
  Layers,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Pencil,
  Lock,
} from 'lucide-react';
import { AnimatedModal, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  AcademicYearDTO,
  AcademicYearStatus,
  ClassSectionDTO,
  SchoolProfileDTO,
  StaffAccountSummary,
  SubjectDTO,
  UserRole,
} from '@packages/types';
import { authApi, type RolePermissionsMatrixResponse } from './authApi';

interface AdminSchoolAcademicsTabProps {
  accessToken: string;
  schoolId: string;
  staffList: StaffAccountSummary[];
  onStructureChanged: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  school_admin: 'School Admin',
  teacher: 'Teacher',
  accountant: 'Accountant',
  parent: 'Parent',
  student: 'Student',
};

const YEAR_STATUS_STYLES: Record<AcademicYearStatus, string> = {
  active: 'bg-success-soft text-success',
  draft: 'bg-warning-soft text-warning',
  archived: 'bg-surface-subtle text-ink-muted',
};

export function AdminSchoolAcademicsTab({
  accessToken,
  schoolId,
  staffList,
  onStructureChanged,
}: AdminSchoolAcademicsTabProps) {
  const [school, setSchool] = useState<SchoolProfileDTO | null>(null);
  const [years, setYears] = useState<AcademicYearDTO[]>([]);
  const [classes, setClasses] = useState<ClassSectionDTO[]>([]);
  const [subjects, setSubjects] = useState<SubjectDTO[]>([]);
  const [rbac, setRbac] = useState<RolePermissionsMatrixResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Profile form state
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [motto, setMotto] = useState('');
  const [location, setLocation] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [address, setAddress] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [schoolCode, setSchoolCode] = useState('');
  const [gradingScale, setGradingScale] = useState('');
  const [workingDaysPerWeek, setWorkingDaysPerWeek] = useState('');
  const [defaultClassCapacity, setDefaultClassCapacity] = useState('');

  // New academic year state
  const [newYearLabel, setNewYearLabel] = useState('');
  const [newYearStart, setNewYearStart] = useState('');
  const [newYearEnd, setNewYearEnd] = useState('');

  // New class state
  const [classYearId, setClassYearId] = useState('');
  const [gradeName, setGradeName] = useState('');
  const [sectionName, setSectionName] = useState('');
  const [classTeacherUid, setClassTeacherUid] = useState('');
  const [capacity, setCapacity] = useState('45');

  // Edit class modal state
  const [editClassTarget, setEditClassTarget] = useState<ClassSectionDTO | null>(null);
  const [editGradeName, setEditGradeName] = useState('');
  const [editSectionName, setEditSectionName] = useState('');
  const [editClassTeacherUid, setEditClassTeacherUid] = useState('');
  const [editClassCapacity, setEditClassCapacity] = useState('');

  // New subject state
  const [subName, setSubName] = useState('');
  const [subCode, setSubCode] = useState('');
  const [subDept, setSubDept] = useState('');
  const [subYearId, setSubYearId] = useState('');
  const [subClassIds, setSubClassIds] = useState<string[]>([]);
  const [subIsElective, setSubIsElective] = useState(false);
  const [subComboGroup, setSubComboGroup] = useState('');

  // Edit subject modal state
  const [editSubTarget, setEditSubTarget] = useState<SubjectDTO | null>(null);
  const [editSubName, setEditSubName] = useState('');
  const [editSubCode, setEditSubCode] = useState('');
  const [editSubDept, setEditSubDept] = useState('');
  const [editSubYearId, setEditSubYearId] = useState('');
  const [editSubClassIds, setEditSubClassIds] = useState<string[]>([]);
  const [editSubIsElective, setEditSubIsElective] = useState(false);
  const [editSubComboGroup, setEditSubComboGroup] = useState('');

  const loadAll = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const [sRes, yRes, cRes, subRes, rRes] = await Promise.all([
        authApi.getSchoolProfile(accessToken, schoolId),
        authApi.listAcademicYears(accessToken, schoolId),
        authApi.listClasses(accessToken, { schoolId }),
        authApi.listSubjects(accessToken, schoolId),
        authApi.getRolePermissions(accessToken),
      ]);
      setSchool(sRes.school);
      setName(sRes.school.name);
      setShortName(sRes.school.shortName);
      setMotto(sRes.school.motto || '');
      setLocation(sRes.school.location || '');
      setTimezone(sRes.school.timezone || 'Asia/Kolkata');
      setContactEmail(sRes.school.contactEmail || '');
      setContactPhone(sRes.school.contactPhone || '');
      setAddress(sRes.school.address || '');
      setLogoUrl(sRes.school.logoUrl || '');
      setSchoolCode(sRes.school.academicSettings?.schoolCode || '');
      setGradingScale(sRes.school.academicSettings?.gradingScale || '');
      setWorkingDaysPerWeek(
        sRes.school.academicSettings?.workingDaysPerWeek
          ? String(sRes.school.academicSettings.workingDaysPerWeek)
          : ''
      );
      setDefaultClassCapacity(
        sRes.school.academicSettings?.defaultClassCapacity
          ? String(sRes.school.academicSettings.defaultClassCapacity)
          : ''
      );

      setYears(yRes.academicYears);
      if (!classYearId && yRes.academicYears.length > 0) {
        const active = yRes.academicYears.find((y) => y.isDefault || y.status === 'active');
        setClassYearId(active?.id || yRes.academicYears[0].id);
      }
      setClasses(cRes.classes);
      setSubjects(subRes.subjects);
      setRbac(rRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load school settings.');
    } finally {
      setBusy(false);
    }
  }, [accessToken, classYearId, schoolId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const teachers = staffList.filter((s) => s.role === 'teacher' && s.isActive);

  const yearStatusById = new Map(years.map((y) => [y.id, y.status]));
  const yearLabelById = new Map(years.map((y) => [y.id, y.label]));
  const classLabelById = new Map(classes.map((c) => [c.id, c.displayName]));
  const editableYears = years.filter((y) => y.status !== 'archived');

  const handleSaveSchool = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const academicSettings = {
        schoolCode: schoolCode.trim() || undefined,
        gradingScale: gradingScale.trim() || undefined,
        workingDaysPerWeek: Number(workingDaysPerWeek) > 0 ? Number(workingDaysPerWeek) : undefined,
        defaultClassCapacity:
          Number(defaultClassCapacity) > 0 ? Number(defaultClassCapacity) : undefined,
      };
      const hasSettings = Object.values(academicSettings).some((v) => v !== undefined);
      const res = await authApi.updateSchoolProfile(accessToken, {
        schoolId,
        name,
        shortName,
        motto: motto || undefined,
        location: location || undefined,
        timezone: timezone || undefined,
        contactEmail: contactEmail || undefined,
        contactPhone: contactPhone || undefined,
        address: address || undefined,
        logoUrl: logoUrl.trim(),
        academicSettings: hasSettings ? academicSettings : undefined,
      });
      setSchool(res.school);
      setNotice('School profile updated and recorded in the audit log.');
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update school profile.');
    }
  };

  const handleCreateYear = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await authApi.createAcademicYear(accessToken, {
        schoolId,
        label: newYearLabel,
        startDateIso: newYearStart,
        endDateIso: newYearEnd,
      });
      setNewYearLabel('');
      setNewYearStart('');
      setNewYearEnd('');
      setNotice('Academic year created in draft state.');
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create academic year.');
    }
  };

  const handleYearStatus = async (year: AcademicYearDTO, status: AcademicYearStatus) => {
    setError('');
    setNotice('');
    try {
      await authApi.updateAcademicYear(accessToken, year.id, {
        schoolId,
        status,
        isDefault: status === 'active' ? true : undefined,
      });
      setNotice(`Academic year ${year.label} marked ${status}.`);
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update academic year.');
    }
  };

  const handleCreateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await authApi.createClass(accessToken, {
        schoolId,
        academicYearId: classYearId,
        gradeName,
        sectionName,
        classTeacherUid: classTeacherUid || undefined,
        capacity: Number(capacity) > 0 ? Number(capacity) : undefined,
      });
      setGradeName('');
      setSectionName('');
      setClassTeacherUid('');
      setNotice('Class & section added. Active student counts update automatically via indexed aggregation.');
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create class/section.');
    }
  };

  const handleToggleClassActive = async (cls: ClassSectionDTO) => {
    setError('');
    setNotice('');
    try {
      await authApi.updateClass(accessToken, cls.id, {
        schoolId,
        isActive: !cls.isActive,
      });
      setNotice(`${cls.displayName} ${!cls.isActive ? 'activated' : 'archived'}.`);
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update class status.');
    }
  };

  const openEditClass = (cls: ClassSectionDTO) => {
    setEditClassTarget(cls);
    setEditGradeName(cls.gradeName);
    setEditSectionName(cls.sectionName);
    setEditClassTeacherUid(cls.classTeacherUid || '');
    setEditClassCapacity(cls.capacity ? String(cls.capacity) : '');
  };

  const handleSaveEditClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editClassTarget) return;
    setError('');
    setNotice('');
    try {
      await authApi.updateClass(accessToken, editClassTarget.id, {
        schoolId,
        gradeName: editGradeName,
        sectionName: editSectionName,
        classTeacherUid: editClassTeacherUid || null,
        capacity: Number(editClassCapacity) > 0 ? Number(editClassCapacity) : null,
      });
      setNotice(`Updated ${editGradeName} - ${editSectionName}.`);
      setEditClassTarget(null);
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update class/section.');
    }
  };

  const toggleClassSelection = (
    list: string[],
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    id: string
  ) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleCreateSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await authApi.createSubject(accessToken, {
        schoolId,
        name: subName,
        code: subCode,
        department: subDept || undefined,
        academicYearId: subYearId || undefined,
        classIds: subClassIds.length > 0 ? subClassIds : undefined,
        isElective: subIsElective,
        combinationGroup: subComboGroup.trim() || undefined,
      });
      setSubName('');
      setSubCode('');
      setSubDept('');
      setSubYearId('');
      setSubClassIds([]);
      setSubIsElective(false);
      setSubComboGroup('');
      setNotice('Subject added to school catalog.');
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create subject.');
    }
  };

  const openEditSubject = (sub: SubjectDTO) => {
    setEditSubTarget(sub);
    setEditSubName(sub.name);
    setEditSubCode(sub.code);
    setEditSubDept(sub.department || '');
    setEditSubYearId(sub.academicYearId || '');
    setEditSubClassIds(sub.classIds ? [...sub.classIds] : []);
    setEditSubIsElective(Boolean(sub.isElective));
    setEditSubComboGroup(sub.combinationGroup || '');
  };

  const handleSaveEditSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editSubTarget) return;
    setError('');
    setNotice('');
    try {
      await authApi.updateSubject(accessToken, editSubTarget.id, {
        schoolId,
        name: editSubName,
        code: editSubCode,
        department: editSubDept || undefined,
        academicYearId: editSubYearId || null,
        classIds: editSubClassIds,
        isElective: editSubIsElective,
        combinationGroup: editSubComboGroup.trim() || null,
      });
      setNotice(`Updated subject ${editSubName}.`);
      setEditSubTarget(null);
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update subject.');
    }
  };

  const handleToggleSubjectActive = async (sub: SubjectDTO) => {
    setError('');
    setNotice('');
    try {
      await authApi.updateSubject(accessToken, sub.id, {
        schoolId,
        isActive: !sub.isActive,
      });
      await loadAll();
      onStructureChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update subject.');
    }
  };

  return (
    <div className="space-y-5">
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

      {/* School Profile */}
      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-primary-soft text-primary flex items-center justify-center shrink-0">
              <Building2 className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-ink">School profile & settings</h3>
              <p className="text-xs text-ink-muted">
                Tenant <span className="font-mono">{schoolId}</span>
                {school?.activeAcademicYearId ? ` · Active session: ${school.academicYear}` : ''}
              </p>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void loadAll()} disabled={busy}>
            Refresh
          </Button>
        </div>

        <form onSubmit={handleSaveSchool} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <Input label="Official school name" value={name} onChange={(e) => setName(e.target.value)} required />
          <Input label="Short display name" value={shortName} onChange={(e) => setShortName(e.target.value)} required />
          <Input label="Timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Asia/Kolkata" />
          <Input label="Motto" value={motto} onChange={(e) => setMotto(e.target.value)} placeholder="Optional" />
          <Input label="Location" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="City, State" />
          <Input label="Contact email" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder="office@school.invalid" />
          <Input label="Contact phone" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} placeholder="Optional" />
          <div className="sm:col-span-2">
            <Input label="Campus address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Optional" />
          </div>
          <div className="sm:col-span-2">
            <Input
              label="School logo URL (HTTPS or /assets/...)"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
              placeholder="https://example.org/logo.png (no SVG)"
              hint="PNG, JPG, or WebP only. SVG, data:, and javascript: URLs are blocked."
            />
          </div>
          <div className="flex items-end gap-2">
            {logoUrl.trim() && /^https:\/\//i.test(logoUrl.trim()) && !/\.svg(\?|#|$)/i.test(logoUrl.trim()) && (
              <img
                src={logoUrl.trim()}
                alt="School logo preview"
                className="h-10 w-10 rounded-lg border border-line object-contain bg-surface-subtle shrink-0"
              />
            )}
            <div className="flex-1">
              <Input
                label="School code"
                value={schoolCode}
                onChange={(e) => setSchoolCode(e.target.value)}
                placeholder="e.g. VDA-KRP"
              />
            </div>
          </div>
          <Input
            label="Grading scale"
            value={gradingScale}
            onChange={(e) => setGradingScale(e.target.value)}
            placeholder="e.g. Percentage / CBSE A1–E"
          />
          <Input
            label="Working days / week"
            type="number"
            min={1}
            max={7}
            value={workingDaysPerWeek}
            onChange={(e) => setWorkingDaysPerWeek(e.target.value)}
            placeholder="e.g. 6"
          />
          <Input
            label="Default class capacity"
            type="number"
            min={1}
            max={500}
            value={defaultClassCapacity}
            onChange={(e) => setDefaultClassCapacity(e.target.value)}
            placeholder="e.g. 45"
          />
          <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-1">
            <Button type="submit" disabled={busy}>Save school profile</Button>
          </div>
        </form>
      </Card>

      {/* Academic Years */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="p-5 lg:col-span-7 space-y-4">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="font-display text-base font-semibold text-ink">Academic years</h3>
          </div>
          {years.length === 0 ? (
            <EmptyState title="No academic years" description="Create your first academic session using the form." />
          ) : (
            <div className="divide-y divide-line">
              {years.map((y) => (
                <div key={y.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium text-ink">
                      {y.label}{' '}
                      {y.isDefault && <span className="text-[11px] font-medium text-primary ml-1">Default</span>}
                    </p>
                    <p className="text-xs text-ink-muted font-mono">
                      {y.startDateIso} → {y.endDateIso}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md capitalize ${YEAR_STATUS_STYLES[y.status]}`}>
                      {y.status}
                    </span>
                    {y.status === 'archived' && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        Read-only
                      </span>
                    )}
                    {y.status !== 'active' && y.status !== 'archived' && (
                      <Button variant="secondary" size="sm" onClick={() => void handleYearStatus(y, 'active')}>
                        Set active
                      </Button>
                    )}
                    {y.status !== 'archived' && (
                      <Button variant="ghost" size="sm" onClick={() => void handleYearStatus(y, 'archived')}>
                        Archive
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5 lg:col-span-5 space-y-3.5">
          <h4 className="font-display text-sm font-semibold text-ink">Add academic year</h4>
          <form onSubmit={handleCreateYear} className="space-y-3">
            <Input
              label="Session label"
              value={newYearLabel}
              onChange={(e) => setNewYearLabel(e.target.value)}
              placeholder="2027-28"
              hint="Format: YYYY-YY"
              required
            />
            <div className="grid grid-cols-2 gap-3">
              <Input label="Start date" type="date" value={newYearStart} onChange={(e) => setNewYearStart(e.target.value)} required />
              <Input label="End date" type="date" value={newYearEnd} onChange={(e) => setNewYearEnd(e.target.value)} required />
            </div>
            <Button type="submit" className="w-full" leftIcon={<Plus className="h-4 w-4" />}>
              Create academic year
            </Button>
          </form>
        </Card>
      </div>

      {/* Classes & Sections (hotspot-free indexed counts) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="p-5 lg:col-span-8 space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 className="font-display text-base font-semibold text-ink">Classes & sections</h3>
              </div>
              <p className="text-xs text-ink-muted mt-0.5">
                Active student counts use indexed server-side aggregation with short caching—no hot counter writes during bulk imports.
              </p>
            </div>
          </div>
          {classes.length === 0 ? (
            <EmptyState title="No classes configured" description="Add grades and sections to organize student rosters." />
          ) : (
            <div className="overflow-x-auto border border-line rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-subtle text-ink-secondary border-b border-line">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Class / Section</th>
                    <th className="py-2.5 px-3 font-medium">Session</th>
                    <th className="py-2.5 px-3 font-medium text-right">Active Students</th>
                    <th className="py-2.5 px-3 font-medium text-right">Capacity</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {classes.map((cls) => {
                    const isYearArchived = yearStatusById.get(cls.academicYearId) === 'archived';
                    return (
                      <tr key={cls.id} className="bg-surface">
                        <td className="py-2.5 px-3 font-medium text-ink">{cls.displayName}</td>
                        <td className="py-2.5 px-3 font-mono text-ink-secondary">{cls.academicYearLabel}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-ink">
                          {cls.activeStudentCount ?? 0}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-ink-muted">
                          {cls.capacity ?? '—'}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={cls.isActive ? 'text-success font-medium' : 'text-ink-muted'}>
                            {cls.isActive ? 'Active' : 'Archived'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {isYearArchived ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
                              <Lock className="h-3 w-3" aria-hidden="true" />
                              Locked
                            </span>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                leftIcon={<Pencil className="h-3 w-3" />}
                                onClick={() => openEditClass(cls)}
                              >
                                Edit
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => void handleToggleClassActive(cls)}>
                                {cls.isActive ? 'Archive' : 'Restore'}
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="p-5 lg:col-span-4 space-y-3.5">
          <h4 className="font-display text-sm font-semibold text-ink">Add class / section</h4>
          <form onSubmit={handleCreateClass} className="space-y-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cls-year-select" className="text-xs font-medium text-ink-secondary">
                Academic year
              </label>
              <select
                id="cls-year-select"
                value={classYearId}
                onChange={(e) => setClassYearId(e.target.value)}
                required
                className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink focus:border-primary"
              >
                {editableYears.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label} ({y.status})
                  </option>
                ))}
              </select>
            </div>
            <Input label="Grade / Class" value={gradeName} onChange={(e) => setGradeName(e.target.value)} placeholder="e.g. Class IX" required />
            <Input label="Section" value={sectionName} onChange={(e) => setSectionName(e.target.value)} placeholder="e.g. Section A" required />
            <Input label="Capacity (optional)" type="number" min={1} max={300} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="cls-teacher-select" className="text-xs font-medium text-ink-secondary">
                Class teacher (optional)
              </label>
              <select
                id="cls-teacher-select"
                value={classTeacherUid}
                onChange={(e) => setClassTeacherUid(e.target.value)}
                className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink focus:border-primary"
              >
                <option value="">Unassigned</option>
                {teachers.map((t) => (
                  <option key={t.uid} value={t.uid}>
                    {t.displayName}
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" className="w-full" leftIcon={<Plus className="h-4 w-4" />}>
              Add class
            </Button>
          </form>
        </Card>
      </div>

      {/* Subjects & RBAC Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="p-5 lg:col-span-6 space-y-4">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="font-display text-base font-semibold text-ink">Subjects catalog</h3>
          </div>
          <form onSubmit={handleCreateSubject} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <Input label="Name" value={subName} onChange={(e) => setSubName(e.target.value)} placeholder="Mathematics" required />
              <Input label="Code" value={subCode} onChange={(e) => setSubCode(e.target.value)} placeholder="MATH-01" required />
              <Input label="Department" value={subDept} onChange={(e) => setSubDept(e.target.value)} placeholder="Sciences" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="sub-year-select" className="text-xs font-medium text-ink-secondary">
                  Academic year (optional)
                </label>
                <select
                  id="sub-year-select"
                  value={subYearId}
                  onChange={(e) => setSubYearId(e.target.value)}
                  className="h-10 rounded-[10px] border border-line bg-surface px-2.5 text-xs text-ink focus:border-primary"
                >
                  <option value="">All sessions</option>
                  {editableYears.map((y) => (
                    <option key={y.id} value={y.id}>
                      {y.label} ({y.status})
                    </option>
                  ))}
                </select>
              </div>
              <Input
                label="Combination group"
                value={subComboGroup}
                onChange={(e) => setSubComboGroup(e.target.value)}
                placeholder="e.g. Science Core"
              />
              <label className="flex items-center gap-2 h-10 text-xs text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={subIsElective}
                  onChange={(e) => setSubIsElective(e.target.checked)}
                />
                Elective subject
              </label>
            </div>
            {classes.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-ink-secondary">Assign classes (optional)</span>
                <div className="flex flex-wrap gap-2 max-h-24 overflow-y-auto border border-line rounded-lg p-2 bg-surface-subtle">
                  {classes.filter((c) => c.isActive).map((c) => (
                    <label key={c.id} className="inline-flex items-center gap-1.5 text-[11px] text-ink cursor-pointer">
                      <input
                        type="checkbox"
                        checked={subClassIds.includes(c.id)}
                        onChange={() => toggleClassSelection(subClassIds, setSubClassIds, c.id)}
                      />
                      {c.displayName}
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div className="flex justify-end">
              <Button type="submit" size="sm" leftIcon={<Plus className="h-4 w-4" />}>Add subject</Button>
            </div>
          </form>
          {subjects.length === 0 ? (
            <p className="text-xs text-ink-muted">No subjects added yet.</p>
          ) : (
            <div className="divide-y divide-line">
              {subjects.map((sub) => {
                const subLocked =
                  Boolean(sub.academicYearId) && yearStatusById.get(sub.academicYearId!) === 'archived';
                return (
                  <div key={sub.id} className="py-2.5 flex items-start justify-between gap-2 text-xs">
                    <div className="space-y-0.5">
                      <div>
                        <span className="font-medium text-ink">{sub.name}</span>
                        <span className="font-mono text-ink-muted ml-2">{sub.code}</span>
                        {sub.isElective && <span className="text-primary ml-2">Elective</span>}
                        {!sub.isActive && <span className="text-ink-muted ml-2">(Inactive)</span>}
                      </div>
                      <p className="text-[11px] text-ink-muted">
                        {[
                          sub.department,
                          sub.academicYearId ? `Session ${yearLabelById.get(sub.academicYearId) || sub.academicYearId}` : null,
                          sub.combinationGroup ? `Group: ${sub.combinationGroup}` : null,
                          sub.classIds && sub.classIds.length > 0
                            ? `Classes: ${sub.classIds.map((id) => classLabelById.get(id) || id).join(', ')}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'General school catalog'}
                      </p>
                    </div>
                    {subLocked ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted shrink-0">
                        <Lock className="h-3 w-3" aria-hidden="true" />
                        Locked
                      </span>
                    ) : (
                      <div className="inline-flex items-center gap-1 shrink-0">
                        <Button
                          variant="ghost"
                          size="sm"
                          leftIcon={<Pencil className="h-3 w-3" />}
                          onClick={() => openEditSubject(sub)}
                        >
                          Edit
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => void handleToggleSubjectActive(sub)}>
                          {sub.isActive ? 'Deactivate' : 'Activate'}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card className="p-5 lg:col-span-6 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <h3 className="font-display text-base font-semibold text-ink">Role permissions matrix (read-only)</h3>
          </div>
          {rbac ? (
            <>
              <div className="rounded-xl bg-surface-subtle p-3 text-xs text-ink-secondary space-y-1">
                <p><strong className="text-ink">Parents:</strong> {rbac.accessPolicy.parentAccess}</p>
                <p><strong className="text-ink">Students:</strong> {rbac.accessPolicy.studentAccess}</p>
              </div>
              <div className="divide-y divide-line text-xs">
                {(Object.entries(rbac.matrix) as Array<[UserRole, readonly string[]]>).map(([role, perms]) => (
                  <div key={role} className="py-2.5 flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3">
                    <span className="font-semibold text-ink w-28 shrink-0">{ROLE_LABELS[role]}</span>
                    <span className="text-ink-secondary font-mono text-[11px] leading-relaxed">
                      {perms.join(', ')}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="text-xs text-ink-muted">Loading role permissions…</p>
          )}
        </Card>
      </div>

      {/* Edit Class Modal */}
      <AnimatedModal
        isOpen={Boolean(editClassTarget)}
        onClose={() => setEditClassTarget(null)}
        title={editClassTarget ? `Edit ${editClassTarget.displayName}` : 'Edit Class'}
      >
        <form onSubmit={handleSaveEditClass} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Grade / Class" value={editGradeName} onChange={(e) => setEditGradeName(e.target.value)} required />
            <Input label="Section" value={editSectionName} onChange={(e) => setEditSectionName(e.target.value)} required />
          </div>
          <Input label="Capacity (optional)" type="number" min={1} max={500} value={editClassCapacity} onChange={(e) => setEditClassCapacity(e.target.value)} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="edit-cls-teacher" className="text-xs font-medium text-ink-secondary">
              Class teacher (optional)
            </label>
            <select
              id="edit-cls-teacher"
              value={editClassTeacherUid}
              onChange={(e) => setEditClassTeacherUid(e.target.value)}
              className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink focus:border-primary"
            >
              <option value="">Unassigned</option>
              {teachers.map((t) => (
                <option key={t.uid} value={t.uid}>
                  {t.displayName}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditClassTarget(null)}>Cancel</Button>
            <Button type="submit">Save class</Button>
          </div>
        </form>
      </AnimatedModal>

      {/* Edit Subject Modal */}
      <AnimatedModal
        isOpen={Boolean(editSubTarget)}
        onClose={() => setEditSubTarget(null)}
        title={editSubTarget ? `Edit Subject — ${editSubTarget.code}` : 'Edit Subject'}
      >
        <form onSubmit={handleSaveEditSubject} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Name" value={editSubName} onChange={(e) => setEditSubName(e.target.value)} required />
            <Input label="Code" value={editSubCode} onChange={(e) => setEditSubCode(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Department" value={editSubDept} onChange={(e) => setEditSubDept(e.target.value)} />
            <Input label="Combination group" value={editSubComboGroup} onChange={(e) => setEditSubComboGroup(e.target.value)} placeholder="Optional" />
          </div>
          <div className="grid grid-cols-2 gap-3 items-end">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="edit-sub-year" className="text-xs font-medium text-ink-secondary">
                Academic year
              </label>
              <select
                id="edit-sub-year"
                value={editSubYearId}
                onChange={(e) => setEditSubYearId(e.target.value)}
                className="h-10 rounded-[10px] border border-line bg-surface px-2.5 text-xs text-ink focus:border-primary"
              >
                <option value="">All sessions</option>
                {editableYears.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label} ({y.status})
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 h-10 text-xs text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={editSubIsElective}
                onChange={(e) => setEditSubIsElective(e.target.checked)}
              />
              Elective subject
            </label>
          </div>
          {classes.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-ink-secondary">Assigned classes</span>
              <div className="flex flex-wrap gap-2 max-h-28 overflow-y-auto border border-line rounded-lg p-2 bg-surface-subtle">
                {classes.filter((c) => c.isActive).map((c) => (
                  <label key={c.id} className="inline-flex items-center gap-1.5 text-[11px] text-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editSubClassIds.includes(c.id)}
                      onChange={() => toggleClassSelection(editSubClassIds, setEditSubClassIds, c.id)}
                    />
                    {c.displayName}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditSubTarget(null)}>Cancel</Button>
            <Button type="submit">Save subject</Button>
          </div>
        </form>
      </AnimatedModal>
    </div>
  );
}
