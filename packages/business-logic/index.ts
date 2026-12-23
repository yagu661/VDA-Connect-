import type {
  ExamSchedule,
  NotificationPreferences,
  ParentChildLink,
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
  | 'take_class_attendance'
  | 'publish_homework'
  | 'enter_marks'
  | 'view_child_dashboard'
  | 'reset_linked_student_password'
  | 'view_own_student_dashboard'
  | 'manage_fees'
  | 'view_audit_logs';

const ROLE_PERMISSION_MATRIX: Record<UserRole, readonly PermissionAction[]> = {
  super_admin: [
    'manage_school_settings',
    'assign_roles',
    'manage_students',
    'manage_parents',
    'approve_parent_links',
    'publish_verified_exam_dates',
    'view_audit_logs',
  ],
  school_admin: [
    'manage_students',
    'manage_parents',
    'approve_parent_links',
    'publish_verified_exam_dates',
    'manage_fees',
    'view_audit_logs',
  ],
  teacher: ['take_class_attendance', 'publish_homework', 'enter_marks'],
  parent: ['view_child_dashboard', 'reset_linked_student_password'],
  student: ['view_own_student_dashboard'],
  accountant: ['manage_fees', 'view_audit_logs'],
};

export function hasRolePermission(role: UserRole, action: PermissionAction): boolean {
  return ROLE_PERMISSION_MATRIX[role].includes(action);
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

/** Students can never initiate their own password reset; only verified parents can. */
export function canInitiateStudentPasswordReset(actorRole: UserRole): boolean {
  return actorRole === 'parent';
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
  const safeName = params.firstName.trim() || 'there';

  if (params.hourOfDay < 12) {
    return {
      title: `Good morning, ${safeName}`,
      body:
        params.role === 'student' && (params.pendingHomeworkCount ?? 0) > 0
          ? `Hope you have a wonderful school day! You have ${params.pendingHomeworkCount} homework ${params.pendingHomeworkCount === 1 ? 'task' : 'tasks'} waiting.`
          : `Hope you have a wonderful and productive school day.`,
    };
  }
  if (params.hourOfDay < 17) {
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
 * Refuses to emit reminders for unverified or missing exam schedules.
 */
export function evaluateExamCountdown(params: {
  firstName: string;
  exam: ExamSchedule;
  todayIso: string;
  intervalsDays: number[];
}): ExamCountdownEvaluation {
  if (!params.exam.isAdminVerified || !params.exam.verifiedByRole) {
    return {
      shouldNotify: false,
      daysRemaining: null,
      reason: 'Exam date has not been verified by an authorized school administrator.',
    };
  }

  const todayMs = Date.parse(`${params.todayIso}T00:00:00Z`);
  const examMs = Date.parse(`${params.exam.examDateIso}T00:00:00Z`);
  if (Number.isNaN(todayMs) || Number.isNaN(examMs)) {
    return {
      shouldNotify: false,
      daysRemaining: null,
      reason: 'Invalid date format.',
    };
  }

  const daysRemaining = Math.round((examMs - todayMs) / (1000 * 60 * 60 * 24));
  if (daysRemaining < 0) {
    return { shouldNotify: false, daysRemaining, reason: 'Examination date has already passed.' };
  }

  const matchesMilestone = params.intervalsDays.includes(daysRemaining);
  if (!matchesMilestone) {
    return { shouldNotify: false, daysRemaining, reason: 'Not a configured reminder interval.' };
  }

  const safeName = params.firstName.trim() || 'Student';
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
 * Checks whether a timestamp (HH:MM, 24-hour) falls inside the user's configured quiet hours.
 * Correctly handles overnight spans such as 21:30 → 06:30.
 */
export function isWithinQuietHours(
  currentTimeHHMM: string,
  preferences: Pick<NotificationPreferences, 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd'>
): boolean {
  if (!preferences.quietHoursEnabled) return false;
  const toMinutes = (hhmm: string): number => {
    const [h, m] = hhmm.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  const now = toMinutes(currentTimeHHMM);
  const start = toMinutes(preferences.quietHoursStart);
  const end = toMinutes(preferences.quietHoursEnd);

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
