import type {
  AssessmentMarkEntryDTO,
  AssessmentStatus,
  AssessmentTermId,
  ConcessionType,
  DayOfWeek,
  ExamSchedule,
  FeeFrequency,
  GradingConfigDTO,
  HomeworkDueState,
  HomeworkStatus,
  InvoiceStatus,
  LateFeePolicyDTO,
  MarkEntryStatus,
  NotificationCategory,
  NotificationPreferences,
  OverallResultStatus,
  ParentChildLink,
  PeriodSlotDTO,
  RefundStatus,
  ScheduleConfigDTO,
  StudentRecord,
  SubjectResultStatus,
  TeacherRecord,
  TimetableConflictDTO,
  TimetableDTO,
  TimetableEntryDTO,
  UserRole,
} from '../types';

/**
 * VDA Connect — Pure Reusable Business Logic
 * Framework-agnostic domain rules shared across Web, Android, iOS, and planned Functions.
 */

export type PermissionAction =
  | 'manage_school_settings'
  | 'assign_roles'
  | 'manage_students'
  | 'manage_parents'
  | 'approve_parent_links'
  | 'publish_verified_exam_dates'
  | 'view_teacher_workspace'
  | 'view_assigned_class_roster'
  | 'take_class_attendance'
  | 'publish_homework'
  | 'enter_marks'
  | 'view_child_dashboard'
  | 'reset_linked_student_password'
  | 'view_own_student_dashboard'
  | 'manage_fees'
  | 'manage_fee_structures'
  | 'verify_payments'
  | 'approve_concessions'
  | 'approve_refunds'
  | 'view_finance_reports'
  | 'view_child_fees'
  | 'view_audit_logs'
  | 'manage_timetables'
  | 'publish_timetables'
  | 'manage_calendar_events'
  | 'view_child_timetable'
  | 'view_school_calendar'
  | 'manage_own_homework'
  | 'manage_all_homework'
  | 'view_child_homework'
  | 'manage_own_assessments'
  | 'manage_all_assessments'
  | 'review_and_publish_results'
  | 'request_result_correction'
  | 'view_child_progress';

export const ROLE_PERMISSION_MATRIX: Record<UserRole, readonly PermissionAction[]> = {
  super_admin: [
    'manage_school_settings',
    'assign_roles',
    'manage_students',
    'manage_parents',
    'approve_parent_links',
    'publish_verified_exam_dates',
    'manage_timetables',
    'publish_timetables',
    'manage_calendar_events',
    'view_school_calendar',
    'manage_all_homework',
    'manage_all_assessments',
    'review_and_publish_results',
    'manage_fees',
    'manage_fee_structures',
    'verify_payments',
    'approve_concessions',
    'approve_refunds',
    'view_finance_reports',
    'view_audit_logs',
  ],
  school_admin: [
    'manage_school_settings',
    'manage_students',
    'manage_parents',
    'approve_parent_links',
    'publish_verified_exam_dates',
    'manage_timetables',
    'publish_timetables',
    'manage_calendar_events',
    'view_school_calendar',
    'manage_all_homework',
    'manage_all_assessments',
    'review_and_publish_results',
    'manage_fees',
    'manage_fee_structures',
    'verify_payments',
    'approve_concessions',
    'approve_refunds',
    'view_finance_reports',
    'view_audit_logs',
  ],
  teacher: [
    'view_teacher_workspace',
    'view_assigned_class_roster',
    'view_school_calendar',
    'take_class_attendance',
    'publish_homework',
    'manage_own_homework',
    'enter_marks',
    'manage_own_assessments',
    'request_result_correction',
  ],
  parent: [
    'view_child_dashboard',
    'view_child_timetable',
    'view_child_homework',
    'view_child_progress',
    'view_child_fees',
    'view_school_calendar',
    'reset_linked_student_password',
  ],
  // Student independent login is DISABLED by final product policy (INDEPENDENT_STUDENT_LOGIN_ENABLED = false).
  // Historical records are preserved safely without allowing authentication.
  student: [],
  accountant: [
    'manage_fees',
    'manage_fee_structures',
    'verify_payments',
    'view_finance_reports',
    'view_audit_logs',
    'view_school_calendar',
  ],
};

export function hasRolePermission(role: UserRole, action: PermissionAction): boolean {
  return ROLE_PERMISSION_MATRIX[role].includes(action);
}

export function getRolePermissionMatrix(): Record<UserRole, PermissionAction[]> {
  return {
    super_admin: [...ROLE_PERMISSION_MATRIX.super_admin],
    school_admin: [...ROLE_PERMISSION_MATRIX.school_admin],
    teacher: [...ROLE_PERMISSION_MATRIX.teacher],
    parent: [...ROLE_PERMISSION_MATRIX.parent],
    student: [...ROLE_PERMISSION_MATRIX.student],
    accountant: [...ROLE_PERMISSION_MATRIX.accountant],
  };
}

/** Ensures a user can never self-assign privileged roles during account setup. */
export function canSelfAssignRole(requestedRole: UserRole): boolean {
  return requestedRole === 'parent';
}

/** Multi-school tenant isolation guard. */
export function isSameSchoolScope(actorSchoolId: string, recordSchoolId: string): boolean {
  if (!actorSchoolId || !recordSchoolId) return false;
  return actorSchoolId === recordSchoolId;
}

/** Checks that a student can only read their own record within the same school. */
export function canStudentAccessOwnRecord(params: {
  actorRole: UserRole;
  actorUserId: string;
  actorSchoolId: string;
  student: Pick<StudentRecord, 'userId' | 'schoolId'>;
}): boolean {
  return (
    params.actorRole === 'student' &&
    isSameSchoolScope(params.actorSchoolId, params.student.schoolId) &&
    params.actorUserId === params.student.userId
  );
}

/**
 * Checks that a teacher can access ONLY classes/subjects explicitly assigned to them
 * within the same school.
 */
export function canTeacherAccessClass(params: {
  teacher: Pick<TeacherRecord, 'schoolId' | 'assignedClasses'>;
  targetSchoolId: string;
  targetClassId: string;
  targetSubjectName?: string;
}): boolean {
  if (!isSameSchoolScope(params.teacher.schoolId, params.targetSchoolId)) {
    return false;
  }
  return params.teacher.assignedClasses.some((cls) => {
    if (cls.classId !== params.targetClassId) return false;
    if (params.targetSubjectName && cls.subjectName !== params.targetSubjectName) {
      return false;
    }
    return true;
  });
}

/** Checks that a teacher can read/manage ONLY students enrolled in their assigned classes. */
export function canTeacherAccessStudent(params: {
  teacher: Pick<TeacherRecord, 'schoolId' | 'assignedClasses'>;
  student: Pick<StudentRecord, 'schoolId' | 'classId'>;
}): boolean {
  return canTeacherAccessClass({
    teacher: params.teacher,
    targetSchoolId: params.student.schoolId,
    targetClassId: params.student.classId,
  });
}

/** Checks whether a teacher may record/correct attendance for a specific student's class. */
export function canTeacherRecordAttendance(params: {
  actorRole: UserRole;
  teacher: Pick<TeacherRecord, 'schoolId' | 'assignedClasses'>;
  targetSchoolId: string;
  targetClassId: string;
  isCorrection?: boolean;
  correctionReason?: string;
}): boolean {
  if (params.actorRole !== 'teacher' || !hasRolePermission(params.actorRole, 'take_class_attendance')) {
    return false;
  }
  if (
    !canTeacherAccessClass({
      teacher: params.teacher,
      targetSchoolId: params.targetSchoolId,
      targetClassId: params.targetClassId,
    })
  ) {
    return false;
  }
  if (params.isCorrection && !params.correctionReason?.trim()) {
    return false;
  }
  return true;
}

/** Checks that a parent can only open a student record with a school-approved link in the same school. */
export function canParentAccessStudent(params: {
  parentId: string;
  parentSchoolId: string;
  studentId: string;
  studentSchoolId: string;
  links: ParentChildLink[];
}): boolean {
  if (!isSameSchoolScope(params.parentSchoolId, params.studentSchoolId)) {
    return false;
  }
  return params.links.some(
    (link) =>
      link.schoolId === params.parentSchoolId &&
      link.parentId === params.parentId &&
      link.studentId === params.studentId &&
      link.verificationStatus === 'school_approved'
  );
}

/**
 * FINAL PRODUCT POLICY (Phase 2C-2): Parent-only access.
 * Students do NOT receive independent login access and cannot authenticate directly.
 * Historical student records and username locks are preserved safely without enabling login.
 */
export const INDEPENDENT_STUDENT_LOGIN_ENABLED = false as const;

export function isStudentLoginAllowed(enabled: boolean = INDEPENDENT_STUDENT_LOGIN_ENABLED): boolean {
  return enabled === true;
}

export function isInactiveStudentEnrollmentStatus(
  status?: 'active' | 'transferred' | 'withdrawn' | 'graduated' | string
): boolean {
  return status === 'transferred' || status === 'withdrawn' || status === 'graduated';
}

/** Students can never initiate their own password reset; only verified parents can when enabled. */
export function canInitiateStudentPasswordReset(actorRole: UserRole): boolean {
  return actorRole === 'parent';
}

function isValidIsoCalendarDate(dateIso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return false;
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function parseStrictHHMM(value: string): number | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

/**
 * Generates friendly, natural personalized greetings using the user's registered first name.
 */
export function buildPersonalizedGreeting(params: {
  firstName: string;
  role: UserRole;
  hourOfDay: number;
  pendingHomeworkCount?: number;
}): { title: string; body: string } {
  const cleanedName = params.firstName.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  const safeName = cleanedName || 'there';
  const clampedHour = Number.isFinite(params.hourOfDay)
    ? Math.max(0, Math.min(23, Math.floor(params.hourOfDay)))
    : 9;

  if (clampedHour < 12) {
    return {
      title: `Good morning, ${safeName}`,
      body:
        params.role === 'student' && (params.pendingHomeworkCount ?? 0) > 0
          ? `Hope you have a wonderful school day! You have ${params.pendingHomeworkCount} homework ${params.pendingHomeworkCount === 1 ? 'task' : 'tasks'} waiting.`
          : `Hope you have a wonderful and productive school day.`,
    };
  }
  if (clampedHour < 17) {
    return {
      title: `Good afternoon, ${safeName}`,
      body:
        params.role === 'student' && (params.pendingHomeworkCount ?? 0) > 0
          ? `Hey ${safeName}! You have homework waiting. Don't forget to finish it.`
          : `Here is your quick afternoon check-in for today's schedule.`,
    };
  }
  return {
    title: `Good evening, ${safeName}`,
    body:
      params.role === 'student'
        ? `Take a calm moment to review your notes and pack your bag for tomorrow.`
        : `Everything important for tomorrow is neatly organized below.`,
  };
}

export interface ExamCountdownEvaluation {
  shouldNotify: boolean;
  daysRemaining: number | null;
  reason?: string;
  messageTitle?: string;
  messageBody?: string;
}

/**
 * Calculates exam countdown reminders STRICTLY from administrator-verified dates.
 * Refuses to emit reminders for unverified, missing, or invalid calendar dates.
 */
export function evaluateExamCountdown(params: {
  firstName: string;
  exam: ExamSchedule;
  todayIso: string;
  intervalsDays: number[];
}): ExamCountdownEvaluation {
  const hasValidVerifier =
    params.exam.verifiedByRole === 'school_admin' ||
    params.exam.verifiedByRole === 'super_admin';

  if (params.exam.isAdminVerified !== true || !hasValidVerifier) {
    return {
      shouldNotify: false,
      daysRemaining: null,
      reason: 'Exam date has not been verified by an authorized school administrator.',
    };
  }

  if (!isValidIsoCalendarDate(params.todayIso) || !isValidIsoCalendarDate(params.exam.examDateIso)) {
    return {
      shouldNotify: false,
      daysRemaining: null,
      reason: 'Invalid date format.',
    };
  }

  const todayMs = Date.parse(`${params.todayIso}T00:00:00Z`);
  const examMs = Date.parse(`${params.exam.examDateIso}T00:00:00Z`);
  const daysRemaining = Math.round((examMs - todayMs) / (1000 * 60 * 60 * 24));
  if (daysRemaining < 0) {
    return { shouldNotify: false, daysRemaining, reason: 'Examination date has already passed.' };
  }

  const validIntervals = params.intervalsDays.filter((d) => Number.isInteger(d) && d > 0);
  if (!validIntervals.includes(daysRemaining)) {
    return { shouldNotify: false, daysRemaining, reason: 'Not a configured reminder interval.' };
  }

  const safeName = params.firstName.replace(/[\u0000-\u001F\u007F]/g, '').trim() || 'Student';
  if (daysRemaining === 1) {
    return {
      shouldNotify: true,
      daysRemaining,
      messageTitle: `Tomorrow: ${params.exam.subjectName}`,
      messageBody: `Tomorrow is your ${params.exam.subjectName} examination. Revise calmly, prepare your stationery and get enough sleep. All the best!`,
    };
  }

  return {
    shouldNotify: true,
    daysRemaining,
    messageTitle: `${daysRemaining} days until ${params.exam.subjectName}`,
    messageBody: `Hey ${safeName}! Your ${params.exam.examTitle} (${params.exam.subjectName}) is just ${daysRemaining} days away. Start revising and give your best!`,
  };
}

/**
 * Checks whether a timestamp (strict 24-hour HH:MM) falls inside the user's configured quiet hours.
 * Correctly handles overnight spans such as 21:30 → 06:30 and fails open (returns false) on invalid strings.
 */
export function isWithinQuietHours(
  currentTimeHHMM: string,
  preferences: Pick<NotificationPreferences, 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd'>
): boolean {
  if (!preferences.quietHoursEnabled) return false;
  const now = parseStrictHHMM(currentTimeHHMM);
  const start = parseStrictHHMM(preferences.quietHoursStart);
  const end = parseStrictHHMM(preferences.quietHoursEnd);

  if (now === null || start === null || end === null) return false;
  if (start === end) return false;
  if (start < end) {
    return now >= start && now < end;
  }
  // Overnight quiet window (e.g. 21:30 to 06:30)
  return now >= start || now < end;
}

/** Deterministic duplicate-prevention key for notification dispatch. */
export function createNotificationDedupeKey(params: {
  schoolId: string;
  recipientUserId: string;
  category: string;
  entityId: string;
  dateIso: string;
}): string {
  return [
    params.schoolId,
    params.recipientUserId,
    params.category,
    params.entityId,
    params.dateIso,
  ].join('::');
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

/**
 * Phase 2A — Authentication, Provisioning & Import Pure Business Logic
 */

export function normalizeIndianMobile(raw: string): string | null {
  const digits = raw.replace(/[\s\-()]/g, '');
  const match = digits.match(/^(?:\+?91)?([6-9]\d{9})$/);
  return match ? match[1] : null;
}

export function toIndianE164(mobile10: string): string {
  const normalized = normalizeIndianMobile(mobile10);
  if (!normalized) {
    throw new Error('Invalid 10-digit Indian mobile number.');
  }
  return `+91${normalized}`;
}

export function maskIndianMobile(raw: string): string {
  const normalized = normalizeIndianMobile(raw);
  if (!normalized) return '+91 ••••• •••••';
  return `+91 ••••• •${normalized.slice(-4)}`;
}

export const VDA_STUDENT_USERNAME_REGEX = /^VDA-[A-HJ-NP-Z2-9]{6}$/;

/** Validates the permanent CSPRNG student username format (VDA-XXXXXX, excluding I, O, 0, 1). */
export function isValidVdaStudentUsername(username: string): boolean {
  return VDA_STUDENT_USERNAME_REGEX.test(username.trim().toUpperCase());
}

/** Formats VDA-XXXXXX usernames in uppercase for consistent UI/API display while keeping lock keys lowercased. */
export function formatStudentUsernameForDisplay(username: string): string {
  const trimmed = (username || '').trim();
  if (/^vda-[a-hj-np-z2-9]{6}$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return trimmed;
}

/**
 * Legacy helper retained for backward compatibility with Phase 2A unit tests.
 * New student provisioning uses CSPRNG `generateVdaStudentUsername()` (`VDA-XXXXXX`) server-side.
 */
export function generateStudentUsername(params: {
  fullName: string;
  admissionId: string;
  existingUsernames?: ReadonlySet<string>;
}): string {
  const nameTokens = params.fullName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const first = (nameTokens[0] || 'student').slice(0, 14);
  const last = nameTokens.length > 1 ? nameTokens[nameTokens.length - 1].slice(0, 14) : '';
  const admissionTail = params.admissionId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(-4) || '0000';

  const base = last ? `${first}.${last}.${admissionTail}` : `${first}.${admissionTail}`;
  if (!params.existingUsernames || !params.existingUsernames.has(base)) {
    return base;
  }

  let counter = 2;
  while (params.existingUsernames.has(`${base}.${counter}`)) {
    counter += 1;
  }
  return `${base}.${counter}`;
}

/** Enforces who may assign a given target role within a school. */
export function canAssignRole(params: {
  actorRole: UserRole;
  actorSchoolId: string;
  targetSchoolId: string;
  targetRole: UserRole;
}): boolean {
  if (params.actorRole === 'super_admin') {
    return true;
  }
  if (params.actorRole !== 'school_admin') {
    return false;
  }
  if (!isSameSchoolScope(params.actorSchoolId, params.targetSchoolId)) {
    return false;
  }
  // School admins may manage school-level roles only — never super_admin
  return params.targetRole !== 'super_admin';
}

/** Enforces who may edit/deactivate an existing account. */
export function canManageAccount(params: {
  actorUid: string;
  actorRole: UserRole;
  actorSchoolId: string;
  targetUid: string;
  targetRole: UserRole;
  targetSchoolId: string;
}): boolean {
  if (params.actorRole === 'super_admin') {
    return true;
  }
  if (params.actorRole !== 'school_admin') {
    return false;
  }
  if (!isSameSchoolScope(params.actorSchoolId, params.targetSchoolId)) {
    return false;
  }
  if (params.targetRole === 'super_admin') {
    return false;
  }
  // Prevent accidental self-lockout / self-privilege changes by school_admin
  if (params.actorUid === params.targetUid) {
    return false;
  }
  return true;
}

/** Neutralizes leading spreadsheet formula characters for safe display/export. */
export function neutralizeCsvCell(value: string): string {
  const trimmed = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${trimmed}`;
  }
  return trimmed;
}

/**
 * Phase 3A — Pure Timetable Conflict Detection & Notification Dispatch Helpers
 */

export const ALL_SCHOOL_DAYS: readonly DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function getWeekdayFromDate(date: Date = new Date()): DayOfWeek {
  const day = date.getDay(); // 0=Sun..6=Sat
  const map: Record<number, DayOfWeek> = {
    0: 'Mon',
    1: 'Mon',
    2: 'Tue',
    3: 'Wed',
    4: 'Thu',
    5: 'Fri',
    6: 'Sat',
  };
  return map[day] ?? 'Mon';
}

export function normalizeRoomLabel(roomLabel: string): string {
  return roomLabel.trim().toLowerCase().replace(/\s+/g, ' ');
}

function slotTimeRange(slot: PeriodSlotDTO): { start: number; end: number } | null {
  const s = parseStrictHHMM(slot.startTime);
  const e = parseStrictHHMM(slot.endTime);
  if (s === null || e === null || e <= s) return null;
  return { start: s, end: e };
}

function rangesOverlap(
  a: { start: number; end: number },
  b: { start: number; end: number }
): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Validates a class timetable against the school's schedule config AND detects
 * teacher double-booking or classroom overlap across all other timetables in
 * the same school and academic year.
 */
export function detectTimetableConflicts(params: {
  classId: string;
  entries: TimetableEntryDTO[];
  scheduleConfig: Pick<ScheduleConfigDTO, 'schoolDays' | 'periods'>;
  otherTimetables: Array<
    Pick<TimetableDTO, 'classId' | 'classDisplayName' | 'academicYearId' | 'entries'>
  >;
  academicYearId: string;
}): TimetableConflictDTO[] {
  const conflicts: TimetableConflictDTO[] = [];
  const allowedDays = new Set<DayOfWeek>(params.scheduleConfig.schoolDays);
  const periodMap = new Map<number, PeriodSlotDTO>();
  for (const p of params.scheduleConfig.periods) {
    periodMap.set(p.periodNumber, p);
  }

  const seenSlots = new Set<string>();
  const otherSameYear = params.otherTimetables.filter(
    (t) => t.classId !== params.classId && t.academicYearId === params.academicYearId
  );

  for (const entry of params.entries) {
    if (!allowedDays.has(entry.dayOfWeek)) {
      conflicts.push({
        type: 'invalid_day',
        dayOfWeek: entry.dayOfWeek,
        periodNumber: entry.periodNumber,
        message: `${entry.dayOfWeek} is not configured as a school day for this academic year.`,
      });
      continue;
    }

    const period = periodMap.get(entry.periodNumber);
    if (!period) {
      conflicts.push({
        type: 'invalid_period',
        dayOfWeek: entry.dayOfWeek,
        periodNumber: entry.periodNumber,
        message: `Period ${entry.periodNumber} does not exist in the active bell schedule.`,
      });
      continue;
    }

    if (period.isBreak) {
      conflicts.push({
        type: 'break_slot_assigned',
        dayOfWeek: entry.dayOfWeek,
        periodNumber: entry.periodNumber,
        message: `${period.label} (${entry.dayOfWeek}) is configured as a break and cannot hold a class.`,
      });
      continue;
    }

    const slotKey = `${entry.dayOfWeek}::${entry.periodNumber}`;
    if (seenSlots.has(slotKey)) {
      conflicts.push({
        type: 'duplicate_slot',
        dayOfWeek: entry.dayOfWeek,
        periodNumber: entry.periodNumber,
        message: `Duplicate assignment on ${entry.dayOfWeek} Period ${entry.periodNumber}.`,
      });
      continue;
    }
    seenSlots.add(slotKey);

    const entryRange = slotTimeRange(period);
    const normalizedRoom = normalizeRoomLabel(entry.roomLabel);

    for (const other of otherSameYear) {
      for (const otherEntry of other.entries) {
        if (otherEntry.dayOfWeek !== entry.dayOfWeek) continue;
        const otherPeriod = periodMap.get(otherEntry.periodNumber);
        const sameSlot = otherEntry.periodNumber === entry.periodNumber;
        const otherRange = otherPeriod ? slotTimeRange(otherPeriod) : null;
        const overlaps =
          sameSlot || (entryRange !== null && otherRange !== null && rangesOverlap(entryRange, otherRange));
        if (!overlaps) continue;

        if (otherEntry.teacherUid === entry.teacherUid) {
          conflicts.push({
            type: 'teacher_conflict',
            dayOfWeek: entry.dayOfWeek,
            periodNumber: entry.periodNumber,
            teacherUid: entry.teacherUid,
            conflictingClassId: other.classId,
            conflictingClassDisplayName: other.classDisplayName,
            conflictingPeriodNumber: otherEntry.periodNumber,
            message: `${entry.teacherName} is already assigned to ${other.classDisplayName} on ${entry.dayOfWeek} Period ${otherEntry.periodNumber}.`,
          });
        }

        if (normalizedRoom && normalizeRoomLabel(otherEntry.roomLabel) === normalizedRoom) {
          conflicts.push({
            type: 'room_conflict',
            dayOfWeek: entry.dayOfWeek,
            periodNumber: entry.periodNumber,
            roomLabel: entry.roomLabel,
            conflictingClassId: other.classId,
            conflictingClassDisplayName: other.classDisplayName,
            conflictingPeriodNumber: otherEntry.periodNumber,
            message: `Room "${entry.roomLabel}" is already booked for ${other.classDisplayName} on ${entry.dayOfWeek} Period ${otherEntry.periodNumber}.`,
          });
        }
      }
    }
  }

  return conflicts;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  pushEnabledPlanned: true,
  greetingsEnabled: true,
  examCountdownsEnabled: true,
  homeworkRemindersEnabled: true,
  attendanceUpdatesEnabled: true,
  feeRemindersEnabled: true,
  timetableUpdatesEnabled: true,
  calendarEventsEnabled: true,
  quietHoursEnabled: true,
  quietHoursStart: '21:30',
  quietHoursEnd: '06:30',
  countdownIntervalsDays: [30, 14, 7, 3, 1],
};

/** Evaluates whether a timetable/calendar notification should be delivered and/or quiet-hour suppressed. */
export function evaluateNotificationDispatch(params: {
  category: NotificationCategory;
  preferences?: Partial<NotificationPreferences> | null;
  currentTimeHHMM: string;
}): { shouldCreate: boolean; suppressedByQuietHours: boolean; reason?: string } {
  const prefs: NotificationPreferences = {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    ...(params.preferences ?? {}),
  };

  if (params.category === 'timetable' && prefs.timetableUpdatesEnabled === false) {
    return {
      shouldCreate: false,
      suppressedByQuietHours: false,
      reason: 'Parent disabled timetable change notifications.',
    };
  }
  if (params.category === 'homework' && prefs.homeworkRemindersEnabled === false) {
    return {
      shouldCreate: false,
      suppressedByQuietHours: false,
      reason: 'Parent disabled homework reminder notifications.',
    };
  }
  if (params.category === 'fee_reminder' && prefs.feeRemindersEnabled === false) {
    return {
      shouldCreate: false,
      suppressedByQuietHours: false,
      reason: 'Parent disabled fee and payment notifications.',
    };
  }
  if (params.category === 'results' && prefs.resultsUpdatesEnabled === false) {
    return {
      shouldCreate: false,
      suppressedByQuietHours: false,
      reason: 'Parent disabled academic results notifications.',
    };
  }
  if (
    (params.category === 'event' || params.category === 'exam_countdown') &&
    (params.category === 'event'
      ? prefs.calendarEventsEnabled === false
      : prefs.examCountdownsEnabled === false)
  ) {
    return {
      shouldCreate: false,
      suppressedByQuietHours: false,
      reason: 'Parent disabled this calendar notification category.',
    };
  }

  const suppressed = isWithinQuietHours(params.currentTimeHHMM, prefs);
  return {
    shouldCreate: true,
    suppressedByQuietHours: suppressed,
  };
}

/**
 * Phase 3B — Homework Attachment Security & Due-State Pure Helpers
 */

export const MAX_HOMEWORK_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_HOMEWORK_ATTACHMENT_MIMES: readonly string[] = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

const MIME_EXTENSIONS: Record<string, readonly string[]> = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'text/plain': ['.txt'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
};

/** Strips path traversal, control chars, and unsafe characters from uploaded filenames. */
export function sanitizeAttachmentFileName(rawName: string): string {
  const withoutControls = rawName.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  const baseName = withoutControls.split(/[\\/]/).pop() || 'attachment';
  const cleaned = baseName
    .replace(/[^A-Za-z0-9._\-\s()]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .trim();
  return (cleaned || 'attachment').slice(0, 120);
}

/**
 * Verifies uploaded bytes match the declared safe MIME type using magic bytes
 * (blocking SVG, HTML, scripts, executables, and spoofed content types).
 */
export function validateHomeworkAttachment(params: {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}): { valid: boolean; sanitizedFileName: string; reason?: string } {
  const sanitizedFileName = sanitizeAttachmentFileName(params.fileName);
  const mime = params.mimeType.trim().toLowerCase();

  if (!ALLOWED_HOMEWORK_ATTACHMENT_MIMES.includes(mime)) {
    return {
      valid: false,
      sanitizedFileName,
      reason: 'Only PDF, PNG, JPEG, WebP, DOCX, and plain-text (.txt) attachments are allowed.',
    };
  }

  if (/\.(svg|html|htm|js|mjs|cjs|exe|bat|cmd|sh|php|jsp|xml)(\.[a-z0-9]+)?$/i.test(sanitizedFileName)) {
    return {
      valid: false,
      sanitizedFileName,
      reason: 'Active or executable file extensions are not permitted.',
    };
  }

  const allowedExts = MIME_EXTENSIONS[mime] ?? [];
  const lowerName = sanitizedFileName.toLowerCase();
  if (!allowedExts.some((ext) => lowerName.endsWith(ext))) {
    return {
      valid: false,
      sanitizedFileName,
      reason: `File extension does not match declared file type (${mime}).`,
    };
  }

  if (params.bytes.byteLength === 0) {
    return { valid: false, sanitizedFileName, reason: 'Attachment file is empty.' };
  }
  if (params.bytes.byteLength > MAX_HOMEWORK_ATTACHMENT_BYTES) {
    return {
      valid: false,
      sanitizedFileName,
      reason: 'Attachment exceeds the 5 MB limit.',
    };
  }

  const b = params.bytes;
  if (mime === 'application/pdf') {
    const isPdf = b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d; // %PDF-
    return isPdf
      ? { valid: true, sanitizedFileName }
      : { valid: false, sanitizedFileName, reason: 'File content does not match a valid PDF header.' };
  }
  if (mime === 'image/png') {
    const isPng =
      b.length >= 8 &&
      b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
    return isPng
      ? { valid: true, sanitizedFileName }
      : { valid: false, sanitizedFileName, reason: 'File content does not match a valid PNG signature.' };
  }
  if (mime === 'image/jpeg') {
    const isJpeg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    return isJpeg
      ? { valid: true, sanitizedFileName }
      : { valid: false, sanitizedFileName, reason: 'File content does not match a valid JPEG signature.' };
  }
  if (mime === 'image/webp') {
    const isWebp =
      b.length >= 12 &&
      b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
    return isWebp
      ? { valid: true, sanitizedFileName }
      : { valid: false, sanitizedFileName, reason: 'File content does not match a valid WebP signature.' };
  }
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const isZip = b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
    return isZip
      ? { valid: true, sanitizedFileName }
      : { valid: false, sanitizedFileName, reason: 'File content does not match a valid DOCX archive.' };
  }
  // text/plain: reject binary NUL bytes
  const sampleLen = Math.min(b.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (b[i] === 0x00) {
      return { valid: false, sanitizedFileName, reason: 'Plain-text attachment contains invalid binary bytes.' };
    }
  }
  return { valid: true, sanitizedFileName };
}

/** Computes a clear parent/teacher due-state badge label from dueDateIso and todayIso. */
export function evaluateHomeworkDueState(
  dueDateIso: string,
  todayIso: string,
  status: HomeworkStatus
): HomeworkDueState {
  if (status === 'closed' || status === 'archived') {
    return 'closed';
  }
  if (!isValidIsoCalendarDate(dueDateIso) || !isValidIsoCalendarDate(todayIso)) {
    return 'upcoming';
  }
  const diffDays = Math.round(
    (Date.parse(`${dueDateIso}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) /
      (1000 * 60 * 60 * 24)
  );
  if (diffDays < 0) return 'overdue';
  if (diffDays === 0) return 'due_today';
  if (diffDays <= 2) return 'due_soon';
  return 'upcoming';
}

/**
 * Phase 3C — Pure Assessment Validation, Grading & Results Calculation Engine
 */

export const ASSESSMENT_TERM_LABELS: Record<AssessmentTermId, string> = {
  term_1: 'Term 1',
  term_2: 'Term 2',
  term_3: 'Term 3',
  final: 'Final Examination',
};

export function createDefaultGradingConfig(
  schoolId: string,
  academicYearId: string,
  nowIso = new Date().toISOString()
): GradingConfigDTO {
  return {
    schoolId,
    academicYearId,
    passPercentage: 33,
    bands: [
      { minPercentage: 91, maxPercentage: 100, grade: 'A1', label: 'Outstanding', pass: true },
      { minPercentage: 81, maxPercentage: 90.99, grade: 'A2', label: 'Excellent', pass: true },
      { minPercentage: 71, maxPercentage: 80.99, grade: 'B1', label: 'Very Good', pass: true },
      { minPercentage: 61, maxPercentage: 70.99, grade: 'B2', label: 'Good', pass: true },
      { minPercentage: 51, maxPercentage: 60.99, grade: 'C1', label: 'Above Average', pass: true },
      { minPercentage: 41, maxPercentage: 50.99, grade: 'C2', label: 'Average', pass: true },
      { minPercentage: 33, maxPercentage: 40.99, grade: 'D', label: 'Pass', pass: true },
      { minPercentage: 0, maxPercentage: 32.99, grade: 'E', label: 'Needs Improvement', pass: false },
    ],
    updatedAtIso: nowIso,
  };
}

export function roundTwoDecimals(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculatePercentage(
  marksObtained: number | null,
  maxMarks: number
): number | null {
  if (marksObtained === null || !Number.isFinite(marksObtained) || !Number.isFinite(maxMarks) || maxMarks <= 0) {
    return null;
  }
  return roundTwoDecimals((marksObtained / maxMarks) * 100);
}

export function resolveGradeFromPercentage(
  percentage: number | null,
  config: Pick<GradingConfigDTO, 'passPercentage' | 'bands'>
): { grade: string; label: string; pass: boolean } {
  if (percentage === null || !Number.isFinite(percentage)) {
    return { grade: '—', label: 'Not graded', pass: false };
  }
  const clamped = Math.max(0, Math.min(100, percentage));
  const sorted = [...config.bands].sort((a, b) => b.minPercentage - a.minPercentage);
  const match = sorted.find((b) => clamped >= b.minPercentage && clamped <= b.maxPercentage)
    ?? sorted.find((b) => clamped >= b.minPercentage);
  if (match) {
    return {
      grade: match.grade,
      label: match.label,
      pass: match.pass && clamped >= config.passPercentage,
    };
  }
  return {
    grade: clamped >= config.passPercentage ? 'D' : 'E',
    label: clamped >= config.passPercentage ? 'Pass' : 'Needs Improvement',
    pass: clamped >= config.passPercentage,
  };
}

export function validateMarkAgainstAssessment(
  entry: { status: MarkEntryStatus; marksObtained: number | null },
  assessment: { maxMarks: number }
): { valid: boolean; reason?: string } {
  if (entry.status === 'present') {
    if (entry.marksObtained === null || !Number.isFinite(entry.marksObtained)) {
      return { valid: false, reason: 'Present students must have numeric marks recorded.' };
    }
    if (entry.marksObtained < 0) {
      return { valid: false, reason: 'Marks cannot be negative.' };
    }
    if (entry.marksObtained > assessment.maxMarks) {
      return {
        valid: false,
        reason: `Marks (${entry.marksObtained}) cannot exceed maximum marks (${assessment.maxMarks}).`,
      };
    }
    return { valid: true };
  }
  if (entry.marksObtained !== null) {
    return {
      valid: false,
      reason: `Students marked "${entry.status}" must not carry numeric marks.`,
    };
  }
  return { valid: true };
}

/**
 * Enforces Draft -> Submitted -> Reviewed -> Published workflow.
 * Rejection back to Draft is allowed strictly for school_admin/super_admin from Submitted/Reviewed.
 * Published results are immutable through standard transitions (use authorized correction workflow).
 */
export function canTransitionAssessmentStatus(
  from: AssessmentStatus,
  to: AssessmentStatus,
  actorRole: UserRole
): boolean {
  const isAdmin = actorRole === 'school_admin' || actorRole === 'super_admin';
  if (from === 'published') return false;
  if (from === 'draft' && to === 'submitted') {
    return actorRole === 'teacher' || isAdmin;
  }
  if (from === 'submitted' && (to === 'reviewed' || to === 'draft')) {
    return isAdmin;
  }
  if (from === 'reviewed' && (to === 'published' || to === 'draft')) {
    return isAdmin;
  }
  return false;
}

export function computeAssessmentAggregates(
  entries: Array<Pick<AssessmentMarkEntryDTO, 'status' | 'marksObtained'>>,
  totalStudentsCount: number
): {
  enteredCount: number;
  absentCount: number;
  exemptCount: number;
  missingCount: number;
} {
  let enteredCount = 0;
  let absentCount = 0;
  let exemptCount = 0;
  for (const e of entries) {
    if (e.status === 'absent') {
      absentCount += 1;
      enteredCount += 1;
    } else if (e.status === 'exempt') {
      exemptCount += 1;
      enteredCount += 1;
    } else if (e.marksObtained !== null && Number.isFinite(e.marksObtained)) {
      enteredCount += 1;
    }
  }
  return {
    enteredCount,
    absentCount,
    exemptCount,
    missingCount: Math.max(0, totalStudentsCount - enteredCount),
  };
}

/**
 * Evaluates a single student's mark for one assessment without silently turning
 * missing or absent marks into zero.
 */
export function evaluateSingleAssessmentResult(
  entry: Pick<AssessmentMarkEntryDTO, 'status' | 'marksObtained'> | null | undefined,
  assessment: { maxMarks: number; passingMarks: number },
  gradingConfig: Pick<GradingConfigDTO, 'passPercentage' | 'bands'>
): {
  entryStatus: MarkEntryStatus | 'missing';
  marksObtained: number | null;
  percentage: number | null;
  grade: string;
  resultStatus: SubjectResultStatus;
} {
  if (!entry) {
    return {
      entryStatus: 'missing',
      marksObtained: null,
      percentage: null,
      grade: '—',
      resultStatus: 'incomplete',
    };
  }
  if (entry.status === 'exempt') {
    return {
      entryStatus: 'exempt',
      marksObtained: null,
      percentage: null,
      grade: 'EX',
      resultStatus: 'exempt',
    };
  }
  if (entry.status === 'absent') {
    return {
      entryStatus: 'absent',
      marksObtained: null,
      percentage: null,
      grade: 'AB',
      resultStatus: 'absent',
    };
  }
  if (entry.marksObtained === null || !Number.isFinite(entry.marksObtained)) {
    return {
      entryStatus: 'missing',
      marksObtained: null,
      percentage: null,
      grade: '—',
      resultStatus: 'incomplete',
    };
  }
  const pct = calculatePercentage(entry.marksObtained, assessment.maxMarks);
  const gradeInfo = resolveGradeFromPercentage(pct, gradingConfig);
  const passedAssessment = entry.marksObtained >= assessment.passingMarks && gradeInfo.pass;
  return {
    entryStatus: 'present',
    marksObtained: roundTwoDecimals(entry.marksObtained),
    percentage: pct,
    grade: gradeInfo.grade,
    resultStatus: passedAssessment ? 'pass' : 'fail',
  };
}

/**
 * Aggregates scored entries safely:
 * - Only `present` entries with numeric marks enter totalMarksObtained / totalMaxMarks.
 * - `exempt` entries are cleanly excluded from totals and never penalize the student.
 * - `missing` and `absent` entries are NOT turned into zero; they mark `isComplete = false`
 *   and set overall resultStatus to `'incomplete'` unless a present assessment already failed.
 */
export function aggregateEvaluatedResults(
  items: Array<{
    maxMarks: number;
    entryStatus: MarkEntryStatus | 'missing';
    marksObtained: number | null;
    resultStatus: SubjectResultStatus;
  }>,
  gradingConfig: Pick<GradingConfigDTO, 'passPercentage' | 'bands'>
): {
  totalAssessments: number;
  scoredAssessments: number;
  absentCount: number;
  exemptCount: number;
  missingCount: number;
  totalMarksObtained: number;
  totalMaxMarks: number;
  percentage: number | null;
  grade: string;
  resultStatus: OverallResultStatus;
  isComplete: boolean;
} {
  let scoredAssessments = 0;
  let absentCount = 0;
  let exemptCount = 0;
  let missingCount = 0;
  let totalMarksObtained = 0;
  let totalMaxMarks = 0;
  let hasFail = false;

  for (const item of items) {
    if (item.entryStatus === 'exempt') {
      exemptCount += 1;
    } else if (item.entryStatus === 'absent') {
      absentCount += 1;
    } else if (item.entryStatus === 'missing' || item.marksObtained === null) {
      missingCount += 1;
    } else {
      scoredAssessments += 1;
      totalMarksObtained += item.marksObtained;
      totalMaxMarks += item.maxMarks;
      if (item.resultStatus === 'fail') {
        hasFail = true;
      }
    }
  }

  const roundedObtained = roundTwoDecimals(totalMarksObtained);
  const roundedMax = roundTwoDecimals(totalMaxMarks);
  const percentage = roundedMax > 0 ? calculatePercentage(roundedObtained, roundedMax) : null;
  const gradeInfo = resolveGradeFromPercentage(percentage, gradingConfig);
  const isComplete = missingCount === 0 && absentCount === 0 && (scoredAssessments > 0 || exemptCount > 0);

  let resultStatus: OverallResultStatus;
  if (hasFail || (percentage !== null && !gradeInfo.pass)) {
    resultStatus = 'fail';
  } else if (!isComplete || scoredAssessments === 0) {
    resultStatus = 'incomplete';
  } else {
    resultStatus = 'pass';
  }

  return {
    totalAssessments: items.length,
    scoredAssessments,
    absentCount,
    exemptCount,
    missingCount,
    totalMarksObtained: roundedObtained,
    totalMaxMarks: roundedMax,
    percentage,
    grade: percentage === null ? (exemptCount > 0 && missingCount === 0 && absentCount === 0 ? 'EX' : '—') : gradeInfo.grade,
    resultStatus,
    isComplete,
  };
}

/**
 * Phase 3D — Pure Integer-Paise Financial Calculation & Ledger Engine
 * All monetary arithmetic strictly uses safe integer paise (1 INR = 100 paise)
 * to eliminate IEEE-754 floating-point precision drift.
 */

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees) || rupees < 0) return 0;
  return Math.round((rupees + Number.EPSILON) * 100);
}

export function formatInrFromPaise(paise: number): string {
  const safePaise = Number.isFinite(paise) ? Math.round(paise) : 0;
  const sign = safePaise < 0 ? '-' : '';
  const abs = Math.abs(safePaise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const formattedRupees = rupees.toLocaleString('en-IN');
  return `${sign}₹${formattedRupees}.${String(rem).padStart(2, '0')}`;
}

export function formatAsciiInrFromPaise(paise: number): string {
  const safePaise = Number.isFinite(paise) ? Math.round(paise) : 0;
  const sign = safePaise < 0 ? '-' : '';
  const abs = Math.abs(safePaise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}INR ${rupees.toLocaleString('en-IN')}.${String(rem).padStart(2, '0')}`;
}

function addMonthsIso(isoDate: string, monthsToAdd: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + monthsToAdd, 1));
  const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(d || 1, lastDay));
  return dt.toISOString().slice(0, 10);
}

/**
 * Deterministically splits a total integer-paise amount across instalments so
 * that the sum of instalment amounts ALWAYS equals `totalAmountPaise` exactly.
 */
export function buildInstalmentSchedulePaise(params: {
  totalAmountPaise: number;
  frequency: FeeFrequency;
  firstDueDateIso: string;
  customCount?: number;
}): Array<{ instalmentNumber: number; label: string; amountPaise: number; dueDateIso: string }> {
  const total = Math.max(0, Math.round(params.totalAmountPaise));
  if (params.frequency === 'one_time' || params.frequency === 'annual') {
    return [
      {
        instalmentNumber: 1,
        label: params.frequency === 'annual' ? 'Annual Payment' : 'One-Time Payment',
        amountPaise: total,
        dueDateIso: params.firstDueDateIso,
      },
    ];
  }

  let count = 1;
  let stepMonths = 1;
  let prefix = 'Instalment';
  if (params.frequency === 'monthly') {
    count = 12;
    stepMonths = 1;
    prefix = 'Month';
  } else if (params.frequency === 'quarterly') {
    count = 4;
    stepMonths = 3;
    prefix = 'Quarter';
  } else if (params.frequency === 'half_yearly') {
    count = 2;
    stepMonths = 6;
    prefix = 'Half-Year';
  } else {
    count = Math.max(1, Math.min(24, Math.round(params.customCount ?? 1)));
    stepMonths = 1;
  }

  const base = Math.floor(total / count);
  const remainder = total - base * count;

  const schedule: Array<{
    instalmentNumber: number;
    label: string;
    amountPaise: number;
    dueDateIso: string;
  }> = [];

  for (let i = 0; i < count; i += 1) {
    const amountPaise = i === count - 1 ? base + remainder : base;
    schedule.push({
      instalmentNumber: i + 1,
      label: `${prefix} ${i + 1}`,
      amountPaise,
      dueDateIso: addMonthsIso(params.firstDueDateIso, i * stepMonths),
    });
  }
  return schedule;
}

/**
 * Computes integer-paise concession amount capped safely at the maximum eligible invoice amount.
 */
export function calculateConcessionAmountPaise(params: {
  concessionType: ConcessionType;
  value: number;
  baseAmountPaise: number;
  maxEligiblePaise?: number;
}): number {
  const base = Math.max(0, Math.round(params.baseAmountPaise));
  const cap = params.maxEligiblePaise !== undefined ? Math.max(0, Math.round(params.maxEligiblePaise)) : base;
  if (base === 0 || cap === 0 || !Number.isFinite(params.value) || params.value <= 0) {
    return 0;
  }
  const raw =
    params.concessionType === 'fixed'
      ? Math.round(params.value)
      : Math.round((base * Math.min(100, params.value)) / 100);
  return Math.max(0, Math.min(raw, cap));
}

/**
 * Computes late fee in integer paise honoring grace period and maxLateFeePaise cap.
 */
export function calculateLateFeePaise(params: {
  policy: LateFeePolicyDTO;
  baseAmountPaise: number;
  dueDateIso: string;
  asOfDateIso: string;
}): { daysOverdue: number; billableDays: number; lateFeePaise: number } {
  const dueMs = Date.parse(`${params.dueDateIso}T00:00:00Z`);
  const asOfMs = Date.parse(`${params.asOfDateIso}T00:00:00Z`);
  if (!Number.isFinite(dueMs) || !Number.isFinite(asOfMs) || asOfMs <= dueMs) {
    return { daysOverdue: 0, billableDays: 0, lateFeePaise: 0 };
  }
  const daysOverdue = Math.floor((asOfMs - dueMs) / (1000 * 60 * 60 * 24));
  const grace = Math.max(0, Math.round(params.policy.gracePeriodDays || 0));
  const billableDays = Math.max(0, daysOverdue - grace);
  if (billableDays <= 0 || params.policy.type === 'none' || params.policy.value <= 0) {
    return { daysOverdue, billableDays, lateFeePaise: 0 };
  }

  let computed = 0;
  if (params.policy.type === 'fixed') {
    computed = Math.round(params.policy.value);
  } else if (params.policy.type === 'daily') {
    computed = Math.round(params.policy.value) * billableDays;
  } else if (params.policy.type === 'percentage') {
    computed = Math.round((Math.max(0, params.baseAmountPaise) * Math.min(100, params.policy.value)) / 100);
  }

  const maxCap = Math.max(0, Math.round(params.policy.maxLateFeePaise || 0));
  const finalPaise = maxCap > 0 ? Math.min(computed, maxCap) : computed;
  return { daysOverdue, billableDays, lateFeePaise: Math.max(0, finalPaise) };
}

/**
 * Computes authoritative remaining invoice balance in integer paise from ledger components.
 */
export function computeInvoiceBalancePaise(inv: {
  originalAmountPaise: number;
  discountPaise: number;
  lateFeePaise: number;
  lateFeeWaivedPaise: number;
  adjustmentDebitPaise: number;
  adjustmentCreditPaise: number;
  amountPaidPaise: number;
  refundedPaise: number;
}): { netPayablePaise: number; netPaidPaise: number; balancePaise: number } {
  const netPayablePaise = Math.max(
    0,
    Math.round(inv.originalAmountPaise) +
      Math.round(inv.lateFeePaise) +
      Math.round(inv.adjustmentDebitPaise) -
      Math.round(inv.discountPaise) -
      Math.round(inv.lateFeeWaivedPaise) -
      Math.round(inv.adjustmentCreditPaise)
  );
  const netPaidPaise = Math.max(0, Math.round(inv.amountPaidPaise) - Math.round(inv.refundedPaise));
  const balancePaise = Math.max(0, netPayablePaise - netPaidPaise);
  return { netPayablePaise, netPaidPaise, balancePaise };
}

export function deriveInvoiceStatus(params: {
  currentStatus: InvoiceStatus;
  balancePaise: number;
  netPaidPaise: number;
  dueDateIso: string;
  todayIso: string;
}): InvoiceStatus {
  if (params.currentStatus === 'draft' || params.currentStatus === 'cancelled') {
    return params.currentStatus;
  }
  if (params.balancePaise <= 0) {
    return 'paid';
  }
  if (params.netPaidPaise > 0) {
    return 'partially_paid';
  }
  if (params.dueDateIso < params.todayIso) {
    return 'overdue';
  }
  return 'issued';
}

export function validatePaymentAmountPaise(params: {
  requestedPaise: number;
  balancePaise: number;
  allowPartialPayments: boolean;
  minPartialPaymentPaise: number;
  allowOverpayment: boolean;
}): { valid: boolean; reason?: string } {
  if (!Number.isInteger(params.requestedPaise) || params.requestedPaise <= 0) {
    return { valid: false, reason: 'Payment amount must be a positive integer in paise.' };
  }
  if (params.balancePaise <= 0) {
    return { valid: false, reason: 'This invoice has no remaining balance due.' };
  }
  if (!params.allowOverpayment && params.requestedPaise > params.balancePaise) {
    return {
      valid: false,
      reason: `Payment amount (${formatInrFromPaise(params.requestedPaise)}) exceeds remaining balance (${formatInrFromPaise(params.balancePaise)}).`,
    };
  }
  if (params.requestedPaise < params.balancePaise) {
    if (!params.allowPartialPayments) {
      return { valid: false, reason: 'Partial payments are disabled for this school. Pay the full remaining balance.' };
    }
    if (params.requestedPaise < params.minPartialPaymentPaise) {
      return {
        valid: false,
        reason: `Minimum partial payment is ${formatInrFromPaise(params.minPartialPaymentPaise)}.`,
      };
    }
  }
  return { valid: true };
}

export function canTransitionInvoiceStatus(from: InvoiceStatus, to: InvoiceStatus): boolean {
  if (from === 'cancelled') return false;
  if (from === 'draft') return to === 'issued' || to === 'cancelled';
  if (to === 'cancelled') return from === 'issued' || from === 'overdue' || from === 'adjusted';
  return true;
}

export function canTransitionRefundStatus(from: RefundStatus, to: RefundStatus): boolean {
  const allowed: Record<RefundStatus, RefundStatus[]> = {
    requested: ['under_review', 'approved', 'rejected'],
    under_review: ['approved', 'rejected'],
    approved: ['processing', 'completed', 'failed', 'rejected'],
    processing: ['completed', 'failed'],
    failed: ['processing', 'rejected'],
    completed: [],
    rejected: [],
  };
  return allowed[from].includes(to);
}

/** Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) for safe CSV exports. */
export function toSafeCsvCell(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  const trimmedStart = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  const escaped = trimmedStart.replace(/"/g, '""');
  return `"${escaped}"`;
}



