import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bell,
  CheckCircle2,
  Download,
  History,
  Paperclip,
  RefreshCw,
  Send,
} from 'lucide-react';
import { AnimatedModal, BookLoader, Button, Card, EmptyState } from '@packages/ui';
import type {
  ClassSectionDTO,
  HomeworkAttachmentDTO,
  HomeworkDTO,
  HomeworkHistoryEntryDTO,
  HomeworkStatus,
  SubjectDTO,
} from '@packages/types';
import { authApi } from './authApi';

interface AdminHomeworkTabProps {
  accessToken: string;
  schoolId: string;
  onDataChanged: () => void;
}

const STATUS_META: Record<HomeworkStatus, { label: string; badgeClass: string }> = {
  draft: { label: 'Draft', badgeClass: 'bg-surface-subtle text-ink-secondary' },
  published: { label: 'Published', badgeClass: 'bg-success-soft text-success' },
  closed: { label: 'Closed', badgeClass: 'bg-warning-soft text-warning' },
  archived: { label: 'Archived', badgeClass: 'bg-surface-subtle text-ink-muted' },
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdminHomeworkTab({
  accessToken,
  schoolId,
  onDataChanged,
}: AdminHomeworkTabProps) {
  const [classes, setClasses] = useState<ClassSectionDTO[]>([]);
  const [subjects, setSubjects] = useState<SubjectDTO[]>([]);
  const [items, setItems] = useState<HomeworkDTO[]>([]);
  const [classFilter, setClassFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | HomeworkStatus>('');
  const [daysAhead, setDaysAhead] = useState(1);

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [historyTarget, setHistoryTarget] = useState<HomeworkDTO | null>(null);
  const [historyItems, setHistoryItems] = useState<HomeworkHistoryEntryDTO[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [clsRes, subjRes, hwRes] = await Promise.all([
        authApi.listClasses(accessToken, { schoolId }),
        authApi.listSubjects(accessToken, schoolId),
        authApi.listAdminHomework(accessToken, {
          schoolId,
          classId: classFilter || undefined,
          subjectId: subjectFilter || undefined,
          status: statusFilter || undefined,
          limit: 100,
        }),
      ]);
      setClasses(clsRes.classes);
      setSubjects(subjRes.subjects);
      setItems(hwRes.homework);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load school homework oversight.',
      });
    } finally {
      setLoading(false);
    }
  }, [accessToken, schoolId, classFilter, subjectFilter, statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handlePublish = async (hw: HomeworkDTO) => {
    setBusyId(hw.id);
    setBanner(null);
    try {
      const res = await authApi.publishAdminHomework(accessToken, hw.id, schoolId, {
        notifyParents: true,
      });
      setBanner({
        kind: 'success',
        text: `Published "${hw.title}" (v${res.homework.version}). Created ${res.notifications.createdCount} alerts (${res.notifications.skippedDuplicates} duplicates skipped).`,
      });
      onDataChanged();
      await loadData();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to publish assignment.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleArchive = async (hw: HomeworkDTO) => {
    setBusyId(hw.id);
    setBanner(null);
    try {
      await authApi.archiveAdminHomework(accessToken, hw.id, schoolId);
      setBanner({ kind: 'success', text: `Archived "${hw.title}".` });
      onDataChanged();
      await loadData();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to archive assignment.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSendReminders = async () => {
    setReminderBusy(true);
    setBanner(null);
    try {
      const res = await authApi.sendHomeworkReminders(accessToken, schoolId, { daysAhead });
      setBanner({
        kind: 'success',
        text: `Reminder run complete: checked ${res.evaluatedHomeworkCount} assignments, sent ${res.createdCount} reminders (skipped ${res.skippedDuplicates} duplicates, ${res.skippedCompleted} completed, ${res.skippedByPreference} opted out).`,
      });
      onDataChanged();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to send due-date reminders.',
      });
    } finally {
      setReminderBusy(false);
    }
  };

  const openHistory = async (hw: HomeworkDTO) => {
    setHistoryTarget(hw);
    setHistoryItems([]);
    setHistoryLoading(true);
    try {
      const res = await authApi.listAdminHomeworkHistory(accessToken, hw.id, {
        schoolId,
        limit: 60,
      });
      setHistoryItems(res.history);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load revision history.',
      });
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleDownload = async (att: HomeworkAttachmentDTO) => {
    try {
      await authApi.downloadHomeworkAttachment(accessToken, att);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to download attachment.',
      });
    }
  };

  return (
    <Card className="p-5 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h3 className="font-display text-base font-semibold text-ink">
            Homework Oversight & Reminders
          </h3>
          <p className="text-xs text-ink-muted mt-0.5">
            Review teacher assignments across classes, inspect immutable revision logs, archive closed work, and run deduplicated due-date reminders.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Reminder lookahead window"
            value={daysAhead}
            onChange={(e) => setDaysAhead(Number(e.target.value))}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value={0}>Due today</option>
            <option value={1}>Due within 1 day</option>
            <option value={2}>Due within 2 days</option>
            <option value={3}>Due within 3 days</option>
            <option value={7}>Due within 7 days</option>
          </select>
          <Button
            size="sm"
            leftIcon={<Bell className="h-3.5 w-3.5" />}
            disabled={reminderBusy}
            onClick={() => void handleSendReminders()}
          >
            {reminderBusy ? 'Sending…' : 'Send due-date reminders'}
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by class"
            value={classFilter}
            onChange={(e) => setClassFilter(e.target.value)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.gradeName} {c.sectionName}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by subject"
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | HomeworkStatus)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All statuses</option>
            <option value="draft">Draft</option>
            <option value="published">Published</option>
            <option value="closed">Closed</option>
            <option value="archived">Archived</option>
          </select>
        </div>
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => void loadData()}
        >
          Refresh
        </Button>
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

      <BookLoader isLoading={loading && items.length === 0} size="sm" label="Loading homework">
        {items.length === 0 ? (
          <EmptyState
            title="No matching homework assignments"
            description="Assignments published or drafted by teachers appear here for school-wide oversight."
          />
        ) : (
          <div className="space-y-3">
            {items.map((hw) => {
              const meta = STATUS_META[hw.status];
              const isBusy = busyId === hw.id;
              return (
                <div
                  key={hw.id}
                  className="rounded-xl border border-line bg-surface p-4 space-y-2.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="text-[11px] font-medium text-ink-secondary">
                          {hw.classDisplayName} · {hw.subjectName}
                        </span>
                        <span className="text-[11px] text-ink-muted">by {hw.teacherName}</span>
                        <span className="text-[10px] font-mono text-ink-muted">v{hw.version}</span>
                      </div>
                      <h4 className="text-sm font-semibold text-ink">{hw.title}</h4>
                      <p className="text-xs text-ink-secondary whitespace-pre-line leading-relaxed">
                        {hw.instructions}
                      </p>
                      <p className="text-[11px] font-mono text-ink-muted">
                        Due {hw.dueDateIso}
                        {hw.dueTime ? ` at ${hw.dueTime}` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {hw.status === 'draft' && (
                        <Button
                          size="sm"
                          leftIcon={<Send className="h-3.5 w-3.5" />}
                          disabled={isBusy}
                          onClick={() => void handlePublish(hw)}
                        >
                          Publish
                        </Button>
                      )}
                      {hw.status !== 'archived' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          leftIcon={<Archive className="h-3.5 w-3.5" />}
                          disabled={isBusy}
                          onClick={() => void handleArchive(hw)}
                        >
                          Archive
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<History className="h-3.5 w-3.5" />}
                        onClick={() => void openHistory(hw)}
                      >
                        History
                      </Button>
                    </div>
                  </div>

                  {hw.attachments.length > 0 && (
                    <div className="pt-2 border-t border-line/70 flex flex-wrap gap-2">
                      {hw.attachments.map((att) => (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => void handleDownload(att)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-subtle/60 px-2.5 py-1 text-[11px] text-ink hover:border-primary/50 cursor-pointer"
                        >
                          <Paperclip className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                          <span className="max-w-[180px] truncate">{att.fileName}</span>
                          <span className="text-ink-muted font-mono">
                            {formatFileSize(att.sizeBytes)}
                          </span>
                          <Download className="h-3 w-3 text-primary" aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </BookLoader>

      <AnimatedModal
        isOpen={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        title={historyTarget ? `Revision History — ${historyTarget.title}` : 'Revision History'}
      >
        {historyLoading ? (
          <p className="text-xs text-ink-muted py-4">Loading history…</p>
        ) : historyItems.length === 0 ? (
          <p className="text-xs text-ink-muted py-4">No revision entries recorded yet.</p>
        ) : (
          <div className="divide-y divide-line max-h-96 overflow-y-auto">
            {historyItems.map((item) => (
              <div key={item.id} className="py-2.5 space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-ink">
                    v{item.version} · {item.action.replace(/_/g, ' ')}
                  </span>
                  <span className="font-mono text-[10px] text-ink-muted">
                    {item.createdAtIso.replace('T', ' ').slice(0, 16)}
                  </span>
                </div>
                <p className="text-xs text-ink-secondary">{item.summary}</p>
                <p className="text-[11px] text-ink-muted">
                  {item.actorName} ({item.actorRole}) · Due {item.snapshotDueDateIso}
                </p>
              </div>
            ))}
          </div>
        )}
      </AnimatedModal>
    </Card>
  );
}
