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
