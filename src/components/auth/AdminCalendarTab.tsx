import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Edit3,
  MapPin,
  Plus,
  Send,
  Trash2,
} from 'lucide-react';
import { AnimatedModal, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  AcademicYearDTO,
  CalendarEventDTO,
  CalendarEventStatus,
  CalendarEventType,
  ClassSectionDTO,
} from '@packages/types';
import { authApi } from './authApi';

interface AdminCalendarTabProps {
  accessToken: string;
  schoolId: string;
  onDataChanged: () => void;
}

const EVENT_TYPE_META: Record<
  CalendarEventType,
  { label: string; badgeClass: string; borderClass: string }
> = {
  holiday: {
    label: 'Holiday',
    badgeClass: 'bg-warning-soft text-warning',
    borderClass: 'border-l-warning',
  },
  exam: {
    label: 'Examination',
    badgeClass: 'bg-danger-soft text-danger',
    borderClass: 'border-l-danger',
  },
  event: {
    label: 'School Event',
    badgeClass: 'bg-primary-soft text-primary-soft-ink',
    borderClass: 'border-l-primary',
  },
  important_date: {
    label: 'Important Date',
    badgeClass: 'bg-success-soft text-success',
    borderClass: 'border-l-success',
  },
};

export function AdminCalendarTab({
  accessToken,
  schoolId,
  onDataChanged,
}: AdminCalendarTabProps) {
  const [academicYears, setAcademicYears] = useState<AcademicYearDTO[]>([]);
  const [classes, setClasses] = useState<ClassSectionDTO[]>([]);
  const [events, setEvents] = useState<CalendarEventDTO[]>([]);
  const [typeFilter, setTypeFilter] = useState<'' | CalendarEventType>('');
  const [statusFilter, setStatusFilter] = useState<'' | CalendarEventStatus>('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEventDTO | null>(null);
  const [yearId, setYearId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [eventType, setEventType] = useState<CalendarEventType>('event');
  const [startDateIso, setStartDateIso] = useState('2027-01-15');
  const [endDateIso, setEndDateIso] = useState('2027-01-15');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [location, setLocation] = useState('');
  const [isAllClasses, setIsAllClasses] = useState(true);
  const [targetClassIds, setTargetClassIds] = useState<string[]>([]);
  const [isAdminVerified, setIsAdminVerified] = useState(true);
  const [publishImmediately, setPublishImmediately] = useState(false);
  const [notifyParents, setNotifyParents] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [yearsRes, clsRes, evRes] = await Promise.all([
        authApi.listAcademicYears(accessToken, schoolId),
        authApi.listClasses(accessToken, { schoolId }),
        authApi.listAdminCalendarEvents(accessToken, {
          schoolId,
          eventType: typeFilter || undefined,
          status: statusFilter || undefined,
        }),
      ]);
      setAcademicYears(yearsRes.academicYears);
      setClasses(clsRes.classes.filter((c) => c.isActive));
      setEvents(evRes.events);
      if (!yearId) {
        const active =
          yearsRes.academicYears.find((y) => y.status === 'active') ?? yearsRes.academicYears[0];
        if (active) setYearId(active.id);
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load academic calendar events.',
      });
    } finally {
      setLoading(false);
    }
  }, [accessToken, schoolId, typeFilter, statusFilter, yearId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeYearClasses = useMemo(
    () => classes.filter((c) => !yearId || c.academicYearId === yearId),
    [classes, yearId]
  );

  const openCreateModal = () => {
    setEditingEvent(null);
    setTitle('');
    setDescription('');
    setEventType('event');
    setStartDateIso('2027-01-15');
    setEndDateIso('2027-01-15');
    setStartTime('');
    setEndTime('');
    setLocation('');
    setIsAllClasses(true);
    setTargetClassIds([]);
    setIsAdminVerified(true);
    setPublishImmediately(false);
    setNotifyParents(true);
    setModalOpen(true);
  };

  const openEditModal = (ev: CalendarEventDTO) => {
    setEditingEvent(ev);
    setYearId(ev.academicYearId);
    setTitle(ev.title);
    setDescription(ev.description);
    setEventType(ev.eventType);
    setStartDateIso(ev.startDateIso);
    setEndDateIso(ev.endDateIso);
    setStartTime(ev.startTime ?? '');
    setEndTime(ev.endTime ?? '');
    setLocation(ev.location ?? '');
    setIsAllClasses(ev.isAllClasses);
    setTargetClassIds(ev.targetClassIds);
    setIsAdminVerified(ev.isAdminVerified);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setBanner(null);
    try {
      if (editingEvent) {
        await authApi.updateCalendarEvent(accessToken, editingEvent.id, schoolId, {
          title,
          description,
          eventType,
          startDateIso,
          endDateIso,
          startTime: startTime || null,
          endTime: endTime || null,
          location: location || null,
          isAllClasses,
          targetClassIds: isAllClasses ? [] : targetClassIds,
          isAdminVerified,
        });
        setBanner({ kind: 'success', text: `Updated "${title}".` });
      } else {
        const res = await authApi.createCalendarEvent(accessToken, schoolId, {
          academicYearId: yearId,
          title,
          description,
          eventType,
          startDateIso,
          endDateIso,
          startTime: startTime || undefined,
          endTime: endTime || undefined,
          location: location || undefined,
          isAllClasses,
          targetClassIds: isAllClasses ? [] : targetClassIds,
          isAdminVerified,
          publishImmediately,
          notifyParents,
        });
        setBanner({
          kind: 'success',
          text: publishImmediately
            ? `Published "${res.event.title}". Notifications: ${res.notifications.createdCount} sent, ${res.notifications.skippedDuplicates} deduped.`
            : `Saved draft "${res.event.title}". Publish when ready for parent visibility.`,
        });
      }
      setModalOpen(false);
      await loadData();
      onDataChanged();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save calendar event.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async (ev: CalendarEventDTO) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await authApi.publishCalendarEvent(accessToken, ev.id, schoolId, {
        notifyParents: true,
      });
      setBanner({
        kind: 'success',
        text: `Published "${ev.title}". Notifications: ${res.notifications.createdCount} sent, ${res.notifications.skippedDuplicates} deduped, ${res.notifications.skippedByPreference} muted.`,
      });
      await loadData();
      onDataChanged();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to publish calendar event.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (ev: CalendarEventDTO) => {
    setBusy(true);
    setBanner(null);
    try {
      await authApi.deleteCalendarEvent(accessToken, ev.id, schoolId);
      setBanner({ kind: 'success', text: `Deleted "${ev.title}".` });
      await loadData();
      onDataChanged();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to delete calendar event.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">
              Academic Calendar & School Dates
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Publish official holidays, examination schedules, school events, and key academic dates scoped to all classes or specific sections.
            </p>
          </div>
          <Button size="sm" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={openCreateModal}>
            New calendar item
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter events by type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as '' | CalendarEventType)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All types</option>
            <option value="holiday">Holidays</option>
            <option value="exam">Examinations</option>
            <option value="event">School events</option>
            <option value="important_date">Important dates</option>
          </select>
          <select
            aria-label="Filter events by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | CalendarEventStatus)}
            className="h-9 rounded-lg border border-line bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">All statuses</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
          </select>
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

        {loading ? (
          <p className="text-xs text-ink-muted">Loading calendar events…</p>
        ) : events.length === 0 ? (
          <EmptyState
            title="No calendar events match"
            description="Create a holiday, exam schedule, or school event to display to linked families."
          />
        ) : (
          <div className="space-y-2.5">
            {events.map((ev) => {
              const meta = EVENT_TYPE_META[ev.eventType];
              return (
                <div
                  key={ev.id}
                  className={`rounded-xl border border-line border-l-4 ${meta.borderClass} bg-surface p-4 flex flex-col md:flex-row md:items-start justify-between gap-3`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                      <span
                        className={`text-[10px] font-medium px-2 py-0.5 rounded-md capitalize ${
                          ev.status === 'published'
                            ? 'bg-success-soft text-success'
                            : 'bg-surface-subtle text-ink-muted'
                        }`}
                      >
                        {ev.status}
                      </span>
                      {ev.isAdminVerified && (
                        <span className="text-[10px] text-primary font-medium">Admin verified</span>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-ink">{ev.title}</p>
                    {ev.description && (
                      <p className="text-xs text-ink-secondary leading-relaxed">{ev.description}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-muted pt-0.5">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <CalendarDays className="h-3 w-3" aria-hidden="true" />
                        {ev.startDateIso}
                        {ev.endDateIso !== ev.startDateIso ? ` → ${ev.endDateIso}` : ''}
                        {ev.startTime ? ` · ${ev.startTime}${ev.endTime ? `–${ev.endTime}` : ''}` : ''}
                      </span>
                      {ev.location && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3 w-3" aria-hidden="true" />
                          {ev.location}
                        </span>
                      )}
                      <span>
                        Audience:{' '}
                        {ev.isAllClasses
                          ? 'All classes'
                          : (ev.targetClassNames?.join(', ') || `${ev.targetClassIds.length} class(es)`)}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {ev.status === 'draft' && (
                      <Button
                        size="sm"
                        leftIcon={<Send className="h-3.5 w-3.5" />}
                        onClick={() => void handlePublish(ev)}
                        disabled={busy}
                      >
                        Publish
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={<Edit3 className="h-3.5 w-3.5" />}
                      onClick={() => openEditModal(ev)}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => void handleDelete(ev)}
                      disabled={busy}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <AnimatedModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingEvent ? 'Edit Academic Calendar Event' : 'Create Academic Calendar Event'}
      >
        <form onSubmit={handleSubmit} className="space-y-3.5">
          {!editingEvent && (
            <div className="flex flex-col gap-1">
              <label htmlFor="cal-year" className="text-xs font-medium text-ink-secondary">
                Academic year
              </label>
              <select
                id="cal-year"
                value={yearId}
                onChange={(e) => setYearId(e.target.value)}
                className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
              >
                {academicYears.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label} ({y.status})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label htmlFor="cal-type" className="text-xs font-medium text-ink-secondary">
              Category
            </label>
            <select
              id="cal-type"
              value={eventType}
              onChange={(e) => setEventType(e.target.value as CalendarEventType)}
              className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
            >
              <option value="holiday">Holiday</option>
              <option value="exam">Examination</option>
              <option value="event">School Event</option>
              <option value="important_date">Important Date</option>
            </select>
          </div>

          <Input
            label="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Winter Term Mathematics Assessment"
            required
          />

          <div className="flex flex-col gap-1">
            <label htmlFor="cal-desc" className="text-xs font-medium text-ink-secondary">
              Description
            </label>
            <textarea
              id="cal-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Concise instructions or notes for parents"
              className="rounded-[10px] border border-line bg-surface p-2.5 text-sm text-ink placeholder:text-ink-muted"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Start date"
              type="date"
              value={startDateIso}
              onChange={(e) => {
                setStartDateIso(e.target.value);
                if (endDateIso < e.target.value) setEndDateIso(e.target.value);
              }}
              required
            />
            <Input
              label="End date"
              type="date"
              value={endDateIso}
              onChange={(e) => setEndDateIso(e.target.value)}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Start time (optional)"
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
            />
            <Input
              label="End time (optional)"
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
            />
          </div>

          <Input
            label="Location (optional)"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="e.g. Main Auditorium"
          />

          <div className="space-y-2">
            <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={isAllClasses}
                onChange={(e) => setIsAllClasses(e.target.checked)}
                className="accent-primary"
              />
              Applies to all active classes in this school
            </label>
            {!isAllClasses && (
              <div className="flex flex-wrap gap-2 pt-1">
                {activeYearClasses.map((cls) => {
                  const selected = targetClassIds.includes(cls.id);
                  return (
                    <button
                      key={cls.id}
                      type="button"
                      onClick={() =>
                        setTargetClassIds((prev) =>
                          prev.includes(cls.id)
                            ? prev.filter((id) => id !== cls.id)
                            : [...prev, cls.id]
                        )
                      }
                      className={`px-2.5 py-1 rounded-lg border text-xs cursor-pointer ${
                        selected
                          ? 'bg-primary text-white border-primary'
                          : 'bg-surface text-ink-secondary border-line'
                      }`}
                    >
                      {cls.displayName}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-1.5 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={isAdminVerified}
                onChange={(e) => setIsAdminVerified(e.target.checked)}
                className="accent-primary"
              />
              Administrator verified (required for exam reminders)
            </label>
            {!editingEvent && (
              <div className="flex flex-col gap-1.5">
                <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={publishImmediately}
                    onChange={(e) => setPublishImmediately(e.target.checked)}
                    className="accent-primary"
                  />
                  Publish immediately to parent calendar
                </label>
                {publishImmediately && (
                  <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer pl-5">
                    <input
                      type="checkbox"
                      checked={notifyParents}
                      onChange={(e) => setNotifyParents(e.target.checked)}
                      className="accent-primary"
                    />
                    Send deduplicated parent notifications
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? 'Saving…' : editingEvent ? 'Save changes' : publishImmediately ? 'Create & publish' : 'Save draft'}
            </Button>
          </div>
        </form>
      </AnimatedModal>
    </div>
  );
}
