import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  Plus,
  Save,
  Send,
  Settings2,
  Trash2,
} from 'lucide-react';
import { AnimatedModal, Button, Card, EmptyState, Input } from '@packages/ui';
import { ALL_SCHOOL_DAYS, detectTimetableConflicts } from '@packages/business-logic';
import type {
  AcademicYearDTO,
  ClassSectionDTO,
  DayOfWeek,
  PeriodSlotDTO,
  ScheduleConfigDTO,
  StaffAccountSummary,
  SubjectDTO,
  TimetableConflictDTO,
  TimetableDTO,
  TimetableEntryDTO,
  TimetableHistoryEntryDTO,
} from '@packages/types';
import { ApiClientError, authApi } from './authApi';

interface AdminTimetableTabProps {
  accessToken: string;
  schoolId: string;
  staffList: StaffAccountSummary[];
  onDataChanged: () => void;
}

const DEFAULT_PERIODS: PeriodSlotDTO[] = [
  { periodNumber: 1, label: 'Period 1', startTime: '08:15', endTime: '08:55', isBreak: false },
  { periodNumber: 2, label: 'Period 2', startTime: '08:55', endTime: '09:35', isBreak: false },
  { periodNumber: 3, label: 'Morning Recess', startTime: '09:35', endTime: '09:50', isBreak: true },
  { periodNumber: 4, label: 'Period 3', startTime: '09:50', endTime: '10:30', isBreak: false },
  { periodNumber: 5, label: 'Period 4', startTime: '10:30', endTime: '11:10', isBreak: false },
  { periodNumber: 6, label: 'Lunch Break', startTime: '11:10', endTime: '11:40', isBreak: true },
  { periodNumber: 7, label: 'Period 5', startTime: '11:40', endTime: '12:20', isBreak: false },
  { periodNumber: 8, label: 'Period 6', startTime: '12:20', endTime: '13:00', isBreak: false },
];

export function AdminTimetableTab({
  accessToken,
  schoolId,
  staffList,
  onDataChanged,
}: AdminTimetableTabProps) {
  const [academicYears, setAcademicYears] = useState<AcademicYearDTO[]>([]);
  const [selectedYearId, setSelectedYearId] = useState<string>('');
  const [classes, setClasses] = useState<ClassSectionDTO[]>([]);
  const [subjects, setSubjects] = useState<SubjectDTO[]>([]);
  const [allTimetables, setAllTimetables] = useState<TimetableDTO[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('');

  const [scheduleConfig, setScheduleConfig] = useState<ScheduleConfigDTO | null>(null);
  const [currentTimetable, setCurrentTimetable] = useState<TimetableDTO | null>(null);
  const [draftEntries, setDraftEntries] = useState<TimetableEntryDTO[]>([]);
  const [history, setHistory] = useState<TimetableHistoryEntryDTO[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  // Schedule config modal
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [cfgDays, setCfgDays] = useState<DayOfWeek[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [cfgPeriods, setCfgPeriods] = useState<PeriodSlotDTO[]>(DEFAULT_PERIODS);

  // Slot editor modal
  const [editingSlot, setEditingSlot] = useState<{ day: DayOfWeek; period: PeriodSlotDTO } | null>(null);
  const [slotSubjectId, setSlotSubjectId] = useState('');
  const [slotTeacherUid, setSlotTeacherUid] = useState('');
  const [slotTeacherName, setSlotTeacherName] = useState('');
  const [slotRoom, setSlotRoom] = useState('');
  const [slotNotes, setSlotNotes] = useState('');

  // Status & actions
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notifyOnPublish, setNotifyOnPublish] = useState(true);
  const [publishSummary, setPublishSummary] = useState('');
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [serverConflicts, setServerConflicts] = useState<TimetableConflictDTO[]>([]);

  const activeTeachers = useMemo(
    () => staffList.filter((s) => s.role === 'teacher' && s.isActive),
    [staffList]
  );

  const activeSubjects = useMemo(
    () => subjects.filter((s) => s.isActive),
    [subjects]
  );

  const loadBase = useCallback(async () => {
    setLoading(true);
    try {
      const [yearsRes, clsRes, subRes] = await Promise.all([
        authApi.listAcademicYears(accessToken, schoolId),
        authApi.listClasses(accessToken, { schoolId }),
        authApi.listSubjects(accessToken, schoolId),
      ]);
      setAcademicYears(yearsRes.academicYears);
      setClasses(clsRes.classes.filter((c) => c.isActive));
      setSubjects(subRes.subjects);

      const defaultYear =
        yearsRes.academicYears.find((y) => y.status === 'active') ?? yearsRes.academicYears[0];
      const nextYearId =
        selectedYearId && yearsRes.academicYears.some((y) => y.id === selectedYearId)
          ? selectedYearId
          : defaultYear?.id ?? '';
      setSelectedYearId(nextYearId);

      if (nextYearId) {
        const [cfgRes, ttRes] = await Promise.all([
          authApi.getScheduleConfig(accessToken, { schoolId, academicYearId: nextYearId }),
          authApi.listAdminTimetables(accessToken, { schoolId, academicYearId: nextYearId }),
        ]);
        setScheduleConfig(cfgRes.scheduleConfig);
        setAllTimetables(ttRes.timetables);
        if (cfgRes.scheduleConfig) {
          setCfgDays(cfgRes.scheduleConfig.schoolDays);
          setCfgPeriods(cfgRes.scheduleConfig.periods);
        }
      }

      const activeClasses = clsRes.classes.filter((c) => c.isActive);
      setSelectedClassId((prev) =>
        prev && activeClasses.some((c) => c.id === prev) ? prev : activeClasses[0]?.id ?? ''
      );
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load timetable configuration.',
      });
    } finally {
      setLoading(false);
    }
  }, [accessToken, schoolId, selectedYearId]);

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  const loadSelectedClass = useCallback(async () => {
    if (!selectedClassId) {
      setCurrentTimetable(null);
      setDraftEntries([]);
      setHistory([]);
      return;
    }
    try {
      const [ttRes, histRes] = await Promise.all([
        authApi.getAdminTimetable(accessToken, selectedClassId, schoolId),
        authApi.listTimetableHistory(accessToken, selectedClassId, { schoolId, limit: 15 }),
      ]);
      setCurrentTimetable(ttRes.timetable);
      setDraftEntries(ttRes.timetable?.entries ?? []);
      setScheduleConfig(ttRes.scheduleConfig);
      setServerConflicts(ttRes.conflicts);
      setHistory(histRes.history);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load class timetable.',
      });
    }
  }, [accessToken, schoolId, selectedClassId]);

  useEffect(() => {
    void loadSelectedClass();
  }, [loadSelectedClass]);

  const yearClasses = useMemo(
    () => classes.filter((c) => !selectedYearId || c.academicYearId === selectedYearId),
    [classes, selectedYearId]
  );

  const selectedYear = academicYears.find((y) => y.id === selectedYearId);
  const isArchivedYear = selectedYear?.status === 'archived';

  const liveConflicts = useMemo(() => {
    if (!scheduleConfig || !selectedClassId || !selectedYearId) return [];
    return detectTimetableConflicts({
      classId: selectedClassId,
      academicYearId: selectedYearId,
      entries: draftEntries,
      scheduleConfig,
      otherTimetables: allTimetables,
    });
  }, [scheduleConfig, selectedClassId, selectedYearId, draftEntries, allTimetables]);

  const displayedConflicts = serverConflicts.length > 0 ? serverConflicts : liveConflicts;

  const conflictKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const c of displayedConflicts) {
      keys.add(`${c.dayOfWeek}::${c.periodNumber}`);
    }
    return keys;
  }, [displayedConflicts]);

  const entryMap = useMemo(() => {
    const map = new Map<string, TimetableEntryDTO>();
    for (const e of draftEntries) {
      map.set(`${e.dayOfWeek}::${e.periodNumber}`, e);
    }
    return map;
  }, [draftEntries]);

  const openSlotEditor = (day: DayOfWeek, period: PeriodSlotDTO) => {
    if (isArchivedYear || period.isBreak) return;
    const existing = entryMap.get(`${day}::${period.periodNumber}`);
    setSlotSubjectId(existing?.subjectId ?? activeSubjects[0]?.id ?? '');
    setSlotTeacherUid(existing?.teacherUid ?? activeTeachers[0]?.uid ?? '');
    setSlotTeacherName(existing?.teacherName ?? activeTeachers[0]?.displayName ?? '');
    setSlotRoom(existing?.roomLabel ?? '');
    setSlotNotes(existing?.notes ?? '');
    setEditingSlot({ day, period });
  };

  const applySlotEdit = () => {
    if (!editingSlot) return;
    const subject = activeSubjects.find((s) => s.id === slotSubjectId);
    const teacherObj = activeTeachers.find((t) => t.uid === slotTeacherUid);
    const resolvedTeacherName = teacherObj?.displayName || slotTeacherName.trim();
    const resolvedTeacherUid =
      teacherObj?.uid || slotTeacherUid.trim() || `custom-${resolvedTeacherName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    if (!subject || !resolvedTeacherName || !slotRoom.trim()) {
      setBanner({
        kind: 'error',
        text: 'Select a subject, enter or choose a teacher, and provide a room label.',
      });
      return;
    }
    const nextEntry: TimetableEntryDTO = {
      dayOfWeek: editingSlot.day,
      periodNumber: editingSlot.period.periodNumber,
      subjectId: subject.id,
      subjectName: subject.name,
      teacherUid: resolvedTeacherUid,
      teacherName: resolvedTeacherName,
      roomLabel: slotRoom.trim(),
      notes: slotNotes.trim() || undefined,
    };
    setDraftEntries((prev) => {
      const filtered = prev.filter(
        (e) =>
          !(
            e.dayOfWeek === editingSlot.day &&
            e.periodNumber === editingSlot.period.periodNumber
          )
      );
      return [...filtered, nextEntry];
    });
    setServerConflicts([]);
    setEditingSlot(null);
  };

  const clearSlot = (day: DayOfWeek, periodNumber: number) => {
    setDraftEntries((prev) =>
      prev.filter((e) => !(e.dayOfWeek === day && e.periodNumber === periodNumber))
    );
    setServerConflicts([]);
    setEditingSlot(null);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedYearId) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await authApi.upsertScheduleConfig(accessToken, schoolId, {
        academicYearId: selectedYearId,
        schoolDays: cfgDays,
        periods: cfgPeriods,
      });
      setScheduleConfig(res.scheduleConfig);
      setShowConfigModal(false);
      setBanner({ kind: 'success', text: 'Bell schedule and school days saved.' });
      onDataChanged();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save schedule config.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!selectedClassId) return;
    setBusy(true);
    setBanner(null);
    setServerConflicts([]);
    try {
      const res = await authApi.saveTimetableDraft(accessToken, selectedClassId, schoolId, {
        entries: draftEntries,
      });
      setCurrentTimetable(res.timetable);
      setDraftEntries(res.timetable.entries);
      const [listRes, histRes] = await Promise.all([
        authApi.listAdminTimetables(accessToken, { schoolId, academicYearId: selectedYearId }),
        authApi.listTimetableHistory(accessToken, selectedClassId, { schoolId, limit: 15 }),
      ]);
      setAllTimetables(listRes.timetables);
      setHistory(histRes.history);
      setBanner({
        kind: 'success',
        text: `Draft v${res.timetable.version} saved for ${res.timetable.classDisplayName}. Parents are not notified until you publish.`,
      });
      onDataChanged();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'TIMETABLE_CONFLICT') {
        const details = err.details as { conflicts?: TimetableConflictDTO[] } | undefined;
        setServerConflicts(details?.conflicts ?? []);
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save timetable draft.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (!selectedClassId) return;
    setBusy(true);
    setBanner(null);
    setServerConflicts([]);
    try {
      // Save latest edits first if draft differs from persisted version
      await authApi.saveTimetableDraft(accessToken, selectedClassId, schoolId, {
        entries: draftEntries,
      });
      const res = await authApi.publishTimetable(accessToken, selectedClassId, schoolId, {
        summary: publishSummary.trim() || undefined,
        notifyParents: notifyOnPublish,
      });
      setCurrentTimetable(res.timetable);
      setPublishSummary('');
      const [listRes, histRes] = await Promise.all([
        authApi.listAdminTimetables(accessToken, { schoolId, academicYearId: selectedYearId }),
        authApi.listTimetableHistory(accessToken, selectedClassId, { schoolId, limit: 15 }),
      ]);
      setAllTimetables(listRes.timetables);
      setHistory(histRes.history);
      const n = res.notifications;
      setBanner({
        kind: 'success',
        text: `Published v${res.timetable.version} for ${res.timetable.classDisplayName}. Notifications: ${n.createdCount} sent, ${n.skippedDuplicates} deduped, ${n.skippedByPreference} muted.`,
      });
      onDataChanged();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'TIMETABLE_CONFLICT') {
        const details = err.details as { conflicts?: TimetableConflictDTO[] } | undefined;
        setServerConflicts(details?.conflicts ?? []);
      }
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to publish timetable.',
      });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Card className="p-6">
        <p className="text-xs text-ink-muted">Loading timetable builder…</p>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">
              Class & Section Timetable Manager
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Configure school days, periods, and breaks, edit weekly grids with live teacher/room conflict checks, and publish verified schedules.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Settings2 className="h-3.5 w-3.5" />}
              onClick={() => setShowConfigModal(true)}
              disabled={isArchivedYear}
            >
              Bell schedule
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<History className="h-3.5 w-3.5" />}
              onClick={() => setShowHistory((v) => !v)}
            >
              History ({history.length})
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div className="flex flex-col gap-1">
            <label htmlFor="tt-year" className="text-[11px] font-medium text-ink-secondary">
              Academic year
            </label>
            <select
              id="tt-year"
              value={selectedYearId}
              onChange={(e) => setSelectedYearId(e.target.value)}
              className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
            >
              {academicYears.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.label} ({y.status})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="tt-class" className="text-[11px] font-medium text-ink-secondary">
              Class / Section
            </label>
            <select
              id="tt-class"
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
            >
              {yearClasses.length === 0 ? (
                <option value="">No active classes</option>
              ) : (
                yearClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-col justify-end">
            <div className="h-9 rounded-lg bg-surface-subtle px-3 flex items-center justify-between text-xs">
              <span className="text-ink-muted">Status</span>
              <span
                className={`font-medium capitalize ${
                  currentTimetable?.status === 'published'
                    ? 'text-success'
                    : currentTimetable?.status === 'draft'
                    ? 'text-warning'
                    : 'text-ink-muted'
                }`}
              >
                {currentTimetable
                  ? `${currentTimetable.status} · v${currentTimetable.version}`
                  : 'Not created'}
              </span>
            </div>
          </div>

          <div className="flex flex-col justify-end">
            <div className="h-9 rounded-lg bg-surface-subtle px-3 flex items-center justify-between text-xs">
              <span className="text-ink-muted">Scheduled slots</span>
              <span className="font-mono font-medium text-ink">{draftEntries.length}</span>
            </div>
          </div>
        </div>

        {banner && (
          <div
            role={banner.kind === 'error' ? 'alert' : 'status'}
            className={`rounded-xl text-xs px-3.5 py-2.5 flex items-start gap-2 ${
              banner.kind === 'error'
                ? 'bg-danger-soft text-danger'
                : 'bg-success-soft text-success'
            }`}
          >
            {banner.kind === 'error' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {displayedConflicts.length > 0 && (
          <div
            role="alert"
            className="rounded-xl border border-danger/30 bg-danger-soft p-3.5 space-y-1.5"
          >
            <p className="text-xs font-semibold text-danger flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              {displayedConflicts.length} timetable{' '}
              {displayedConflicts.length === 1 ? 'conflict' : 'conflicts'} detected
            </p>
            <ul className="list-disc pl-5 text-xs text-danger/90 space-y-0.5">
              {displayedConflicts.slice(0, 6).map((c, idx) => (
                <li key={`${c.type}-${c.dayOfWeek}-${c.periodNumber}-${idx}`}>{c.message}</li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      {!scheduleConfig ? (
        <Card className="p-6">
          <EmptyState
            title="No bell schedule configured"
            description="Configure school days, periods, and breaks before assigning classes."
          />
          <div className="flex justify-center mt-4">
            <Button onClick={() => setShowConfigModal(true)} disabled={isArchivedYear}>
              Configure bell schedule
            </Button>
          </div>
        </Card>
      ) : !selectedClassId ? (
        <Card className="p-6">
          <EmptyState
            title="Select a class section"
            description="Choose an active class from the selector above to edit its timetable."
          />
        </Card>
      ) : (
        <Card className="p-4 sm:p-5 space-y-4">
          <div className="overflow-x-auto -mx-1 px-1">
            <table className="w-full min-w-[740px] border-separate border-spacing-1.5 text-left">
              <thead>
                <tr>
                  <th className="w-32 px-2 py-1.5 text-[11px] font-semibold text-ink-secondary">
                    Period / Time
                  </th>
                  {scheduleConfig.schoolDays.map((day) => (
                    <th
                      key={day}
                      className="px-2 py-1.5 text-[11px] font-semibold text-ink-secondary text-center"
                    >
                      {day}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {scheduleConfig.periods.map((period) => (
                  <tr key={period.periodNumber}>
                    <td className="px-2 py-2 rounded-lg bg-surface-subtle align-middle">
                      <p className="text-xs font-semibold text-ink">{period.label}</p>
                      <p className="text-[10px] font-mono text-ink-muted flex items-center gap-1 mt-0.5">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        {period.startTime}–{period.endTime}
                      </p>
                    </td>
                    {period.isBreak ? (
                      <td
                        colSpan={scheduleConfig.schoolDays.length}
                        className="rounded-lg bg-surface-subtle/60 border border-dashed border-line text-center py-2 text-[11px] font-medium text-ink-muted tracking-wide"
                      >
                        {period.label} · Break
                      </td>
                    ) : (
                      scheduleConfig.schoolDays.map((day) => {
                        const key = `${day}::${period.periodNumber}`;
                        const entry = entryMap.get(key);
                        const hasConflict = conflictKeys.has(key);
                        return (
                          <td key={key} className="align-top">
                            <button
                              type="button"
                              onClick={() => openSlotEditor(day, period)}
                              disabled={isArchivedYear}
                              className={`w-full min-h-[68px] rounded-lg border p-2 text-left transition-colors cursor-pointer disabled:cursor-default ${
                                hasConflict
                                  ? 'border-danger bg-danger-soft text-danger'
                                  : entry
                                  ? 'border-line bg-surface hover:border-primary hover:bg-primary-soft/20'
                                  : 'border-dashed border-line bg-surface-subtle/30 hover:border-primary/60 text-ink-muted'
                              }`}
                            >
                              {entry ? (
                                <div className="space-y-0.5">
                                  <p className="text-[11px] font-semibold text-ink leading-tight truncate">
                                    {entry.subjectName}
                                  </p>
                                  <p className="text-[10px] text-ink-secondary truncate">
                                    {entry.teacherName}
                                  </p>
                                  <p className="text-[10px] font-mono text-primary truncate">
                                    {entry.roomLabel}
                                  </p>
                                </div>
                              ) : (
                                <span className="flex items-center justify-center h-full text-[11px] gap-1 opacity-70">
                                  <Plus className="h-3 w-3" aria-hidden="true" />
                                  Assign
                                </span>
                              )}
                            </button>
                          </td>
                        );
                      })
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="pt-3 border-t border-line flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1">
              <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyOnPublish}
                  onChange={(e) => setNotifyOnPublish(e.target.checked)}
                  className="rounded border-line accent-primary"
                />
                Notify linked parents on publish
              </label>
              <input
                type="text"
                value={publishSummary}
                onChange={(e) => setPublishSummary(e.target.value)}
                placeholder="Optional change note for revision history"
                maxLength={240}
                className="h-9 flex-1 max-w-sm rounded-lg border border-line bg-surface px-3 text-xs text-ink placeholder:text-ink-muted"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Save className="h-3.5 w-3.5" />}
                onClick={() => void handleSaveDraft()}
                disabled={busy || isArchivedYear}
              >
                Save draft
              </Button>
              <Button
                size="sm"
                leftIcon={<Send className="h-3.5 w-3.5" />}
                onClick={() => void handlePublish()}
                disabled={busy || isArchivedYear || liveConflicts.length > 0}
              >
                {busy ? 'Publishing…' : 'Publish timetable'}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {showHistory && (
        <Card className="p-5 space-y-3">
          <h4 className="font-display text-sm font-semibold text-ink">
            Timetable Revision History
          </h4>
          {history.length === 0 ? (
            <p className="text-xs text-ink-muted">No revisions recorded yet for this class.</p>
          ) : (
            <div className="divide-y divide-line">
              {history.map((h) => (
                <div key={h.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium text-ink">
                      v{h.version} · {h.action === 'published' ? 'Published' : 'Draft saved'} — {h.summary}
                    </p>
                    <p className="text-[11px] text-ink-muted">
                      {h.actorName} · {h.entryCount} periods
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-ink-muted whitespace-nowrap">
                    {h.createdAtIso.replace('T', ' · ').slice(0, 19)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Slot Assignment Modal */}
      <AnimatedModal
        isOpen={Boolean(editingSlot)}
        onClose={() => setEditingSlot(null)}
        title={
          editingSlot
            ? `${editingSlot.day} · ${editingSlot.period.label} (${editingSlot.period.startTime}–${editingSlot.period.endTime})`
            : 'Edit slot'
        }
      >
        {editingSlot && (
          <div className="space-y-4">
            <div className="flex flex-col gap-1">
              <label htmlFor="slot-subject" className="text-xs font-medium text-ink-secondary">
                Subject
              </label>
              <select
                id="slot-subject"
                value={slotSubjectId}
                onChange={(e) => setSlotSubjectId(e.target.value)}
                className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
              >
                {activeSubjects.length === 0 ? (
                  <option value="">Create subjects in School & Academics first</option>
                ) : (
                  activeSubjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))
                )}
              </select>
            </div>

            {activeTeachers.length > 0 ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="slot-teacher" className="text-xs font-medium text-ink-secondary">
                  Teacher
                </label>
                <select
                  id="slot-teacher"
                  value={slotTeacherUid}
                  onChange={(e) => {
                    const nextUid = e.target.value;
                    setSlotTeacherUid(nextUid);
                    const found = activeTeachers.find((t) => t.uid === nextUid);
                    if (found) setSlotTeacherName(found.displayName);
                  }}
                  className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
                >
                  {activeTeachers.map((t) => (
                    <option key={t.uid} value={t.uid}>
                      {t.displayName} {t.department ? `· ${t.department}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <Input
                label="Teacher display name"
                value={slotTeacherName}
                onChange={(e) => setSlotTeacherName(e.target.value)}
                placeholder="e.g. Rituparna Ghosh"
                required
              />
            )}

            <Input
              label="Classroom / Lab"
              value={slotRoom}
              onChange={(e) => setSlotRoom(e.target.value)}
              placeholder="e.g. Room 204 or Science Lab 1"
              required
            />

            <Input
              label="Notes (optional)"
              value={slotNotes}
              onChange={(e) => setSlotNotes(e.target.value)}
              placeholder="e.g. Bring lab notebook"
            />

            <div className="flex items-center justify-between gap-2 pt-2">
              {entryMap.has(`${editingSlot.day}::${editingSlot.period.periodNumber}`) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => clearSlot(editingSlot.day, editingSlot.period.periodNumber)}
                >
                  Clear slot
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => setEditingSlot(null)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={applySlotEdit}>
                  Apply slot
                </Button>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* Bell Schedule Configuration Modal */}
      <AnimatedModal
        isOpen={showConfigModal}
        onClose={() => setShowConfigModal(false)}
        title="Configure School Days & Bell Schedule"
      >
        <form onSubmit={handleSaveConfig} className="space-y-4">
          <div className="space-y-2">
            <p className="text-xs font-medium text-ink-secondary">Active school days</p>
            <div className="flex flex-wrap gap-2">
              {ALL_SCHOOL_DAYS.map((day) => {
                const active = cfgDays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() =>
                      setCfgDays((prev) =>
                        prev.includes(day)
                          ? prev.filter((d) => d !== day)
                          : ALL_SCHOOL_DAYS.filter((d) => prev.includes(d) || d === day)
                      )
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                      active
                        ? 'bg-primary text-white border-primary'
                        : 'bg-surface text-ink-secondary border-line'
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-ink-secondary">Periods & breaks</p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  const nextNum = Math.max(0, ...cfgPeriods.map((p) => p.periodNumber)) + 1;
                  setCfgPeriods((prev) => [
                    ...prev,
                    {
                      periodNumber: nextNum,
                      label: `Period ${nextNum}`,
                      startTime: '13:00',
                      endTime: '13:40',
                      isBreak: false,
                    },
                  ]);
                }}
              >
                Add slot
              </Button>
            </div>
            {cfgPeriods.map((p, idx) => (
              <div
                key={p.periodNumber}
                className="grid grid-cols-12 gap-1.5 items-center bg-surface-subtle p-2 rounded-lg"
              >
                <input
                  type="text"
                  aria-label="Slot label"
                  value={p.label}
                  onChange={(e) =>
                    setCfgPeriods((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item))
                    )
                  }
                  className="col-span-4 h-8 rounded border border-line bg-surface px-2 text-xs text-ink"
                />
                <input
                  type="time"
                  aria-label="Start time"
                  value={p.startTime}
                  onChange={(e) =>
                    setCfgPeriods((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, startTime: e.target.value } : item
                      )
                    )
                  }
                  className="col-span-3 h-8 rounded border border-line bg-surface px-1 text-[11px] text-ink"
                />
                <input
                  type="time"
                  aria-label="End time"
                  value={p.endTime}
                  onChange={(e) =>
                    setCfgPeriods((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, endTime: e.target.value } : item
                      )
                    )
                  }
                  className="col-span-3 h-8 rounded border border-line bg-surface px-1 text-[11px] text-ink"
                />
                <label className="col-span-1 flex items-center justify-center" title="Is break">
                  <input
                    type="checkbox"
                    checked={p.isBreak}
                    onChange={(e) =>
                      setCfgPeriods((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, isBreak: e.target.checked } : item
                        )
                      )
                    }
                    className="accent-primary"
                  />
                </label>
                <button
                  type="button"
                  aria-label={`Remove ${p.label}`}
                  onClick={() => setCfgPeriods((prev) => prev.filter((_, i) => i !== idx))}
                  className="col-span-1 flex items-center justify-center text-ink-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setShowConfigModal(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? 'Saving…' : 'Save bell schedule'}
            </Button>
          </div>
        </form>
      </AnimatedModal>
    </div>
  );
}
