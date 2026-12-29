import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CalendarDays,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Download,
  IndianRupee,
  MapPin,
  Paperclip,
  RefreshCw,
  TrendingUp,
  User,
} from 'lucide-react';
import { BookLoader, Button, Card, EmptyState } from '@packages/ui';
import { getWeekdayFromDate } from '@packages/business-logic';
import type {
  CalendarEventDTO,
  CalendarEventType,
  DayOfWeek,
  HomeworkAttachmentDTO,
  HomeworkDueState,
  HomeworkFeedItemDTO,
  HomeworkTrackingStatus,
  NotificationPreferences,
  ParentChildTimetableResponse,
  PersistedNotificationDTO,
} from '@packages/types';
import { authApi, type LinkedChildSummary } from './authApi';
import { ParentAcademicProgressPanel } from './ParentAcademicProgressPanel';
import { ParentFeeCentrePanel } from './ParentFeeCentrePanel';

interface ParentTimetableCalendarPanelProps {
  accessToken: string;
  childrenList: LinkedChildSummary[];
}

type ParentSectionTab = 'timetable' | 'calendar' | 'homework' | 'progress' | 'fees' | 'alerts';
type TimetableMode = 'today' | 'weekly';

const EVENT_META: Record<
  CalendarEventType,
  { label: string; badgeClass: string; borderClass: string }
> = {
  holiday: {
    label: 'Holiday',
    badgeClass: 'bg-warning-soft text-warning',
    borderClass: 'border-l-warning',
  },
  exam: {
    label: 'Exam',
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

const DUE_STATE_META: Record<HomeworkDueState, { label: string; badgeClass: string }> = {
  overdue: { label: 'Overdue', badgeClass: 'bg-danger-soft text-danger' },
  due_today: { label: 'Due today', badgeClass: 'bg-warning-soft text-warning' },
  due_soon: { label: 'Due soon', badgeClass: 'bg-primary-soft text-primary-soft-ink' },
  upcoming: { label: 'Upcoming', badgeClass: 'bg-surface-subtle text-ink-secondary' },
  closed: { label: 'Closed', badgeClass: 'bg-surface-subtle text-ink-muted' },
};

const TRACKING_OPTIONS: Array<{ value: HomeworkTrackingStatus; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'completed', label: 'Completed' },
];

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ParentTimetableCalendarPanel({
  accessToken,
  childrenList,
}: ParentTimetableCalendarPanelProps) {
  const [selectedStudentId, setSelectedStudentId] = useState<string>(
    childrenList[0]?.studentId ?? ''
  );
  const [sectionTab, setSectionTab] = useState<ParentSectionTab>('timetable');
  const [timetableMode, setTimetableMode] = useState<TimetableMode>('today');
  const [selectedDay, setSelectedDay] = useState<DayOfWeek>(() => getWeekdayFromDate());
  const [calendarFilter, setCalendarFilter] = useState<'' | CalendarEventType>('');

  const [timetableData, setTimetableData] = useState<ParentChildTimetableResponse | null>(null);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEventDTO[]>([]);
  const [homeworkFeed, setHomeworkFeed] = useState<HomeworkFeedItemDTO[]>([]);
  const [homeworkFilter, setHomeworkFilter] = useState<'' | HomeworkTrackingStatus>('');
  const [homeworkScopeAll, setHomeworkScopeAll] = useState(false);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [trackingBusyKey, setTrackingBusyKey] = useState<string | null>(null);
  const [hwBanner, setHwBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [notifications, setNotifications] = useState<PersistedNotificationDTO[]>([]);
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);

  const [loading, setLoading] = useState(false);
  const [homeworkLoading, setHomeworkLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [prefsSavedBanner, setPrefsSavedBanner] = useState(false);

  useEffect(() => {
    setSelectedStudentId((prev) =>
      prev && childrenList.some((c) => c.studentId === prev)
        ? prev
        : childrenList[0]?.studentId ?? ''
    );
  }, [childrenList]);

  const loadChildSchedule = useCallback(async () => {
    if (!selectedStudentId) return;
    setLoading(true);
    setError(null);
    try {
      const [ttRes, calRes] = await Promise.all([
        authApi.getParentChildTimetable(accessToken, selectedStudentId),
        authApi.listParentCalendarEvents(accessToken, {
          studentId: selectedStudentId,
          eventType: calendarFilter || undefined,
        }),
      ]);
      setTimetableData(ttRes);
      setCalendarEvents(calRes.events);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load timetable and calendar right now.'
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, selectedStudentId, calendarFilter]);

  const loadAlertsAndPrefs = useCallback(async () => {
    try {
      const [ntfRes, prefRes] = await Promise.all([
        authApi.listMyNotifications(accessToken, 40),
        authApi.getMyNotificationPreferences(accessToken),
      ]);
      setNotifications(ntfRes.notifications);
      setPrefs(prefRes.preferences);
    } catch {
      // non-fatal background load
    }
  }, [accessToken]);

  const loadHomework = useCallback(async () => {
    setHomeworkLoading(true);
    setHwBanner(null);
    try {
      const res = await authApi.listParentHomework(accessToken, {
        studentId: homeworkScopeAll ? undefined : selectedStudentId || undefined,
        status: homeworkFilter || undefined,
        limit: 80,
      });
      setHomeworkFeed(res.feed);
      setNoteDrafts((prev) => {
        const next = { ...prev };
        for (const item of res.feed) {
          const key = `${item.homework.id}::${item.studentId}`;
          if (next[key] === undefined) {
            next[key] = item.tracking?.parentNote ?? '';
          }
        }
        return next;
      });
    } catch (err) {
      setHwBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load homework assignments.',
      });
    } finally {
      setHomeworkLoading(false);
    }
  }, [accessToken, homeworkScopeAll, selectedStudentId, homeworkFilter]);

  useEffect(() => {
    void loadChildSchedule();
  }, [loadChildSchedule]);

  useEffect(() => {
    void loadHomework();
  }, [loadHomework]);

  useEffect(() => {
    void loadAlertsAndPrefs();
  }, [loadAlertsAndPrefs]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.isRead && !n.suppressedByQuietHours).length,
    [notifications]
  );

  const activeDay = useMemo<DayOfWeek>(() => {
    const days = timetableData?.scheduleConfig?.schoolDays ?? [];
    if (days.length === 0) return selectedDay;
    return days.includes(selectedDay) ? selectedDay : days[0];
  }, [timetableData?.scheduleConfig?.schoolDays, selectedDay]);

  const periodEntryMap = useMemo(() => {
    const map = new Map<
      string,
      NonNullable<ParentChildTimetableResponse['timetable']>['entries'][number]
    >();
    for (const entry of timetableData?.timetable?.entries ?? []) {
      map.set(`${entry.dayOfWeek}::${entry.periodNumber}`, entry);
    }
    return map;
  }, [timetableData?.timetable?.entries]);

  const handleMarkRead = async (notificationId: string) => {
    try {
      const res = await authApi.markMyNotificationRead(accessToken, notificationId);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? res.notification : n))
      );
    } catch {
      // ignore transient error
    }
  };

  const handleUpdatePrefs = async (patch: Partial<NotificationPreferences>) => {
    if (!prefs) return;
    setPrefsBusy(true);
    setPrefsSavedBanner(false);
    try {
      const res = await authApi.updateMyNotificationPreferences(accessToken, patch);
      setPrefs(res.preferences);
      setPrefsSavedBanner(true);
    } finally {
      setPrefsBusy(false);
    }
  };

  if (childrenList.length === 0) return null;

  return (
    <Card className="p-5 sm:p-6 space-y-5">
      {/* Header + child switcher */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold text-ink">
            Timetable & Academic Calendar
          </h3>
          <p className="text-xs text-ink-secondary mt-0.5">
            Official published class schedules, school holidays, exams, and important dates (read-only).
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => {
            void loadChildSchedule();
            void loadHomework();
            void loadAlertsAndPrefs();
          }}
        >
          Refresh
        </Button>
      </div>

      {childrenList.length > 1 && (
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Select child">
          {childrenList.map((child) => {
            const selected = child.studentId === selectedStudentId;
            return (
              <button
                key={child.studentId}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setSelectedStudentId(child.studentId)}
                className={`px-3.5 py-2 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                  selected
                    ? 'bg-primary text-white border-primary shadow-sm'
                    : 'bg-surface border-line text-ink-secondary hover:text-ink hover:border-line-strong'
                }`}
              >
                {child.displayName} · {child.className} {child.sectionName}
              </button>
            );
          })}
        </div>
      )}

      {/* Sub-navigation */}
      <div
        role="tablist"
        aria-label="Schedule sections"
        className="inline-flex flex-wrap items-center p-1 rounded-xl bg-surface-subtle gap-1"
      >
        {(
          [
            { id: 'timetable', label: 'Timetable', icon: Clock },
            { id: 'calendar', label: 'Academic Calendar', icon: CalendarDays },
            { id: 'homework', label: 'Homework', icon: ClipboardList },
            { id: 'progress', label: 'Progress & Reports', icon: TrendingUp },
            { id: 'fees', label: 'Fees & Receipts', icon: IndianRupee },
            {
              id: 'alerts',
              label: unreadCount > 0 ? `Alerts (${unreadCount})` : 'Alerts & Preferences',
              icon: Bell,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = sectionTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSectionTab(tab.id)}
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

      <BookLoader
        isLoading={loading && !timetableData}
        error={error}
        onRetry={() => void loadChildSchedule()}
        size="sm"
        label="Loading timetable"
      >
        {/* TIMETABLE TAB */}
        {sectionTab === 'timetable' && (
          <div className="space-y-4">
            {!timetableData?.scheduleConfig || !timetableData?.timetable ? (
              <EmptyState
                title="No published timetable yet"
                description="Once the school publishes the official timetable for this class, it will appear here automatically."
              />
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2 flex-wrap text-xs text-ink-secondary">
                    <span className="font-semibold text-ink">
                      {timetableData.timetable.classDisplayName}
                    </span>
                    <span className="text-ink-muted">
                      · v{timetableData.timetable.version} · {timetableData.timetable.academicYearLabel}
                    </span>
                  </div>
                  <div className="inline-flex p-0.5 rounded-lg bg-surface-subtle gap-0.5 self-start">
                    <button
                      type="button"
                      onClick={() => setTimetableMode('today')}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                        timetableMode === 'today'
                          ? 'bg-surface text-ink shadow-sm'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      onClick={() => setTimetableMode('weekly')}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                        timetableMode === 'weekly'
                          ? 'bg-surface text-ink shadow-sm'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      Weekly
                    </button>
                  </div>
                </div>

                {timetableMode === 'today' ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                      {timetableData.scheduleConfig.schoolDays.map((day) => (
                        <button
                          key={day}
                          type="button"
                          onClick={() => setSelectedDay(day)}
                          className={`px-3 py-1 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                            activeDay === day
                              ? 'bg-primary-soft text-primary-soft-ink border-primary/40'
                              : 'bg-surface text-ink-secondary border-line hover:text-ink'
                          }`}
                        >
                          {day}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-2">
                      {timetableData.scheduleConfig.periods.map((period) => {
                        if (period.isBreak) {
                          return (
                            <div
                              key={period.periodNumber}
                              className="rounded-xl border border-dashed border-line bg-surface-subtle/60 px-4 py-2 flex items-center justify-between text-xs text-ink-muted"
                            >
                              <span className="font-medium">{period.label}</span>
                              <span className="font-mono">
                                {period.startTime}–{period.endTime}
                              </span>
                            </div>
                          );
                        }
                        const entry = periodEntryMap.get(`${activeDay}::${period.periodNumber}`);
                        return (
                          <div
                            key={period.periodNumber}
                            className="rounded-xl border border-line bg-surface p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="flex items-start gap-3 min-w-0">
                              <div className="w-24 shrink-0 rounded-lg bg-surface-subtle px-2.5 py-1.5 text-center">
                                <p className="text-[11px] font-semibold text-ink">
                                  {period.label}
                                </p>
                                <p className="text-[10px] font-mono text-ink-muted">
                                  {period.startTime}–{period.endTime}
                                </p>
                              </div>
                              {entry ? (
                                <div className="space-y-0.5 min-w-0">
                                  <p className="text-sm font-semibold text-ink">
                                    {entry.subjectName}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-secondary">
                                    <span className="inline-flex items-center gap-1">
                                      <User className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                                      {entry.teacherName}
                                    </span>
                                    <span className="inline-flex items-center gap-1 font-mono text-primary">
                                      <MapPin className="h-3 w-3" aria-hidden="true" />
                                      {entry.roomLabel}
                                    </span>
                                  </div>
                                  {entry.notes && (
                                    <p className="text-[11px] text-ink-muted">{entry.notes}</p>
                                  )}
                                </div>
                              ) : (
                                <p className="text-xs text-ink-muted self-center">Free period</p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto -mx-1 px-1">
                    <table className="w-full min-w-[680px] border-separate border-spacing-1.5 text-left">
                      <thead>
                        <tr>
                          <th className="w-28 px-2 py-1.5 text-[11px] font-semibold text-ink-secondary">
                            Period
                          </th>
                          {timetableData.scheduleConfig.schoolDays.map((day) => (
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
                        {timetableData.scheduleConfig.periods.map((period) => (
                          <tr key={period.periodNumber}>
                            <td className="px-2 py-2 rounded-lg bg-surface-subtle">
                              <p className="text-[11px] font-semibold text-ink">{period.label}</p>
                              <p className="text-[10px] font-mono text-ink-muted">
                                {period.startTime}–{period.endTime}
                              </p>
                            </td>
                            {period.isBreak ? (
                              <td
                                colSpan={timetableData.scheduleConfig!.schoolDays.length}
                                className="rounded-lg bg-surface-subtle/60 border border-dashed border-line text-center py-2 text-[11px] text-ink-muted"
                              >
                                {period.label}
                              </td>
                            ) : (
                              timetableData.scheduleConfig!.schoolDays.map((day) => {
                                const entry = periodEntryMap.get(`${day}::${period.periodNumber}`);
                                return (
                                  <td
                                    key={`${day}::${period.periodNumber}`}
                                    className="rounded-lg border border-line bg-surface p-2 align-top"
                                  >
                                    {entry ? (
                                      <div className="space-y-0.5">
                                        <p className="text-[11px] font-semibold text-ink leading-tight">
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
                                      <span className="text-[10px] text-ink-muted">—</span>
                                    )}
                                  </td>
                                );
                              })
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ACADEMIC CALENDAR TAB */}
        {sectionTab === 'calendar' && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: '', label: 'All' },
                  { id: 'holiday', label: 'Holidays' },
                  { id: 'exam', label: 'Exams' },
                  { id: 'event', label: 'Events' },
                  { id: 'important_date', label: 'Important Dates' },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.id || 'all'}
                  type="button"
                  onClick={() => setCalendarFilter(chip.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                    calendarFilter === chip.id
                      ? 'bg-primary text-white border-primary'
                      : 'bg-surface border-line text-ink-secondary hover:text-ink'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {calendarEvents.length === 0 ? (
              <EmptyState
                title="No upcoming published dates"
                description="Official holidays, examination schedules, and school events will appear here."
              />
            ) : (
              <div className="space-y-2.5">
                {calendarEvents.map((ev) => {
                  const meta = EVENT_META[ev.eventType];
                  return (
                    <div
                      key={ev.id}
                      className={`rounded-xl border border-line border-l-4 ${meta.borderClass} bg-surface p-4 space-y-1`}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        {ev.isAdminVerified && (
                          <span className="text-[10px] text-primary font-medium inline-flex items-center gap-0.5">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Verified
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-ink">{ev.title}</p>
                      {ev.description && (
                        <p className="text-xs text-ink-secondary leading-relaxed">
                          {ev.description}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-muted pt-0.5">
                        <span className="font-mono inline-flex items-center gap-1">
                          <CalendarDays className="h-3 w-3" aria-hidden="true" />
                          {ev.startDateIso}
                          {ev.endDateIso !== ev.startDateIso ? ` → ${ev.endDateIso}` : ''}
                          {ev.startTime
                            ? ` · ${ev.startTime}${ev.endTime ? `–${ev.endTime}` : ''}`
                            : ''}
                        </span>
                        {ev.location && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3 w-3" aria-hidden="true" />
                            {ev.location}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* HOMEWORK TAB */}
        {sectionTab === 'homework' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: '', label: 'All' },
                    { id: 'pending', label: 'Pending' },
                    { id: 'in_progress', label: 'In Progress' },
                    { id: 'completed', label: 'Completed' },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.id || 'all'}
                    type="button"
                    onClick={() => setHomeworkFilter(chip.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors ${
                      homeworkFilter === chip.id
                        ? 'bg-primary text-white border-primary'
                        : 'bg-surface border-line text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
              {childrenList.length > 1 && (
                <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={homeworkScopeAll}
                    onChange={(e) => setHomeworkScopeAll(e.target.checked)}
                    className="accent-primary"
                  />
                  Show all children together
                </label>
              )}
            </div>

            {hwBanner && (
              <div
                role={hwBanner.kind === 'error' ? 'alert' : 'status'}
                className={`rounded-xl px-3.5 py-2.5 text-xs ${
                  hwBanner.kind === 'error'
                    ? 'bg-danger-soft text-danger'
                    : 'bg-success-soft text-success'
                }`}
              >
                {hwBanner.text}
              </div>
            )}

            <BookLoader
              isLoading={homeworkLoading && homeworkFeed.length === 0}
              size="sm"
              label="Loading homework"
            >
              {homeworkFeed.length === 0 ? (
                <EmptyState
                  title="No homework assignments"
                  description="Published homework for your linked children will appear here with due dates, worksheets, and progress tracking."
                />
              ) : (
                <div className="space-y-3">
                  {homeworkFeed.map((item) => {
                    const key = `${item.homework.id}::${item.studentId}`;
                    const dueMeta = DUE_STATE_META[item.dueState];
                    const currentStatus: HomeworkTrackingStatus =
                      item.tracking?.status ?? 'pending';
                    const isBusy = trackingBusyKey === key;

                    const updateTracking = async (status: HomeworkTrackingStatus) => {
                      setTrackingBusyKey(key);
                      setHwBanner(null);
                      try {
                        const res = await authApi.updateParentHomeworkTracking(
                          accessToken,
                          item.homework.id,
                          {
                            studentId: item.studentId,
                            status,
                            parentNote: noteDrafts[key]?.trim() || undefined,
                          }
                        );
                        setHomeworkFeed((prev) =>
                          prev.map((entry) =>
                            entry.homework.id === item.homework.id &&
                            entry.studentId === item.studentId
                              ? { ...entry, tracking: res.tracking }
                              : entry
                          )
                        );
                        setHwBanner({
                          kind: 'success',
                          text: `Updated "${item.homework.title}" to ${status.replace('_', ' ')}.`,
                        });
                      } catch (err) {
                        setHwBanner({
                          kind: 'error',
                          text:
                            err instanceof Error
                              ? err.message
                              : 'Unable to update assignment status.',
                        });
                      } finally {
                        setTrackingBusyKey(null);
                      }
                    };

                    const downloadAttachment = async (att: HomeworkAttachmentDTO) => {
                      try {
                        await authApi.downloadHomeworkAttachment(accessToken, att);
                      } catch (err) {
                        setHwBanner({
                          kind: 'error',
                          text:
                            err instanceof Error
                              ? err.message
                              : 'Unable to download attachment.',
                        });
                      }
                    };

                    return (
                      <div
                        key={key}
                        className="rounded-xl border border-line bg-surface p-4 space-y-3"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${dueMeta.badgeClass}`}
                              >
                                {dueMeta.label}
                              </span>
                              <span className="text-[11px] font-medium text-ink-secondary">
                                {item.homework.subjectName}
                              </span>
                              <span className="text-[11px] text-ink-muted">
                                {item.studentName} · {item.classDisplayName}
                              </span>
                            </div>
                            <h4 className="text-sm font-semibold text-ink">
                              {item.homework.title}
                            </h4>
                            <p className="text-xs text-ink-secondary whitespace-pre-line leading-relaxed">
                              {item.homework.instructions}
                            </p>
                            <p className="text-[11px] font-mono text-ink-muted">
                              Due {item.homework.dueDateIso}
                              {item.homework.dueTime ? ` at ${item.homework.dueTime}` : ''} ·{' '}
                              {item.homework.teacherName}
                            </p>
                          </div>
                        </div>

                        {item.homework.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {item.homework.attachments.map((att) => (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() => void downloadAttachment(att)}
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

                        <div className="pt-2.5 border-t border-line/70 flex flex-col sm:flex-row sm:items-center gap-2.5 justify-between">
                          <div className="inline-flex flex-wrap p-0.5 rounded-lg bg-surface-subtle gap-0.5">
                            {TRACKING_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={isBusy}
                                onClick={() => void updateTracking(opt.value)}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-60 ${
                                  currentStatus === opt.value
                                    ? opt.value === 'completed'
                                      ? 'bg-success text-white shadow-sm'
                                      : 'bg-surface text-ink shadow-sm'
                                    : 'text-ink-secondary hover:text-ink'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                          <div className="flex items-center gap-2 flex-1 sm:max-w-xs">
                            <input
                              type="text"
                              aria-label={`Optional parent note for ${item.homework.title}`}
                              value={noteDrafts[key] ?? ''}
                              maxLength={300}
                              onChange={(e) =>
                                setNoteDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                              }
                              placeholder="Optional note (e.g. needs chart paper)"
                              className="h-8 flex-1 rounded-lg border border-line bg-surface px-2.5 text-[11px] text-ink"
                            />
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => void updateTracking(currentStatus)}
                            >
                              Save
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </BookLoader>
          </div>
        )}

        {/* ACADEMIC PROGRESS & REPORT CARDS TAB */}
        {sectionTab === 'progress' && selectedStudentId && (
          <ParentAcademicProgressPanel
            accessToken={accessToken}
            studentId={selectedStudentId}
          />
        )}

        {sectionTab === 'fees' && selectedStudentId && (
          <ParentFeeCentrePanel
            accessToken={accessToken}
            studentId={selectedStudentId}
          />
        )}

        {/* ALERTS & PREFERENCES TAB */}
        {sectionTab === 'alerts' && (
          <div className="space-y-5">
            {prefs && (
              <div className="rounded-xl border border-line bg-surface-subtle/50 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-ink">Notification preferences</p>
                    <p className="text-[11px] text-ink-muted">
                      Controls which timetable and calendar alerts are created for your account.
                    </p>
                  </div>
                  {prefsSavedBanner && (
                    <span className="text-[11px] text-success font-medium">Saved</span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={prefs.timetableUpdatesEnabled !== false}
                      disabled={prefsBusy}
                      onChange={(e) =>
                        void handleUpdatePrefs({ timetableUpdatesEnabled: e.target.checked })
                      }
                      className="accent-primary"
                    />
                    Timetable publish updates
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={prefs.calendarEventsEnabled !== false}
                      disabled={prefsBusy}
                      onChange={(e) =>
                        void handleUpdatePrefs({ calendarEventsEnabled: e.target.checked })
                      }
                      className="accent-primary"
                    />
                    Holidays & school events
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={prefs.examCountdownsEnabled}
                      disabled={prefsBusy}
                      onChange={(e) =>
                        void handleUpdatePrefs({ examCountdownsEnabled: e.target.checked })
                      }
                      className="accent-primary"
                    />
                    Verified exam notices
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={prefs.homeworkRemindersEnabled !== false}
                      disabled={prefsBusy}
                      onChange={(e) =>
                        void handleUpdatePrefs({ homeworkRemindersEnabled: e.target.checked })
                      }
                      className="accent-primary"
                    />
                    Homework & due-date reminders
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={prefs.resultsUpdatesEnabled !== false}
                      disabled={prefsBusy}
                      onChange={(e) =>
                        void handleUpdatePrefs({ resultsUpdatesEnabled: e.target.checked })
                      }
                      className="accent-primary"
                    />
                    Results & report card alerts
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={prefs.quietHoursEnabled}
                      disabled={prefsBusy}
                      onChange={(e) =>
                        void handleUpdatePrefs({ quietHoursEnabled: e.target.checked })
                      }
                      className="accent-primary"
                    />
                    Quiet hours ({prefs.quietHoursStart}–{prefs.quietHoursEnd})
                  </label>
                </div>
              </div>
            )}

            {notifications.length === 0 ? (
              <EmptyState
                title="No alerts yet"
                description="Published timetable changes and important calendar dates for your linked children appear here without duplicates."
              />
            ) : (
              <div className="divide-y divide-line">
                {notifications.map((n) => (
                  <div
                    key={n.id}
                    className={`py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2 ${
                      n.isRead ? 'opacity-75' : ''
                    }`}
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-xs font-semibold text-ink">{n.title}</p>
                        {!n.isRead && (
                          <span className="h-2 w-2 rounded-full bg-primary inline-block" aria-label="Unread" />
                        )}
                        {n.suppressedByQuietHours && (
                          <span className="text-[10px] text-ink-muted bg-surface-subtle px-1.5 py-0.5 rounded">
                            Delivered quietly
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink-secondary">{n.body}</p>
                      <p className="text-[10px] font-mono text-ink-muted">
                        {n.createdAtIso.replace('T', ' · ').slice(0, 16)}
                      </p>
                    </div>
                    {!n.isRead && (
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<Check className="h-3 w-3" />}
                        onClick={() => void handleMarkRead(n.id)}
                      >
                        Mark read
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </BookLoader>
    </Card>
  );
}
