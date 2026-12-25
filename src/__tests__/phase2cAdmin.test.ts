// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createExpressApp } from '../../server/createApp';
import {
  createSeededAuthStore,
  DEMO_SECONDARY_SCHOOL_ID,
  DEMO_SYNTHETIC_PARENT_MOBILE,
} from '../../server/authStore';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';
import { DEMO_SCHOOL } from '@packages/synthetic-data';

function createSmsSpy() {
  const sent: SmsOtpDispatchRequest[] = [];
  const provider: SmsOtpProvider = {
    isConfigured: true,
    providerName: 'test-spy',
    async sendOtp(req) {
      sent.push(req);
      return { status: 'sent', providerName: 'test-spy', providerMessageId: `m-${sent.length}` };
    },
  };
  return {
    provider,
    lastOtp: () => sent[sent.length - 1]?.otpCode,
  };
}

async function startTestServer() {
  const store = createSeededAuthStore();
  const sms = createSmsSpy();
  const { app, service } = createExpressApp({ store, smsProvider: sms.provider });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const req = async <T = Record<string, unknown>>(
    path: string,
    opts: { method?: string; token?: string; body?: unknown } = {}
  ) => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Requested-With': 'VDA-Connect',
    };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = (await res.json()) as T;
    return { status: res.status, json };
  };

  const close = () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return { store, sms, service, req, close };
}

async function bootstrapAdmin(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  schoolId = DEMO_SCHOOL.id,
  email = 'admin@vda-demo.invalid'
) {
  const res = await req<{ accessToken: string; user: { uid: string; schoolId: string } }>(
    '/api/auth/bootstrap-admin',
    {
      body: {
        schoolId,
        displayName: 'Test School Admin',
        email,
        password: 'AdminPassword123',
        confirmPassword: 'AdminPassword123',
      },
    }
  );
  expect(res.status).toBe(201);
  return { token: res.json.accessToken, uid: res.json.user.uid };
}

async function registerDemoParent(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  sms: ReturnType<typeof createSmsSpy>,
  mobileNumber = DEMO_SYNTHETIC_PARENT_MOBILE
) {
  const init = await req<{ challengeId: string }>('/api/auth/parent/register/initiate', {
    body: { schoolId: DEMO_SCHOOL.id, mobileNumber },
  });
  expect(init.status).toBe(200);
  const otp = sms.lastOtp();
  expect(otp).toMatch(/^\d{6}$/);

  const verify = await req<{ registrationToken: string }>('/api/auth/otp/verify', {
    body: { challengeId: init.json.challengeId, otpCode: otp },
  });
  expect(verify.status).toBe(200);

  const complete = await req<{ accessToken: string; user: { uid: string } }>(
    '/api/auth/parent/register/complete',
    {
      body: {
        registrationToken: verify.json.registrationToken,
        displayName: 'Demo Verified Parent',
        password: 'ParentPassword123',
        confirmPassword: 'ParentPassword123',
      },
    }
  );
  expect(complete.status).toBe(201);
  return { token: complete.json.accessToken, uid: complete.json.user.uid };
}

describe('Phase 2C — School Administration, Student Lifecycle & Dual Parent/Student Auth', () => {
  it('supports dual parent+student auth with zero plaintext, parent-only issuance/reset, and immediate session invalidation', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await bootstrapAdmin(ctx.req);

      // Create a fresh student (starts locked with initialCredentialIssued=false)
      const createdStu = await ctx.req<{
        student: { studentId: string; username: string; initialCredentialIssued: boolean; enrollmentStatus: string };
      }>('/api/admin/students', {
        token: admin.token,
        body: {
          admissionCode: 'DEMO-2026-8801',
          displayName: 'Riya Mukherjee',
          className: 'Class VII',
          sectionName: 'Section A',
          rollNumber: 9,
          academicYear: '2026-27',
          parentMobile: '9000008801',
          parentName: 'Ananya Mukherjee',
          relationship: 'mother',
        },
      });
      expect(createdStu.status).toBe(201);
      expect(createdStu.json.student.initialCredentialIssued).toBe(false);
      expect(createdStu.json.student.enrollmentStatus).toBe('active');
      // Never leak blind index or password hashes
      expect(JSON.stringify(createdStu.json.student)).not.toContain('parentMobileBlindIndex');
      expect(JSON.stringify(createdStu.json.student)).not.toContain('passwordHash');

      // Register matching parent via OTP
      const parent = await registerDemoParent(ctx.req, ctx.sms, '9000008801');
      const childrenRes = await ctx.req<{
        children: Array<{ studentId: string; initialCredentialIssued: boolean; enrollmentStatus: string }>;
      }>('/api/parent/children', { token: parent.token });
      expect(childrenRes.status).toBe(200);
      expect(childrenRes.json.children).toHaveLength(1);
      expect(childrenRes.json.children[0].initialCredentialIssued).toBe(false);

      // Parent issues initial student password
      const firstCred = await ctx.req<{ username: string; oneTimePassword: string }>(
        `/api/parent/students/${createdStu.json.student.studentId}/reset-password`,
        { method: 'POST', token: parent.token }
      );
      expect(firstCred.status).toBe(200);
      expect(firstCred.json.oneTimePassword.length).toBeGreaterThanOrEqual(12);

      // Student signs in independently
      const stuLogin1 = await ctx.req<{ accessToken: string }>('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: firstCred.json.username,
          password: firstCred.json.oneTimePassword,
        },
      });
      expect(stuLogin1.status).toBe(200);

      // Student reads own read-only profile
      const stuProfile = await ctx.req<{
        profile: { admissionCode: string; studentCanChangePassword: boolean; enrollmentStatus: string };
      }>('/api/student/profile', { token: stuLogin1.json.accessToken });
      expect(stuProfile.status).toBe(200);
      expect(stuProfile.json.profile.admissionCode).toBe('DEMO-2026-8801');
      expect(stuProfile.json.profile.studentCanChangePassword).toBe(false);
      expect(stuProfile.json.profile.enrollmentStatus).toBe('active');

      // Student self password change remains permanently blocked
      const selfChange = await ctx.req('/api/student/password/change', {
        method: 'POST',
        token: stuLogin1.json.accessToken,
        body: { currentPassword: firstCred.json.oneTimePassword, newPassword: 'NewPassword123' },
      });
      expect(selfChange.status).toBe(403);

      // Parent rotates password -> old student session & old password invalidated immediately
      const secondCred = await ctx.req<{ oneTimePassword: string }>(
        `/api/parent/students/${createdStu.json.student.studentId}/reset-password`,
        { method: 'POST', token: parent.token }
      );
      expect(secondCred.status).toBe(200);

      const staleSession = await ctx.req('/api/student/profile', { token: stuLogin1.json.accessToken });
      expect(staleSession.status).toBe(401);

      const oldPassLogin = await ctx.req('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: firstCred.json.username,
          password: firstCred.json.oneTimePassword,
        },
      });
      expect(oldPassLogin.status).toBe(401);

      const newPassLogin = await ctx.req('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: firstCred.json.username,
          password: secondCred.json.oneTimePassword,
        },
      });
      expect(newPassLogin.status).toBe(200);
    } finally {
      await ctx.close();
    }
  });

  it('enforces live parent-link revocation cutoff on reads and credential resets while preserving link history', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await bootstrapAdmin(ctx.req);
      const parent = await registerDemoParent(ctx.req, ctx.sms);

      const before = await ctx.req<{ children: Array<{ studentId: string }> }>('/api/parent/children', {
        token: parent.token,
      });
      expect(before.json.children.length).toBeGreaterThanOrEqual(1);
      const targetStudentId = before.json.children[0].studentId;

      const parentsRes = await ctx.req<{
        parents: Array<{ id: string; parentUid: string; verificationStatus: string }>;
      }>(`/api/admin/students/${targetStudentId}/parents`, { token: admin.token });
      expect(parentsRes.status).toBe(200);
      const link = parentsRes.json.parents.find((p) => p.parentUid === parent.uid);
      expect(link).toBeTruthy();

      const revokeRes = await ctx.req<{ link: { verificationStatus: string } }>(
        `/api/admin/parent-links/${link!.id}/revoke`,
        {
          method: 'PATCH',
          token: admin.token,
          body: { reason: 'Guardian custody update verified by school office' },
        }
      );
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.json.link.verificationStatus).toBe('revoked');

      // Immediate loss of visibility and reset authorization
      const after = await ctx.req<{ children: Array<{ studentId: string }> }>('/api/parent/children', {
        token: parent.token,
      });
      expect(after.json.children.some((c) => c.studentId === targetStudentId)).toBe(false);

      const deniedReset = await ctx.req(`/api/parent/students/${targetStudentId}/reset-password`, {
        method: 'POST',
        token: parent.token,
      });
      expect(deniedReset.status).toBe(403);

      // Admin audit list still preserves the revoked link record
      const parentsAfter = await ctx.req<{
        parents: Array<{ id: string; verificationStatus: string; revokeReason?: string }>;
      }>(`/api/admin/students/${targetStudentId}/parents`, { token: admin.token });
      const preserved = parentsAfter.json.parents.find((p) => p.id === link!.id);
      expect(preserved?.verificationStatus).toBe('revoked');
      expect(preserved?.revokeReason).toContain('custody');
    } finally {
      await ctx.close();
    }
  });

  it('rejects cross-school spoofing and role escalation, enforces correctionReason, lock collisions, and idempotency', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await bootstrapAdmin(ctx.req);

      // Cross-school spoofing blocked for school_admin
      const crossRead = await ctx.req(`/api/admin/students?schoolId=${DEMO_SECONDARY_SCHOOL_ID}`, {
        token: admin.token,
      });
      expect(crossRead.status).toBe(403);
      expect(crossRead.json.code).toBe('CROSS_SCHOOL_DENIED');

      // school_admin cannot grant super_admin
      const escalate = await ctx.req('/api/admin/staff', {
        token: admin.token,
        body: {
          displayName: 'Unauthorized Super',
          email: 'bad@vda-demo.invalid',
          role: 'super_admin',
          initialPassword: 'StrongPassword123',
        },
      });
      expect(escalate.status).toBe(403);

      // Create two students to test collision
      const s1 = await ctx.req<{ student: { studentId: string; admissionCode: string } }>(
        '/api/admin/students',
        {
          token: admin.token,
          body: {
            admissionCode: 'DEMO-2026-9101',
            displayName: 'Student One',
            className: 'Class V',
            sectionName: 'Section A',
            rollNumber: 1,
            academicYear: '2026-27',
            parentMobile: '9000009101',
          },
        }
      );
      const s2 = await ctx.req<{ student: { studentId: string; admissionCode: string } }>(
        '/api/admin/students',
        {
          token: admin.token,
          body: {
            admissionCode: 'DEMO-2026-9102',
            displayName: 'Student Two',
            className: 'Class V',
            sectionName: 'Section A',
            rollNumber: 2,
            academicYear: '2026-27',
            parentMobile: '9000009102',
          },
        }
      );
      expect(s1.status).toBe(201);
      expect(s2.status).toBe(201);

      // Missing correctionReason rejected
      const noReason = await ctx.req(`/api/admin/students/${s1.json.student.studentId}`, {
        method: 'PATCH',
        token: admin.token,
        body: { displayName: 'No Reason Edit' },
      });
      expect(noReason.status).toBe(400);

      // Duplicate admissionCode collision rejected
      const collide = await ctx.req(`/api/admin/students/${s2.json.student.studentId}`, {
        method: 'PATCH',
        token: admin.token,
        body: {
          admissionCode: 'DEMO-2026-9101',
          correctionReason: 'Attempt duplicate code',
        },
      });
      expect(collide.status).toBe(409);

      // Idempotent retry on student patch creates only one history event
      const patch1 = await ctx.req(`/api/admin/students/${s1.json.student.studentId}`, {
        method: 'PATCH',
        token: admin.token,
        body: {
          displayName: 'Student One Corrected',
          correctionReason: 'Official register spelling fix',
          idempotencyKey: 'fix-s1-name-01',
        },
      });
      const patch2 = await ctx.req(`/api/admin/students/${s1.json.student.studentId}`, {
        method: 'PATCH',
        token: admin.token,
        body: {
          displayName: 'Student One Corrected',
          correctionReason: 'Official register spelling fix',
          idempotencyKey: 'fix-s1-name-01',
        },
      });
      expect(patch1.status).toBe(200);
      expect(patch2.status).toBe(200);

      const historyRes = await ctx.req<{ events: Array<{ eventType: string }> }>(
        `/api/admin/students/${s1.json.student.studentId}/history`,
        { token: admin.token }
      );
      expect(historyRes.json.events.filter((e) => e.eventType === 'profile_corrected')).toHaveLength(1);

      // Bulk reassign idempotency
      const bulk1 = await ctx.req<{ updatedCount: number; skippedAlreadyApplied: number }>(
        '/api/admin/students/reassign-class',
        {
          token: admin.token,
          body: {
            studentIds: [s1.json.student.studentId, s2.json.student.studentId],
            targetClassId: 'cls-6a',
            targetClassName: 'Class VI',
            targetSectionName: 'Section A',
            targetAcademicYear: '2026-27',
            reason: 'Mid-year promotion test',
            idempotencyKey: 'bulk-promo-01',
          },
        }
      );
      expect(bulk1.status).toBe(200);
      expect(bulk1.json.updatedCount).toBe(2);

      const bulk2 = await ctx.req<{ updatedCount: number; skippedAlreadyApplied: number }>(
        '/api/admin/students/reassign-class',
        {
          token: admin.token,
          body: {
            studentIds: [s1.json.student.studentId, s2.json.student.studentId],
            targetClassId: 'cls-6a',
            targetClassName: 'Class VI',
            targetSectionName: 'Section A',
            targetAcademicYear: '2026-27',
            reason: 'Mid-year promotion test',
            idempotencyKey: 'bulk-promo-01',
          },
        }
      );
      expect(bulk2.status).toBe(200);
      expect(bulk2.json.updatedCount).toBe(0);
      expect(bulk2.json.skippedAlreadyApplied).toBe(2);
    } finally {
      await ctx.close();
    }
  });

  it('revokes student sessions and blocks resets on transfer, and enforces staff suspension, academics & hotspot-free counts', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await bootstrapAdmin(ctx.req);

      // Create academic year, class, subject & teacher assignment
      const yearRes = await ctx.req<{ academicYear: { id: string } }>('/api/admin/academic-years', {
        token: admin.token,
        body: { label: '2027-28', startDateIso: '2027-04-01', endDateIso: '2028-03-31' },
      });
      expect(yearRes.status).toBe(201);

      const clsRes = await ctx.req<{ classSection: { id: string; activeStudentCount: number } }>(
        '/api/admin/classes',
        {
          token: admin.token,
          body: {
            academicYearId: 'ay-2026-27',
            gradeName: 'Class IX',
            sectionName: 'Section C',
            capacity: 40,
          },
        }
      );
      expect(clsRes.status).toBe(201);
      expect(clsRes.json.classSection.activeStudentCount).toBe(0);

      const subRes = await ctx.req<{ subject: { id: string } }>('/api/admin/subjects', {
        token: admin.token,
        body: { name: 'Physics', code: 'PHY-01', department: 'Science' },
      });
      expect(subRes.status).toBe(201);

      // Create teacher, sign in, assign class/subject, then suspend -> immediate session kill
      const teacher = await ctx.req<{ staff: { uid: string } }>('/api/admin/staff', {
        token: admin.token,
        body: {
          displayName: 'Teacher Test',
          email: 'teacher.test@vda-demo.invalid',
          role: 'teacher',
          initialPassword: 'TeacherPassword123',
        },
      });
      expect(teacher.status).toBe(201);

      const teacherLogin = await ctx.req<{ accessToken: string }>('/api/auth/login/staff', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          email: 'teacher.test@vda-demo.invalid',
          password: 'TeacherPassword123',
        },
      });
      expect(teacherLogin.status).toBe(200);

      const assignRes = await ctx.req<{ assignments: Array<{ classId: string }> }>(
        `/api/admin/teachers/${teacher.json.staff.uid}/assignments`,
        {
          method: 'PUT',
          token: admin.token,
          body: {
            assignments: [
              {
                classId: clsRes.json.classSection.id,
                academicYearId: 'ay-2026-27',
                sectionName: 'Section C',
                subjectIds: [subRes.json.subject.id],
                isClassTeacher: true,
                isActive: true,
              },
            ],
          },
        }
      );
      expect(assignRes.status).toBe(200);
      expect(assignRes.json.assignments).toHaveLength(1);

      // Suspend teacher -> active session fails immediately
      const suspendRes = await ctx.req(`/api/admin/staff/${teacher.json.staff.uid}`, {
        method: 'PATCH',
        token: admin.token,
        body: { accountStatus: 'suspended', statusReason: 'Temporary administrative leave' },
      });
      expect(suspendRes.status).toBe(200);

      const meAfterSuspend = await ctx.req('/api/auth/me', { token: teacherLogin.json.accessToken });
      expect(meAfterSuspend.status).toBe(401);

      // Add student to Class IX - Section C -> count becomes 1; transfer -> count drops to 0 & blocks parent reset
      const stu = await ctx.req<{ student: { studentId: string; username: string } }>(
        '/api/admin/students',
        {
          token: admin.token,
          body: {
            admissionCode: 'DEMO-2026-9901',
            displayName: 'Transfer Test Student',
            classId: clsRes.json.classSection.id,
            className: 'Class IX',
            sectionName: 'Section C',
            rollNumber: 1,
            academicYear: '2026-27',
            parentMobile: '9000009901',
          },
        }
      );
      expect(stu.status).toBe(201);

      const classesAfterCreate = await ctx.req<{ classes: Array<{ id: string; activeStudentCount: number }> }>(
        '/api/admin/classes',
        { token: admin.token }
      );
      expect(classesAfterCreate.json.classes.find((c) => c.id === clsRes.json.classSection.id)?.activeStudentCount).toBe(1);

      const parent = await registerDemoParent(ctx.req, ctx.sms, '9000009901');
      const cred = await ctx.req<{ oneTimePassword: string }>(
        `/api/parent/students/${stu.json.student.studentId}/reset-password`,
        { method: 'POST', token: parent.token }
      );
      expect(cred.status).toBe(200);

      const stuLogin = await ctx.req<{ accessToken: string }>('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: stu.json.student.username,
          password: cred.json.oneTimePassword,
        },
      });
      expect(stuLogin.status).toBe(200);

      // Transfer student out
      const transfer = await ctx.req(`/api/admin/students/${stu.json.student.studentId}/lifecycle`, {
        token: admin.token,
        body: {
          action: 'transfer',
          effectiveDateIso: '2026-12-20',
          reason: 'Relocated out of city',
          transferDestinationSchool: 'Demo Public School',
        },
      });
      expect(transfer.status).toBe(200);

      // Session revoked, login blocked, reset blocked, count dropped to 0
      expect((await ctx.req('/api/student/profile', { token: stuLogin.json.accessToken })).status).toBe(401);
      expect(
        (
          await ctx.req('/api/auth/login/student', {
            body: {
              schoolId: DEMO_SCHOOL.id,
              username: stu.json.student.username,
              password: cred.json.oneTimePassword,
            },
          })
        ).status
      ).toBe(401);
      const blockedReset = await ctx.req<{ code: string }>(
        `/api/parent/students/${stu.json.student.studentId}/reset-password`,
        { method: 'POST', token: parent.token }
      );
      expect(blockedReset.status).toBe(409);
      expect(blockedReset.json.code).toBe('STUDENT_INACTIVE');

      const classesAfterTransfer = await ctx.req<{ classes: Array<{ id: string; activeStudentCount: number }> }>(
        '/api/admin/classes',
        { token: admin.token }
      );
      expect(classesAfterTransfer.json.classes.find((c) => c.id === clsRes.json.classSection.id)?.activeStudentCount).toBe(0);

      // RBAC matrix endpoint works
      const rbac = await ctx.req<{ matrix: Record<string, string[]> }>('/api/admin/roles/permissions', {
        token: admin.token,
      });
      expect(rbac.status).toBe(200);
      expect(rbac.json.matrix.school_admin).toContain('manage_school_settings');
    } finally {
      await ctx.close();
    }
  });
});
