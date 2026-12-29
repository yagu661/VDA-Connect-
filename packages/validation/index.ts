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
  schoolId: schoolIdSchema.optional(),
  displayName: z.string().trim().min(2, 'Enter staff member full name.').max(80),
  email: emailSchema,
  role: z.enum(SUPER_ADMIN_ASSIGNABLE_ROLES),
  employeeCode: z.string().trim().max(32).optional(),
  department: z.string().trim().max(64).optional(),
  qualification: z.string().trim().max(80).optional(),
  contactMobile: indianMobileSchema.optional(),
  initialPassword: passwordCreationSchema,
});

export const staffAccountStatusSchema = z.enum(['active', 'suspended', 'deactivated']);

export const staffAccountUpdateSchema = z
  .object({
    role: z.enum(SUPER_ADMIN_ASSIGNABLE_ROLES).optional(),
    isActive: z.boolean().optional(),
    accountStatus: staffAccountStatusSchema.optional(),
    statusReason: z.string().trim().max(300).optional(),
    displayName: z.string().trim().min(2).max(80).optional(),
    department: z.string().trim().max(64).optional(),
    employeeCode: z.string().trim().max(32).optional(),
    qualification: z.string().trim().max(80).optional(),
    contactMobile: indianMobileSchema.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one account field to update.',
  })
  .refine(
    (d) =>
      d.accountStatus !== 'suspended' && d.accountStatus !== 'deactivated'
        ? true
        : Boolean(d.statusReason && d.statusReason.trim().length >= 3),
    {
      message: 'Provide a short reason when suspending or deactivating a staff account.',
      path: ['statusReason'],
    }
  );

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

/** Phase 2C — School Administration, Academics, Student Integrity & Assignment Schemas */

export const studentEnrollmentStatusSchema = z.enum([
  'active',
  'transferred',
  'withdrawn',
  'graduated',
]);

export const safeLogoUrlSchema = z
  .string()
  .trim()
  .max(300, 'Logo URL is too long.')
  .refine(
    (val) => {
      if (val === '') return true;
      if (/[\u0000-\u001F\u007F]/.test(val)) return false;
      const lower = val.toLowerCase();
      if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
        return false;
      }
      if (/\.svg(\?|#|$)/i.test(lower)) return false;
      if (val.startsWith('/') && !val.startsWith('//') && !val.includes('..')) {
        return true;
      }
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    'Logo URL must be a safe HTTPS URL or relative path (SVG, data:, and javascript: URLs are not allowed).'
  );

export const schoolAcademicSettingsSchema = z.object({
  schoolCode: z
    .string()
    .trim()
    .max(24)
    .regex(/^[A-Za-z0-9_-]*$/, 'School code may only contain letters, numbers, - and _.')
    .optional(),
  gradingScale: z.string().trim().max(48).optional(),
  workingDaysPerWeek: z.coerce.number().int().min(1).max(7).optional(),
  defaultClassCapacity: z.coerce.number().int().min(1).max(500).optional(),
});

export const schoolProfileUpdateSchema = z
  .object({
    name: z.string().trim().min(2, 'School name is required.').max(120).optional(),
    shortName: z.string().trim().min(2).max(40).optional(),
    motto: z.string().trim().max(160).optional(),
    location: z.string().trim().max(120).optional(),
    timezone: z.string().trim().min(2).max(64).optional(),
    contactEmail: emailSchema.optional(),
    contactPhone: z
      .string()
      .trim()
      .max(24)
      .regex(/^[+0-9()\-\s]*$/, 'Enter a valid contact phone number.')
      .optional(),
    address: z.string().trim().max(240).optional(),
    logoUrl: safeLogoUrlSchema.optional(),
    academicSettings: schoolAcademicSettingsSchema.optional(),
    academicYear: academicYearSchema.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one school setting to update.',
  });

export const academicYearCreateSchema = z
  .object({
    label: academicYearSchema,
    startDateIso: isoCalendarDateSchema,
    endDateIso: isoCalendarDateSchema,
  })
  .refine((d) => d.endDateIso > d.startDateIso, {
    message: 'End date must be after start date.',
    path: ['endDateIso'],
  });

export const academicYearUpdateSchema = z
  .object({
    label: academicYearSchema.optional(),
    startDateIso: isoCalendarDateSchema.optional(),
    endDateIso: isoCalendarDateSchema.optional(),
    status: z.enum(['draft', 'active', 'archived']).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one academic year field to update.',
  })
  .refine((d) => (!d.startDateIso || !d.endDateIso ? true : d.endDateIso > d.startDateIso), {
    message: 'End date must be after start date.',
    path: ['endDateIso'],
  });

export const classCreateSchema = z.object({
  academicYearId: z.string().trim().min(2, 'Select an academic year.').max(80),
  gradeName: z.string().trim().min(1, 'Grade / Class name is required.').max(32),
  sectionName: z.string().trim().min(1, 'Section is required.').max(16),
  classTeacherUid: z.string().trim().max(80).optional(),
  capacity: z.coerce.number().int().min(1).max(500).optional(),
});

export const classUpdateSchema = z
  .object({
    gradeName: z.string().trim().min(1).max(32).optional(),
    sectionName: z.string().trim().min(1).max(16).optional(),
    classTeacherUid: z.string().trim().max(80).nullable().optional(),
    capacity: z.coerce.number().int().min(1).max(500).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one class field to update.',
  });

export const subjectCreateSchema = z.object({
  name: z.string().trim().min(2, 'Subject name is required.').max(64),
  code: z
    .string()
    .trim()
    .min(2, 'Subject code is required.')
    .max(16)
    .regex(/^[A-Za-z0-9_-]+$/, 'Subject code may only contain letters, numbers, - and _.'),
  department: z.string().trim().max(64).optional(),
  academicYearId: z.string().trim().max(80).optional(),
  classIds: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  isElective: z.boolean().optional(),
  combinationGroup: z.string().trim().max(48).optional(),
});

export const subjectUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(64).optional(),
    code: z
      .string()
      .trim()
      .min(2)
      .max(16)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    department: z.string().trim().max(64).optional(),
    academicYearId: z.string().trim().max(80).nullable().optional(),
    classIds: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
    isElective: z.boolean().optional(),
    combinationGroup: z.string().trim().max(48).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one subject field to update.',
  });

export const studentCreateSchema = z.object({
  admissionCode: admissionIdSchema,
  displayName: z.string().trim().min(2, 'Student full name is required.').max(100),
  className: z.string().trim().min(1, 'Class is required.').max(32),
  sectionName: z.string().trim().min(1, 'Section is required.').max(16),
  classId: z.string().trim().max(80).optional(),
  rollNumber: z.coerce.number().int().positive().max(999),
  academicYear: academicYearSchema,
  parentMobile: indianMobileSchema,
  parentName: z.string().trim().max(80).optional(),
  relationship: z.enum(['mother', 'father', 'guardian']).default('guardian'),
  admissionDateIso: isoCalendarDateSchema.optional(),
});

export const studentOfficialUpdateSchema = z
  .object({
    admissionCode: admissionIdSchema.optional(),
    displayName: z.string().trim().min(2).max(100).optional(),
    classId: z.string().trim().max(80).optional(),
    className: z.string().trim().min(1).max(32).optional(),
    sectionName: z.string().trim().min(1).max(16).optional(),
    rollNumber: z.coerce.number().int().positive().max(999).optional(),
    academicYear: academicYearSchema.optional(),
    parentMobile: indianMobileSchema.optional(),
    parentName: z.string().trim().max(80).optional(),
    relationship: z.enum(['mother', 'father', 'guardian']).optional(),
    admissionDateIso: isoCalendarDateSchema.optional(),
    correctionReason: z
      .string()
      .trim()
      .min(5, 'Enter a clear correction reason (at least 5 characters) for the audit trail.')
      .max(400),
    idempotencyKey: z.string().trim().min(6).max(120).optional(),
  })
  .refine(
    (d) =>
      d.admissionCode !== undefined ||
      d.displayName !== undefined ||
      d.classId !== undefined ||
      d.className !== undefined ||
      d.sectionName !== undefined ||
      d.rollNumber !== undefined ||
      d.academicYear !== undefined ||
      d.parentMobile !== undefined ||
      d.parentName !== undefined ||
      d.relationship !== undefined ||
      d.admissionDateIso !== undefined,
    { message: 'Provide at least one official student field to correct.' }
  );

export const studentLifecycleSchema = z
  .object({
    action: z.enum(['transfer', 'withdraw', 'graduate', 'reactivate']),
    effectiveDateIso: isoCalendarDateSchema,
    reason: z
      .string()
      .trim()
      .min(5, 'Provide a clear reason (at least 5 characters) for this lifecycle action.')
      .max(400),
    transferDestinationSchool: z.string().trim().max(120).optional(),
    idempotencyKey: z.string().trim().min(6).max(120).optional(),
  })
  .refine(
    (d) =>
      d.action !== 'transfer' ||
      Boolean(d.transferDestinationSchool && d.transferDestinationSchool.trim().length >= 2),
    {
      message: 'Enter the destination school name when transferring a student.',
      path: ['transferDestinationSchool'],
    }
  );

export const studentClassReassignSchema = z.object({
  studentIds: z
    .array(z.string().trim().min(2).max(100))
    .min(1, 'Select at least one student.')
    .max(50, 'Bulk reassignment is limited to 50 students per atomic batch.'),
  targetClassId: z.string().trim().min(2).max(80),
  targetClassName: z.string().trim().min(1).max(32),
  targetSectionName: z.string().trim().min(1).max(16),
  targetAcademicYear: academicYearSchema,
  reason: z
    .string()
    .trim()
    .min(5, 'Enter a reason (at least 5 characters) for class reassignment.')
    .max(400),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const parentLinkRevokeSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(5, 'Enter a reason (at least 5 characters) for revoking this parent link.')
    .max(300),
});

export const parentAccountStatusUpdateSchema = z.object({
  accountStatus: z.enum(['active', 'suspended', 'deactivated']),
  statusReason: z
    .string()
    .trim()
    .min(5, 'Enter a clear reason (at least 5 characters) for this account status change.')
    .max(300),
});

export const parentLinkApproveSchema = z.object({
  note: z.string().trim().max(300).optional(),
});

export const teacherAssignmentsUpdateSchema = z.object({
  assignments: z
    .array(
      z.object({
        classId: z.string().trim().min(2).max(80),
        academicYearId: z.string().trim().min(2).max(80),
        sectionName: z.string().trim().min(1).max(16),
        subjectIds: z.array(z.string().trim().min(1).max(80)).max(20),
        isClassTeacher: z.boolean().default(false),
        isActive: z.boolean().default(true),
      })
    )
    .max(30),
});

/** Phase 3A — Timetable & Academic Calendar Validation Schemas */

export const dayOfWeekSchema = z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

function hhmmToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

export const periodSlotSchema = z
  .object({
    periodNumber: z.coerce.number().int().min(1).max(16),
    label: z.string().trim().min(1, 'Period label is required.').max(40),
    startTime: timeHHMMSchema,
    endTime: timeHHMMSchema,
    isBreak: z.boolean().default(false),
  })
  .refine((p) => hhmmToMinutes(p.endTime) > hhmmToMinutes(p.startTime), {
    message: 'Period end time must be after start time.',
    path: ['endTime'],
  });

export const scheduleConfigUpsertSchema = z
  .object({
    academicYearId: z.string().trim().min(2, 'Academic year is required.').max(80),
    schoolDays: z
      .array(dayOfWeekSchema)
      .min(1, 'Select at least one school day.')
      .max(6)
      .refine((days) => new Set(days).size === days.length, {
        message: 'School days must not contain duplicates.',
      }),
    periods: z
      .array(periodSlotSchema)
      .min(1, 'Define at least one period or break slot.')
      .max(16),
  })
  .superRefine((cfg, ctx) => {
    const seenNumbers = new Set<number>();
    for (const p of cfg.periods) {
      if (seenNumbers.has(p.periodNumber)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate period number ${p.periodNumber}.`,
          path: ['periods'],
        });
        break;
      }
      seenNumbers.add(p.periodNumber);
    }

    const sorted = [...cfg.periods].sort(
      (a, b) => hhmmToMinutes(a.startTime) - hhmmToMinutes(b.startTime)
    );
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      if (hhmmToMinutes(curr.startTime) < hhmmToMinutes(prev.endTime)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Period "${curr.label}" (${curr.startTime}–${curr.endTime}) overlaps with "${prev.label}" (${prev.startTime}–${prev.endTime}).`,
          path: ['periods'],
        });
        break;
      }
    }
  });

export const timetableEntrySchema = z.object({
  dayOfWeek: dayOfWeekSchema,
  periodNumber: z.coerce.number().int().min(1).max(16),
  subjectId: z.string().trim().min(1, 'Select a subject.').max(80),
  subjectName: z.string().trim().min(1).max(80),
  teacherUid: z.string().trim().min(1, 'Select a teacher.').max(80),
  teacherName: z.string().trim().min(1).max(80),
  roomLabel: z.string().trim().min(1, 'Enter a classroom or lab.').max(40),
  notes: z.string().trim().max(160).optional(),
});

export const timetableUpsertSchema = z
  .object({
    entries: z.array(timetableEntrySchema).max(96),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    for (const entry of data.entries) {
      const key = `${entry.dayOfWeek}::${entry.periodNumber}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate entry for ${entry.dayOfWeek} Period ${entry.periodNumber}.`,
          path: ['entries'],
        });
        break;
      }
      seen.add(key);
    }
  });

export const timetablePublishSchema = z.object({
  summary: z.string().trim().max(240).optional(),
  notifyParents: z.boolean().default(true),
});

export const calendarEventTypeSchema = z.enum([
  'holiday',
  'exam',
  'event',
  'important_date',
]);

export const calendarEventCreateSchema = z
  .object({
    academicYearId: z.string().trim().min(2, 'Select an academic year.').max(80),
    title: z.string().trim().min(3, 'Event title must be at least 3 characters.').max(120),
    description: z.string().trim().max(800).default(''),
    eventType: calendarEventTypeSchema,
    startDateIso: isoCalendarDateSchema,
    endDateIso: isoCalendarDateSchema,
    startTime: timeHHMMSchema.optional(),
    endTime: timeHHMMSchema.optional(),
    location: z.string().trim().max(120).optional(),
    isAllClasses: z.boolean().default(true),
    targetClassIds: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
    isAdminVerified: z.boolean().default(true),
    publishImmediately: z.boolean().default(false),
    notifyParents: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.endDateIso < data.startDateIso) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'End date cannot be before start date.',
        path: ['endDateIso'],
      });
    }
    if (data.startTime && data.endTime && data.startDateIso === data.endDateIso) {
      if (hhmmToMinutes(data.endTime) <= hhmmToMinutes(data.startTime)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'End time must be after start time on the same day.',
          path: ['endTime'],
        });
      }
    }
    if (!data.isAllClasses && data.targetClassIds.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Select at least one target class or apply to all classes.',
        path: ['targetClassIds'],
      });
    }
  });

export const calendarEventUpdateSchema = z
  .object({
    title: z.string().trim().min(3).max(120).optional(),
    description: z.string().trim().max(800).optional(),
    eventType: calendarEventTypeSchema.optional(),
    startDateIso: isoCalendarDateSchema.optional(),
    endDateIso: isoCalendarDateSchema.optional(),
    startTime: timeHHMMSchema.nullable().optional(),
    endTime: timeHHMMSchema.nullable().optional(),
    location: z.string().trim().max(120).nullable().optional(),
    isAllClasses: z.boolean().optional(),
    targetClassIds: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
    isAdminVerified: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one calendar event field to update.',
  });

export const calendarEventPublishSchema = z.object({
  notifyParents: z.boolean().default(true),
});

export const notificationPreferencesUpdateSchema = z
  .object({
    pushEnabledPlanned: z.boolean().optional(),
    greetingsEnabled: z.boolean().optional(),
    examCountdownsEnabled: z.boolean().optional(),
    homeworkRemindersEnabled: z.boolean().optional(),
    attendanceUpdatesEnabled: z.boolean().optional(),
    feeRemindersEnabled: z.boolean().optional(),
    timetableUpdatesEnabled: z.boolean().optional(),
    calendarEventsEnabled: z.boolean().optional(),
    quietHoursEnabled: z.boolean().optional(),
    quietHoursStart: timeHHMMSchema.optional(),
    quietHoursEnd: timeHHMMSchema.optional(),
    countdownIntervalsDays: z.array(z.number().int().positive().max(90)).max(6).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one notification preference to update.',
  });

/** Phase 3B — Homework & Assignments Validation Schemas */

export const homeworkStatusSchema = z.enum(['draft', 'published', 'closed', 'archived']);

export const homeworkTrackingStatusSchema = z.enum(['pending', 'in_progress', 'completed']);

export const homeworkCreateSchema = z.object({
  classId: z.string().trim().min(2, 'Select a class.').max(80),
  subjectId: z.string().trim().min(2, 'Select a subject.').max(80),
  title: z.string().trim().min(3, 'Homework title must be at least 3 characters.').max(140),
  instructions: z
    .string()
    .trim()
    .min(5, 'Add clear instructions (at least 5 characters).')
    .max(3000),
  dueDateIso: isoCalendarDateSchema,
  dueTime: timeHHMMSchema.optional(),
  publishImmediately: z.boolean().default(false),
  notifyParents: z.boolean().default(true),
});

export const homeworkUpdateSchema = z
  .object({
    subjectId: z.string().trim().min(2).max(80).optional(),
    title: z.string().trim().min(3).max(140).optional(),
    instructions: z.string().trim().min(5).max(3000).optional(),
    dueDateIso: isoCalendarDateSchema.optional(),
    dueTime: timeHHMMSchema.nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one homework field to update.',
  });

export const homeworkPublishSchema = z.object({
  notifyParents: z.boolean().default(true),
  summary: z.string().trim().max(240).optional(),
});

export const homeworkAttachmentUploadSchema = z.object({
  fileName: z.string().trim().min(1, 'File name is required.').max(180),
  mimeType: z.string().trim().min(3, 'File type is required.').max(120),
  contentBase64: z.string().min(1, 'File content is empty.').max(7_000_000, 'File exceeds 5 MB upload limit.'),
});

export const homeworkTrackingUpdateSchema = z.object({
  studentId: z.string().trim().min(2, 'Student ID is required.').max(100),
  status: homeworkTrackingStatusSchema,
  parentNote: z.string().trim().max(300).optional(),
});

export const homeworkReminderRunSchema = z.object({
  daysAhead: z.coerce.number().int().min(0).max(7).default(1),
});

/** Phase 3C — Academic Progress, Assessments & Report Cards Validation Schemas */

export const assessmentTermIdSchema = z.enum(['term_1', 'term_2', 'term_3', 'final']);

export const assessmentStatusSchema = z.enum(['draft', 'submitted', 'reviewed', 'published']);

export const markEntryStatusSchema = z.enum(['present', 'absent', 'exempt']);

export const gradeBandSchema = z
  .object({
    minPercentage: z.coerce.number().min(0).max(100),
    maxPercentage: z.coerce.number().min(0).max(100),
    grade: z.string().trim().min(1).max(8),
    label: z.string().trim().min(1).max(40),
    pass: z.boolean(),
  })
  .refine((b) => b.maxPercentage >= b.minPercentage, {
    message: 'Grade band maximum percentage must be >= minimum percentage.',
  });

export const gradingConfigUpsertSchema = z.object({
  academicYearId: z.string().trim().min(2).max(80),
  passPercentage: z.coerce.number().min(1).max(100),
  bands: z.array(gradeBandSchema).min(2, 'Define at least 2 grade bands.').max(12),
});

export const assessmentCreateSchema = z
  .object({
    academicYearId: z.string().trim().min(2, 'Select an academic year.').max(80),
    termId: assessmentTermIdSchema,
    classId: z.string().trim().min(2, 'Select a class.').max(80),
    subjectId: z.string().trim().min(2, 'Select a subject.').max(80),
    title: z.string().trim().min(3, 'Assessment title must be at least 3 characters.').max(140),
    assessmentDateIso: isoCalendarDateSchema,
    maxMarks: z.coerce.number().finite().min(1, 'Maximum marks must be at least 1.').max(1000),
    passingMarks: z.coerce.number().finite().min(0, 'Passing marks cannot be negative.').max(1000),
  })
  .refine((d) => d.passingMarks <= d.maxMarks, {
    message: 'Passing marks cannot exceed maximum marks.',
    path: ['passingMarks'],
  });

export const assessmentUpdateSchema = z
  .object({
    termId: assessmentTermIdSchema.optional(),
    title: z.string().trim().min(3).max(140).optional(),
    assessmentDateIso: isoCalendarDateSchema.optional(),
    maxMarks: z.coerce.number().finite().min(1).max(1000).optional(),
    passingMarks: z.coerce.number().finite().min(0).max(1000).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one assessment field to update.',
  });

export const marksEntryItemSchema = z
  .object({
    studentId: z.string().trim().min(2).max(100),
    status: markEntryStatusSchema,
    marksObtained: z.coerce.number().finite().min(0).max(1000).nullable(),
    remarks: z.string().trim().max(300).optional(),
  })
  .refine(
    (entry) =>
      entry.status === 'present'
        ? entry.marksObtained !== null && Number.isFinite(entry.marksObtained)
        : entry.marksObtained === null,
    {
      message: 'Present entries require numeric marks; absent/exempt entries must have null marks.',
    }
  );

export const marksEntryBulkSchema = z
  .object({
    entries: z.array(marksEntryItemSchema).min(1, 'Provide at least one mark entry.').max(200),
  })
  .refine((d) => new Set(d.entries.map((e) => e.studentId)).size === d.entries.length, {
    message: 'Duplicate student entries are not permitted in one marks submission.',
  });

export const assessmentReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(400).optional(),
  })
  .refine((d) => d.decision !== 'reject' || Boolean(d.note && d.note.trim().length >= 5), {
    message: 'Provide a clear reason (at least 5 characters) when returning an assessment.',
    path: ['note'],
  });

export const assessmentCorrectionRequestCreateSchema = z
  .object({
    studentId: z.string().trim().min(2).max(100),
    requestedStatus: markEntryStatusSchema,
    requestedMarks: z.coerce.number().finite().min(0).max(1000).nullable(),
    requestedRemarks: z.string().trim().max(300).optional(),
    reason: z
      .string()
      .trim()
      .min(5, 'Explain why this published result requires correction (at least 5 characters).')
      .max(400),
  })
  .refine(
    (d) =>
      d.requestedStatus === 'present'
        ? d.requestedMarks !== null && Number.isFinite(d.requestedMarks)
        : d.requestedMarks === null,
    {
      message: 'Present correction requires numeric marks; absent/exempt must have null marks.',
    }
  );

export const assessmentCorrectionReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(400).optional(),
    notifyParents: z.boolean().default(true),
  })
  .refine((d) => d.decision !== 'reject' || Boolean(d.note && d.note.trim().length >= 5), {
    message: 'Provide a clear reason (at least 5 characters) when rejecting a correction.',
    path: ['note'],
  });

export const reportCardGenerateSchema = z.object({
  academicYearId: z.string().trim().min(2).max(80),
  termId: assessmentTermIdSchema,
  classId: z.string().trim().min(2).max(80),
  studentIds: z.array(z.string().trim().min(2).max(100)).max(200).optional(),
  teacherRemarks: z.string().trim().max(500).optional(),
  adminRemarks: z.string().trim().max(500).optional(),
  publishImmediately: z.boolean().default(false),
  notifyParents: z.boolean().default(true),
});

export const reportCardPublishSchema = z.object({
  notifyParents: z.boolean().default(true),
  adminRemarks: z.string().trim().max(500).optional(),
});

/** Phase 3D — Fee Management, Online Payments, Digital Receipts & Financial Admin Validation Schemas */

export const feeFrequencySchema = z.enum([
  'one_time',
  'monthly',
  'quarterly',
  'half_yearly',
  'annual',
  'custom',
]);

export const paymentMethodSchema = z.enum([
  'online_gateway',
  'upi',
  'card',
  'netbanking',
  'cash',
  'bank_transfer',
  'cheque',
]);

export const lateFeePolicySchema = z
  .object({
    type: z.enum(['none', 'fixed', 'percentage', 'daily']).default('none'),
    value: z.coerce.number().finite().min(0).max(10_000_000).default(0),
    gracePeriodDays: z.coerce.number().int().min(0).max(180).default(0),
    maxLateFeePaise: z.coerce.number().int().min(0).max(50_000_000).default(0),
  })
  .refine((p) => p.type !== 'percentage' || p.value <= 100, {
    message: 'Percentage late fee cannot exceed 100%.',
  });

export const financeSettingsUpdateSchema = z.object({
  allowPartialPayments: z.boolean().optional(),
  minPartialPaymentPaise: z.coerce.number().int().min(100).max(50_000_000).optional(),
  allowOverpayment: z.boolean().optional(),
  receiptPrefix: z.string().trim().min(2).max(16).regex(/^[A-Z0-9-]+$/).optional(),
  invoicePrefix: z.string().trim().min(2).max(16).regex(/^[A-Z0-9-]+$/).optional(),
});

export const feeCategoryCreateSchema = z.object({
  name: z.string().trim().min(2, 'Category name is required.').max(60),
  code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9_-]+$/i, 'Use letters, numbers, hyphens, or underscores.'),
  description: z.string().trim().max(240).default(''),
});

export const feeInstalmentTemplateSchema = z.object({
  instalmentNumber: z.coerce.number().int().min(1).max(24),
  label: z.string().trim().min(2).max(60),
  amountPaise: z.coerce.number().int().min(100).max(100_000_000),
  dueDateIso: isoCalendarDateSchema,
});

export const feeStructureCreateSchema = z
  .object({
    academicYearId: z.string().trim().min(2).max(80),
    categoryId: z.string().trim().min(2).max(80),
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().max(400).default(''),
    classId: z.string().trim().min(2).max(80).nullable().default(null),
    sectionName: z.string().trim().min(1).max(40).nullable().default(null),
    amountPaise: z.coerce.number().int().min(100, 'Minimum fee amount is ₹1.00 (100 paise).').max(100_000_000),
    frequency: feeFrequencySchema,
    instalments: z.array(feeInstalmentTemplateSchema).max(24).optional(),
    dueDateIso: isoCalendarDateSchema,
    lateFeePolicy: lateFeePolicySchema.default({
      type: 'none',
      value: 0,
      gracePeriodDays: 0,
      maxLateFeePaise: 0,
    }),
    activateImmediately: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.instalments && data.instalments.length > 0) {
      const sum = data.instalments.reduce((acc, i) => acc + i.amountPaise, 0);
      if (sum !== data.amountPaise) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Sum of instalment amounts must equal the total fee structure amount exactly.',
          path: ['instalments'],
        });
      }
    }
  });

export const feeStructureUpdateSchema = z
  .object({
    title: z.string().trim().min(3).max(120).optional(),
    description: z.string().trim().max(400).optional(),
    amountPaise: z.coerce.number().int().min(100).max(100_000_000).optional(),
    dueDateIso: isoCalendarDateSchema.optional(),
    lateFeePolicy: lateFeePolicySchema.optional(),
    instalments: z.array(feeInstalmentTemplateSchema).max(24).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one field to update.',
  });

export const feeAssignSchema = z.object({
  feeStructureId: z.string().trim().min(2).max(80),
  studentIds: z.array(z.string().trim().min(2).max(100)).max(500).optional(),
  generateInvoices: z.boolean().default(true),
  issueImmediately: z.boolean().default(true),
  notifyParents: z.boolean().default(true),
});

export const individualChargeCreateSchema = z.object({
  studentId: z.string().trim().min(2).max(100),
  academicYearId: z.string().trim().min(2).max(80),
  categoryId: z.string().trim().min(2).max(80),
  title: z.string().trim().min(3).max(120),
  amountPaise: z.coerce.number().int().min(100).max(100_000_000),
  dueDateIso: isoCalendarDateSchema,
  notes: z.string().trim().max(300).optional(),
  issueImmediately: z.boolean().default(true),
  notifyParents: z.boolean().default(true),
});

export const invoiceAdjustmentSchema = z.object({
  direction: z.enum(['debit', 'credit']),
  amountPaise: z.coerce.number().int().min(100).max(100_000_000),
  reason: z.string().trim().min(5, 'Provide a clear reason (min 5 characters).').max(300),
  notifyParents: z.boolean().default(true),
});

export const invoiceCancelSchema = z.object({
  reason: z.string().trim().min(5, 'Provide a clear cancellation reason.').max(300),
});

export const concessionCreateSchema = z
  .object({
    invoiceId: z.string().trim().min(2).max(100),
    category: z.enum(['scholarship', 'sibling', 'need_based', 'merit', 'staff_ward', 'other']),
    concessionType: z.enum(['fixed', 'percentage']),
    value: z.coerce.number().finite().positive('Concession value must be greater than zero.'),
    reason: z.string().trim().min(5, 'Provide a clear justification for the concession.').max(300),
    approveImmediately: z.boolean().default(false),
  })
  .refine((d) => d.concessionType !== 'percentage' || d.value <= 100, {
    message: 'Percentage concession cannot exceed 100%.',
  });

export const concessionReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(300).optional(),
    notifyParents: z.boolean().default(true),
  })
  .refine((d) => d.decision !== 'reject' || Boolean(d.note && d.note.trim().length >= 5), {
    message: 'Provide a clear reason when rejecting a concession.',
  });

export const lateFeeWaiveSchema = z.object({
  amountPaise: z.coerce.number().int().min(100).max(50_000_000),
  reason: z.string().trim().min(5, 'Provide a clear waiver reason.').max(300),
});

export const paymentOrderCreateSchema = z.object({
  invoiceId: z.string().trim().min(2).max(100),
  amountPaise: z.coerce.number().int().min(100).max(100_000_000),
  idempotencyKey: z.string().trim().min(8).max(120),
});

export const paymentVerifySchema = z.object({
  orderId: z.string().trim().min(2).max(100),
  gatewayOrderId: z.string().trim().min(2).max(120),
  gatewayPaymentId: z.string().trim().min(2).max(120),
  signature: z.string().trim().min(16).max(256),
  method: paymentMethodSchema.default('online_gateway'),
});

export const offlinePaymentRecordSchema = z.object({
  invoiceId: z.string().trim().min(2).max(100),
  amountPaise: z.coerce.number().int().min(100).max(100_000_000),
  method: z.enum(['cash', 'bank_transfer', 'cheque', 'upi']),
  transactionRef: z.string().trim().min(3).max(100),
  idempotencyKey: z.string().trim().min(6).max(120),
  paidAtIso: z.string().trim().optional(),
  notifyParents: z.boolean().default(true),
});

export const refundRequestCreateSchema = z.object({
  paymentId: z.string().trim().min(2).max(100),
  requestedAmountPaise: z.coerce.number().int().min(100).max(100_000_000),
  reason: z.string().trim().min(5, 'Provide a clear refund reason.').max(400),
});

export const refundReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject', 'complete', 'mark_failed']),
    note: z.string().trim().max(400).optional(),
    gatewayRefundId: z.string().trim().max(120).optional(),
    notifyParents: z.boolean().default(true),
  })
  .refine(
    (d) =>
      (d.decision !== 'reject' && d.decision !== 'mark_failed') ||
      Boolean(d.note && d.note.trim().length >= 5),
    {
      message: 'Provide a clear reason when rejecting or marking a refund failed.',
    }
  );



