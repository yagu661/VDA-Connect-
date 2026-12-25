import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  History,
  Plus,
  Search,
  UserCheck,
  Users,
} from 'lucide-react';
import { AnimatedModal, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  ClassSectionDTO,
  StudentEnrollmentStatus,
  StudentHistoryEventDTO,
  StudentParentLinkDTO,
  StudentSummaryDTO,
} from '@packages/types';
import { authApi } from './authApi';

interface AdminStudentsTabProps {
  accessToken: string;
  schoolId: string;
  academicYear: string;
  onDataChanged: () => void;
}

const ENROLLMENT_TONE: Record<StudentEnrollmentStatus, string> = {
  active: 'bg-success-soft text-success',
  transferred: 'bg-warning-soft text-warning',
  withdrawn: 'bg-danger-soft text-danger',
  graduated: 'bg-primary-soft text-primary-soft-ink',
};

export function AdminStudentsTab({
  accessToken,
  schoolId,
  academicYear,
  onDataChanged,
}: AdminStudentsTabProps) {
  const [students, setStudents] = useState<StudentSummaryDTO[]>([]);
  const [classes, setClasses] = useState<ClassSectionDTO[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Directory filters
  const [filterYear, setFilterYear] = useState(academicYear || '');
  const [filterClassId, setFilterClassId] = useState('');
  const [filterStatus, setFilterStatus] = useState<StudentEnrollmentStatus | ''>('');
  const [searchText, setSearchText] = useState('');
  const [searchField, setSearchField] = useState<'name' | 'admissionCode'>('name');

  // Bulk selection (max 50)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignClassId, setReassignClassId] = useState('');
  const [reassignReason, setReassignReason] = useState('');

  // Add student modal
  const [createOpen, setCreateOpen] = useState(false);
  const [cAdmCode, setCAdmCode] = useState('');
  const [cName, setCName] = useState('');
  const [cClassName, setCClassName] = useState('');
  const [cSection, setCSection] = useState('');
  const [cRoll, setCRoll] = useState('1');
  const [cYear, setCYear] = useState(academicYear || '2026-27');
  const [cMobile, setCMobile] = useState('');
  const [cParentName, setCParentName] = useState('');
  const [cRel, setCRel] = useState<'mother' | 'father' | 'guardian'>('guardian');

  // Student Profile / Detail Drawer Modal
  const [detailTarget, setDetailTarget] = useState<StudentSummaryDTO | null>(null);
  const [detailTab, setDetailTab] = useState<'edit' | 'lifecycle' | 'parents' | 'history'>('edit');
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState('');

  // Audited correction form
  const [eAdmCode, setEAdmCode] = useState('');
  const [eName, setEName] = useState('');
  const [eClassName, setEClassName] = useState('');
  const [eSection, setESection] = useState('');
  const [eRoll, setERoll] = useState('1');
  const [eYear, setEYear] = useState('');
  const [eParentName, setEParentName] = useState('');
  const [eMobile, setEMobile] = useState('');
  const [eReason, setEReason] = useState('');

  // Lifecycle form
  const [lcAction, setLcAction] = useState<'transfer' | 'withdraw' | 'graduate' | 'reactivate'>('transfer');
  const [lcDate, setLcDate] = useState(new Date().toISOString().slice(0, 10));
  const [lcDest, setLcDest] = useState('');
  const [lcReason, setLcReason] = useState('');

  // Parents & History
  const [parents, setParents] = useState<StudentParentLinkDTO[]>([]);
  const [newParentUid, setNewParentUid] = useState('');
  const [newParentRel, setNewParentRel] = useState<'mother' | 'father' | 'guardian'>('guardian');
  const [revokeReasonById, setRevokeReasonById] = useState<Record<string, string>>({});
  const [historyEvents, setHistoryEvents] = useState<StudentHistoryEventDTO[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);

  const loadClasses = useCallback(async () => {
    try {
      const res = await authApi.listClasses(accessToken, { schoolId });
      setClasses(res.classes);
    } catch {
      // ignore
    }
  }, [accessToken, schoolId]);

  const loadStudents = useCallback(
    async (cursor?: string | null) => {
      setLoading(true);
      setError('');
      try {
        const res = await authApi.listStudents(accessToken, {
          schoolId,
          academicYear: filterYear || undefined,
          classId: filterClassId || undefined,
          enrollmentStatus: filterStatus || undefined,
          search: searchText.trim() || undefined,
          searchField,
          limit: 25,
          cursor: cursor || undefined,
        });
        setStudents((prev) => (cursor ? [...prev, ...res.students] : res.students));
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
        if (!cursor) setSelectedIds([]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load student directory.');
      } finally {
        setLoading(false);
      }
    },
    [accessToken, filterClassId, filterStatus, filterYear, schoolId, searchField, searchText]
  );

  useEffect(() => {
    void loadClasses();
  }, [loadClasses]);

  useEffect(() => {
    void loadStudents(null);
  }, [loadStudents]);

  const openStudentDetail = async (student: StudentSummaryDTO) => {
    setDetailTarget(student);
    setDetailTab('edit');
    setDetailError('');
    setEAdmCode(student.admissionCode);
    setEName(student.displayName);
    setEClassName(student.className);
    setESection(student.sectionName);
    setERoll(String(student.rollNumber));
    setEYear(student.academicYear);
    setEParentName(student.parentName || '');
    setEMobile('');
    setEReason('');
    setLcReason('');
    setLcDest('');
    setDetailBusy(true);
    try {
      const [pRes, hRes] = await Promise.all([
        authApi.listStudentParents(accessToken, student.studentId, schoolId),
        authApi.listStudentHistory(accessToken, student.studentId, { schoolId, limit: 20 }),
      ]);
      setParents(pRes.parents);
      setHistoryEvents(hRes.events);
      setHistoryCursor(hRes.nextCursor);
      setHistoryHasMore(hRes.hasMore);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Could not load student metadata.');
    } finally {
      setDetailBusy(false);
    }
  };

  const refreshDetailMeta = async (studentId: string) => {
    const [dRes, pRes, hRes] = await Promise.all([
      authApi.getStudentDetail(accessToken, studentId, schoolId),
      authApi.listStudentParents(accessToken, studentId, schoolId),
      authApi.listStudentHistory(accessToken, studentId, { schoolId, limit: 20 }),
    ]);
    setDetailTarget(dRes.student);
    setParents(pRes.parents);
    setHistoryEvents(hRes.events);
    setHistoryCursor(hRes.nextCursor);
    setHistoryHasMore(hRes.hasMore);
  };

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const res = await authApi.createStudent(accessToken, {
        schoolId,
        admissionCode: cAdmCode,
        displayName: cName,
        className: cClassName,
        sectionName: cSection,
        rollNumber: Number(cRoll),
        academicYear: cYear,
        parentMobile: cMobile,
        parentName: cParentName || undefined,
        relationship: cRel,
      });
      setNotice(
        `Added ${res.student.displayName} (${res.student.admissionCode}). Username: ${res.student.username}. Initial password remains locked until verified parent generates it.`
      );
      setCreateOpen(false);
      setCAdmCode('');
      setCName('');
      setCMobile('');
      setCParentName('');
      await loadStudents(null);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create student record.');
    }
  };

  const handleSaveCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailTarget) return;
    setDetailError('');
    setDetailBusy(true);
    try {
      await authApi.updateStudentOfficial(accessToken, detailTarget.studentId, {
        schoolId,
        admissionCode: eAdmCode,
        displayName: eName,
        className: eClassName,
        sectionName: eSection,
        rollNumber: Number(eRoll),
        academicYear: eYear,
        parentName: eParentName || undefined,
        parentMobile: eMobile.trim() || undefined,
        correctionReason: eReason,
      });
      setEReason('');
      setEMobile('');
      setNotice(`Saved audited correction for ${eName}.`);
      await refreshDetailMeta(detailTarget.studentId);
      await loadStudents(null);
      onDataChanged();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Correction failed.');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleLifecycleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailTarget) return;
    setDetailError('');
    setDetailBusy(true);
    try {
      await authApi.transitionStudentLifecycle(accessToken, detailTarget.studentId, {
        schoolId,
        action: lcAction,
        effectiveDateIso: lcDate,
        reason: lcReason,
        transferDestinationSchool: lcAction === 'transfer' ? lcDest || undefined : undefined,
      });
      setNotice(`Student lifecycle updated (${lcAction}).`);
      setLcReason('');
      await refreshDetailMeta(detailTarget.studentId);
      await loadStudents(null);
      onDataChanged();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Lifecycle transition failed.');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleLinkParent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailTarget) return;
    setDetailError('');
    setDetailBusy(true);
    try {
      await authApi.linkParentToStudent(accessToken, {
        schoolId,
        parentUid: newParentUid.trim(),
        studentId: detailTarget.studentId,
        relationship: newParentRel,
      });
      setNewParentUid('');
      await refreshDetailMeta(detailTarget.studentId);
      onDataChanged();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Could not link parent.');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleRevokeParent = async (link: StudentParentLinkDTO) => {
    if (!detailTarget) return;
    const reason = (revokeReasonById[link.id] || '').trim();
    if (reason.length < 3) {
      setDetailError('Provide a short reason (at least 3 characters) before revoking a parent link.');
      return;
    }
    setDetailError('');
    setDetailBusy(true);
    try {
      await authApi.revokeParentLink(accessToken, link.id, { schoolId, reason });
      setRevokeReasonById((prev) => ({ ...prev, [link.id]: '' }));
      await refreshDetailMeta(detailTarget.studentId);
      onDataChanged();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Could not revoke parent link.');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleBulkReassign = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetCls = classes.find((c) => c.id === reassignClassId);
    if (!targetCls) return;
    setError('');
    setNotice('');
    try {
      const res = await authApi.reassignStudentsClass(accessToken, {
        schoolId,
        studentIds: selectedIds,
        targetClassId: targetCls.id,
        targetClassName: targetCls.gradeName,
        targetSectionName: targetCls.sectionName,
        targetAcademicYear: targetCls.academicYearLabel,
        reason: reassignReason,
      });
      setNotice(
        `Reassigned ${res.updatedCount} student(s) to ${targetCls.displayName} (${res.skippedAlreadyApplied} already applied).`
      );
      setReassignOpen(false);
      setReassignReason('');
      setSelectedIds([]);
      await loadStudents(null);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk reassignment failed.');
    }
  };

  const toggleSelect = (studentId: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(studentId)) return prev.filter((id) => id !== studentId);
      if (prev.length >= 50) return prev;
      return [...prev, studentId];
    });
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

      {/* Directory Controls */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">Official student directory</h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Cursor-paginated for 5,000+ rosters. Select up to 50 rows for bulk class reassignment.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {selectedIds.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<ArrowRightLeft className="h-3.5 w-3.5" />}
                onClick={() => {
                  setReassignClassId(classes[0]?.id || '');
                  setReassignOpen(true);
                }}
              >
                Reassign ({selectedIds.length})
              </Button>
            )}
            <Button size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>
              Add student
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div className="lg:col-span-2 flex gap-1.5">
            <select
              aria-label="Search field"
              value={searchField}
              onChange={(e) => setSearchField(e.target.value as 'name' | 'admissionCode')}
              className="h-9 rounded-lg border border-line bg-surface px-2 text-xs text-ink shrink-0"
            >
              <option value="name">Name</option>
              <option value="admissionCode">Admission ID</option>
            </select>
            <div className="relative flex-1">
              <Search className="h-3.5 w-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Prefix search…"
                className="h-9 w-full rounded-lg border border-line bg-surface pl-8 pr-3 text-xs text-ink"
              />
            </div>
          </div>
          <input
            type="text"
            aria-label="Academic year filter"
            value={filterYear}
            onChange={(e) => setFilterYear(e.target.value)}
            placeholder="Year (e.g. 2026-27)"
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          />
          <select
            aria-label="Filter by class"
            value={filterClassId}
            onChange={(e) => setFilterClassId(e.target.value)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>{c.displayName}</option>
            ))}
          </select>
          <select
            aria-label="Filter by enrollment status"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value as StudentEnrollmentStatus | '')}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="transferred">Transferred</option>
            <option value="withdrawn">Withdrawn</option>
            <option value="graduated">Graduated</option>
          </select>
        </div>

        {students.length === 0 ? (
          <EmptyState
            title="No matching students"
            description="Adjust search filters or add an official student record."
          />
        ) : (
          <div className="overflow-x-auto border border-line rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-subtle text-ink-secondary border-b border-line">
                <tr>
                  <th className="py-2.5 px-3 w-8"><span className="sr-only">Select</span></th>
                  <th className="py-2.5 px-3 font-medium">Student</th>
                  <th className="py-2.5 px-3 font-medium">Admission / Username</th>
                  <th className="py-2.5 px-3 font-medium">Class / Roll</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium">Parent Contact</th>
                  <th className="py-2.5 px-3 font-medium text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {students.map((s) => (
                  <tr key={s.studentId} className="bg-surface">
                    <td className="py-2.5 px-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${s.displayName}`}
                        checked={selectedIds.includes(s.studentId)}
                        onChange={() => toggleSelect(s.studentId)}
                      />
                    </td>
                    <td className="py-2.5 px-3 font-medium text-ink">{s.displayName}</td>
                    <td className="py-2.5 px-3">
                      <p className="font-mono text-ink">{s.admissionCode}</p>
                      <p className="font-mono text-[11px] text-ink-muted">{s.username}</p>
                    </td>
                    <td className="py-2.5 px-3 text-ink-secondary">
                      {s.className}, {s.sectionName} · Roll {s.rollNumber}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md capitalize ${ENROLLMENT_TONE[s.enrollmentStatus]}`}>
                        {s.enrollmentStatus}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-ink-secondary">{s.parentMobileMasked}</td>
                    <td className="py-2.5 px-3 text-right">
                      <Button variant="secondary" size="sm" onClick={() => void openStudentDetail(s)}>
                        Open
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hasMore && (
          <div className="flex justify-center pt-1">
            <Button variant="secondary" size="sm" onClick={() => void loadStudents(nextCursor)} disabled={loading}>
              {loading ? 'Loading…' : 'Load next page'}
            </Button>
          </div>
        )}
      </Card>

      {/* Add Student Modal */}
      <AnimatedModal isOpen={createOpen} onClose={() => setCreateOpen(false)} title="Add Official Student Record">
        <form onSubmit={handleCreateStudent} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input label="Admission ID" value={cAdmCode} onChange={(e) => setCAdmCode(e.target.value)} placeholder="DEMO-2026-1001" required />
            <Input label="Academic year" value={cYear} onChange={(e) => setCYear(e.target.value)} placeholder="2026-27" required />
          </div>
          <Input label="Full student name" value={cName} onChange={(e) => setCName(e.target.value)} required />
          <div className="grid grid-cols-3 gap-2.5">
            <Input label="Class" value={cClassName} onChange={(e) => setCClassName(e.target.value)} placeholder="Class VI" required />
            <Input label="Section" value={cSection} onChange={(e) => setCSection(e.target.value)} placeholder="Section A" required />
            <Input label="Roll no." type="number" min={1} value={cRoll} onChange={(e) => setCRoll(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Parent mobile (+91)" type="tel" value={cMobile} onChange={(e) => setCMobile(e.target.value)} placeholder="10 digits" required />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="c-rel" className="text-xs font-medium text-ink-secondary">Relationship</label>
              <select id="c-rel" value={cRel} onChange={(e) => setCRel(e.target.value as 'mother' | 'father' | 'guardian')} className="h-10 rounded-[10px] border border-line bg-surface px-2.5 text-sm text-ink">
                <option value="guardian">Guardian</option>
                <option value="mother">Mother</option>
                <option value="father">Father</option>
              </select>
            </div>
          </div>
          <Input label="Parent name (optional)" value={cParentName} onChange={(e) => setCParentName(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button type="submit">Create student</Button>
          </div>
        </form>
      </AnimatedModal>

      {/* Bulk Class Reassignment Modal */}
      <AnimatedModal isOpen={reassignOpen} onClose={() => setReassignOpen(false)} title={`Bulk Reassign ${selectedIds.length} Student(s)`}>
        <form onSubmit={handleBulkReassign} className="space-y-3.5 text-xs">
          <p className="text-ink-secondary">
            Move selected students atomically into a target class/section (max 50 per batch). Every change is recorded in each student’s immutable history.
          </p>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="reassign-cls" className="font-medium text-ink-secondary">Target class & section</label>
            <select
              id="reassign-cls"
              value={reassignClassId}
              onChange={(e) => setReassignClassId(e.target.value)}
              required
              className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
            >
              {classes.filter((c) => c.isActive).map((c) => (
                <option key={c.id} value={c.id}>{c.displayName} ({c.academicYearLabel})</option>
              ))}
            </select>
          </div>
          <Input label="Reason (required)" value={reassignReason} onChange={(e) => setReassignReason(e.target.value)} placeholder="e.g. Section balancing for 2026-27" required />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={() => setReassignOpen(false)}>Cancel</Button>
            <Button type="submit">Apply reassignment</Button>
          </div>
        </form>
      </AnimatedModal>

      {/* Student Detail / Correction / Lifecycle / Parents / History Modal */}
      <AnimatedModal
        isOpen={Boolean(detailTarget)}
        onClose={() => {
          setDetailTarget(null);
          setDetailError('');
        }}
        title={detailTarget ? `${detailTarget.displayName} (${detailTarget.admissionCode})` : 'Student Record'}
      >
        {detailTarget && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-surface-subtle">
              {(
                [
                  { id: 'edit', label: 'Correction', icon: UserCheck },
                  { id: 'lifecycle', label: 'Lifecycle', icon: ArrowRightLeft },
                  { id: 'parents', label: 'Parents', icon: Users },
                  { id: 'history', label: 'History', icon: History },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDetailTab(t.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                      detailTab === t.id ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {detailError && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5">
                {detailError}
              </div>
            )}

            {detailTab === 'edit' && (
              <form onSubmit={handleSaveCorrection} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                  <Input label="Admission ID" value={eAdmCode} onChange={(e) => setEAdmCode(e.target.value)} required />
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-ink-secondary">Permanent login username</span>
                    <div className="h-10 rounded-[10px] border border-line bg-surface-subtle px-3 flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-ink">{detailTarget.username}</span>
                      <span className="text-[10px] font-medium text-ink-muted uppercase tracking-wide">Permanent</span>
                    </div>
                  </div>
                </div>
                <Input label="Full name" value={eName} onChange={(e) => setEName(e.target.value)} required />
                <div className="grid grid-cols-3 gap-2">
                  <Input label="Class" value={eClassName} onChange={(e) => setEClassName(e.target.value)} required />
                  <Input label="Section" value={eSection} onChange={(e) => setESection(e.target.value)} required />
                  <Input label="Roll" type="number" min={1} value={eRoll} onChange={(e) => setERoll(e.target.value)} required />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Input label="Academic year" value={eYear} onChange={(e) => setEYear(e.target.value)} required />
                  <Input label="Replace parent mobile" type="tel" value={eMobile} onChange={(e) => setEMobile(e.target.value)} placeholder="Optional 10 digits" />
                </div>
                <Input label="Parent name" value={eParentName} onChange={(e) => setEParentName(e.target.value)} />
                <Input
                  label="Correction reason (required for audit trail)"
                  value={eReason}
                  onChange={(e) => setEReason(e.target.value)}
                  placeholder="e.g. Spelling correction per admission register"
                  required
                />
                <div className="flex justify-end gap-2 pt-1">
                  <Button type="submit" disabled={detailBusy}>Save audited correction</Button>
                </div>
              </form>
            )}

            {detailTab === 'lifecycle' && (
              <form onSubmit={handleLifecycleSubmit} className="space-y-3 text-xs">
                <p className="text-ink-secondary leading-relaxed">
                  Current status: <strong className="text-ink capitalize">{detailTarget.enrollmentStatus}</strong>. Transferring or withdrawing immediately revokes active student sessions and blocks password resets until reactivated.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="lc-action" className="font-medium text-ink-secondary">Action</label>
                    <select id="lc-action" value={lcAction} onChange={(e) => setLcAction(e.target.value as typeof lcAction)} className="h-10 rounded-[10px] border border-line bg-surface px-2.5 text-sm text-ink">
                      <option value="transfer">Transfer out</option>
                      <option value="withdraw">Withdraw</option>
                      <option value="graduate">Graduate</option>
                      <option value="reactivate">Reactivate</option>
                    </select>
                  </div>
                  <Input label="Effective date" type="date" value={lcDate} onChange={(e) => setLcDate(e.target.value)} required />
                </div>
                {lcAction === 'transfer' && (
                  <Input label="Destination school (optional)" value={lcDest} onChange={(e) => setLcDest(e.target.value)} />
                )}
                <Input label="Reason (required)" value={lcReason} onChange={(e) => setLcReason(e.target.value)} placeholder="e.g. Family relocated" required />
                <div className="flex justify-end pt-1">
                  <Button type="submit" disabled={detailBusy}>Apply lifecycle change</Button>
                </div>
              </form>
            )}

            {detailTab === 'parents' && (
              <div className="space-y-4 text-xs">
                <div className="divide-y divide-line border border-line rounded-xl">
                  {parents.length === 0 ? (
                    <p className="p-3 text-ink-muted">No parent links found for this student.</p>
                  ) : (
                    parents.map((p) => (
                      <div key={p.id} className="p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-medium text-ink">
                              {p.parentDisplayName || p.parentUid}{' '}
                              <span className="capitalize text-ink-muted">({p.relationship})</span>
                            </p>
                            <p className="font-mono text-[11px] text-ink-muted">
                              {p.parentMobileMasked || p.parentUid} · status: {p.verificationStatus}
                            </p>
                            {p.revokeReason && (
                              <p className="text-[11px] text-danger mt-0.5">Revoked: {p.revokeReason}</p>
                            )}
                          </div>
                        </div>
                        {p.verificationStatus === 'school_approved' && (
                          <div className="flex gap-2 items-center">
                            <input
                              type="text"
                              placeholder="Reason to revoke…"
                              value={revokeReasonById[p.id] || ''}
                              onChange={(e) =>
                                setRevokeReasonById((prev) => ({ ...prev, [p.id]: e.target.value }))
                              }
                              className="h-8 flex-1 rounded-lg border border-line bg-surface px-2.5 text-xs"
                            />
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={detailBusy}
                              onClick={() => void handleRevokeParent(p)}
                            >
                              Revoke link
                            </Button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={handleLinkParent} className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                  <Input label="Parent UID" value={newParentUid} onChange={(e) => setNewParentUid(e.target.value)} placeholder="usr-par-…" required />
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="link-rel" className="text-xs font-medium text-ink-secondary">Relationship</label>
                    <select id="link-rel" value={newParentRel} onChange={(e) => setNewParentRel(e.target.value as typeof newParentRel)} className="h-10 rounded-[10px] border border-line bg-surface px-2 text-xs text-ink">
                      <option value="guardian">Guardian</option>
                      <option value="mother">Mother</option>
                      <option value="father">Father</option>
                    </select>
                  </div>
                  <Button type="submit" disabled={detailBusy}>Add link</Button>
                </form>
              </div>
            )}

            {detailTab === 'history' && (
              <div className="space-y-3 text-xs max-h-[50vh] overflow-y-auto pr-1">
                {historyEvents.length === 0 ? (
                  <p className="text-ink-muted">No recorded history events yet.</p>
                ) : (
                  <div className="divide-y divide-line">
                    {historyEvents.map((ev) => (
                      <div key={ev.id} className="py-2.5 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-ink capitalize">
                            {ev.eventType.replace(/_/g, ' ')}
                          </span>
                          <span className="font-mono text-[11px] text-ink-muted">
                            {ev.createdAtIso.slice(0, 16).replace('T', ' ')}
                          </span>
                        </div>
                        <p className="text-ink-secondary">{ev.reason}</p>
                        <p className="text-[11px] text-ink-muted">
                          By {ev.actorName} ({ev.actorRole.replace('_', ' ')})
                          {ev.changedFields.length > 0 && ` · Fields: ${ev.changedFields.join(', ')}`}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
                {historyHasMore && historyCursor && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      const more = await authApi.listStudentHistory(accessToken, detailTarget.studentId, {
                        schoolId,
                        limit: 20,
                        cursor: historyCursor,
                      });
                      setHistoryEvents((prev) => [...prev, ...more.events]);
                      setHistoryCursor(more.nextCursor);
                      setHistoryHasMore(more.hasMore);
                    }}
                  >
                    Load older events
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}
