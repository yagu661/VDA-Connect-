import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  Edit3,
  History,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import { AnimatedModal, BookLoader, Button, EmptyState, Input } from '@packages/ui';
import { ALLOWED_HOMEWORK_ATTACHMENT_MIMES, MAX_HOMEWORK_ATTACHMENT_BYTES } from '@packages/business-logic';
import type {
  HomeworkAttachmentDTO,
  HomeworkDTO,
  HomeworkHistoryEntryDTO,
  HomeworkStatus,
  TeacherWorkspaceAssignmentDTO,
} from '@packages/types';
import { arrayBufferToBase64, authApi } from './authApi';

interface TeacherHomeworkTabProps {
  accessToken: string;
  assignments: TeacherWorkspaceAssignmentDTO[];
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

function getDefaultDueDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 2);
  return d.toISOString().slice(0, 10);
}

export function TeacherHomeworkTab({ accessToken, assignments }: TeacherHomeworkTabProps) {
  const [classFilter, setClassFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'' | HomeworkStatus>('');
  const [homeworkList, setHomeworkList] = useState<HomeworkDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<HomeworkDTO | null>(null);
  const [formClassId, setFormClassId] = useState(assignments[0]?.classId ?? '');
  const [formSubjectId, setFormSubjectId] = useState(assignments[0]?.subjects[0]?.id ?? '');
  const [formTitle, setFormTitle] = useState('');
  const [formInstructions, setFormInstructions] = useState('');
  const [formDueDate, setFormDueDate] = useState(getDefaultDueDate);
  const [formDueTime, setFormDueTime] = useState('');
  const [formPublishImmediately, setFormPublishImmediately] = useState(false);
  const [formNotifyParents, setFormNotifyParents] = useState(true);
  const [formSaving, setFormSaving] = useState(false);

  // History modal state
  const [historyTarget, setHistoryTarget] = useState<HomeworkDTO | null>(null);
  const [historyItems, setHistoryItems] = useState<HomeworkHistoryEntryDTO[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Attachment upload ref
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null);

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

  const loadHomework = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authApi.listTeacherHomework(accessToken, {
        classId: classFilter || undefined,
        status: statusFilter || undefined,
        limit: 60,
      });
      setHomeworkList(res.homework);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load homework assignments.',
      });
    } finally {
      setLoading(false);
    }
  }, [accessToken, classFilter, statusFilter]);

  useEffect(() => {
    void loadHomework();
  }, [loadHomework]);

  const openCreateModal = () => {
    const first = assignments.find((a) => a.classId === classFilter) ?? assignments[0];
    setEditing(null);
    setFormClassId(first?.classId ?? '');
    setFormSubjectId(first?.subjects[0]?.id ?? '');
    setFormTitle('');
    setFormInstructions('');
    setFormDueDate(getDefaultDueDate());
    setFormDueTime('');
    setFormPublishImmediately(false);
    setFormNotifyParents(true);
    setBanner(null);
    setModalOpen(true);
  };

  const openEditModal = (hw: HomeworkDTO) => {
    setEditing(hw);
    setFormClassId(hw.classId);
    setFormSubjectId(hw.subjectId);
    setFormTitle(hw.title);
    setFormInstructions(hw.instructions);
    setFormDueDate(hw.dueDateIso);
    setFormDueTime(hw.dueTime ?? '');
    setFormPublishImmediately(false);
    setFormNotifyParents(true);
    setBanner(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormSaving(true);
    setBanner(null);
    try {
      if (editing) {
        await authApi.updateTeacherHomework(accessToken, editing.id, {
          subjectId: formSubjectId,
          title: formTitle.trim(),
          instructions: formInstructions.trim(),
          dueDateIso: formDueDate,
          dueTime: formDueTime.trim() ? formDueTime.trim() : null,
        });
        setBanner({ kind: 'success', text: 'Homework assignment updated and recorded in history.' });
      } else {
        const res = await authApi.createTeacherHomework(accessToken, {
          classId: formClassId,
          subjectId: formSubjectId,
          title: formTitle.trim(),
          instructions: formInstructions.trim(),
          dueDateIso: formDueDate,
          dueTime: formDueTime.trim() || undefined,
          publishImmediately: formPublishImmediately,
          notifyParents: formNotifyParents,
        });
        setBanner({
          kind: 'success',
          text: formPublishImmediately
            ? `Homework published (${res.notifications.createdCount} parent alerts created).`
            : 'Homework draft created.',
        });
      }
      setModalOpen(false);
      await loadHomework();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save homework assignment.',
      });
    } finally {
      setFormSaving(false);
    }
  };

  const handlePublish = async (hw: HomeworkDTO) => {
    setBusyId(hw.id);
    setBanner(null);
    try {
      const res = await authApi.publishTeacherHomework(accessToken, hw.id, {
        notifyParents: true,
      });
      setBanner({
        kind: 'success',
        text: `Published "${hw.title}" (v${res.homework.version}). Sent ${res.notifications.createdCount} new alerts (${res.notifications.skippedDuplicates} duplicates skipped).`,
      });
      await loadHomework();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to publish homework.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleClose = async (hw: HomeworkDTO) => {
    setBusyId(hw.id);
    setBanner(null);
    try {
      await authApi.closeTeacherHomework(accessToken, hw.id);
      setBanner({ kind: 'success', text: `Closed "${hw.title}".` });
      await loadHomework();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to close homework.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const openHistory = async (hw: HomeworkDTO) => {
    setHistoryTarget(hw);
    setHistoryItems([]);
    setHistoryLoading(true);
    try {
      const res = await authApi.listTeacherHomeworkHistory(accessToken, hw.id, 50);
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

  const triggerUpload = (homeworkId: string) => {
    setUploadTargetId(homeworkId);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const hwId = uploadTargetId;
    if (!file || !hwId) return;

    if (!ALLOWED_HOMEWORK_ATTACHMENT_MIMES.includes(file.type.toLowerCase())) {
      setBanner({
        kind: 'error',
        text: 'Only PDF, PNG, JPEG, WebP, DOCX, and plain-text (.txt) files are allowed.',
      });
      return;
    }
    if (file.size > MAX_HOMEWORK_ATTACHMENT_BYTES) {
      setBanner({ kind: 'error', text: 'Attachment exceeds the 5 MB upload limit.' });
      return;
    }

    setBusyId(hwId);
    setBanner(null);
    try {
      const buffer = await file.arrayBuffer();
      const contentBase64 = arrayBufferToBase64(buffer);
      await authApi.uploadHomeworkAttachment(accessToken, hwId, {
        fileName: file.name,
        mimeType: file.type,
        contentBase64,
      });
      setBanner({ kind: 'success', text: `Attached "${file.name}" securely.` });
      await loadHomework();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Attachment upload failed.',
      });
    } finally {
      setBusyId(null);
      setUploadTargetId(null);
    }
  };

  const handleDeleteAttachment = async (hwId: string, att: HomeworkAttachmentDTO) => {
    setBusyId(hwId);
    setBanner(null);
    try {
      await authApi.deleteHomeworkAttachment(accessToken, hwId, att.id);
      setBanner({ kind: 'success', text: `Removed "${att.fileName}".` });
      await loadHomework();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to remove attachment.',
      });
    } finally {
      setBusyId(null);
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
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.docx"
        onChange={(e) => void handleFileSelected(e)}
        className="hidden"
        aria-label="Select homework attachment file"
      />

      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter homework by class"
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
            aria-label="Filter homework by status"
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
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadHomework()}
          >
            Refresh
          </Button>
          <Button
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            disabled={assignments.length === 0}
            onClick={openCreateModal}
          >
            New homework
          </Button>
        </div>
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

      <BookLoader
        isLoading={loading && homeworkList.length === 0}
        size="sm"
        label="Loading homework"
      >
        {homeworkList.length === 0 ? (
          <EmptyState
            title="No homework assignments found"
            description="Create a draft for one of your assigned classes and subjects, optionally attach study worksheets, and publish to notify parents."
          />
        ) : (
          <div className="space-y-3">
            {homeworkList.map((hw) => {
              const meta = STATUS_META[hw.status];
              const isBusy = busyId === hw.id;
              return (
                <div
                  key={hw.id}
                  className="rounded-xl border border-line bg-surface p-4 space-y-3"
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
                        <span className="text-[10px] font-mono text-ink-muted">
                          v{hw.version}
                        </span>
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
                      {hw.status !== 'archived' && (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            leftIcon={<Edit3 className="h-3.5 w-3.5" />}
                            disabled={isBusy}
                            onClick={() => openEditModal(hw)}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            leftIcon={<Upload className="h-3.5 w-3.5" />}
                            disabled={isBusy || hw.attachments.length >= 5}
                            onClick={() => triggerUpload(hw.id)}
                          >
                            Attach
                          </Button>
                        </>
                      )}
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
                      {hw.status === 'published' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          leftIcon={<Archive className="h-3.5 w-3.5" />}
                          disabled={isBusy}
                          onClick={() => void handleClose(hw)}
                        >
                          Close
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
                        <div
                          key={att.id}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface-subtle/60 px-2.5 py-1 text-[11px] text-ink"
                        >
                          <Paperclip className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                          <span className="max-w-[180px] truncate">{att.fileName}</span>
                          <span className="text-ink-muted font-mono">
                            {formatFileSize(att.sizeBytes)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDownload(att)}
                            className="p-0.5 text-primary hover:underline cursor-pointer"
                            aria-label={`Download ${att.fileName}`}
                          >
                            <Download className="h-3 w-3" />
                          </button>
                          {hw.status !== 'archived' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteAttachment(hw.id, att)}
                              className="p-0.5 text-danger hover:opacity-80 cursor-pointer"
                              aria-label={`Remove ${att.fileName}`}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </BookLoader>

      {/* Create / Edit Modal */}
      <AnimatedModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Homework Assignment' : 'Create Homework Assignment'}
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">Class</span>
              <select
                value={formClassId}
                disabled={Boolean(editing)}
                onChange={(e) => setFormClassId(e.target.value)}
                required
                className="w-full h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink disabled:opacity-60"
              >
                {assignments.map((a) => (
                  <option key={a.classId} value={a.classId}>
                    {a.classDisplayName}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">Subject</span>
              <select
                value={formSubjectId}
                onChange={(e) => setFormSubjectId(e.target.value)}
                required
                className="w-full h-10 rounded-lg border border-line bg-surface px-3 text-xs text-ink"
              >
                {(selectedAssignment?.subjects ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <Input
            label="Title"
            value={formTitle}
            onChange={(e) => setFormTitle(e.target.value)}
            placeholder="e.g. Chapter 4 Worksheet — Linear Equations"
            required
          />

          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink">Instructions</span>
            <textarea
              value={formInstructions}
              onChange={(e) => setFormInstructions(e.target.value)}
              rows={4}
              required
              minLength={5}
              maxLength={3000}
              placeholder="Write clear homework steps, textbook page numbers, or submission notes."
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Due date"
              type="date"
              value={formDueDate}
              onChange={(e) => setFormDueDate(e.target.value)}
              required
            />
            <Input
              label="Due time (optional)"
              type="time"
              value={formDueTime}
              onChange={(e) => setFormDueTime(e.target.value)}
            />
          </div>

          {!editing && (
            <div className="flex flex-wrap items-center gap-4 text-xs text-ink-secondary">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formPublishImmediately}
                  onChange={(e) => setFormPublishImmediately(e.target.checked)}
                  className="accent-primary"
                />
                Publish immediately
              </label>
              {formPublishImmediately && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formNotifyParents}
                    onChange={(e) => setFormNotifyParents(e.target.checked)}
                    className="accent-primary"
                  />
                  Notify approved parents
                </label>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={formSaving}>
              {formSaving ? 'Saving…' : editing ? 'Save changes' : 'Create homework'}
            </Button>
          </div>
        </form>
      </AnimatedModal>

      {/* Revision History Modal */}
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
    </div>
  );
}
