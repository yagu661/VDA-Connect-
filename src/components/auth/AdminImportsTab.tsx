import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { AnimatedModal, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  ImportJobStatus,
  StudentImportCommitResult,
  StudentImportJobSummary,
  StudentImportValidationReport,
} from '@packages/types';
import { ApiClientError, arrayBufferToBase64, authApi } from './authApi';

interface AdminImportsTabProps {
  accessToken: string;
  schoolId: string;
  academicYear: string;
  onImportCommitted: () => void;
}

const SAMPLE_CSV_CONTENT = [
  'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
  'DEMO-2026-0901,Kabir Chatterjee,Class VI,Section A,12,9000007123,2026-27,Sujit Chatterjee,father',
  'DEMO-2026-0902,Meera Ghosh,Class VI,Section A,15,9000007124,2026-27,Anindita Ghosh,mother',
].join('\n');

const JOB_STATUS_TONE: Record<ImportJobStatus, string> = {
  completed: 'bg-success-soft text-success',
  processing: 'bg-primary-soft text-primary-soft-ink',
  pending: 'bg-surface-subtle text-ink-secondary',
  partially_completed: 'bg-warning-soft text-warning',
  failed: 'bg-danger-soft text-danger',
};

export function AdminImportsTab({
  accessToken,
  schoolId,
  academicYear,
  onImportCommitted,
}: AdminImportsTabProps) {
  const [importYear, setImportYear] = useState(academicYear || '2026-27');
  const [selectedFile, setSelectedFile] = useState<{ fileName: string; fileBase64: string } | null>(null);
  const [validationReport, setValidationReport] = useState<StudentImportValidationReport | null>(null);
  const [commitResult, setCommitResult] = useState<StudentImportCommitResult | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');

  const [jobs, setJobs] = useState<StudentImportJobSummary[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [inspectJob, setInspectJob] = useState<StudentImportJobSummary | null>(null);
  const [resumeTarget, setResumeTarget] = useState<StudentImportJobSummary | null>(null);
  const [resumeError, setResumeError] = useState('');
  const [resumeBusy, setResumeBusy] = useState(false);

  const loadJobs = useCallback(async () => {
    setJobsLoading(true);
    try {
      const res = await authApi.listImportJobs(accessToken, schoolId, 25);
      setJobs(res.imports);
    } catch {
      // Non-fatal; keep existing list
    } finally {
      setJobsLoading(false);
    }
  }, [accessToken, schoolId]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    if (academicYear) setImportYear(academicYear);
  }, [academicYear]);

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
      setImportBusy(true);
      const report = await authApi.validateStudentImport(accessToken, {
        schoolId,
        academicYear: importYear,
        ...payload,
      });
      setValidationReport(report);
    } catch (err) {
      setImportError(err instanceof ApiClientError ? err.message : 'Failed to validate roster file.');
    } finally {
      setImportBusy(false);
    }
  };

  const handleRevalidate = async () => {
    if (!selectedFile) return;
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
    if (!selectedFile || !validationReport?.canCommit) return;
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
      await loadJobs();
      onImportCommitted();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import commit failed.');
      await loadJobs();
    } finally {
      setImportBusy(false);
    }
  };

  const handleInspectJob = async (job: StudentImportJobSummary) => {
    try {
      const res = await authApi.getImportJob(accessToken, job.importId, schoolId);
      setInspectJob(res.importJob);
    } catch {
      setInspectJob(job);
    }
  };

  const handleResumeFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!resumeTarget) return;
    setResumeError('');
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setResumeError('File exceeds the 5 MB safety limit.');
      return;
    }
    setResumeBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const result = await authApi.resumeStudentImport(accessToken, resumeTarget.importId, {
        schoolId,
        academicYear: resumeTarget.academicYear,
        fileName: file.name,
        fileBase64: arrayBufferToBase64(buffer),
      });
      setCommitResult(result);
      setResumeTarget(null);
      await loadJobs();
      onImportCommitted();
    } catch (err) {
      setResumeError(err instanceof Error ? err.message : 'Could not resume import job.');
      await loadJobs();
    } finally {
      setResumeBusy(false);
    }
  };

  return (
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
              Import {commitResult.status} — {commitResult.importedCount} student account(s) provisioned
            </div>
            <p className="text-xs text-ink-secondary">
              Import ID <span className="font-mono">{commitResult.importId}</span> · Auto-linked{' '}
              {commitResult.linkedParentsCount} to existing verified parent accounts · Recorded in audit log{' '}
              <span className="font-mono">{commitResult.auditLogId}</span>. Accounts start locked with salted CSPRNG scrypt hashes until the verified parent generates an initial password.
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
                  <th className="py-2.5 px-3 font-medium">Preview VDA ID</th>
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

      {/* Persistent Import Job History & Resume Table */}
      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-primary" aria-hidden="true" />
              <h3 className="font-display text-base font-semibold text-ink">Import job history</h3>
            </div>
            <p className="text-xs text-ink-muted mt-0.5">
              Inspect past commits, deterministic SHA-256 fingerprints, and safely resume interrupted jobs.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadJobs()}
            disabled={jobsLoading}
          >
            Refresh
          </Button>
        </div>

        {jobs.length === 0 ? (
          <EmptyState
            title="No roster imports yet"
            description="Committed and partially completed CSV/XLSX import jobs appear here."
          />
        ) : (
          <div className="overflow-x-auto border border-line rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-subtle text-ink-secondary border-b border-line">
                <tr>
                  <th className="py-2.5 px-3 font-medium">File / Import ID</th>
                  <th className="py-2.5 px-3 font-medium">Session</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Progress</th>
                  <th className="py-2.5 px-3 font-medium">Updated</th>
                  <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {jobs.map((job) => {
                  const canResume = job.status === 'partially_completed' || job.status === 'failed';
                  return (
                    <tr key={job.importId} className="bg-surface">
                      <td className="py-2.5 px-3">
                        <p className="font-medium text-ink">{job.fileName}</p>
                        <p className="font-mono text-[11px] text-ink-muted">{job.importId}</p>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-ink-secondary">{job.academicYear}</td>
                      <td className="py-2.5 px-3">
                        <span className={`inline-block text-[11px] font-medium px-2 py-0.5 rounded-md ${JOB_STATUS_TONE[job.status]}`}>
                          {job.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-ink">
                        {job.importedCount} / {job.totalRows}
                      </td>
                      <td className="py-2.5 px-3 text-ink-muted font-mono text-[11px]">
                        {job.updatedAtIso.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Button variant="ghost" size="sm" onClick={() => void handleInspectJob(job)}>
                            Inspect
                          </Button>
                          {canResume && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setResumeError('');
                                setResumeTarget(job);
                              }}
                            >
                              Resume
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Inspect Job Modal */}
      <AnimatedModal
        isOpen={Boolean(inspectJob)}
        onClose={() => setInspectJob(null)}
        title="Import Job Details"
      >
        {inspectJob && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl bg-surface-subtle p-3.5 space-y-1.5">
              <p><strong className="text-ink">File:</strong> {inspectJob.fileName}</p>
              <p><strong className="text-ink">Import ID:</strong> <span className="font-mono">{inspectJob.importId}</span></p>
              <p><strong className="text-ink">SHA-256 fingerprint:</strong> <span className="font-mono break-all">{inspectJob.contentFingerprint}</span></p>
              <p><strong className="text-ink">Chunks committed:</strong> {inspectJob.committedChunks.length} / {inspectJob.totalChunks} (size {inspectJob.chunkSize})</p>
              <p><strong className="text-ink">Rows:</strong> {inspectJob.importedCount} imported · {inspectJob.failedRowsCount} failed · {inspectJob.remainingRowsCount} remaining</p>
            </div>
            {inspectJob.lastErrorMessage && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger p-3">
                <p className="font-semibold">{inspectJob.lastErrorCode || 'IMPORT_ERROR'}</p>
                <p className="mt-0.5">{inspectJob.lastErrorMessage}</p>
                {inspectJob.failedRowNumbers && inspectJob.failedRowNumbers.length > 0 && (
                  <p className="mt-1 font-mono text-[11px]">
                    Row(s): {inspectJob.failedRowNumbers.join(', ')}
                  </p>
                )}
              </div>
            )}
            <div className="flex justify-end pt-1">
              <Button onClick={() => setInspectJob(null)}>Close</Button>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* Resume Import Modal */}
      <AnimatedModal
        isOpen={Boolean(resumeTarget)}
        onClose={() => {
          setResumeTarget(null);
          setResumeError('');
        }}
        title="Resume Interrupted Import"
      >
        {resumeTarget && (
          <div className="space-y-4 text-xs">
            <p className="text-ink-secondary leading-relaxed">
              Re-upload the <strong className="text-ink">exact original file</strong> ({resumeTarget.fileName}). The server verifies its SHA-256 fingerprint and skips already-committed chunks atomically.
            </p>
            <div className="rounded-xl bg-surface-subtle p-3 font-mono text-[11px] text-ink-muted break-all">
              Expected fingerprint: {resumeTarget.contentFingerprint}
            </div>
            <input
              type="file"
              accept=".csv,.xlsx"
              disabled={resumeBusy}
              onChange={(e) => void handleResumeFileUpload(e)}
              className="block w-full text-xs text-ink-secondary file:mr-3 file:h-9 file:px-3.5 file:rounded-lg file:border file:border-line file:bg-surface-subtle file:text-xs file:font-medium file:text-ink cursor-pointer"
            />
            {resumeError && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger p-3">
                {resumeError}
              </div>
            )}
            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => setResumeTarget(null)} disabled={resumeBusy}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}
