import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Download,
  FileText,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BookLoader, Button, EmptyState } from '@packages/ui';
import type {
  StudentAcademicProgressDTO,
  SubjectResultStatus,
} from '@packages/types';
import { authApi } from './authApi';

interface ParentAcademicProgressPanelProps {
  accessToken: string;
  studentId: string;
}

const RESULT_BADGE: Record<SubjectResultStatus, { label: string; className: string }> = {
  pass: { label: 'Pass', className: 'bg-success-soft text-success' },
  fail: { label: 'Needs Support', className: 'bg-danger-soft text-danger' },
  absent: { label: 'Absent', className: 'bg-warning-soft text-warning' },
  exempt: { label: 'Exempt', className: 'bg-surface-subtle text-ink-secondary' },
  incomplete: { label: 'Incomplete', className: 'bg-warning-soft text-warning' },
};

export function ParentAcademicProgressPanel({
  accessToken,
  studentId,
}: ParentAcademicProgressPanelProps) {
  const [progress, setProgress] = useState<StudentAcademicProgressDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const loadProgress = useCallback(async () => {
    if (!studentId) return;
    setLoading(true);
    setError(null);
    setDownloadError(null);
    try {
      const res = await authApi.getParentChildProgress(accessToken, studentId);
      setProgress(res.progress);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load academic progress right now.'
      );
      setProgress(null);
    } finally {
      setLoading(false);
    }
  }, [accessToken, studentId]);

  useEffect(() => {
    void loadProgress();
  }, [loadProgress]);

  const subjectChartData = useMemo(
    () =>
      (progress?.subjects ?? [])
        .filter((s) => s.percentage !== null)
        .map((s) => ({
          subject: s.subjectName.length > 14 ? `${s.subjectName.slice(0, 12)}…` : s.subjectName,
          fullName: s.subjectName,
          percentage: s.percentage,
          grade: s.grade,
        })),
    [progress?.subjects]
  );

  const termChartData = useMemo(
    () =>
      (progress?.terms ?? [])
        .filter((t) => t.percentage !== null)
        .map((t) => ({
          term: t.termLabel,
          percentage: t.percentage,
          grade: t.grade,
        })),
    [progress?.terms]
  );

  const trendChartData = useMemo(
    () =>
      (progress?.assessments ?? [])
        .filter((a) => a.percentage !== null)
        .slice()
        .sort((a, b) => a.assessmentDateIso.localeCompare(b.assessmentDateIso))
        .map((a) => ({
          label: a.assessmentDateIso.slice(5),
          title: `${a.subjectName}: ${a.title}`,
          percentage: a.percentage,
          maxMarks: a.maxMarks,
          marks: a.marksObtained,
        })),
    [progress?.assessments]
  );

  return (
    <BookLoader
      isLoading={loading}
      error={error}
      onRetry={() => void loadProgress()}
      size="sm"
      label="Loading academic progress"
    >
      {!progress ||
      (progress.assessments.length === 0 && progress.reportCards.length === 0) ? (
        <EmptyState
          title="No published results yet"
          description="Only school-verified, published assessment results and report cards appear here."
        />
      ) : (
        <div className="space-y-6">
          {/* Overall Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-line bg-surface p-3.5 space-y-0.5">
              <p className="text-[11px] text-ink-muted">Overall Score</p>
              <p className="text-lg font-semibold text-ink font-mono tabular-nums">
                {progress.summary.totalMarksObtained} / {progress.summary.totalMaxMarks}
              </p>
              <p className="text-[11px] text-ink-secondary">
                {progress.summary.scoredAssessments} scored{' '}
                {progress.summary.scoredAssessments === 1 ? 'assessment' : 'assessments'}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-surface p-3.5 space-y-0.5">
              <p className="text-[11px] text-ink-muted">Overall Percentage</p>
              <p className="text-lg font-semibold text-primary font-mono tabular-nums">
                {progress.summary.overallPercentage !== null
                  ? `${progress.summary.overallPercentage}%`
                  : '—'}
              </p>
              <p className="text-[11px] text-ink-secondary">
                Pass threshold: {progress.gradingConfig.passPercentage}%
              </p>
            </div>
            <div className="rounded-xl border border-line bg-surface p-3.5 space-y-0.5">
              <p className="text-[11px] text-ink-muted">Overall Grade</p>
              <p className="text-lg font-semibold text-ink flex items-center gap-1.5">
                <Award className="h-4 w-4 text-primary" aria-hidden="true" />
                {progress.summary.overallGrade}
              </p>
              <p className="text-[11px] text-ink-secondary capitalize">
                Status: {progress.summary.resultStatus}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-surface p-3.5 space-y-0.5">
              <p className="text-[11px] text-ink-muted">Published Report Cards</p>
              <p className="text-lg font-semibold text-ink font-mono tabular-nums">
                {progress.reportCards.length}
              </p>
              <p className="text-[11px] text-ink-secondary">
                {progress.summary.isComplete ? 'All entries complete' : 'Incomplete entries noted'}
              </p>
            </div>
          </div>

          {/* Transparent notice when absent/exempt/missing exist */}
          {(progress.summary.missingAssessmentsCount > 0 ||
            progress.summary.absentCount > 0 ||
            progress.summary.exemptCount > 0) && (
            <div className="rounded-xl border border-warning/30 bg-warning-soft/40 px-3.5 py-2.5 text-xs text-ink-secondary flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Note: Missing ({progress.summary.missingAssessmentsCount}) and absent (
                {progress.summary.absentCount}) entries are never treated as zero in percentage calculations. Exempt ({progress.summary.exemptCount}) entries are excluded from totals.
              </span>
            </div>
          )}

          {/* Real-data Analytics Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {subjectChartData.length > 0 && (
              <div
                className="rounded-xl border border-line bg-surface p-4 space-y-2"
                role="region"
                aria-label="Subject-wise normalized percentage chart"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <BarChart3 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>Subject-wise Percentage (%)</span>
                </div>
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={subjectChartData} margin={{ top: 8, right: 8, left: -16, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                      <XAxis dataKey="subject" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                      <Tooltip
                        formatter={(value) => [`${value}%`, 'Percentage']}
                        labelFormatter={(_, payload) =>
                          (payload?.[0]?.payload as { fullName?: string } | undefined)?.fullName ?? ''
                        }
                      />
                      <Bar dataKey="percentage" fill="#1e3a5f" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {termChartData.length > 0 && (
              <div
                className="rounded-xl border border-line bg-surface p-4 space-y-2"
                role="region"
                aria-label="Term-wise percentage comparison chart"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <BarChart3 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>Term Comparison (%)</span>
                </div>
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={termChartData} margin={{ top: 8, right: 8, left: -16, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                      <XAxis dataKey="term" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(value) => [`${value}%`, 'Overall %']} />
                      <Bar dataKey="percentage" fill="#2b6cb0" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>

          {trendChartData.length > 1 && (
            <div
              className="rounded-xl border border-line bg-surface p-4 space-y-2"
              role="region"
              aria-label="Normalized assessment trend chart"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                  <TrendingUp className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>Assessment Trend (Normalized %)</span>
                </div>
                <span className="text-[11px] text-ink-muted">
                  Normalized across differing maximum marks
                </span>
              </div>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trendChartData} margin={{ top: 8, right: 12, left: -16, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip
                      formatter={(value) => [`${value}%`, 'Score %']}
                      labelFormatter={(_, payload) => {
                        const row = payload?.[0]?.payload as
                          | { title?: string; marks?: number | null; maxMarks?: number }
                          | undefined;
                        if (!row) return '';
                        return `${row.title} (${row.marks ?? '—'}/${row.maxMarks})`;
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="percentage"
                      stroke="#1e3a5f"
                      strokeWidth={2.5}
                      dot={{ r: 4, fill: '#1e3a5f' }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* Published Report Cards */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-muted flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              Official Report Cards
            </h4>
            {downloadError && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2">
                {downloadError}
              </div>
            )}
            {progress.reportCards.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No report cards have been published for this student yet.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {progress.reportCards.map((rc) => (
                  <div
                    key={rc.id}
                    className="rounded-xl border border-line bg-surface p-4 flex items-center justify-between gap-3"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <p className="text-sm font-semibold text-ink">
                        {rc.termLabel} · {rc.academicYearLabel}
                      </p>
                      <p className="text-xs text-ink-secondary font-mono tabular-nums">
                        {rc.totalMarksObtained}/{rc.totalMaxMarks} (
                        {rc.overallPercentage !== null ? `${rc.overallPercentage}%` : '—'}) · Grade{' '}
                        {rc.overallGrade}
                      </p>
                      <p className="text-[10px] text-ink-muted">
                        Published {rc.publishedAtIso?.slice(0, 10) ?? '—'} · Rev v{rc.version}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={downloadingId === rc.id}
                      leftIcon={<Download className="h-3.5 w-3.5" />}
                      onClick={() => {
                        setDownloadingId(rc.id);
                        setDownloadError(null);
                        void authApi
                          .downloadReportCardPdf(accessToken, rc)
                          .catch((err) => {
                            setDownloadError(
                              err instanceof Error
                                ? err.message
                                : 'Unable to download report card PDF.'
                            );
                          })
                          .finally(() => setDownloadingId(null));
                      }}
                    >
                      {downloadingId === rc.id ? 'Loading…' : 'PDF'}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Detailed Published Assessments Table */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
              Published Assessments
            </h4>
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-surface-subtle border-b border-line text-ink-secondary">
                  <tr>
                    <th className="py-2.5 px-3">Assessment</th>
                    <th className="py-2.5 px-3">Term</th>
                    <th className="py-2.5 px-3">Subject</th>
                    <th className="py-2.5 px-3">Marks</th>
                    <th className="py-2.5 px-3">Grade / Status</th>
                    <th className="py-2.5 px-3">Teacher Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {progress.assessments.map((a) => {
                    const badge = RESULT_BADGE[a.resultStatus];
                    return (
                      <tr key={a.assessmentId}>
                        <td className="py-2.5 px-3">
                          <p className="font-medium text-ink">{a.title}</p>
                          <p className="text-[10px] font-mono text-ink-muted">{a.assessmentDateIso}</p>
                        </td>
                        <td className="py-2.5 px-3 text-ink-secondary">{a.termLabel}</td>
                        <td className="py-2.5 px-3 text-ink-secondary">{a.subjectName}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums">
                          {a.entryStatus === 'present'
                            ? `${a.marksObtained}/${a.maxMarks} (${a.percentage}%)`
                            : a.entryStatus}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${badge.className}`}>
                            {a.grade} · {badge.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-ink-secondary">{a.remarks || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </BookLoader>
  );
}
