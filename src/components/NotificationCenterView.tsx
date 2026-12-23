import React, { useMemo, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Bell, CheckCheck, Clock, ShieldCheck } from 'lucide-react';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEMO_EXAMS_PREVIEW,
  DEMO_NOTIFICATIONS,
} from '@packages/synthetic-data';
import {
  buildPersonalizedGreeting,
  evaluateExamCountdown,
  isWithinQuietHours,
} from '@packages/business-logic';
import { Button, Card, EmptyState, NotificationItemMotion, SwitchToggle } from '@packages/ui';
import type { NotificationCategory, NotificationItem, NotificationPreferences } from '@packages/types';

type FilterKey = 'all' | 'unread' | 'exam_countdown' | 'greeting' | 'homework' | 'fee_reminder';

const FILTER_OPTIONS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'exam_countdown', label: 'Exams' },
  { key: 'greeting', label: 'Greetings' },
  { key: 'homework', label: 'Homework' },
  { key: 'fee_reminder', label: 'Fees' },
];

const CATEGORY_LABEL: Record<NotificationCategory, string> = {
  greeting: 'Greeting',
  exam_countdown: 'Exam countdown',
  homework: 'Homework',
  attendance: 'Attendance',
  results: 'Results',
  timetable: 'Timetable',
  fee_reminder: 'Fee reminder',
  announcement: 'Announcement',
  event: 'Event',
};

export function NotificationCenterView() {
  const [items, setItems] = useState<NotificationItem[]>(DEMO_NOTIFICATIONS);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [preferences, setPreferences] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES
  );
  const [previewHour, setPreviewHour] = useState<number>(8);
  const [sampleName, setSampleName] = useState<string>('Aarav');

  const unreadCount = useMemo(() => items.filter((i) => !i.isRead).length, [items]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (filter === 'all') return true;
      if (filter === 'unread') return !item.isRead;
      return item.category === filter;
    });
  }, [items, filter]);

  const markAllRead = () => {
    setItems((prev) => prev.map((i) => ({ ...i, isRead: true })));
  };

  const toggleRead = (id: string) => {
    setItems((prev) =>
      prev.map((i) => (i.id === id ? { ...i, isRead: !i.isRead } : i))
    );
  };

  const greetingPreview = buildPersonalizedGreeting({
    firstName: sampleName,
    role: 'student',
    hourOfDay: previewHour,
    pendingHomeworkCount: 2,
  });

  const sampleTimeStr = `${String(previewHour).padStart(2, '0')}:00`;
  const quietNow = isWithinQuietHours(sampleTimeStr, preferences);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-ink-muted">
            In-app notification centre preview · Push delivery (FCM) planned for Phase 6
          </p>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-ink">
            Notifications
          </h1>
          <p className="text-sm text-ink-secondary max-w-2xl">
            Friendly, non-spammy alerts built around verified exam dates, user quiet hours, and role-based targeting.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          leftIcon={<CheckCheck className="h-4 w-4" aria-hidden="true" />}
          onClick={markAllRead}
          disabled={unreadCount === 0}
        >
          Mark all read ({unreadCount})
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Notification feed */}
        <div className="lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-surface-subtle w-fit max-w-full">
            {FILTER_OPTIONS.map((opt) => {
              const active = filter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setFilter(opt.key)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap min-h-[34px] ${
                    active
                      ? 'bg-surface text-ink shadow-sm'
                      : 'text-ink-secondary hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {filteredItems.length === 0 ? (
            <EmptyState
              title="No matching notifications"
              description="Adjust your filter to inspect other synthetic notification categories."
              action={
                <Button variant="secondary" size="sm" onClick={() => setFilter('all')}>
                  Show all
                </Button>
              }
            />
          ) : (
            <Card className="divide-y divide-line overflow-hidden">
              <AnimatePresence initial={false}>
                {filteredItems.map((item) => (
                  <NotificationItemMotion key={item.id}>
                    <button
                      type="button"
                      onClick={() => toggleRead(item.id)}
                      className={`w-full text-left p-4 sm:p-5 transition-colors hover:bg-surface-subtle/60 cursor-pointer flex items-start gap-3.5 ${
                        item.isRead ? 'opacity-80' : 'bg-primary-soft/25'
                      }`}
                    >
                      <div className="mt-0.5 shrink-0">
                        <Bell
                          className={`h-4.5 w-4.5 ${
                            item.isRead ? 'text-ink-muted' : 'text-primary'
                          }`}
                          aria-hidden="true"
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h3 className="text-sm font-semibold text-ink">{item.title}</h3>
                          <span className="text-xs text-ink-muted tabular-nums whitespace-nowrap">
                            {item.timeLabel}
                          </span>
                        </div>
                        <p className="text-sm text-ink-secondary leading-relaxed">{item.body}</p>
                        <p className="text-xs text-ink-muted">
                          {CATEGORY_LABEL[item.category]} · {item.recipientRole} ·{' '}
                          {item.isRead ? 'Read' : 'Unread'}
                          {item.isExamCountdownVerified ? ' · Admin-verified date' : ''}
                        </p>
                      </div>
                    </button>
                  </NotificationItemMotion>
                ))}
              </AnimatePresence>
            </Card>
          )}
        </div>

        {/* Right: Personalization & Quiet Hours & Verified Exam Countdown preview */}
        <div className="lg:col-span-5 space-y-5">
          <Card className="p-5 sm:p-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-ink">
                Personalized greeting preview
              </h2>
              <p className="text-xs text-ink-muted mt-0.5">
                Tests how time of day and quiet hours shape messaging
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-xs font-medium text-ink-secondary">
                Sample name
                <input
                  type="text"
                  maxLength={40}
                  value={sampleName}
                  onChange={(e) => setSampleName(e.target.value)}
                  className="h-9 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-ink-secondary">
                Hour ({sampleTimeStr})
                <input
                  type="range"
                  min={0}
                  max={23}
                  value={previewHour}
                  onChange={(e) => setPreviewHour(Number(e.target.value))}
                  className="mt-2 accent-primary"
                />
              </label>
            </div>

            <div className="rounded-xl bg-surface-subtle p-4 space-y-1">
              <p className="text-sm font-semibold text-ink">{greetingPreview.title}</p>
              <p className="text-xs text-ink-secondary leading-relaxed">{greetingPreview.body}</p>
              <p className={`text-xs pt-1 font-medium flex items-center gap-1.5 ${quietNow ? 'text-warning' : 'text-success'}`}>
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {quietNow
                  ? `Quiet hours active (${preferences.quietHoursStart}–${preferences.quietHoursEnd}) — suppressed`
                  : 'Eligible for delivery (outside quiet hours)'}
              </p>
            </div>
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="font-display text-base font-semibold text-ink mb-1">
              Notification preferences
            </h2>
            <p className="text-xs text-ink-muted mb-3">
              Local preview state — backend syncing planned in Phase 6
            </p>
            <div className="divide-y divide-line">
              <SwitchToggle
                checked={preferences.greetingsEnabled}
                onChange={(v) => setPreferences((p) => ({ ...p, greetingsEnabled: v }))}
                label="Personalized greetings"
                description="Max one friendly morning check-in per school day"
              />
              <SwitchToggle
                checked={preferences.examCountdownsEnabled}
                onChange={(v) => setPreferences((p) => ({ ...p, examCountdownsEnabled: v }))}
                label="Verified exam countdowns"
                description="30, 14, 7, 3, and 1 day milestones"
              />
              <SwitchToggle
                checked={preferences.quietHoursEnabled}
                onChange={(v) => setPreferences((p) => ({ ...p, quietHoursEnabled: v }))}
                label="Quiet hours"
                description={`${preferences.quietHoursStart} to ${preferences.quietHoursEnd}`}
              />
              <SwitchToggle
                checked={false}
                onChange={() => {}}
                disabled
                label="Phone push delivery (FCM)"
                description="Not connected in Phase 1 — planned for Phase 6"
              />
            </div>
          </Card>

          <Card className="p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink">
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              Exam date verification guard
            </div>
            <div className="space-y-2 text-xs text-ink-secondary">
              {DEMO_EXAMS_PREVIEW.map((exam) => {
                const evaluation = evaluateExamCountdown({
                  firstName: sampleName,
                  exam,
                  todayIso: '2026-12-22',
                  intervalsDays: [30, 14, 7, 3, 1],
                });
                return (
                  <div key={exam.id} className="flex items-start justify-between gap-3 py-1.5 border-b border-line last:border-0">
                    <span className="text-ink font-medium">{exam.subjectName}</span>
                    <span className="text-right">
                      {evaluation.shouldNotify
                        ? `Triggers: ${evaluation.daysRemaining}d reminder`
                        : evaluation.reason}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
