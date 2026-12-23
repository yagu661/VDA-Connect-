import { z } from 'zod';

/**
 * VDA Connect — Shared Validation Schemas
 * Used on both client forms and planned Firebase Cloud Functions.
 */

export const ALL_USER_ROLES = [
  'super_admin',
  'school_admin',
  'teacher',
  'student',
  'parent',
  'accountant',
] as const;

/** Roles that ordinary users are strictly forbidden from self-assigning. */
export const PRIVILEGED_ROLES = ['super_admin', 'school_admin', 'teacher', 'accountant'] as const;

export const indianMobileSchema = z
  .string()
  .trim()
  .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number registered with the school.');

export const timeHHMMSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use valid 24-hour HH:MM time format (00:00–23:59).');

export const isoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.')
  .refine((val) => {
    const [y, m, d] = val.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    );
  }, 'Enter a valid calendar date.');

export const parentMobileLookupSchema = z.object({
  schoolId: z.string().min(3, 'School identifier is required.'),
  mobileNumber: indianMobileSchema,
});

export const otpVerificationSchema = z.object({
  otpCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
});

export const passwordCreationSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters long.')
  .regex(/[A-Z]/, 'Include at least one uppercase letter.')
  .regex(/[a-z]/, 'Include at least one lowercase letter.')
  .regex(/\d/, 'Include at least one number.');

export const notificationPreferencesSchema = z.object({
  pushEnabledPlanned: z.boolean(),
  greetingsEnabled: z.boolean(),
  examCountdownsEnabled: z.boolean(),
  homeworkRemindersEnabled: z.boolean(),
  attendanceUpdatesEnabled: z.boolean(),
  feeRemindersEnabled: z.boolean(),
  quietHoursEnabled: z.boolean(),
  quietHoursStart: timeHHMMSchema,
  quietHoursEnd: timeHHMMSchema,
  countdownIntervalsDays: z
    .array(z.number().int().positive().max(90))
    .max(6)
    .default([30, 14, 7, 3, 1]),
});

export const schoolScopedQuerySchema = z.object({
  schoolId: z.string().min(3, 'Every query must be scoped to a verified schoolId.'),
  actorRole: z.enum(ALL_USER_ROLES),
});

export const examCountdownConfigSchema = z
  .object({
    schoolId: z.string().min(3),
    examTitle: z.string().min(3),
    subjectName: z.string().min(2),
    examDateIso: isoCalendarDateSchema,
    isAdminVerified: z.boolean(),
    verifiedByRole: z.enum(['school_admin', 'super_admin']).optional(),
  })
  .refine(
    (data) => !data.isAdminVerified || Boolean(data.verifiedByRole),
    {
      message: 'Verified exam schedules must record verifiedByRole (school_admin or super_admin).',
      path: ['verifiedByRole'],
    }
  );

export const attendanceEntrySchema = z
  .object({
    schoolId: z.string().min(3),
    classId: z.string().min(2),
    studentId: z.string().min(2),
    dateIso: isoCalendarDateSchema,
    status: z.enum(['present', 'absent', 'late', 'excused']),
    isCorrection: z.boolean().default(false),
    correctionReason: z.string().trim().max(300).optional(),
  })
  .refine(
    (data) => !data.isCorrection || Boolean(data.correctionReason && data.correctionReason.length > 0),
    {
      message: 'Attendance corrections must include a non-empty correctionReason for audit history.',
      path: ['correctionReason'],
    }
  );

/** Prevents self-registration with privileged school roles. */
export const selfRegistrationRoleSchema = z.enum(['parent']);

/** Phase 2A — Authentication, Password Policy, Staff & Import Validation */

export const STAFF_ASSIGNABLE_ROLES = [
  'school_admin',
  'teacher',
  'accountant',
] as const;

export const SUPER_ADMIN_ASSIGNABLE_ROLES = [
  'super_admin',
  'school_admin',
  'teacher',
  'accountant',
] as const;

export const schoolIdSchema = z
  .string()
  .trim()
  .min(3, 'School identifier is required.')
  .max(64, 'School identifier is too long.')
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'Invalid school identifier format.');

export const admissionIdSchema = z
  .string()
  .trim()
  .min(3, 'Admission ID must be at least 3 characters.')
  .max(40, 'Admission ID is too long.')
  .regex(/^[A-Za-z0-9/_-]+$/, 'Admission ID may only contain letters, numbers, -, _, and /.');

export const academicYearSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2,4}$/, 'Use academic year format such as 2026-27 or 2026-2027.');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address.')
  .max(120, 'Email address is too long.');

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(4, 'Username must be at least 4 characters.')
  .max(64, 'Username is too long.')
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'Enter a valid student username.');

export const parentRegistrationCompleteSchema = z.object({
  registrationToken: z.string().trim().min(20, 'Verification token is required.'),
  displayName: z
    .string()
    .trim()
    .min(2, 'Enter your full name.')
    .max(80, 'Name is too long.')
    .optional(),
  password: passwordCreationSchema,
  confirmPassword: z.string(),
}).refine((d) => d.password === d.confirmPassword, {
  message: 'Passwords do not match.',
  path: ['confirmPassword'],
});

export const otpVerifyRequestSchema = z.object({
  challengeId: z.string().trim().min(10, 'Challenge identifier is required.'),
  otpCode: otpVerificationSchema.shape.otpCode,
});

export const parentLoginSchema = z.object({
  schoolId: schoolIdSchema,
  mobileNumber: indianMobileSchema,
  password: z.string().min(1, 'Enter your password.').max(128),
});

export const studentLoginSchema = z.object({
  schoolId: schoolIdSchema,
  username: usernameSchema,
  password: z.string().min(1, 'Enter your password.').max(128),
});

export const staffLoginSchema = z.object({
  schoolId: schoolIdSchema,
  email: emailSchema,
  password: z.string().min(1, 'Enter your password.').max(128),
});

export const forgotPasswordRequestSchema = z.object({
  schoolId: schoolIdSchema,
  mobileNumber: indianMobileSchema,
});

export const forgotPasswordResetSchema = z.object({
  registrationToken: z.string().trim().min(20, 'Verification token is required.'),
  newPassword: passwordCreationSchema,
  confirmPassword: z.string(),
}).refine((d) => d.newPassword === d.confirmPassword, {
  message: 'Passwords do not match.',
  path: ['confirmPassword'],
});

export const bootstrapAdminSchema = z.object({
  schoolId: schoolIdSchema,
  displayName: z.string().trim().min(2, 'Enter administrator name.').max(80),
  email: emailSchema,
  password: passwordCreationSchema,
  confirmPassword: z.string(),
}).refine((d) => d.password === d.confirmPassword, {
  message: 'Passwords do not match.',
  path: ['confirmPassword'],
});

export const staffAccountCreateSchema = z.object({
  schoolId: schoolIdSchema,
  displayName: z.string().trim().min(2, 'Enter staff member full name.').max(80),
  email: emailSchema,
  role: z.enum(SUPER_ADMIN_ASSIGNABLE_ROLES),
  employeeCode: z.string().trim().max(32).optional(),
  department: z.string().trim().max(64).optional(),
  initialPassword: passwordCreationSchema,
});

export const staffAccountUpdateSchema = z.object({
  role: z.enum(SUPER_ADMIN_ASSIGNABLE_ROLES).optional(),
  isActive: z.boolean().optional(),
  displayName: z.string().trim().min(2).max(80).optional(),
  department: z.string().trim().max(64).optional(),
}).refine((d) => Object.keys(d).length > 0, {
  message: 'Provide at least one account field to update.',
});

export const studentImportRowSchema = z.object({
  admissionId: admissionIdSchema,
  fullName: z.string().trim().min(2, 'Student full name is required.').max(100),
  className: z.string().trim().min(1, 'Class is required.').max(32),
  sectionName: z.string().trim().min(1, 'Section is required.').max(16),
  rollNumber: z.coerce
    .number()
    .int('Roll number must be a whole number.')
    .positive('Roll number must be positive.')
    .max(999, 'Roll number must be below 1000.'),
  parentMobile: indianMobileSchema,
  academicYear: academicYearSchema,
  schoolId: schoolIdSchema.optional(),
  parentName: z.string().trim().max(80).optional(),
  relationship: z.enum(['mother', 'father', 'guardian']).optional(),
});

