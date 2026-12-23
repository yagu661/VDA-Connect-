import { describe, it, expect } from 'vitest';
import {
  buildPersonalizedGreeting,
  canInitiateStudentPasswordReset,
  canParentAccessStudent,
  canSelfAssignRole,
  createNotificationDedupeKey,
  evaluateExamCountdown,
  hasRolePermission,
  isSameSchoolScope,
  isWithinQuietHours,
} from '@packages/business-logic';
import {
  indianMobileSchema,
  otpVerificationSchema,
  passwordCreationSchema,
  selfRegistrationRoleSchema,
} from '@packages/validation';
import { DEMO_EXAMS_PREVIEW, DEMO_PARENT_LINKS } from '@packages/synthetic-data';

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

  it('restricts student password resets strictly to verified parents', () => {
    expect(canInitiateStudentPasswordReset('parent')).toBe(true);
    expect(canInitiateStudentPasswordReset('student')).toBe(false);
    expect(hasRolePermission('student', 'reset_linked_student_password')).toBe(false);
    expect(hasRolePermission('parent', 'reset_linked_student_password')).toBe(true);
  });

  it('emits exam countdowns ONLY for administrator-verified schedules', () => {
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
  });

  it('handles personalized greetings, overnight quiet hours, and deduplication keys', () => {
    const morning = buildPersonalizedGreeting({
      firstName: 'Soumya',
      role: 'student',
      hourOfDay: 8,
      pendingHomeworkCount: 1,
    });
    expect(morning.title).toContain('Soumya');

    const prefs = { quietHoursEnabled: true, quietHoursStart: '21:30', quietHoursEnd: '06:30' };
    expect(isWithinQuietHours('22:15', prefs)).toBe(true);
    expect(isWithinQuietHours('05:45', prefs)).toBe(true);
    expect(isWithinQuietHours('08:00', prefs)).toBe(false);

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

  it('validates Indian mobile numbers, OTP format, and strong passwords', () => {
    expect(indianMobileSchema.safeParse('9876543210').success).toBe(true);
    expect(indianMobileSchema.safeParse('12345').success).toBe(false);
    expect(otpVerificationSchema.safeParse({ otpCode: '482910' }).success).toBe(true);
    expect(otpVerificationSchema.safeParse({ otpCode: '48ab' }).success).toBe(false);
    expect(passwordCreationSchema.safeParse('StrongPass9').success).toBe(true);
    expect(passwordCreationSchema.safeParse('weak').success).toBe(false);
  });
});
