import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  FileWarning,
  History,
  Plus,
  RefreshCw,
  Send,
} from 'lucide-react';
import { AnimatedModal, BookLoader, Button, EmptyState, Input } from '@packages/ui';
import type {
  AssessmentDTO,
  AssessmentHistoryEntryDTO,
  AssessmentMarkEntryDTO,
  AssessmentStatus,
  AssessmentTermId,
  MarkEntryStatus,
  ResultCorrectionRequestDTO,
  TeacherWorkspaceAssignmentDTO,
} from '@packages/types';
import { authApi } from './authApi';

interface TeacherAssessmentsTabProps {
  accessToken: string;
  assignments: TeacherWorkspaceAssignmentDTO[];
}

const TERM_OPTIONS: Array<{ value: AssessmentTermId; label: string }> = [
  { value: 'term_1', label: 'Term 1' },
  { value: 'term_2', label: 'Term 2' },
  { value: 'term_3', label: 'Term 3' },
  { value: 'final', label: 'Final Examination' },
];

const STATUS_META: Record<AssessmentStatus, { label: string; badgeClass: string }> = {
  draft: { label: 'Draft', badgeClass: 'bg-surface-subtle text-ink-secondary' },
  submitted: { label: 'Pending Review', badgeClass: 'bg-warning-soft text-warning' },
  reviewed: { label: 'Reviewed', badgeClass: 'bg-primary-soft text-primary-soft-ink' },
  published: { label: 'Published', badgeClass: 'bg-success-soft text-success' },
};

const CORRECTION_STATUS_META: Record<
  ResultCorrectionRequestDTO['status'],
  { label: string; badgeClass: string }
> = {
  pending: { label: 'Pending', badgeClass: 'bg-warning-soft text-warning' },
  approved: { label: 'Approved', badgeClass: 'bg-success-soft text-success' },
  rejected: { label: 'Rejected', badgeClass: 'bg-danger-soft text-danger' },
};

interface MarkDraftRow {
  studentId: string;
  displayName: string;
  admissionCode: string;
  rollNumber: number;
  include: boolean;
  status: MarkEntryStatus;
  marksInput: string;
  remarks: string;
  existingEntry: AssessmentMarkEntryDTO | null;
}

export function TeacherAssessmentsTab({ accessToken, assignments }: TeacherAssessmentsTabProps) {
  const [classFilter, setClassFilter] = useState('');
  const [termFilter, setTermFilter] = useState<'' | AssessmentTermId>('');
  const [statusFilter, setStatusFilter] = useState<'' | AssessmentStatus>('');
  const [assessments, setAssessments] = useState<AssessmentDTO[]>([]);
  const [corrections, setCorrections] = useState<ResultCorrectionRequestDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Create / edit modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AssessmentDTO | null>(null);
  const [formClassId, setFormClassId] = useState(assignments[0]?.classId ?? '');
  const [formSubjectId, setFormSubjectId] = useState(assignments[0]?.subjects[0]?.id ?? '');
  const [formTermId, setFormTermId] = useState<AssessmentTermId>('term_1');
  const [formTitle, setFormTitle] = useState('');
  const [formDate, setFormDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [formMaxMarks, setFormMaxMarks] = useState('100');
  const [formPassingMarks, setFormPassingMarks] = useState('33');
  const [formSaving, setFormSaving] = useState(false);

  // Marks entry modal
  const [marksTarget, setMarksTarget] = useState<AssessmentDTO | null>(null);
  const [markRows, setMarkRows] = useState<MarkDraftRow[]>([]);
  const [marksLoading, setMarksLoading] = useState(false);
  const [marksSaving, setMarksSaving] = useState(false);

  // History modal
  const [historyTarget, setHistoryTarget] = useState<AssessmentDTO | null>(null);
  const [historyItems, setHistoryItems] = useState<AssessmentHistoryEntryDTO[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Correction request modal (published results only)
  const [corrTarget, setCorrTarget] = useState<AssessmentDTO | null>(null);
  const [corrStudents, setCorrStudents] = useState<
    Array<{
      studentId: string;
      displayName: string;
      admissionCode: string;
      rollNumber: number;
      entry: AssessmentMarkEntryDTO | null;
    }>
  >([]);
  const [corrStudentId, setCorrStudentId] = useState('');
  const [corrStatus, setCorrStatus] = useState<MarkEntryStatus>('present');
  const [corrMarks, setCorrMarks] = useState('');
  const [corrRemarks, setCorrRemarks] = useState('');
  const [corrReason, setCorrReason] = useState('');
  const [corrBusy, setCorrBusy] = useState(false);

  const selectedAssignment = useMemo(
    () => assignments.find((a) => a.classId === formClassId) ?? null,
    [assignments, formClassId]
  );

  useEffect(() => {
    if (!formClassId && assignments[0]?.classId) {
      setFormClassId(assignments[0].classId);
      setFormSubjectId(assignments[0].subjects[0]?.id ?? '');
    }
  }, [assignments, formClassId]);

  useEffect(() => {
    if (!selectedAssignment) return;
    if (!selectedAssignment.subjects.some((s) => s.id === formSubjectId)) {
      setFormSubjectId(selectedAssignment.subjects[0]?.id ?? '');
    }
  }, [selectedAssignment, formSubjectId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [assRes, corrRes] = await Promise.all([
        authApi.listTeacherAssessments(accessToken, {
          classId: classFilter || undefined,
          termId: termFilter || undefined,
          status: statusFilter || undefined,
          limit: 80,
        }),
        authApi.listTeacherCorrectionRequests(accessToken),
      ]);
      setAssessments(assRes.assessments);
      setCorrections(corrRes.corrections);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load assessments.',
      });
    } finally {
      setLoading(false);
    }
  }, [accessToken, classFilter, termFilter, statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openCreateModal = () => {
    setEditing(null);
    const first = assignments[0];
    setFormClassId(first?.classId ?? '');
    setFormSubjectId(first?.subjects[0]?.id ?? '');
    setFormTermId('term_1');
    setFormTitle('');
    setFormDate(new Date().toISOString().slice(0, 10));
    setFormMaxMarks('100');
    setFormPassingMarks('33');
    setFormOpen(true);
  };

  const openEditModal = (a: AssessmentDTO) => {
    setEditing(a);
    setFormClassId(a.classId);
    setFormSubjectId(a.subjectId);
    setFormTermId(a.termId);
    setFormTitle(a.title);
    setFormDate(a.assessmentDateIso);
    setFormMaxMarks(String(a.maxMarks));
    setFormPassingMarks(String(a.passingMarks));
    setFormOpen(true);
  };

  const handleSaveAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const maxMarks = Number(formMaxMarks);
    const passingMarks = Number(formPassingMarks);
    if (!Number.isFinite(maxMarks) || maxMarks < 1) {
      setBanner({ kind: 'error', text: 'Enter a valid maximum marks value (at least 1).' });
      return;
    }
    if (!Number.isFinite(passingMarks) || passingMarks < 0 || passingMarks > maxMarks) {
      setBanner({ kind: 'error', text: 'Passing marks must be between 0 and maximum marks.' });
      return;
    }

    setFormSaving(true);
    try {
      if (editing) {
        await authApi.updateAssessment(accessToken, editing.id, {
          termId: formTermId,
          title: formTitle.trim(),
          assessmentDateIso: formDate,
          maxMarks,
          passingMarks,
        });
        setBanner({ kind: 'success', text: `Updated draft "${formTitle.trim()}".` });
      } else {
        const assignment = assignments.find((a) => a.classId === formClassId);
        if (!assignment) {
          throw new Error('Select one of your assigned classes.');
        }
        await authApi.createAssessment(accessToken, {
          academicYearId: assignment.academicYearId,
          termId: formTermId,
          classId: formClassId,
          subjectId: formSubjectId,
          title: formTitle.trim(),
          assessmentDateIso: formDate,
          maxMarks,
          passingMarks,
        });
        setBanner({ kind: 'success', text: `Created draft assessment "${formTitle.trim()}".` });
      }
      setFormOpen(false);
      await loadAll();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not save assessment.',
      });
    } finally {
      setFormSaving(false);
    }
  };

  const openMarksModal = async (a: AssessmentDTO) => {
    setMarksTarget(a);
    setMarksLoading(true);
    setBanner(null);
    try {
      const detail = await authApi.getTeacherAssessmentDetail(accessToken, a.id);
      setMarksTarget(detail.assessment);
      setMarkRows(
        detail.students.map((s) => ({
          studentId: s.studentId,
          displayName: s.displayName,
          admissionCode: s.admissionCode,
          rollNumber: s.rollNumber,
          include: Boolean(s.entry),
          status: s.entry?.status ?? 'present',
          marksInput:
            s.entry && s.entry.status === 'present' && s.entry.marksObtained !== null
              ? String(s.entry.marksObtained)
              : '',
          remarks: s.entry?.remarks ?? '',
          existingEntry: s.entry,
        }))
      );
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load marks sheet.',
      });
      setMarksTarget(null);
    } finally {
      setMarksLoading(false);
    }
  };

  const handleSaveMarks = async () => {
    if (!marksTarget) return;
    setBanner(null);
    const entries: Array<{
      studentId: string;
      status: MarkEntryStatus;
      marksObtained: number | null;
      remarks?: string;
    }> = [];

    for (const row of markRows) {
      const hasInput = row.marksInput.trim() !== '' || row.status !== 'present' || row.include;
      if (!hasInput) continue;

      if (row.status === 'present') {
        if (row.marksInput.trim() === '') {
          // Leave unset rather than coercing blank to zero
          continue;
        }
        const parsed = Number(row.marksInput);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > marksTarget.maxMarks) {
          setBanner({
            kind: 'error',
            text: `Invalid mark for ${row.displayName}. Enter a value between 0 and ${marksTarget.maxMarks}.`,
          });
          return;
        }
        entries.push({
          studentId: row.studentId,
          status: 'present',
          marksObtained: parsed,
          remarks: row.remarks.trim() || undefined,
        });
      } else {
        entries.push({
          studentId: row.studentId,
          status: row.status,
          marksObtained: null,
          remarks: row.remarks.trim() || undefined,
        });
      }
    }

    if (entries.length === 0) {
      setBanner({
        kind: 'error',
        text: 'Enter marks or mark absent/exempt for at least one student before saving.',
      });
      return;
    }

    setMarksSaving(true);
    try {
      await authApi.saveAssessmentMarks(accessToken, marksTarget.id, { entries });
      setBanner({
        kind: 'success',
        text: `Saved ${entries.length} mark ${entries.length === 1 ? 'entry' : 'entries'} for "${marksTarget.title}".`,
      });
      setMarksTarget(null);
      await loadAll();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save marks.',
      });
    } finally {
      setMarksSaving(false);
    }
  };

  const handleSubmitForReview = async (a: AssessmentDTO) => {
    setBusyId(a.id);
    setBanner(null);
    try {
      await authApi.submitAssessment(accessToken, a.id);
      setBanner({
        kind: 'success',
        text: `Submitted "${a.title}" for administrator review.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit assessment.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const openHistoryModal = async (a: AssessmentDTO) => {
    setHistoryTarget(a);
    setHistoryLoading(true);
    setHistoryItems([]);
    try {
      const res = await authApi.listTeacherAssessmentHistory(accessToken, a.id);
      setHistoryItems(res.history);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load assessment history.',
      });
    } finally {
      setHistoryLoading(false);
    }
  };

  const openCorrectionModal = async (a: AssessmentDTO) => {
    setCorrTarget(a);
    setCorrReason('');
    setCorrRemarks('');
    setCorrStatus('present');
    setCorrMarks('');
    try {
      const detail = await authApi.getTeacherAssessmentDetail(accessToken, a.id);
      setCorrStudents(detail.students);
      const first = detail.students[0];
      setCorrStudentId(first?.studentId ?? '');
      if (first?.entry) {
        setCorrStatus(first.entry.status);
        setCorrMarks(first.entry.marksObtained !== null ? String(first.entry.marksObtained) : '');
        setCorrRemarks(first.entry.remarks ?? '');
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to open correction request form.',
      });
      setCorrTarget(null);
    }
  };

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!corrTarget || !corrStudentId) return;
    setBanner(null);

    let parsedMarks: number | null = null;
    if (corrStatus === 'present') {
      parsedMarks = Number(corrMarks);
      if (!Number.isFinite(parsedMarks) || parsedMarks < 0 || parsedMarks > corrTarget.maxMarks) {
        setBanner({
          kind: 'error',
          text: `Enter corrected marks between 0 and ${corrTarget.maxMarks}.`,
        });
        return;
      }
    }

    setCorrBusy(true);
    try {
      await authApi.createCorrectionRequest(accessToken, corrTarget.id, {
        studentId: corrStudentId,
        requestedStatus: corrStatus,
        requestedMarks: parsedMarks,
        requestedRemarks: corrRemarks.trim() || undefined,
        reason: corrReason.trim(),
      });
      setBanner({
        kind: 'success',
        text: 'Correction request submitted to school administration for review.',
      });
      setCorrTarget(null);
      await loadAll();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit correction request.',
      });
    } finally {
      setCorrBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold text-ink">
            Assessments & Marks Entry
          </h3>
          <p className="text-xs text-ink-secondary mt-0.5">
            Create draft assessments for assigned subjects, save partial or full marks (missing entries are never treated as zero), and submit for admin review.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadAll()}
          >
            Refresh
          </Button>
          <Button
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={openCreateModal}
          >
            New Assessment
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Filter assessments by class"
          value={classFilter}
          onChange={(e) => setClassFilter(e.target.value)}
          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
        >
          <option value="">All assigned classes</option>
          {assignments.map((a) => (
            <option key={a.classId} value={a.classId}>
              {a.classDisplayName}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter assessments by term"
          value={termFilter}
          onChange={(e) => setTermFilter(e.target.value as '' | AssessmentTermId)}
          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
        >
          <option value="">All terms</option>
          {TERM_OPTIONS.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter assessments by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as '' | AssessmentStatus)}
          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
        >
          <option value="">All statuses</option>
          <option value="draft">Draft</option>
          <option value="submitted">Pending Review</option>
          <option value="reviewed">Reviewed</option>
          <option value="published">Published</option>
        </select>
      </div>

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-xl px-3.5 py-2.5 text-xs flex items-start gap-2 ${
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

      <BookLoader isLoading={loading && assessments.length === 0} size="sm" label="Loading assessments">
        {assessments.length === 0 ? (
          <EmptyState
            title="No assessments found"
            description="Create a draft assessment for one of your assigned class subjects to begin entering marks."
          />
        ) : (
          <div className="space-y-3">
            {assessments.map((a) => {
              const statusMeta = STATUS_META[a.status];
              const isDraft = a.status === 'draft';
              const isPublished = a.status === 'published';
              const isBusy = busyId === a.id;

              return (
                <div
                  key={a.id}
                  className="rounded-xl border border-line bg-surface p-4 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${statusMeta.badgeClass}`}>
                          {statusMeta.label}
                        </span>
                        <span className="text-[11px] font-medium text-ink-secondary">
                          {a.termLabel} · {a.classDisplayName}
                        </span>
                        <span className="text-[11px] text-ink-muted">
                          {a.subjectName}
                        </span>
                      </div>
                      <h4 className="text-sm font-semibold text-ink">{a.title}</h4>
                      <p className="text-[11px] font-mono text-ink-muted">
                        Date {a.assessmentDateIso} · Max {a.maxMarks} · Pass {a.passingMarks} · v{a.version}
                      </p>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-secondary pt-0.5">
                        <span className="tabular-nums">Present: {a.enteredCount}</span>
                        <span className="tabular-nums">Absent: {a.absentCount}</span>
                        <span className="tabular-nums">Exempt: {a.exemptCount}</span>
                        <span
                          className={`tabular-nums font-medium ${
                            a.missingCount > 0 ? 'text-warning' : 'text-success'
                          }`}
                        >
                          Missing: {a.missingCount} / {a.totalStudentsCount}
                        </span>
                      </div>
                      {a.lastReviewNote && (
                        <p className="text-[11px] text-warning bg-warning-soft/40 rounded-lg px-2.5 py-1.5 mt-1">
                          Review note: {a.lastReviewNote}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <Button
                        variant="secondary"
                        size="sm"
                        leftIcon={<ClipboardCheck className="h-3.5 w-3.5" />}
                        onClick={() => void openMarksModal(a)}
                      >
                        {isDraft ? 'Enter Marks' : 'View Marks'}
                      </Button>
                      {isDraft && (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            leftIcon={<Edit3 className="h-3.5 w-3.5" />}
                            onClick={() => openEditModal(a)}
                          >
                            Edit
                          </Button>
                          <Button
                            size="sm"
                            disabled={isBusy || a.totalStudentsCount === a.missingCount}
                            leftIcon={<Send className="h-3.5 w-3.5" />}
                            onClick={() => void handleSubmitForReview(a)}
                          >
                            Submit
                          </Button>
                        </>
                      )}
                      {isPublished && (
                        <Button
                          variant="secondary"
                          size="sm"
                          leftIcon={<FileWarning className="h-3.5 w-3.5" />}
                          onClick={() => void openCorrectionModal(a)}
                        >
                          Request Correction
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<History className="h-3.5 w-3.5" />}
                        onClick={() => void openHistoryModal(a)}
                      >
                        History
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </BookLoader>

      {/* Teacher's submitted correction requests */}
      {corrections.length > 0 && (
        <div className="space-y-2.5 pt-3 border-t border-line">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
            Your Correction Requests
          </h4>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
            {corrections.map((c) => {
              const meta = CORRECTION_STATUS_META[c.status];
              return (
                <div key={c.id} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                      <span className="font-semibold text-ink">{c.studentName}</span>
                      <span className="text-ink-muted">· {c.assessmentTitle} ({c.subjectName})</span>
                    </div>
                    <p className="text-ink-secondary">
                      Change: <span className="font-mono">{c.previousStatus} ({c.previousMarks ?? '—'})</span>
                      {' → '}
                      <span className="font-mono text-ink">{c.requestedStatus} ({c.requestedMarks ?? '—'})</span>
                    </p>
                    <p className="text-ink-muted">Reason: {c.reason}</p>
                    {c.reviewNote && (
                      <p className="text-ink-secondary">Admin note: {c.reviewNote}</p>
                    )}
                  </div>
                  <span className="text-[10px] font-mono text-ink-muted whitespace-nowrap">
                    {c.createdAtIso.slice(0, 10)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Create / Edit Draft Modal */}
      <AnimatedModal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Edit Draft Assessment' : 'New Assessment'}
      >
        <form onSubmit={handleSaveAssessment} className="space-y-4">
          {!editing && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">Class & Section</span>
                <select
                  value={formClassId}
                  onChange={(e) => setFormClassId(e.target.value)}
                  className="w-full h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink"
                  required
                >
                  {assignments.map((a) => (
                    <option key={a.classId} value={a.classId}>
                      {a.classDisplayName} ({a.academicYearLabel})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">Subject</span>
                <select
                  value={formSubjectId}
                  onChange={(e) => setFormSubjectId(e.target.value)}
                  className="w-full h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink"
                  required
                >
                  {(selectedAssignment?.subjects ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-ink">Term</span>
              <select
                value={formTermId}
                onChange={(e) => setFormTermId(e.target.value as AssessmentTermId)}
                className="w-full h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink"
              >
                {TERM_OPTIONS.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <Input
              label="Assessment date"
              type="date"
              value={formDate}
              onChange={(e) => setFormDate(e.target.value)}
              required
            />
          </div>

          <Input
            label="Assessment title"
            value={formTitle}
            onChange={(e) => setFormTitle(e.target.value)}
            placeholder="e.g. Unit Test 2 — Quadratic Equations"
            required
          />

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Maximum marks"
              type="number"
              min={1}
              max={1000}
              step="0.5"
              value={formMaxMarks}
              onChange={(e) => setFormMaxMarks(e.target.value)}
              required
            />
            <Input
              label="Passing marks"
              type="number"
              min={0}
              max={1000}
              step="0.5"
              value={formPassingMarks}
              onChange={(e) => setFormPassingMarks(e.target.value)}
              required
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" type="button" onClick={() => setFormOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={formSaving}>
              {formSaving ? 'Saving…' : editing ? 'Save Changes' : 'Create Draft'}
            </Button>
          </div>
        </form>
      </AnimatedModal>

      {/* Marks Entry Modal */}
      <AnimatedModal
        isOpen={Boolean(marksTarget)}
        onClose={() => setMarksTarget(null)}
        title={marksTarget ? `Marks Sheet — ${marksTarget.title}` : 'Marks Sheet'}
      >
        {marksLoading ? (
          <div className="py-8 text-center text-xs text-ink-secondary">Loading class roster…</div>
        ) : marksTarget ? (
          <div className="space-y-4">
            <div className="rounded-lg bg-surface-subtle/60 px-3.5 py-2.5 text-xs text-ink-secondary flex flex-wrap justify-between gap-2">
              <span>
                {marksTarget.classDisplayName} · {marksTarget.subjectName} · {marksTarget.termLabel}
              </span>
              <span className="font-mono">
                Max {marksTarget.maxMarks} · Pass {marksTarget.passingMarks}
              </span>
            </div>

            {marksTarget.status !== 'draft' && (
              <p className="text-[11px] text-ink-muted bg-surface-subtle rounded-lg px-3 py-2">
                This assessment is <strong className="text-ink">{STATUS_META[marksTarget.status].label}</strong> and locked from direct edits.
                {marksTarget.status === 'published'
                  ? ' Use "Request Correction" to propose audited updates.'
                  : ''}
              </p>
            )}

            <div className="overflow-x-auto rounded-xl border border-line max-h-[55vh] overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 bg-surface-subtle border-b border-line text-ink-secondary">
                  <tr>
                    <th className="py-2 px-3 w-12">Roll</th>
                    <th className="py-2 px-3">Student</th>
                    <th className="py-2 px-3 w-28">Status</th>
                    <th className="py-2 px-3 w-24">Marks</th>
                    <th className="py-2 px-3">Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {markRows.map((row, idx) => {
                    const readOnly = marksTarget.status !== 'draft';
                    return (
                      <tr key={row.studentId}>
                        <td className="py-2 px-3 font-mono text-ink-secondary tabular-nums">
                          {row.rollNumber}
                        </td>
                        <td className="py-2 px-3">
                          <p className="font-medium text-ink">{row.displayName}</p>
                          <p className="text-[10px] font-mono text-ink-muted">{row.admissionCode}</p>
                        </td>
                        <td className="py-2 px-3">
                          <select
                            aria-label={`Status for ${row.displayName}`}
                            disabled={readOnly}
                            value={row.status}
                            onChange={(e) => {
                              const nextStatus = e.target.value as MarkEntryStatus;
                              setMarkRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        include: nextStatus !== 'present' || r.include,
                                        status: nextStatus,
                                        marksInput: nextStatus === 'present' ? r.marksInput : '',
                                      }
                                    : r
                                )
                              );
                            }}
                            className="h-8 w-full rounded-lg border border-line bg-surface px-2 text-xs text-ink disabled:opacity-60"
                          >
                            <option value="present">Present</option>
                            <option value="absent">Absent</option>
                            <option value="exempt">Exempt</option>
                          </select>
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="number"
                            aria-label={`Marks for ${row.displayName}`}
                            disabled={readOnly || row.status !== 'present'}
                            min={0}
                            max={marksTarget.maxMarks}
                            step="0.5"
                            placeholder={row.status === 'present' ? 'Missing' : '—'}
                            value={row.marksInput}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMarkRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, include: val !== '', marksInput: val } : r
                                )
                              );
                            }}
                            className="h-8 w-full rounded-lg border border-line bg-surface px-2 text-xs font-mono text-ink tabular-nums disabled:opacity-50"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            aria-label={`Remarks for ${row.displayName}`}
                            disabled={readOnly}
                            maxLength={300}
                            value={row.remarks}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMarkRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, remarks: val } : r))
                              );
                            }}
                            placeholder="Optional remark"
                            className="h-8 w-full rounded-lg border border-line bg-surface px-2 text-xs text-ink disabled:opacity-60"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="text-[11px] text-ink-muted">
              Leave marks blank for students whose papers are not yet graded — blanks remain marked as <strong>missing</strong> and are never treated as zero.
            </p>

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setMarksTarget(null)}>
                Close
              </Button>
              {marksTarget.status === 'draft' && (
                <Button disabled={marksSaving} onClick={() => void handleSaveMarks()}>
                  {marksSaving ? 'Saving…' : 'Save Marks'}
                </Button>
              )}
            </div>
          </div>
        ) : null}
      </AnimatedModal>

      {/* History Modal */}
      <AnimatedModal
        isOpen={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        title={historyTarget ? `Revision History — ${historyTarget.title}` : 'Revision History'}
      >
        {historyLoading ? (
          <div className="py-6 text-center text-xs text-ink-secondary">Loading history…</div>
        ) : historyItems.length === 0 ? (
          <p className="text-xs text-ink-muted py-4">No history entries recorded yet.</p>
        ) : (
          <div className="divide-y divide-line max-h-[55vh] overflow-y-auto">
            {historyItems.map((h) => (
              <div key={h.id} className="py-2.5 space-y-0.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink capitalize">
                    {h.action.replace(/_/g, ' ')} · v{h.version}
                  </span>
                  <span className="text-[10px] font-mono text-ink-muted">
                    {h.createdAtIso.replace('T', ' ').slice(0, 16)}
                  </span>
                </div>
                <p className="text-ink-secondary">{h.summary}</p>
                <p className="text-[10px] text-ink-muted">
                  By {h.actorName} ({h.actorRole})
                </p>
              </div>
            ))}
          </div>
        )}
      </AnimatedModal>

      {/* Correction Request Modal */}
      <AnimatedModal
        isOpen={Boolean(corrTarget)}
        onClose={() => setCorrTarget(null)}
        title={corrTarget ? `Request Correction — ${corrTarget.title}` : 'Request Correction'}
      >
        {corrTarget && (
          <form onSubmit={handleSubmitCorrection} className="space-y-4">
            <p className="text-xs text-ink-secondary">
              Published results are immutable. Submitting a correction routes the proposed change to school administration for audit and approval.
            </p>
            <label className="space-y-1 text-xs block">
              <span className="font-medium text-ink">Student</span>
              <select
                value={corrStudentId}
                onChange={(e) => {
                  const id = e.target.value;
                  setCorrStudentId(id);
                  const found = corrStudents.find((s) => s.studentId === id);
                  if (found?.entry) {
                    setCorrStatus(found.entry.status);
                    setCorrMarks(
                      found.entry.marksObtained !== null ? String(found.entry.marksObtained) : ''
                    );
                    setCorrRemarks(found.entry.remarks ?? '');
                  } else {
                    setCorrStatus('present');
                    setCorrMarks('');
                    setCorrRemarks('');
                  }
                }}
                className="w-full h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink"
                required
              >
                {corrStudents.map((s) => (
                  <option key={s.studentId} value={s.studentId}>
                    Roll {s.rollNumber} — {s.displayName} (current:{' '}
                    {s.entry
                      ? s.entry.status === 'present'
                        ? `${s.entry.marksObtained}/${corrTarget.maxMarks}`
                        : s.entry.status
                      : 'missing'}
                    )
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-ink">Corrected Status</span>
                <select
                  value={corrStatus}
                  onChange={(e) => {
                    const next = e.target.value as MarkEntryStatus;
                    setCorrStatus(next);
                    if (next !== 'present') setCorrMarks('');
                  }}
                  className="w-full h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink"
                >
                  <option value="present">Present</option>
                  <option value="absent">Absent</option>
                  <option value="exempt">Exempt</option>
                </select>
              </label>
              <Input
                label={`Corrected Marks (0–${corrTarget.maxMarks})`}
                type="number"
                min={0}
                max={corrTarget.maxMarks}
                step="0.5"
                disabled={corrStatus !== 'present'}
                value={corrMarks}
                onChange={(e) => setCorrMarks(e.target.value)}
                required={corrStatus === 'present'}
              />
            </div>

            <Input
              label="Updated remark (optional)"
              value={corrRemarks}
              onChange={(e) => setCorrRemarks(e.target.value)}
              maxLength={300}
            />

            <label className="space-y-1 text-xs block">
              <span className="font-medium text-ink">Reason for correction *</span>
              <textarea
                rows={3}
                required
                minLength={5}
                maxLength={400}
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                placeholder="Explain the re-evaluation or clerical error clearly."
                className="w-full rounded-lg border border-line bg-surface p-2.5 text-xs text-ink"
              />
            </label>

            <div className="flex justify-end gap-2">
              <Button variant="ghost" type="button" onClick={() => setCorrTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={corrBusy}>
                {corrBusy ? 'Submitting…' : 'Submit Request'}
              </Button>
            </div>
          </form>
        )}
      </AnimatedModal>
    </div>
  );
}
