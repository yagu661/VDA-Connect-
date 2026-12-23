import { describe, it, expect } from 'vitest';
import {
  buildPersonalizedGreeting,
  canInitiateStudentPasswordReset,
  canParentAccessStudent,
  canSelfAssignRole,
  canStudentAccessOwnRecord,
  canTeacherAccessClass,
  canTeacherAccessStudent,
  canTeacherRecordAttendance,
  createNotificationDedupeKey,
  evaluateExamCountdown,
  hasRolePermission,
  isSameSchoolScope,
  isWithinQuietHours,
} from '@packages/business-logic';
import {
  attendanceEntrySchema,
  examCountdownConfigSchema,
  indianMobileSchema,
  isoCalendarDateSchema,
  notificationPreferencesSchema,
  otpVerificationSchema,
  passwordCreationSchema,
  selfRegistrationRoleSchema,
  timeHHMMSchema,
} from '@packages/validation';
import {
  DEMO_EXAMS_PREVIEW,
  DEMO_PARENT_LINKS,
  DEMO_STUDENTS,
  DEMO_TEACHER,
} from '@packages/synthetic-data';

describe('VDA Connect security & business logic', () => {
  it('prevents ordinary users from self-assigning privileged roles', () => {
    expect(canSelfAssignRole('parent')).toBe(true);
    expect(canSelfAssignRole('super_admin')).toBe(false);
    expect(canSelfAssignRole('school_admin')).toBe(false);
    expect(canSelfAssignRole('teacher')).toBe(false);
    expect(canSelfAssignRole('accountant')).toBe(false);
    expect(selfRegistrationRoleSchema.safeParse('school_admin').success).toBe(false);
  });

  it('enforces strict schoolId isolation and approved parent-child access', () => {
    expect(isSameSchoolScope('vda-krishnapur-demo', 'vda-krishnapur-demo')).toBe(true);
    expect(isSameSchoolScope('vda-krishnapur-demo', 'other-school')).toBe(false);

    expect(
      canParentAccessStudent({
        parentId: 'par-demo-01',
        parentSchoolId: 'vda-krishnapur-demo',
        studentId: 'stu-demo-01',
        studentSchoolId: 'vda-krishnapur-demo',
        links: DEMO_PARENT_LINKS,
      })
    ).toBe(true);

    // Cross-school access must always be denied
    expect(
      canParentAccessStudent({
        parentId: 'par-demo-01',
        parentSchoolId: 'vda-krishnapur-demo',
        studentId: 'stu-demo-01',
        studentSchoolId: 'another-school-id',
        links: DEMO_PARENT_LINKS,
      })
    ).toBe(false);

    // Arbitrary unlinked student must be denied
    expect(
      canParentAccessStudent({
        parentId: 'par-demo-01',
        parentSchoolId: 'vda-krishnapur-demo',
        studentId: 'stu-arbitrary-99',
        studentSchoolId: 'vda-krishnapur-demo',
        links: DEMO_PARENT_LINKS,
      })
    ).toBe(false);
  });

  it('restricts teachers strictly to assigned classes, subjects, students, and attendance edits', () => {
    const assignedStudent = DEMO_STUDENTS[0]; // cls-8a (assigned to DEMO_TEACHER)
    const unassignedStudent = DEMO_STUDENTS[1]; // cls-5b (NOT assigned to DEMO_TEACHER)

    expect(
      canTeacherAccessClass({
        teacher: DEMO_TEACHER,
        targetSchoolId: DEMO_TEACHER.schoolId,
        targetClassId: 'cls-8a',
        targetSubjectName: 'Mathematics',
      })
    ).toBe(true);

    // Wrong subject in assigned class must be denied
    expect(
      canTeacherAccessClass({
        teacher: DEMO_TEACHER,
        targetSchoolId: DEMO_TEACHER.schoolId,
        targetClassId: 'cls-8a',
        targetSubjectName: 'History',
      })
    ).toBe(false);

    // Cross-school class access must be denied
    expect(
      canTeacherAccessClass({
        teacher: DEMO_TEACHER,
        targetSchoolId: 'other-school-id',
        targetClassId: 'cls-8a',
      })
    ).toBe(false);

    expect(canTeacherAccessStudent({ teacher: DEMO_TEACHER, student: assignedStudent })).toBe(true);
    expect(canTeacherAccessStudent({ teacher: DEMO_TEACHER, student: unassignedStudent })).toBe(false);

    // Attendance writes restricted to assigned class
    expect(
      canTeacherRecordAttendance({
        actorRole: 'teacher',
        teacher: DEMO_TEACHER,
        targetSchoolId: DEMO_TEACHER.schoolId,
        targetClassId: 'cls-8a',
      })
    ).toBe(true);
    expect(
      canTeacherRecordAttendance({
        actorRole: 'teacher',
        teacher: DEMO_TEACHER,
        targetSchoolId: DEMO_TEACHER.schoolId,
        targetClassId: 'cls-5b',
      })
    ).toBe(false);

    // Attendance corrections must carry a non-empty reason
    expect(
      canTeacherRecordAttendance({
        actorRole: 'teacher',
        teacher: DEMO_TEACHER,
        targetSchoolId: DEMO_TEACHER.schoolId,
        targetClassId: 'cls-8a',
        isCorrection: true,
        correctionReason: '   ',
      })
    ).toBe(false);
    expect(
      canTeacherRecordAttendance({
        actorRole: 'teacher',
        teacher: DEMO_TEACHER,
        targetSchoolId: DEMO_TEACHER.schoolId,
        targetClassId: 'cls-8a',
        isCorrection: true,
        correctionReason: 'Student arrived late during morning assembly.',
      })
    ).toBe(true);
  });

  it('restricts students to their own record and prohibits student self-password-reset', () => {
    const stu = DEMO_STUDENTS[0];
    expect(
      canStudentAccessOwnRecord({
        actorRole: 'student',
        actorUserId: stu.userId,
        actorSchoolId: stu.schoolId,
        student: stu,
      })
    ).toBe(true);
    expect(
      canStudentAccessOwnRecord({
        actorRole: 'student',
        actorUserId: 'usr-other-student',
        actorSchoolId: stu.schoolId,
        student: stu,
      })
    ).toBe(false);
    expect(canInitiateStudentPasswordReset('parent')).toBe(true);
    expect(canInitiateStudentPasswordReset('student')).toBe(false);
    expect(hasRolePermission('student', 'reset_linked_student_password')).toBe(false);
    expect(hasRolePermission('parent', 'reset_linked_student_password')).toBe(true);
  });

  it('emits exam countdowns ONLY for administrator-verified valid calendar dates', () => {
    const verifiedExam = DEMO_EXAMS_PREVIEW[0]; // 2026-12-29
    const unverifiedExam = DEMO_EXAMS_PREVIEW[2]; // isAdminVerified: false

    const resVerified = evaluateExamCountdown({
      firstName: 'Aarav',
      exam: verifiedExam,
      todayIso: '2026-12-22',
      intervalsDays: [30, 14, 7, 3, 1],
    });
    expect(resVerified.shouldNotify).toBe(true);
    expect(resVerified.daysRemaining).toBe(7);
    expect(resVerified.messageBody).toContain('Aarav');

    const resBlocked = evaluateExamCountdown({
      firstName: 'Aarav',
      exam: unverifiedExam,
      todayIso: '2026-12-22',
      intervalsDays: [30, 14, 7, 3, 1],
    });
    expect(resBlocked.shouldNotify).toBe(false);
    expect(resBlocked.daysRemaining).toBeNull();

    // Impossible calendar date must be rejected
    const resInvalidDate = evaluateExamCountdown({
      firstName: 'Aarav',
      exam: { ...verifiedExam, examDateIso: '2026-02-31' },
      todayIso: '2026-02-24',
      intervalsDays: [7],
    });
    expect(resInvalidDate.shouldNotify).toBe(false);
  });

  it('handles personalized greetings, strict quiet hours, and deduplication keys', () => {
    const morning = buildPersonalizedGreeting({
      firstName: '  Soumya\u0000  ',
      role: 'student',
      hourOfDay: 8,
      pendingHomeworkCount: 1,
    });
    expect(morning.title).toBe('Good morning, Soumya');

    const clampedEvening = buildPersonalizedGreeting({
      firstName: 'Aarav',
      role: 'student',
      hourOfDay: 99,
    });
    expect(clampedEvening.title).toBe('Good evening, Aarav');

    const prefs = { quietHoursEnabled: true, quietHoursStart: '21:30', quietHoursEnd: '06:30' };
    expect(isWithinQuietHours('22:15', prefs)).toBe(true);
    expect(isWithinQuietHours('05:45', prefs)).toBe(true);
    expect(isWithinQuietHours('08:00', prefs)).toBe(false);
    // Invalid time string must NOT be coerced to midnight 00:00
    expect(isWithinQuietHours('invalid', prefs)).toBe(false);
    expect(isWithinQuietHours('25:99', prefs)).toBe(false);

    const k1 = createNotificationDedupeKey({
      schoolId: 'vda',
      recipientUserId: 'u1',
      category: 'exam_countdown',
      entityId: 'ex-1',
      dateIso: '2026-12-22',
    });
    const k2 = createNotificationDedupeKey({
      schoolId: 'vda',
      recipientUserId: 'u1',
      category: 'exam_countdown',
      entityId: 'ex-1',
      dateIso: '2026-12-22',
    });
    expect(k1).toBe(k2);
  });

  it('validates Indian mobile numbers, OTP format, passwords, strict times, calendar dates, exam verifier, and attendance corrections', () => {
    expect(indianMobileSchema.safeParse('9876543210').success).toBe(true);
    expect(indianMobileSchema.safeParse('12345').success).toBe(false);
    expect(otpVerificationSchema.safeParse({ otpCode: '482910' }).success).toBe(true);
    expect(otpVerificationSchema.safeParse({ otpCode: '48ab' }).success).toBe(false);
    expect(passwordCreationSchema.safeParse('StrongPass9').success).toBe(true);
    expect(passwordCreationSchema.safeParse('weak').success).toBe(false);

    expect(timeHHMMSchema.safeParse('21:30').success).toBe(true);
    expect(timeHHMMSchema.safeParse('24:00').success).toBe(false);
    expect(timeHHMMSchema.safeParse('99:99').success).toBe(false);

    expect(isoCalendarDateSchema.safeParse('2026-12-29').success).toBe(true);
    expect(isoCalendarDateSchema.safeParse('2026-02-31').success).toBe(false);

    expect(
      notificationPreferencesSchema.safeParse({
        pushEnabledPlanned: false,
        greetingsEnabled: true,
        examCountdownsEnabled: true,
        homeworkRemindersEnabled: true,
        attendanceUpdatesEnabled: true,
        feeRemindersEnabled: true,
        quietHoursEnabled: true,
        quietHoursStart: '25:00',
        quietHoursEnd: '06:30',
      }).success
    ).toBe(false);

    // Verified exam without verifiedByRole must fail schema validation
    expect(
      examCountdownConfigSchema.safeParse({
        schoolId: 'vda-krishnapur-demo',
        examTitle: 'Sample Exam',
        subjectName: 'Mathematics',
        examDateIso: '2026-12-29',
        isAdminVerified: true,
      }).success
    ).toBe(false);

    // Attendance correction without correctionReason must fail schema validation
    expect(
      attendanceEntrySchema.safeParse({
        schoolId: 'vda-krishnapur-demo',
        classId: 'cls-8a',
        studentId: 'stu-demo-01',
        dateIso: '2026-12-22',
        status: 'late',
        isCorrection: true,
      }).success
    ).toBe(false);
  });
});
