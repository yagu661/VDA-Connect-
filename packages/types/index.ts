/**
 * VDA Connect — Shared Multi-School Domain Types
 * Every school-owned record carries `schoolId` for strict tenant isolation.
 */

export type UserRole =
  | 'super_admin'
  | 'school_admin'
  | 'teacher'
  | 'student'
  | 'parent'
  | 'accountant';

export type PreviewRole = 'student' | 'parent' | 'teacher' | 'school_admin';

export type ThemeMode = 'light' | 'dark';

export interface School {
  id: string;
  name: string;
  shortName: string;
  motto: string;
  location: string;
  emblemAssetPath: string;
  isDemoInstance: boolean;
  academicYearLabel: string;
  timezone: string;
}

export interface UserProfile {
  id: string;
  schoolId: string;
  role: UserRole;
  displayName: string;
  firstName: string;
  email?: string;
  phoneNumber?: string;
  avatarInitials: string;
  isActive: boolean;
  isSyntheticDemo: true;
  createdAt: string;
}

export interface StudentRecord {
  id: string;
  schoolId: string;
  userId: string;
  admissionCode: string;
  username: string;
  displayName: string;
  firstName: string;
  classId: string;
  className: string;
  sectionName: string;
  rollNumber: number;
  houseName?: string;
  attendanceRatePercent: number;
  presentDays: number;
  totalSchoolDays: number;
  /** Credentials are never stored in plaintext in production; preview placeholder only. */
  credentialPreviewHint: {
    issuedBySchool: boolean;
    studentCanResetPassword: false;
    lastResetLabel: string;
  };
  isSyntheticDemo: true;
}

export interface ParentRecord {
  id: string;
  schoolId: string;
  userId: string;
  displayName: string;
  firstName: string;
  registeredMobileMasked: string;
  mobileVerified: boolean;
  linkedStudentIds: string[];
  isSyntheticDemo: true;
}

export interface ParentChildLink {
  id: string;
  schoolId: string;
  parentId: string;
  studentId: string;
  relationship: 'mother' | 'father' | 'guardian';
  verificationStatus: 'school_approved' | 'pending_review';
  approvedAt?: string;
}

export interface TeacherRecord {
  id: string;
  schoolId: string;
  userId: string;
  displayName: string;
  firstName: string;
  employeeCode: string;
  primaryDepartment: string;
  assignedClasses: Array<{
    classId: string;
    className: string;
    sectionName: string;
    subjectName: string;
    studentCount: number;
  }>;
  isSyntheticDemo: true;
}

export interface TimetableSlot {
  id: string;
  schoolId: string;
  classId: string;
  dayOfWeek: 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat';
  periodNumber: number;
  startTime: string;
  endTime: string;
  subjectName: string;
  teacherName: string;
  roomLabel: string;
}

export interface HomeworkItem {
  id: string;
  schoolId: string;
  classId: string;
  studentId?: string;
  subjectName: string;
  title: string;
  instructions: string;
  dueDateIso: string;
  dueLabel: string;
  status: 'pending' | 'submitted' | 'reviewed';
  assignedByTeacher: string;
}

export interface ExamSchedule {
  id: string;
  schoolId: string;
  examTitle: string;
  subjectName: string;
  className: string;
  /** Must be entered and verified by an authorized school administrator. */
  examDateIso: string;
  startTimeLabel: string;
  durationMinutes: number;
  isAdminVerified: boolean;
  verifiedByRole?: 'school_admin' | 'super_admin';
}

export interface ProgressSeriesPoint {
  label: string;
  scorePercent: number;
  classAveragePercent: number;
  attendancePercent: number;
}

export interface NoticeItem {
  id: string;
  schoolId: string;
  title: string;
  summary: string;
  category: 'academic' | 'event' | 'holiday' | 'administrative';
  publishedDateIso: string;
  audience: UserRole[];
  isPinned?: boolean;
}

export type NotificationCategory =
  | 'greeting'
  | 'exam_countdown'
  | 'homework'
  | 'attendance'
  | 'results'
  | 'timetable'
  | 'fee_reminder'
  | 'announcement'
  | 'event';

export interface NotificationItem {
  id: string;
  schoolId: string;
  recipientUserId: string;
  recipientRole: UserRole;
  category: NotificationCategory;
  title: string;
  body: string;
  createdAtIso: string;
  timeLabel: string;
  isRead: boolean;
  destinationRoute: string;
  relatedStudentId?: string;
  isExamCountdownVerified?: boolean;
  isSyntheticDemo: true;
}

export interface NotificationPreferences {
  pushEnabledPlanned: boolean;
  greetingsEnabled: boolean;
  examCountdownsEnabled: boolean;
  homeworkRemindersEnabled: boolean;
  attendanceUpdatesEnabled: boolean;
  feeRemindersEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string; // "21:30"
  quietHoursEnd: string;   // "06:30"
  countdownIntervalsDays: number[]; // e.g., [30, 14, 7, 3, 1]
}

export interface FeeSummaryPreview {
  schoolId: string;
  studentId: string;
  termLabel: string;
  totalDueInr: number;
  paidInr: number;
  outstandingInr: number;
  nextDueDateLabel: string;
  isPaymentProcessingEnabled: false;
  lastReceiptCode?: string;
}

export interface AuditLogEntry {
  id: string;
  schoolId: string;
  actorRole: UserRole;
  actorName: string;
  action: string;
  entityType: 'attendance' | 'fees' | 'exam_schedule' | 'parent_link' | 'notice' | 'role';
  timestampLabel: string;
  summary: string;
}

/** Signature Opening-Book Loader lifecycle states */
export type BookLoaderPhase =
  | 'idle'
  | 'opening'
  | 'looping'
  | 'finishing_cycle'
  | 'closing'
  | 'done'
  | 'error';

export type BookLoaderSize = 'sm' | 'md' | 'fullscreen';

export type AppSectionId =
  | 'overview'
  | 'notifications'
  | 'motion_lab'
  | 'design_system'
  | 'architecture';
