import React, { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  CalendarClock,
  CheckCircle2,
  KeyRound,
  ArrowLeftRight,
  Clock,
  Users,
  BookOpen,
  ShieldCheck,
  Receipt,
  RefreshCw,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  DEMO_ADMIN_STATS,
  DEMO_ATTENDANCE_OVERVIEW,
  DEMO_AUDIT_LOGS,
  DEMO_EXAMS_PREVIEW,
  DEMO_FEE_SUMMARIES,
  DEMO_HOMEWORK,
  DEMO_NOTICES,
  DEMO_PARENT,
  DEMO_PARENT_LINKS,
  DEMO_PROGRESS_SERIES,
  DEMO_STUDENTS,
  DEMO_TEACHER,
  DEMO_TIMETABLE,
} from '@packages/synthetic-data';
import {
  buildPersonalizedGreeting,
  canParentAccessStudent,
  evaluateExamCountdown,
  formatInr,
} from '@packages/business-logic';
import { Avatar, Button, Card, CardEntrance, AnimatedModal, BookLoader } from '@packages/ui';
import type { HomeworkItem, PreviewRole } from '@packages/types';
import { MOTION_TIMINGS } from '@packages/design-tokens';

const DEMO_TODAY_ISO = '2026-12-22';

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number; color?: string }>;
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2 shadow-md text-xs">
      <p className="font-semibold text-ink mb-1">{label}</p>
      {payload.map((entry, idx) => (
        <div key={idx} className="flex items-center justify-between gap-4 text-ink-secondary tabular-nums">
          <span>{entry.name}</span>
          <span className="font-medium text-ink">{entry.value}%</span>
        </div>
      ))}
    </div>
  );
}

export function RoleDashboards({
  role,
  onOpenNotifications,
}: {
  role: PreviewRole;
  onOpenNotifications: () => void;
}) {
  const [homeworkState, setHomeworkState] = useState<HomeworkItem[]>(DEMO_HOMEWORK);
  const [selectedChildId, setSelectedChildId] = useState<string>(DEMO_STUDENTS[0].id);
  const [viewingChildDashboard, setViewingChildDashboard] = useState(false);
  const [credentialModalOpen, setCredentialModalOpen] = useState(false);
  const [resetPreviewNotice, setResetPreviewNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const selectedChild = useMemo(
    () => DEMO_STUDENTS.find((s) => s.id === selectedChildId) || DEMO_STUDENTS[0],
    [selectedChildId]
  );

  const handleToggleHomework = (id: string) => {
    setHomeworkState((prev) =>
      prev.map((hw) =>
        hw.id === id
          ? {
              ...hw,
              status: hw.status === 'submitted' ? 'pending' : 'submitted',
              dueLabel: hw.status === 'submitted' ? 'Marked pending' : 'Submitted (preview)',
            }
          : hw
      )
    );
  };

  const triggerSimulatedRefresh = () => {
    setRefreshing(true);
    window.setTimeout(() => {
      setRefreshing(false);
      setRefreshKey((k) => k + 1);
    }, 650);
  };

  const effectiveView =
    role === 'parent' && viewingChildDashboard ? 'student_via_parent' : role;

  const studentForView = effectiveView === 'student_via_parent' ? selectedChild : DEMO_STUDENTS[0];
  const studentHomework = homeworkState.filter((hw) => hw.studentId === studentForView.id);
  const studentSeries = DEMO_PROGRESS_SERIES[studentForView.id] || [];
  const nextVerifiedExam = DEMO_EXAMS_PREVIEW.find((e) => e.isAdminVerified);
  const examCountdown = nextVerifiedExam
    ? evaluateExamCountdown({
        firstName: studentForView.firstName,
        exam: nextVerifiedExam,
        todayIso: DEMO_TODAY_ISO,
        intervalsDays: [30, 14, 7, 3, 1],
      })
    : null;

  const greeting = buildPersonalizedGreeting({
    firstName:
      effectiveView === 'student' || effectiveView === 'student_via_parent'
        ? studentForView.firstName
        : role === 'parent'
        ? DEMO_PARENT.firstName
        : role === 'teacher'
        ? DEMO_TEACHER.firstName
        : 'Subhasis',
    role: effectiveView === 'student_via_parent' ? 'student' : role,
    hourOfDay: 9,
    pendingHomeworkCount: studentHomework.filter((h) => h.status === 'pending').length,
  });

  const renderStudentContent = (viaParent: boolean) => (
    <div key={`student-${studentForView.id}-${refreshKey}`} className="space-y-6">
      {viaParent && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-primary-soft px-4 py-3 text-sm text-primary-soft-ink">
          <div className="flex items-center gap-2.5 min-w-0">
            <ArrowLeftRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Viewing <strong>{studentForView.displayName}</strong>’s student dashboard via parent account ({DEMO_PARENT.displayName})
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setViewingChildDashboard(false)}
          >
            Back to Parent View
          </Button>
        </div>
      )}

      {/* Quiet metrics strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <CardEntrance delay={0}>
          <Card className="p-4 sm:p-5">
            <p className="text-xs font-medium text-ink-muted">Attendance</p>
            <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
              {studentForView.attendanceRatePercent}%
            </p>
            <p className="mt-1 text-xs text-ink-secondary tabular-nums">
              {studentForView.presentDays} of {studentForView.totalSchoolDays} days
            </p>
          </Card>
        </CardEntrance>

        <CardEntrance delay={0.04}>
          <Card className="p-4 sm:p-5">
            <p className="text-xs font-medium text-ink-muted">Pending homework</p>
            <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
              {studentHomework.filter((h) => h.status === 'pending').length}
            </p>
            <p className="mt-1 text-xs text-ink-secondary">
              {studentForView.className} · {studentForView.sectionName}
            </p>
          </Card>
        </CardEntrance>

        <CardEntrance delay={0.08}>
          <Card className="p-4 sm:p-5">
            <p className="text-xs font-medium text-ink-muted">Verified exam countdown</p>
            <p className="mt-2 font-display text-2xl font-bold text-primary tabular-nums">
              {examCountdown?.daysRemaining ?? '—'} days
            </p>
            <p className="mt-1 text-xs text-ink-secondary truncate">
              {nextVerifiedExam?.subjectName} (Sample)
            </p>
          </Card>
        </CardEntrance>

        <CardEntrance delay={0.12}>
          <Card className="p-4 sm:p-5">
            <p className="text-xs font-medium text-ink-muted">Student identity</p>
            <p className="mt-2 font-mono text-sm font-semibold text-ink truncate">
              {studentForView.admissionCode}
            </p>
            <p className="mt-2 text-xs text-ink-secondary">
              Roll {studentForView.rollNumber} · Synthetic
            </p>
          </Card>
        </CardEntrance>
      </div>

      {/* Main 2-column content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <Card className="lg:col-span-7 p-5 sm:p-6 flex flex-col">
          <div className="flex items-start justify-between gap-4 mb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">
                Academic progress trend
              </h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Synthetic score trajectory vs sample class average · Jul – Nov
              </p>
            </div>
            <span className="text-xs text-ink-secondary whitespace-nowrap tabular-nums">
              Latest: {studentSeries[studentSeries.length - 1]?.scorePercent ?? 0}%
            </span>
          </div>
          <div className="flex-1 min-h-[230px] w-full">
            <ResponsiveContainer width="100%" height={230}>
              <AreaChart data={studentSeries} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="vdaScoreFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#3478F6" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#3478F6" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--vda-border)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--vda-ink-muted)', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  domain={[60, 100]}
                  tick={{ fill: 'var(--vda-ink-muted)', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ChartTooltip />} />
                <Area
                  type="monotone"
                  dataKey="scorePercent"
                  name={studentForView.firstName}
                  stroke="#3478F6"
                  strokeWidth={2.5}
                  fill="url(#vdaScoreFill)"
                  animationDuration={700}
                />
                <Area
                  type="monotone"
                  dataKey="classAveragePercent"
                  name="Class average"
                  stroke="#64748E"
                  strokeWidth={1.75}
                  strokeDasharray="4 4"
                  fill="transparent"
                  animationDuration={700}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="lg:col-span-5 p-5 sm:p-6 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">
                Today’s timetable
              </h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Tuesday preview · {studentForView.className}
              </p>
            </div>
            <Clock className="h-4 w-4 text-ink-muted shrink-0" aria-hidden="true" />
          </div>
          <div className="divide-y divide-line flex-1">
            {DEMO_TIMETABLE.map((slot) => (
              <div key={slot.id} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink truncate">{slot.subjectName}</p>
                  <p className="text-xs text-ink-secondary mt-0.5 truncate">
                    {slot.teacherName} · {slot.roomLabel}
                  </p>
                </div>
                <span className="font-mono text-xs text-ink-muted whitespace-nowrap tabular-nums pt-0.5">
                  {slot.startTime}
                </span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Homework tracker & Exam preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">
                Homework tracker
              </h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Click any item to toggle submitted preview state
              </p>
            </div>
            <BookOpen className="h-4 w-4 text-ink-muted shrink-0" aria-hidden="true" />
          </div>
          <div className="divide-y divide-line">
            {studentHomework.map((hw) => {
              const done = hw.status === 'submitted';
              return (
                <button
                  key={hw.id}
                  type="button"
                  onClick={() => handleToggleHomework(hw.id)}
                  className="w-full text-left py-3.5 first:pt-1 last:pb-1 flex items-start justify-between gap-4 hover:bg-surface-subtle/60 -mx-2 px-2 rounded-lg transition-colors cursor-pointer"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span
                      className={`mt-0.5 shrink-0 ${
                        done ? 'text-success' : 'text-ink-muted'
                      }`}
                    >
                      <CheckCircle2 className="h-4.5 w-4.5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p
                        className={`text-sm font-medium ${
                          done ? 'line-through text-ink-muted' : 'text-ink'
                        }`}
                      >
                        {hw.title}
                      </p>
                      <p className="text-xs text-ink-secondary mt-0.5">
                        {hw.subjectName} · {hw.assignedByTeacher}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`text-xs whitespace-nowrap shrink-0 pt-0.5 font-medium ${
                      done ? 'text-success' : 'text-ink-secondary'
                    }`}
                  >
                    {hw.dueLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>

        <Card className="lg:col-span-5 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">
                Upcoming notices
              </h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Fictional Phase 1 sample entries
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenNotifications}
              className="text-xs font-medium text-primary hover:underline cursor-pointer whitespace-nowrap"
            >
              Open inbox
            </button>
          </div>
          <div className="divide-y divide-line">
            {DEMO_NOTICES.map((notice) => (
              <div key={notice.id} className="py-3 first:pt-1 last:pb-1 space-y-1">
                <p className="text-sm font-medium text-ink">{notice.title}</p>
                <p className="text-xs text-ink-secondary leading-relaxed">{notice.summary}</p>
                <p className="text-xs text-ink-muted tabular-nums">
                  {notice.category} · {notice.publishedDateIso}
                </p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );

  const renderParentContent = () => {
    const fee = DEMO_FEE_SUMMARIES[selectedChild.id];
    const hasApprovedAccess = canParentAccessStudent({
      parentId: DEMO_PARENT.id,
      parentSchoolId: DEMO_PARENT.schoolId,
      studentId: selectedChild.id,
      studentSchoolId: selectedChild.schoolId,
      links: DEMO_PARENT_LINKS,
    });

    return (
      <div className="space-y-6">
        {/* Multi-child switcher */}
        <Card className="p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">
                Linked children
              </h3>
              <p className="text-xs text-ink-secondary mt-0.5">
                School-approved relationships only · {DEMO_PARENT.registeredMobileMasked}
              </p>
            </div>
            <div className="inline-flex items-center p-1 rounded-xl bg-surface-subtle gap-1 self-start sm:self-auto">
              {DEMO_STUDENTS.map((child) => {
                const active = child.id === selectedChild.id;
                return (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => setSelectedChildId(child.id)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-all cursor-pointer whitespace-nowrap min-h-[38px] ${
                      active
                        ? 'bg-surface text-ink shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {child.firstName} · {child.className}
                  </button>
                );
              })}
            </div>
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              key={selectedChild.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.22, ease: MOTION_TIMINGS.easeOutExpo }}
              className="mt-5 pt-5 border-t border-line flex flex-col md:flex-row md:items-center md:justify-between gap-5"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <Avatar initials={selectedChild.displayName.split(' ').map((n) => n[0]).join('')} size={48} tone="blue" />
                <div className="min-w-0">
                  <p className="font-display text-base font-semibold text-ink">
                    {selectedChild.displayName}
                  </p>
                  <p className="text-xs text-ink-secondary mt-0.5 tabular-nums">
                    {selectedChild.className}, {selectedChild.sectionName} · Roll {selectedChild.rollNumber} · {selectedChild.attendanceRatePercent}% attendance
                  </p>
                  <p className="text-xs text-success mt-1 font-medium">
                    {hasApprovedAccess ? 'School-approved link' : 'Verification pending'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => {
                    setResetPreviewNotice(null);
                    setCredentialModalOpen(true);
                  }}
                >
                  Student Credentials
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => setViewingChildDashboard(true)}
                >
                  Open {selectedChild.firstName}’s Dashboard
                </Button>
              </div>
            </motion.div>
          </AnimatePresence>
        </Card>

        {/* Fee preview + Exam reminder summary */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <Card className="lg:col-span-6 p-5 sm:p-6">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="font-display text-base font-semibold text-ink">
                  Fee centre preview
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  {fee.termLabel} · Payment gateway deferred to Phase 5
                </p>
              </div>
              <Receipt className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            </div>

            <div className="grid grid-cols-3 gap-4 py-3 border-y border-line">
              <div>
                <p className="text-xs text-ink-muted">Total</p>
                <p className="mt-1 font-display text-lg font-semibold text-ink tabular-nums">
                  {formatInr(fee.totalDueInr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Paid</p>
                <p className="mt-1 font-display text-lg font-semibold text-success tabular-nums">
                  {formatInr(fee.paidInr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Outstanding</p>
                <p className="mt-1 font-display text-lg font-semibold text-ink tabular-nums">
                  {formatInr(fee.outstandingInr)}
                </p>
              </div>
            </div>

            <p className="mt-3 text-xs text-ink-secondary leading-relaxed">
              Next due reference: <span className="font-medium text-ink">{fee.nextDueDateLabel}</span>.
              No live payment processing is enabled in Phase 1; future payments will be verified server-side.
            </p>
          </Card>

          <Card className="lg:col-span-6 p-5 sm:p-6">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="font-display text-base font-semibold text-ink">
                  Verified examination countdowns
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  Unverified draft dates never send reminders
                </p>
              </div>
              <CalendarClock className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            </div>

            <div className="divide-y divide-line">
              {DEMO_EXAMS_PREVIEW.map((exam) => {
                const result = evaluateExamCountdown({
                  firstName: selectedChild.firstName,
                  exam,
                  todayIso: DEMO_TODAY_ISO,
                  intervalsDays: [30, 14, 7, 3, 1],
                });
                return (
                  <div key={exam.id} className="py-3 first:pt-1 last:pb-1 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{exam.subjectName}</p>
                      <p className="text-xs text-ink-secondary mt-0.5 tabular-nums">
                        {exam.examDateIso} · {exam.startTimeLabel}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-medium whitespace-nowrap pt-0.5 ${
                        exam.isAdminVerified ? 'text-primary' : 'text-ink-muted'
                      }`}
                    >
                      {exam.isAdminVerified
                        ? `${result.daysRemaining}d · Verified`
                        : 'Draft · Blocked'}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        {/* Credential policy modal */}
        <AnimatedModal
          isOpen={credentialModalOpen}
          onClose={() => setCredentialModalOpen(false)}
          title={`Student login policy — ${selectedChild.displayName}`}
          description="Synthetic preview demonstrating VDA Connect’s parent-controlled student credential architecture."
        >
          <div className="space-y-4">
            <div className="rounded-xl bg-surface-subtle p-4 space-y-2 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-ink-muted">Username</span>
                <span className="font-mono text-xs font-medium text-ink">{selectedChild.username}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-ink-muted">Password status</span>
                <span className="text-xs text-ink">Never stored in plaintext</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-ink-muted">Student self-reset</span>
                <span className="text-xs font-medium text-danger">Disabled by policy</span>
              </div>
            </div>

            {resetPreviewNotice && (
              <p className="text-xs text-primary bg-primary-soft rounded-lg px-3 py-2">
                {resetPreviewNotice}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="secondary" size="sm" onClick={() => setCredentialModalOpen(false)}>
                Close
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() =>
                  setResetPreviewNotice(
                    'Preview only: In Phase 2, a Firebase Cloud Function will generate a new random password and surface it strictly inside the verified parent session.'
                  )
                }
              >
                Simulate Parent Reset Policy
              </Button>
            </div>
          </div>
        </AnimatedModal>
      </div>
    );
  };

  const renderTeacherContent = () => (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="p-5">
          <p className="text-xs font-medium text-ink-muted">Assigned classes</p>
          <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
            {DEMO_TEACHER.assignedClasses.length}
          </p>
          <p className="mt-1 text-xs text-ink-secondary">{DEMO_TEACHER.primaryDepartment}</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium text-ink-muted">Assigned students</p>
          <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
            {DEMO_TEACHER.assignedClasses.reduce((sum, c) => sum + c.studentCount, 0)}
          </p>
          <p className="mt-1 text-xs text-ink-secondary">Scoped to assigned sections only</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium text-ink-muted">Faculty code</p>
          <p className="mt-2 font-mono text-sm font-semibold text-ink">
            {DEMO_TEACHER.employeeCode}
          </p>
          <p className="mt-2 text-xs text-ink-secondary">Synthetic demo profile</p>
        </Card>
      </div>

      <Card className="p-5 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">
              Assigned classes & sections
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Attendance marking, homework publishing, and marks entry arrive in Phase 4
            </p>
          </div>
          <Users className="h-4 w-4 text-ink-muted" aria-hidden="true" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-line text-xs font-medium text-ink-muted">
                <th className="py-2.5 pr-4">Class</th>
                <th className="py-2.5 pr-4">Section</th>
                <th className="py-2.5 pr-4">Subject</th>
                <th className="py-2.5 text-right">Students</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line text-sm">
              {DEMO_TEACHER.assignedClasses.map((cls) => (
                <tr key={cls.classId} className="hover:bg-surface-subtle/60 transition-colors">
                  <td className="py-3 pr-4 font-medium text-ink">{cls.className}</td>
                  <td className="py-3 pr-4 text-ink-secondary">{cls.sectionName}</td>
                  <td className="py-3 pr-4 text-ink-secondary">{cls.subjectName}</td>
                  <td className="py-3 text-right tabular-nums text-ink">{cls.studentCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );

  const renderAdminContent = () => (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Students (demo)', value: DEMO_ADMIN_STATS.enrolledStudentsDemo, note: 'Scoped to schoolId' },
          { label: 'Linked parents', value: DEMO_ADMIN_STATS.linkedParentsDemo, note: `${DEMO_ADMIN_STATS.pendingParentLinksDemo} pending review` },
          { label: 'Teachers', value: DEMO_ADMIN_STATS.activeTeachersDemo, note: `${DEMO_ADMIN_STATS.classesCountDemo} active sections` },
          { label: 'Avg. attendance', value: `${DEMO_ADMIN_STATS.averageAttendanceDemo}%`, note: 'Synthetic weekly avg.' },
        ].map((item, idx) => (
          <CardEntrance key={item.label} delay={idx * 0.04}>
            <Card className="p-4 sm:p-5">
              <p className="text-xs font-medium text-ink-muted">{item.label}</p>
              <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
                {item.value}
              </p>
              <p className="mt-1 text-xs text-ink-secondary">{item.note}</p>
            </Card>
          </CardEntrance>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <Card className="lg:col-span-7 p-5 sm:p-6">
          <div className="mb-4">
            <h3 className="font-display text-base font-semibold text-ink">
              Weekly attendance overview
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Illustrative school-wide trend · Synthetic figures only
            </p>
          </div>
          <div className="h-[220px] w-full">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={DEMO_ATTENDANCE_OVERVIEW} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid stroke="var(--vda-border)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--vda-ink-muted)', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  domain={[85, 100]}
                  tick={{ fill: 'var(--vda-ink-muted)', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ChartTooltip />} />
                <Bar
                  dataKey="attendance"
                  name="Attendance"
                  fill="#3478F6"
                  radius={[8, 8, 0, 0]}
                  maxBarSize={44}
                  animationDuration={650}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="lg:col-span-5 p-5 sm:p-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-ink">
                Recent audit log preview
              </h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Immutable history design for sensitive edits
              </p>
            </div>
            <ShieldCheck className="h-4 w-4 text-ink-muted" aria-hidden="true" />
          </div>
          <div className="divide-y divide-line">
            {DEMO_AUDIT_LOGS.map((entry) => (
              <div key={entry.id} className="py-3 first:pt-1 last:pb-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-ink">{entry.action}</p>
                  <span className="font-mono text-[11px] text-ink-muted whitespace-nowrap tabular-nums">
                    {entry.timestampLabel}
                  </span>
                </div>
                <p className="text-xs text-ink-secondary">{entry.summary}</p>
                <p className="text-xs text-ink-muted">{entry.actorName}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Contextual welcome banner */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-ink-muted">
            Preview workspace · Synthetic demonstration data
          </p>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-ink">
            {greeting.title}
          </h1>
          <p className="text-sm text-ink-secondary max-w-2xl">{greeting.body}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />}
          onClick={triggerSimulatedRefresh}
          disabled={refreshing}
        >
          Refresh preview
        </Button>
      </div>

      <BookLoader
        isLoading={refreshing}
        size="md"
        label="Refreshing preview data"
        cycleDurationMs={1150}
        openDurationMs={320}
        closeDurationMs={320}
      >
        {effectiveView === 'student' || effectiveView === 'student_via_parent'
          ? renderStudentContent(effectiveView === 'student_via_parent')
          : effectiveView === 'parent'
          ? renderParentContent()
          : effectiveView === 'teacher'
          ? renderTeacherContent()
          : renderAdminContent()}
      </BookLoader>
    </div>
  );
}
