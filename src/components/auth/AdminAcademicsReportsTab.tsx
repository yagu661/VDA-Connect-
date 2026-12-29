import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileText,
  History,
  RefreshCw,
  Send,
  Settings2,
  XCircle,
} from 'lucide-react';
import { AnimatedModal, BookLoader, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  AcademicYearDTO,
  AssessmentDTO,
  AssessmentHistoryEntryDTO,
  AssessmentMarkEntryDTO,
  AssessmentStatus,
  AssessmentTermId,
  ClassSectionDTO,
  CorrectionRequestStatus,
  GradingConfigDTO,
  ReportCardDTO,
  ResultCorrectionRequestDTO,
  SubjectDTO,
} from '@packages/types';
import { authApi } from './authApi';

interface AdminAcademicsReportsTabProps {
  accessToken: string;
  schoolId: string;
  onDataChanged?: () => void;
}

type SubView = 'assessments' | 'corrections' | 'report_cards' | 'grading';

const TERM_OPTIONS: Array<{ value: AssessmentTermId; label: string }> = [
  { value: 'term_1', label: 'Term 1' },
  { value: 'term_2', label: 'Term 2' },
  { value: 'term_3', label: 'Term 3' },
  { value: 'final', label: 'Final Examination' },
];

const STATUS_META: Record<AssessmentStatus, { label: string; badgeClass: string }> = {
  draft: { label: 'Draft', badgeClass: 'bg-surface-subtle text-ink-secondary' },
  submitted: { label: 'Submitted', badgeClass: 'bg-warning-soft text-warning' },
  reviewed: { label: 'Reviewed', badgeClass: 'bg-primary-soft text-primary-soft-ink' },
  published: { label: 'Published', badgeClass: 'bg-success-soft text-success' },
};

const RC_STATUS_META: Record<ReportCardDTO['status'], { label: string; badgeClass: string }> = {
  draft: { label: 'Draft', badgeClass: 'bg-surface-subtle text-ink-secondary' },
  published: { label: 'Published', badgeClass: 'bg-success-soft text-success' },
  superseded: { label: 'Superseded', badgeClass: 'bg-surface-subtle text-ink-muted' },
};

export function AdminAcademicsReportsTab({
  accessToken,
  schoolId,
  onDataChanged,
}: AdminAcademicsReportsTabProps) {
  const [subView, setSubView] = useState<SubView>('assessments');
  const [years, setYears] = useState<AcademicYearDTO[]>([]);
  const [classes, setClasses] = useState<ClassSectionDTO[]>([]);
  const [subjects, setSubjects] = useState<SubjectDTO[]>([]);

  // Filters
  const [filterYearId, setFilterYearId] = useState('');
  const [filterTermId, setFilterTermId] = useState<'' | AssessmentTermId>('');
  const [filterClassId, setFilterClassId] = useState('');
  const [filterSubjectId, setFilterSubjectId] = useState('');
  const [filterStatus, setFilterStatus] = useState<'' | AssessmentStatus>('');
  const [corrStatusFilter, setCorrStatusFilter] = useState<'' | CorrectionRequestStatus>('pending');

  // Data
  const [assessments, setAssessments] = useState<AssessmentDTO[]>([]);
  const [corrections, setCorrections] = useState<ResultCorrectionRequestDTO[]>([]);
  const [reportCards, setReportCards] = useState<ReportCardDTO[]>([]);
  const [gradingConfig, setGradingConfig] = useState<GradingConfigDTO | null>(null);
  const [passPctDraft, setPassPctDraft] = useState('33');

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Inspect / review assessment modal
  const [detailTarget, setDetailTarget] = useState<AssessmentDTO | null>(null);
  const [detailStudents, setDetailStudents] = useState<
    Array<{
      studentId: string;
      displayName: string;
      admissionCode: string;
      rollNumber: number;
      entry: AssessmentMarkEntryDTO | null;
    }>
  >([]);
  const [reviewNote, setReviewNote] = useState('');
  const [notifyParents, setNotifyParents] = useState(true);

  // History modal
  const [historyTarget, setHistoryTarget] = useState<AssessmentDTO | null>(null);
  const [historyItems, setHistoryItems] = useState<AssessmentHistoryEntryDTO[]>([]);

  // Correction review modal
  const [corrReviewTarget, setCorrReviewTarget] = useState<ResultCorrectionRequestDTO | null>(null);
  const [corrNote, setCorrNote] = useState('');

  // Report card generation form
  const [rcClassId, setRcClassId] = useState('');
  const [rcTermId, setRcTermId] = useState<AssessmentTermId>('term_1');
  const [rcTeacherRemarks, setRcTeacherRemarks] = useState('');
  const [rcAdminRemarks, setRcAdminRemarks] = useState('');
  const [rcPublishNow, setRcPublishNow] = useState(false);
  const [rcGenerating, setRcGenerating] = useState(false);

  const loadMetadata = useCallback(async () => {
    try {
      const [ayRes, clsRes, subRes] = await Promise.all([
        authApi.listAcademicYears(accessToken, schoolId),
        authApi.listClasses(accessToken, { schoolId }),
        authApi.listSubjects(accessToken, schoolId),
      ]);
      setYears(ayRes.academicYears);
      setClasses(clsRes.classes);
      setSubjects(subRes.subjects);
      setFilterYearId((prev) => prev || ayRes.academicYears.find((y) => y.isDefault)?.id || ayRes.academicYears[0]?.id || '');
      setRcClassId((prev) => prev || clsRes.classes[0]?.id || '');
    } catch {
      // handled in loadData
    }
  }, [accessToken, schoolId]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [assRes, corrRes, rcRes, gcRes] = await Promise.all([
        authApi.listAdminAssessments(accessToken, {
          schoolId,
          academicYearId: filterYearId || undefined,
          termId: filterTermId || undefined,
          classId: filterClassId || undefined,
          subjectId: filterSubjectId || undefined,
          status: filterStatus || undefined,
        }),
        authApi.listAdminCorrectionRequests(accessToken, {
          schoolId,
          status: corrStatusFilter || undefined,
        }),
        authApi.listAdminReportCards(accessToken, {
          schoolId,
          classId: filterClassId || undefined,
          termId: filterTermId || undefined,
        }),
        authApi.getGradingConfig(accessToken, {
          schoolId,
          academicYearId: filterYearId || 'ay-2026-27',
        }),
      ]);
      setAssessments(assRes.assessments);
      setCorrections(corrRes.corrections);
      setReportCards(rcRes.reportCards);
      setGradingConfig(gcRes.gradingConfig);
      setPassPctDraft(String(gcRes.gradingConfig.passPercentage));
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load academic progress data.',
      });
    } finally {
      setLoading(false);
    }
  }, [
    accessToken,
    schoolId,
    filterYearId,
    filterTermId,
    filterClassId,
    filterSubjectId,
    filterStatus,
    corrStatusFilter,
  ]);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const pendingCorrectionCount = corrections.filter((c) => c.status === 'pending').length;

  const openAssessmentDetail = async (a: AssessmentDTO) => {
    setBanner(null);
    setReviewNote('');
    try {
      const detail = await authApi.getAdminAssessmentDetail(accessToken, a.id, schoolId);
      setDetailTarget(detail.assessment);
      setDetailStudents(detail.students);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load marks details.',
      });
    }
  };

  const handleReviewDecision = async (decision: 'approve' | 'reject') => {
    if (!detailTarget) return;
    setBusyId(detailTarget.id);
    setBanner(null);
    try {
      await authApi.reviewAssessment(accessToken, detailTarget.id, schoolId, {
        decision,
        note: reviewNote.trim() || undefined,
      });
      setBanner({
        kind: 'success',
        text:
          decision === 'approve'
            ? `Approved "${detailTarget.title}". Ready to publish.`
            : `Returned "${detailTarget.title}" to teacher draft.`,
      });
      setDetailTarget(null);
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to review assessment.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handlePublishAssessment = async (a: AssessmentDTO) => {
    setBusyId(a.id);
    setBanner(null);
    try {
      const res = await authApi.publishAssessment(accessToken, a.id, schoolId, {
        notifyParents,
      });
      setBanner({
        kind: 'success',
        text: `Published "${a.title}". Alerts created: ${res.notifications.createdCount} (${res.notifications.skippedDuplicates} duplicates skipped).`,
      });
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to publish assessment.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const openHistory = async (a: AssessmentDTO) => {
    setHistoryTarget(a);
    setHistoryItems([]);
    try {
      const res = await authApi.listAdminAssessmentHistory(accessToken, a.id, schoolId);
      setHistoryItems(res.history);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load history.',
      });
    }
  };

  const handleReviewCorrection = async (decision: 'approve' | 'reject') => {
    if (!corrReviewTarget) return;
    setBusyId(corrReviewTarget.id);
    setBanner(null);
    try {
      await authApi.reviewCorrectionRequest(accessToken, corrReviewTarget.id, schoolId, {
        decision,
        note: corrNote.trim() || undefined,
        notifyParents,
      });
      setBanner({
        kind: 'success',
        text:
          decision === 'approve'
            ? `Correction approved and applied for ${corrReviewTarget.studentName}.`
            : `Correction request rejected for ${corrReviewTarget.studentName}.`,
      });
      setCorrReviewTarget(null);
      setCorrNote('');
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to review correction request.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateReportCards = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rcClassId) return;
    const yearId = filterYearId || years[0]?.id || 'ay-2026-27';
    setRcGenerating(true);
    setBanner(null);
    try {
      const res = await authApi.generateReportCards(accessToken, schoolId, {
        academicYearId: yearId,
        termId: rcTermId,
        classId: rcClassId,
        teacherRemarks: rcTeacherRemarks.trim() || undefined,
        adminRemarks: rcAdminRemarks.trim() || undefined,
        publishImmediately: rcPublishNow,
        notifyParents,
      });
      setBanner({
        kind: 'success',
        text: `Generated ${res.generated.length} report ${res.generated.length === 1 ? 'card' : 'cards'} (${rcPublishNow ? 'published' : 'draft'}). Alerts sent: ${res.notificationsCreated}.`,
      });
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to generate report cards.',
      });
    } finally {
      setRcGenerating(false);
    }
  };

  const handlePublishReportCard = async (rc: ReportCardDTO) => {
    setBusyId(rc.id);
    setBanner(null);
    try {
      const res = await authApi.publishReportCard(accessToken, rc.id, schoolId, {
        notifyParents,
      });
      setBanner({
        kind: 'success',
        text: `Published report card for ${rc.studentName} (${rc.termLabel}). Alerts sent: ${res.notifications.createdCount}.`,
      });
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to publish report card.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveGradingConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gradingConfig) return;
    const passPct = Number(passPctDraft);
    if (!Number.isFinite(passPct) || passPct < 1 || passPct > 100) {
      setBanner({ kind: 'error', text: 'Pass percentage must be between 1 and 100.' });
      return;
    }
    setBusyId('grading');
    setBanner(null);
    try {
      const res = await authApi.upsertGradingConfig(accessToken, schoolId, {
        academicYearId: gradingConfig.academicYearId,
        passPercentage: passPct,
        bands: gradingConfig.bands,
      });
      setGradingConfig(res.gradingConfig);
      setBanner({ kind: 'success', text: 'Saved grading scale configuration.' });
      onDataChanged?.();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save grading config.',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className="p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold text-ink">
            Academic Progress, Assessments & Report Cards
          </h3>
          <p className="text-xs text-ink-secondary mt-0.5">
            Review teacher marks, publish results cleanly (draft → submitted → reviewed → published), handle audited correction requests, and issue server-generated PDF report cards.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <label className="inline-flex items-center gap-1.5 text-xs text-ink-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={notifyParents}
              onChange={(e) => setNotifyParents(e.target.checked)}
              className="accent-primary"
            />
            Notify parents
          </label>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadData()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div
        role="tablist"
        aria-label="Academics and reports sections"
        className="inline-flex flex-wrap items-center p-1 rounded-xl bg-surface-subtle gap-1"
      >
        {(
          [
            { id: 'assessments', label: 'Assessments', icon: ClipboardCheck },
            {
              id: 'corrections',
              label:
                pendingCorrectionCount > 0
                  ? `Corrections (${pendingCorrectionCount})`
                  : 'Corrections',
              icon: AlertTriangle,
            },
            { id: 'report_cards', label: 'Report Cards', icon: FileText },
            { id: 'grading', label: 'Grading Rules', icon: Settings2 },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subView === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubView(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors min-h-[36px] ${
                active ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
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

      {/* Shared filter bar */}
      {subView !== 'grading' && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by academic year"
            value={filterYearId}
            onChange={(e) => setFilterYearId(e.target.value)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All academic years</option>
            {years.map((y) => (
              <option key={y.id} value={y.id}>
                {y.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by term"
            value={filterTermId}
            onChange={(e) => setFilterTermId(e.target.value as '' | AssessmentTermId)}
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
            aria-label="Filter by class"
            value={filterClassId}
            onChange={(e) => setFilterClassId(e.target.value)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.gradeName} {c.sectionName}
              </option>
            ))}
          </select>
          {subView === 'assessments' && (
            <>
              <select
                aria-label="Filter by subject"
                value={filterSubjectId}
                onChange={(e) => setFilterSubjectId(e.target.value)}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
              >
                <option value="">All subjects</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter by assessment status"
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value as '' | AssessmentStatus)}
                className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
              >
                <option value="">All statuses</option>
                <option value="draft">Draft</option>
                <option value="submitted">Submitted</option>
                <option value="reviewed">Reviewed</option>
                <option value="published">Published</option>
              </select>
            </>
          )}
          {subView === 'corrections' && (
            <select
              aria-label="Filter by correction status"
              value={corrStatusFilter}
              onChange={(e) => setCorrStatusFilter(e.target.value as '' | CorrectionRequestStatus)}
              className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
            >
              <option value="">All requests</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>
          )}
        </div>
      )}

      <BookLoader isLoading={loading && assessments.length === 0} size="sm" label="Loading academic data">
        {/* ASSESSMENTS */}
        {subView === 'assessments' && (
          assessments.length === 0 ? (
            <EmptyState
              title="No assessments match these filters"
              description="Teachers create draft assessments for their assigned classes; submitted items appear here for review and publishing."
            />
          ) : (
            <div className="space-y-2.5">
              {assessments.map((a) => {
                const statusMeta = STATUS_META[a.status];
                const isBusy = busyId === a.id;
                return (
                  <div
                    key={a.id}
                    className="rounded-xl border border-line bg-surface p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${statusMeta.badgeClass}`}>
                          {statusMeta.label}
                        </span>
                        <span className="text-[11px] font-medium text-ink-secondary">
                          {a.termLabel} · {a.classDisplayName}
                        </span>
                        <span className="text-[11px] text-ink-muted">{a.subjectName}</span>
                      </div>
                      <h4 className="text-sm font-semibold text-ink">{a.title}</h4>
                      <p className="text-[11px] text-ink-muted">
                        Teacher: {a.teacherName} · {a.assessmentDateIso} · Max {a.maxMarks} (Pass {a.passingMarks}) · v{a.version}
                      </p>
                      <div className="flex flex-wrap gap-x-4 text-[11px] text-ink-secondary">
                        <span className="tabular-nums">Entered: {a.enteredCount}</span>
                        <span className="tabular-nums">Absent: {a.absentCount}</span>
                        <span className="tabular-nums">Exempt: {a.exemptCount}</span>
                        <span className={`tabular-nums font-medium ${a.missingCount > 0 ? 'text-warning' : 'text-success'}`}>
                          Missing: {a.missingCount} / {a.totalStudentsCount}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <Button variant="secondary" size="sm" onClick={() => void openAssessmentDetail(a)}>
                        {a.status === 'submitted' ? 'Review Marks' : 'View Marks'}
                      </Button>
                      {a.status === 'reviewed' && (
                        <Button
                          size="sm"
                          disabled={isBusy}
                          leftIcon={<Send className="h-3.5 w-3.5" />}
                          onClick={() => void handlePublishAssessment(a)}
                        >
                          Publish
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<History className="h-3.5 w-3.5" />}
                        onClick={() => void openHistory(a)}
                      >
                        History
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* CORRECTIONS */}
        {subView === 'corrections' && (
          corrections.length === 0 ? (
            <EmptyState
              title="No correction requests"
              description="Requests from teachers to correct published assessment marks appear here for audited approval or rejection."
            />
          ) : (
            <div className="space-y-2.5">
              {corrections.map((c) => (
                <div
                  key={c.id}
                  className="rounded-xl border border-line bg-surface p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${
                          c.status === 'pending'
                            ? 'bg-warning-soft text-warning'
                            : c.status === 'approved'
                            ? 'bg-success-soft text-success'
                            : 'bg-danger-soft text-danger'
                        }`}
                      >
                        {c.status}
                      </span>
                      <span className="font-semibold text-ink">{c.studentName}</span>
                      <span className="text-ink-muted">
                        · {c.classDisplayName} · {c.subjectName}
                      </span>
                    </div>
                    <p className="text-ink-secondary">{c.assessmentTitle}</p>
                    <p>
                      <span className="font-mono text-ink-muted">
                        {c.previousStatus} ({c.previousMarks ?? '—'})
                      </span>
                      {' → '}
                      <span className="font-mono font-semibold text-ink">
                        {c.requestedStatus} ({c.requestedMarks ?? '—'})
                      </span>
                    </p>
                    <p className="text-ink-muted">
                      Requested by {c.requestedByName}: “{c.reason}”
                    </p>
                    {c.reviewNote && (
                      <p className="text-ink-secondary">Admin note: {c.reviewNote}</p>
                    )}
                  </div>
                  {c.status === 'pending' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setCorrReviewTarget(c);
                        setCorrNote('');
                      }}
                    >
                      Decide
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )
        )}

        {/* REPORT CARDS */}
        {subView === 'report_cards' && (
          <div className="space-y-5">
            <form
              onSubmit={handleGenerateReportCards}
              className="rounded-xl border border-line bg-surface-subtle/40 p-4 space-y-3"
            >
              <div className="flex items-center gap-2">
                <Award className="h-4 w-4 text-primary" aria-hidden="true" />
                <h4 className="text-xs font-semibold text-ink">Generate Report Card PDFs</h4>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-ink">Class</span>
                  <select
                    value={rcClassId}
                    onChange={(e) => setRcClassId(e.target.value)}
                    className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
                    required
                  >
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.gradeName} {c.sectionName}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-ink">Term</span>
                  <select
                    value={rcTermId}
                    onChange={(e) => setRcTermId(e.target.value as AssessmentTermId)}
                    className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
                  >
                    {TERM_OPTIONS.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
                <Input
                  label="Teacher remarks (optional)"
                  value={rcTeacherRemarks}
                  onChange={(e) => setRcTeacherRemarks(e.target.value)}
                  placeholder="Shown on PDF"
                />
                <Input
                  label="Principal / admin note (optional)"
                  value={rcAdminRemarks}
                  onChange={(e) => setRcAdminRemarks(e.target.value)}
                  placeholder="Shown on PDF"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rcPublishNow}
                    onChange={(e) => setRcPublishNow(e.target.checked)}
                    className="accent-primary"
                  />
                  Publish immediately (makes visible to approved parents)
                </label>
                <Button type="submit" size="sm" disabled={rcGenerating || !rcClassId}>
                  {rcGenerating ? 'Generating PDFs…' : 'Generate Class Report Cards'}
                </Button>
              </div>
            </form>

            {reportCards.length === 0 ? (
              <EmptyState
                title="No report cards generated yet"
                description="Use the generator above once assessments for a class and term are published."
              />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-line">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-surface-subtle border-b border-line text-ink-secondary">
                    <tr>
                      <th className="py-2.5 px-3">Student</th>
                      <th className="py-2.5 px-3">Class / Term</th>
                      <th className="py-2.5 px-3">Total / %</th>
                      <th className="py-2.5 px-3">Grade / Result</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/70">
                    {reportCards.map((rc) => (
                      <tr key={rc.id}>
                        <td className="py-2.5 px-3">
                          <p className="font-medium text-ink">{rc.studentName}</p>
                          <p className="text-[10px] font-mono text-ink-muted">
                            Roll {rc.rollNumber} · {rc.admissionCode} · v{rc.version}
                          </p>
                        </td>
                        <td className="py-2.5 px-3 text-ink-secondary">
                          {rc.classDisplayName} · {rc.termLabel}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums">
                          {rc.totalMarksObtained}/{rc.totalMaxMarks} (
                          {rc.overallPercentage !== null ? `${rc.overallPercentage}%` : '—'})
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-semibold text-ink">{rc.overallGrade}</span>
                          <span className="text-ink-muted capitalize ml-1.5">
                            · {rc.resultStatus}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${
                              RC_STATUS_META[rc.status].badgeClass
                            }`}
                          >
                            {RC_STATUS_META[rc.status].label}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {rc.status === 'draft' && (
                              <Button
                                size="sm"
                                disabled={busyId === rc.id}
                                onClick={() => void handlePublishReportCard(rc)}
                              >
                                Publish
                              </Button>
                            )}
                            <Button
                              variant="secondary"
                              size="sm"
                              leftIcon={<Download className="h-3.5 w-3.5" />}
                              onClick={() =>
                                void authApi.downloadReportCardPdf(accessToken, rc).catch((err) => {
                                  setBanner({
                                    kind: 'error',
                                    text:
                                      err instanceof Error
                                        ? err.message
                                        : 'Unable to download PDF.',
                                  });
                                })
                              }
                            >
                              PDF
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* GRADING CONFIG */}
        {subView === 'grading' && gradingConfig && (
          <form onSubmit={handleSaveGradingConfig} className="space-y-4 max-w-2xl">
            <p className="text-xs text-ink-secondary">
              Configure the passing threshold and grade bands applied to progress summaries and report cards for academic year{' '}
              <span className="font-mono text-ink">{gradingConfig.academicYearId}</span>.
            </p>
            <div className="max-w-xs">
              <Input
                label="Minimum pass percentage (%)"
                type="number"
                min={1}
                max={100}
                value={passPctDraft}
                onChange={(e) => setPassPctDraft(e.target.value)}
                required
              />
            </div>
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-surface-subtle border-b border-line text-ink-secondary">
                  <tr>
                    <th className="py-2 px-3">Grade</th>
                    <th className="py-2 px-3">Min %</th>
                    <th className="py-2 px-3">Max %</th>
                    <th className="py-2 px-3">Label</th>
                    <th className="py-2 px-3">Pass</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {gradingConfig.bands.map((band, idx) => (
                    <tr key={`${band.grade}-${idx}`}>
                      <td className="py-2 px-3 font-semibold text-ink">{band.grade}</td>
                      <td className="py-2 px-3 font-mono tabular-nums">{band.minPercentage}%</td>
                      <td className="py-2 px-3 font-mono tabular-nums">{band.maxPercentage}%</td>
                      <td className="py-2 px-3 text-ink-secondary">{band.label}</td>
                      <td className="py-2 px-3">{band.pass ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Button type="submit" disabled={busyId === 'grading'}>
              {busyId === 'grading' ? 'Saving…' : 'Save Grading Rules'}
            </Button>
          </form>
        )}
      </BookLoader>

      {/* Assessment Detail & Review Modal */}
      <AnimatedModal
        isOpen={Boolean(detailTarget)}
        onClose={() => setDetailTarget(null)}
        title={detailTarget ? `${detailTarget.title} — Marks Review` : 'Marks Review'}
      >
        {detailTarget && (
          <div className="space-y-4">
            <div className="rounded-lg bg-surface-subtle/60 px-3.5 py-2.5 text-xs text-ink-secondary flex flex-wrap justify-between gap-2">
              <span>
                {detailTarget.classDisplayName} · {detailTarget.subjectName} · {detailTarget.termLabel}
              </span>
              <span className="font-mono">
                Max {detailTarget.maxMarks} · Missing {detailTarget.missingCount}/{detailTarget.totalStudentsCount}
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-line max-h-[45vh] overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 bg-surface-subtle border-b border-line text-ink-secondary">
                  <tr>
                    <th className="py-2 px-3 w-12">Roll</th>
                    <th className="py-2 px-3">Student</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Marks</th>
                    <th className="py-2 px-3">Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {detailStudents.map((s) => (
                    <tr key={s.studentId}>
                      <td className="py-2 px-3 font-mono tabular-nums">{s.rollNumber}</td>
                      <td className="py-2 px-3 font-medium text-ink">{s.displayName}</td>
                      <td className="py-2 px-3 capitalize">
                        {s.entry ? s.entry.status : <span className="text-warning font-medium">missing</span>}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums">
                        {s.entry && s.entry.status === 'present' ? s.entry.marksObtained : '—'}
                      </td>
                      <td className="py-2 px-3 text-ink-secondary">{s.entry?.remarks ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {detailTarget.status === 'submitted' && (
              <div className="space-y-3 border-t border-line pt-3">
                <label className="space-y-1 text-xs block">
                  <span className="font-medium text-ink">
                    Review note (required when returning to draft)
                  </span>
                  <textarea
                    rows={2}
                    value={reviewNote}
                    onChange={(e) => setReviewNote(e.target.value)}
                    placeholder="Optional note on approval, or clear feedback when rejecting."
                    className="w-full rounded-lg border border-line bg-surface p-2 text-xs text-ink"
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="secondary"
                    disabled={busyId === detailTarget.id}
                    leftIcon={<XCircle className="h-3.5 w-3.5" />}
                    onClick={() => void handleReviewDecision('reject')}
                  >
                    Return to Draft
                  </Button>
                  <Button
                    disabled={busyId === detailTarget.id}
                    leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                    onClick={() => void handleReviewDecision('approve')}
                  >
                    Approve Review
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </AnimatedModal>

      {/* Correction Review Modal */}
      <AnimatedModal
        isOpen={Boolean(corrReviewTarget)}
        onClose={() => setCorrReviewTarget(null)}
        title="Review Result Correction Request"
      >
        {corrReviewTarget && (
          <div className="space-y-4 text-xs">
            <div className="rounded-xl bg-surface-subtle/60 p-3.5 space-y-1">
              <p className="font-semibold text-ink">
                {corrReviewTarget.studentName} · {corrReviewTarget.classDisplayName}
              </p>
              <p className="text-ink-secondary">
                {corrReviewTarget.assessmentTitle} ({corrReviewTarget.subjectName})
              </p>
              <p className="font-mono pt-1">
                {corrReviewTarget.previousStatus} ({corrReviewTarget.previousMarks ?? '—'}) →{' '}
                <strong>
                  {corrReviewTarget.requestedStatus} ({corrReviewTarget.requestedMarks ?? '—'})
                </strong>
              </p>
              <p className="text-ink-muted pt-1">Reason: {corrReviewTarget.reason}</p>
            </div>
            <label className="space-y-1 block">
              <span className="font-medium text-ink">Admin note (required when rejecting)</span>
              <textarea
                rows={2}
                value={corrNote}
                onChange={(e) => setCorrNote(e.target.value)}
                className="w-full rounded-lg border border-line bg-surface p-2 text-xs text-ink"
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                disabled={busyId === corrReviewTarget.id}
                onClick={() => void handleReviewCorrection('reject')}
              >
                Reject
              </Button>
              <Button
                disabled={busyId === corrReviewTarget.id}
                onClick={() => void handleReviewCorrection('approve')}
              >
                Approve & Apply
              </Button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* Assessment History Modal */}
      <AnimatedModal
        isOpen={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        title={historyTarget ? `Audit History — ${historyTarget.title}` : 'Audit History'}
      >
        <div className="divide-y divide-line max-h-[55vh] overflow-y-auto">
          {historyItems.length === 0 ? (
            <p className="text-xs text-ink-muted py-4">No history entries yet.</p>
          ) : (
            historyItems.map((h) => (
              <div key={h.id} className="py-2.5 text-xs space-y-0.5">
                <div className="flex justify-between gap-2">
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
            ))
          )}
        </div>
      </AnimatedModal>
    </Card>
  );
}
