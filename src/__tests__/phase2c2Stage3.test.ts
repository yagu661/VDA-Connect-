// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createExpressApp } from '../../server/createApp';
import { createSeededAuthStore, DEMO_SECONDARY_SCHOOL_ID } from '../../server/authStore';
import { DEMO_SCHOOL } from '../../packages/synthetic-data';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';

function createSmsSpy() {
  const sent: SmsOtpDispatchRequest[] = [];
  const provider: SmsOtpProvider = {
    isConfigured: true,
    providerName: 'Test-SMS-Spy',
    async sendOtp(req) {
      sent.push(req);
      return { status: 'sent', providerName: 'Test-SMS-Spy', providerMessageId: `ref-${sent.length}` };
    },
  };
  return { provider, lastOtp: () => sent[sent.length - 1]?.otpCode || '' };
}

async function startTestServer(store = createSeededAuthStore()) {
  const sms = createSmsSpy();
  const { app } = createExpressApp({ store, smsProvider: sms.provider });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req<T = Record<string, unknown>>(
    path: string,
    opts: { method?: string; body?: unknown; token?: string } = {}
  ) {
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
    const json = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, json };
  }

  return {
    req,
    sms,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

describe('Phase 2C-2 Stage 3 — Parent directory, status suspension, link approval & enriched read-only child context', () => {
  it('supports paginated parent directory without secrets, immediate suspension revocation, pending link approval, and safe academic context', async () => {
    const store = createSeededAuthStore();
    const ctx = await startTestServer(store);
    try {
      const admin = await ctx.req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Admin Stage3',
          email: 'admin.stage3@vda-demo.invalid',
          password: 'AdminPassword2026',
          confirmPassword: 'AdminPassword2026',
        },
      });
      const adminToken = admin.json.accessToken;

      // Setup class, subject, teacher, classTeacher assignment, and student
      const cls = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token: adminToken,
        body: { academicYearId: 'ay-2026-27', gradeName: 'Class X', sectionName: 'Section B' },
      });
      const sub = await ctx.req<{ subject: { id: string } }>('/api/admin/subjects', {
        token: adminToken,
        body: {
          name: 'Physics',
          code: 'PHY10',
          academicYearId: 'ay-2026-27',
          classIds: [cls.json.classSection.id],
        },
      });
      const teacher = await ctx.req<{ staff: { uid: string } }>('/api/admin/staff', {
        token: adminToken,
        body: {
          displayName: 'Dr. Vikram Rao',
          email: 'vikram.stage3@vda-demo.invalid',
          role: 'teacher',
          initialPassword: 'TeacherPassword2026',
        },
      });
      await ctx.req(`/api/admin/teachers/${teacher.json.staff.uid}/assignments`, {
        method: 'PUT',
        token: adminToken,
        body: {
          assignments: [
            {
              classId: cls.json.classSection.id,
              academicYearId: 'ay-2026-27',
              sectionName: 'Section B',
              subjectIds: [sub.json.subject.id],
              isClassTeacher: true,
              isActive: true,
            },
          ],
        },
      });
      const stu = await ctx.req<{ student: { studentId: string } }>('/api/admin/students', {
        token: adminToken,
        body: {
          admissionCode: 'DEMO-STG3-01',
          displayName: 'Kabir Mehta',
          classId: cls.json.classSection.id,
          className: 'Class X',
          sectionName: 'Section B',
          rollNumber: 12,
          academicYear: '2026-27',
          parentMobile: '9000005566',
          parentName: 'Neha Mehta',
          relationship: 'mother',
        },
      });

      // Register parent
      const init = await ctx.req<{ challengeId: string }>('/api/auth/parent/register/initiate', {
        body: { schoolId: DEMO_SCHOOL.id, mobileNumber: '9000005566' },
      });
      const ver = await ctx.req<{ registrationToken: string }>('/api/auth/otp/verify', {
        body: { challengeId: init.json.challengeId, otpCode: ctx.sms.lastOtp() },
      });
      const parentReg = await ctx.req<{ accessToken: string; user: { uid: string } }>(
        '/api/auth/parent/register/complete',
        {
          body: {
            registrationToken: ver.json.registrationToken,
            displayName: 'Neha Mehta',
            password: 'ParentPassword2026',
            confirmPassword: 'ParentPassword2026',
          },
        }
      );
      expect(parentReg.status).toBe(201);
      const parentUid = parentReg.json.user.uid;
      const parentToken = parentReg.json.accessToken;

      // Parent receives safe enriched academic context (classTeacherName + subjects, zero teacher email/uid)
      const childRes = await ctx.req<{
        children: Array<{
          studentId: string;
          classTeacherName?: string;
          subjects?: Array<{ name: string; code: string }>;
        }>;
      }>('/api/parent/children', { token: parentToken });
      expect(childRes.status).toBe(200);
      expect(childRes.json.children[0].classTeacherName).toBe('Dr. Vikram Rao');
      expect(childRes.json.children[0].subjects).toEqual([{ name: 'Physics', code: 'PHY10' }]);
      expect(JSON.stringify(childRes.json)).not.toContain('vikram.stage3@vda-demo.invalid');

      // Parent cannot access admin parent directory
      const parentDenied = await ctx.req('/api/admin/parents', { token: parentToken });
      expect(parentDenied.status).toBe(403);

      // Admin lists parents cleanly without exposing passwordHash or mobileBlindIndex
      const listRes = await ctx.req<{
        parents: Array<{ uid: string; approvedLinkCount: number }>;
      }>('/api/admin/parents', { token: adminToken });
      expect(listRes.status).toBe(200);
      expect(listRes.json.parents.some((p) => p.uid === parentUid)).toBe(true);
      const rawList = JSON.stringify(listRes.json);
      expect(rawList).not.toContain('passwordHash');
      expect(rawList).not.toContain('mobileBlindIndex');

      // Admin cannot query another school's parent directory
      const crossSchool = await ctx.req(`/api/admin/parents?schoolId=${DEMO_SECONDARY_SCHOOL_ID}`, {
        token: adminToken,
      });
      expect(crossSchool.status).toBe(403);

      // Pending link approval flow
      const extraStu = await ctx.req<{ student: { studentId: string } }>('/api/admin/students', {
        token: adminToken,
        body: {
          admissionCode: 'DEMO-STG3-02',
          displayName: 'Ananya Mehta',
          classId: cls.json.classSection.id,
          className: 'Class X',
          sectionName: 'Section B',
          rollNumber: 13,
          academicYear: '2026-27',
          parentMobile: '9000005599',
        },
      });
      const pendingLinkId = `${parentUid}_${extraStu.json.student.studentId}`;
      store.parentChildLinks.set(pendingLinkId, {
        id: pendingLinkId,
        schoolId: DEMO_SCHOOL.id,
        parentId: parentUid,
        parentUid,
        studentId: extraStu.json.student.studentId,
        relationship: 'mother',
        verificationStatus: 'pending_review',
      });

      const detailBefore = await ctx.req<{
        parent: { pendingLinkCount: number };
        linkedStudents: Array<{ linkId: string; verificationStatus: string }>;
      }>(`/api/admin/parents/${parentUid}`, { token: adminToken });
      expect(detailBefore.status).toBe(200);
      expect(detailBefore.json.parent.pendingLinkCount).toBe(1);

      const approveRes = await ctx.req<{ link: { verificationStatus: string } }>(
        `/api/admin/parent-links/${pendingLinkId}/approve`,
        { method: 'PATCH', token: adminToken, body: { note: 'Verified birth certificate in office.' } }
      );
      expect(approveRes.status).toBe(200);
      expect(approveRes.json.link.verificationStatus).toBe('school_approved');

      // Parent now sees both children
      const afterApprove = await ctx.req<{ children: Array<{ studentId: string }> }>(
        '/api/parent/children',
        { token: parentToken }
      );
      expect(afterApprove.json.children).toHaveLength(2);

      // Suspend parent -> active session immediately revoked & re-login blocked
      const suspendRes = await ctx.req<{ parent: { accountStatus: string; isActive: boolean } }>(
        `/api/admin/parents/${parentUid}`,
        {
          method: 'PATCH',
          token: adminToken,
          body: { accountStatus: 'suspended', statusReason: 'Pending mobile re-verification' },
        }
      );
      expect(suspendRes.status).toBe(200);
      expect(suspendRes.json.parent.accountStatus).toBe('suspended');
      expect(suspendRes.json.parent.isActive).toBe(false);

      const staleSession = await ctx.req('/api/parent/children', { token: parentToken });
      expect(staleSession.status).toBe(401);

      const loginBlocked = await ctx.req('/api/auth/login/parent', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          mobileNumber: '9000005566',
          password: 'ParentPassword2026',
        },
      });
      expect(loginBlocked.status).toBe(401);

      // Reactivate parent -> login succeeds again
      const reactivateRes = await ctx.req<{ parent: { accountStatus: string; isActive: boolean } }>(
        `/api/admin/parents/${parentUid}`,
        {
          method: 'PATCH',
          token: adminToken,
          body: { accountStatus: 'active', statusReason: 'Mobile number re-verified at office' },
        }
      );
      expect(reactivateRes.status).toBe(200);
      expect(reactivateRes.json.parent.accountStatus).toBe('active');

      const loginOk = await ctx.req('/api/auth/login/parent', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          mobileNumber: '9000005566',
          password: 'ParentPassword2026',
        },
      });
      expect(loginOk.status).toBe(200);
    } finally {
      await ctx.close();
    }
  });
});
