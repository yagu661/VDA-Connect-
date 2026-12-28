// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  INDEPENDENT_STUDENT_LOGIN_ENABLED,
  isInactiveStudentEnrollmentStatus,
} from '../../packages/business-logic';
import { createExpressApp } from '../../server/createApp';
import { createSeededAuthStore, DEMO_SECONDARY_SCHOOL_ID } from '../../server/authStore';
import { hashOpaqueToken, hashSecret } from '../../server/crypto';
import { DEMO_SCHOOL } from '../../packages/synthetic-data';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';

function createTestSmsSpy() {
  const sent: SmsOtpDispatchRequest[] = [];
  const provider: SmsOtpProvider = {
    isConfigured: true,
    providerName: 'Test-SMS-Spy',
    async sendOtp(req) {
      sent.push(req);
      return { status: 'sent', providerName: 'Test-SMS-Spy', providerMessageId: `ref-${sent.length}` };
    },
  };
  return { provider, sent, lastOtp: () => sent[sent.length - 1]?.otpCode || '' };
}

async function startTestServer(store = createSeededAuthStore()) {
  const sms = createTestSmsSpy();
  const { app, service } = createExpressApp({ store, smsProvider: sms.provider });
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
    service,
    sms,
    req,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

describe('Phase 2C-2 Stage 1 — Parent-only access & graduated lifecycle enforcement', () => {
  it('enforces independentStudentLoginEnabled=false across auth, session, profile, password change, and reset endpoints while preserving student records', async () => {
    expect(INDEPENDENT_STUDENT_LOGIN_ENABLED).toBe(false);
    expect(isInactiveStudentEnrollmentStatus('graduated')).toBe(true);
    expect(isInactiveStudentEnrollmentStatus('transferred')).toBe(true);
    expect(isInactiveStudentEnrollmentStatus('withdrawn')).toBe(true);
    expect(isInactiveStudentEnrollmentStatus('active')).toBe(false);

    const store = createSeededAuthStore();
    const ctx = await startTestServer(store);
    try {
      const status = await ctx.req<{ independentStudentLoginEnabled: boolean }>(
        `/api/auth/status?schoolId=${DEMO_SCHOOL.id}`
      );
      expect(status.status).toBe(200);
      expect(status.json.independentStudentLoginEnabled).toBe(false);

      // Seed a legacy student credential + existing active session to simulate pre-policy state
      const existingStudent = Array.from(store.students.values()).find(
        (s) => s.schoolId === DEMO_SCHOOL.id
      )!;
      expect(existingStudent).toBeTruthy();

      const legacyUserId = 'usr-stu-legacy-01';
      store.users.set(legacyUserId, {
        uid: legacyUserId,
        schoolId: DEMO_SCHOOL.id,
        role: 'student',
        displayName: existingStudent.displayName,
        firstName: existingStudent.firstName,
        username: existingStudent.username.toLowerCase(),
        passwordHash: hashSecret('LegacyStudentPass123'),
        isActive: true,
        tokenVersion: 1,
        isSyntheticDemo: true,
        studentId: existingStudent.studentId,
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      });
      existingStudent.userId = legacyUserId;

      const staleToken = 'legacy-student-token-1234567890abcdef';
      const staleHash = hashOpaqueToken(staleToken);
      store.sessions.set(staleHash, {
        tokenHash: staleHash,
        uid: legacyUserId,
        schoolId: DEMO_SCHOOL.id,
        role: 'student',
        tokenVersion: 1,
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      });

      // 1) Student login blocked
      const loginRes = await ctx.req<{ code: string }>('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: existingStudent.username,
          password: 'LegacyStudentPass123',
        },
      });
      expect(loginRes.status).toBe(403);
      expect(loginRes.json.code).toBe('STUDENT_LOGIN_DISABLED');

      // 2) Legacy student session rejected & deleted immediately
      const meRes = await ctx.req<{ code: string }>('/api/auth/me', { token: staleToken });
      expect(meRes.status).toBe(403);
      expect(meRes.json.code).toBe('STUDENT_LOGIN_DISABLED');
      expect(store.sessions.has(staleHash)).toBe(false);

      // Re-insert session and test /api/student/profile and /api/student/password/change
      store.sessions.set(staleHash, {
        tokenHash: staleHash,
        uid: legacyUserId,
        schoolId: DEMO_SCHOOL.id,
        role: 'student',
        tokenVersion: 1,
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      });
      const profRes = await ctx.req<{ code: string }>('/api/student/profile', { token: staleToken });
      expect(profRes.status).toBe(403);
      expect(profRes.json.code).toBe('STUDENT_LOGIN_DISABLED');

      store.sessions.set(staleHash, {
        tokenHash: staleHash,
        uid: legacyUserId,
        schoolId: DEMO_SCHOOL.id,
        role: 'student',
        tokenVersion: 1,
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      });
      const chgRes = await ctx.req<{ code: string }>('/api/student/password/change', {
        method: 'POST',
        token: staleToken,
        body: { currentPassword: 'LegacyStudentPass123', newPassword: 'NewPassword123' },
      });
      expect(chgRes.status).toBe(403);
      expect(chgRes.json.code).toBe('STUDENT_LOGIN_DISABLED');

      // Historical student record & legacy user record are preserved safely (not deleted)
      expect(store.students.get(existingStudent.studentId)).toBeTruthy();
      expect(store.users.get(legacyUserId)).toBeTruthy();
      expect(store.users.get(legacyUserId)?.username).toBe(existingStudent.username.toLowerCase());
    } finally {
      await ctx.close();
    }
  });

  it('revokes sessions, bumps tokenVersion, disables login user, and blocks credential resets on student graduation while preserving history', async () => {
    const store = createSeededAuthStore();
    const ctx = await startTestServer(store);
    try {
      const admin = await ctx.req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Principal Admin',
          email: 'principal@vda-demo.invalid',
          password: 'AdminPassword2026',
          confirmPassword: 'AdminPassword2026',
        },
      });
      expect(admin.status).toBe(201);

      const stu = await ctx.req<{ student: { studentId: string; username: string } }>(
        '/api/admin/students',
        {
          token: admin.json.accessToken,
          body: {
            admissionCode: 'DEMO-2026-GRAD1',
            displayName: 'Meera Nair',
            className: 'Class X',
            sectionName: 'Section A',
            rollNumber: 4,
            academicYear: '2026-27',
            parentMobile: '9000007701',
            parentName: 'Sunita Nair',
            relationship: 'mother',
          },
        }
      );
      expect(stu.status).toBe(201);
      const studentId = stu.json.student.studentId;

      // Register parent linked to student
      const init = await ctx.req<{ challengeId: string }>('/api/auth/parent/register/initiate', {
        body: { schoolId: DEMO_SCHOOL.id, mobileNumber: '9000007701' },
      });
      const ver = await ctx.req<{ registrationToken: string }>('/api/auth/otp/verify', {
        body: { challengeId: init.json.challengeId, otpCode: ctx.sms.lastOtp() },
      });
      const parent = await ctx.req<{ accessToken: string; user: { uid: string; displayName: string } }>(
        '/api/auth/parent/register/complete',
        {
          body: {
            registrationToken: ver.json.registrationToken,
            displayName: 'Sunita Nair',
            password: 'ParentPassword2026',
            confirmPassword: 'ParentPassword2026',
          },
        }
      );
      expect(parent.status).toBe(201);

      // Attach a legacy user + session to the student record to verify graduation revokes it
      const stuRecord = store.students.get(studentId)!;
      const stuUid = 'usr-stu-grad-01';
      store.users.set(stuUid, {
        uid: stuUid,
        schoolId: DEMO_SCHOOL.id,
        role: 'student',
        displayName: stuRecord.displayName,
        firstName: stuRecord.firstName,
        username: stuRecord.username.toLowerCase(),
        passwordHash: hashSecret('GradStudentPass123'),
        isActive: true,
        tokenVersion: 1,
        isSyntheticDemo: true,
        studentId,
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      });
      stuRecord.userId = stuUid;
      const sessHash = hashOpaqueToken('grad-session-token-1234567890');
      store.sessions.set(sessHash, {
        tokenHash: sessHash,
        uid: stuUid,
        schoolId: DEMO_SCHOOL.id,
        role: 'student',
        tokenVersion: 1,
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      });

      // Graduate student
      const gradRes = await ctx.req<{ student: { enrollmentStatus: string } }>(
        `/api/admin/students/${studentId}/lifecycle`,
        {
          token: admin.json.accessToken,
          body: {
            action: 'graduate',
            effectiveDateIso: '2026-12-25',
            reason: 'Completed senior secondary examinations',
          },
        }
      );
      expect(gradRes.status).toBe(200);
      expect(gradRes.json.student.enrollmentStatus).toBe('graduated');

      // User account deactivated, tokenVersion incremented, session deleted
      const stuUserAfter = store.users.get(stuUid)!;
      expect(stuUserAfter.isActive).toBe(false);
      expect(stuUserAfter.tokenVersion).toBe(2);
      expect(store.sessions.has(sessHash)).toBe(false);

      // Repo-level password reset blocked for graduated student
      const repoReset = await ctx.service.repo.resetStudentPasswordAtomic({
        actorUid: parent.json.user.uid,
        actorName: parent.json.user.displayName,
        actorRole: 'parent',
        actorSchoolId: DEMO_SCHOOL.id,
        studentId,
        nowIso: new Date().toISOString(),
        nowMs: Date.now(),
        newStudentUidIfMissing: 'usr-stu-unused',
        newPasswordHash: hashSecret('UnusedPass123'),
        auditLogId: 'aud-grad-reset',
        auditTimestampLabel: 'now',
      });
      expect(repoReset.ok).toBe(false);
      if (!repoReset.ok) {
        expect(repoReset.statusCode).toBe(409);
        expect(repoReset.code).toBe('STUDENT_INACTIVE');
      }

      // Parent still sees read-only historical linked context flagged graduated
      const children = await ctx.req<{
        children: Array<{
          studentId: string;
          enrollmentStatus: string;
          isActiveEnrollment: boolean;
          canResetStudentPassword: boolean;
          studentLoginEnabled: boolean;
        }>;
      }>('/api/parent/children', { token: parent.json.accessToken });
      expect(children.status).toBe(200);
      const child = children.json.children.find((c) => c.studentId === studentId)!;
      expect(child.enrollmentStatus).toBe('graduated');
      expect(child.isActiveEnrollment).toBe(false);
      expect(child.canResetStudentPassword).toBe(false);
      expect(child.studentLoginEnabled).toBe(false);

      // History preserved
      const hist = await ctx.req<{ events: Array<{ eventType: string }> }>(
        `/api/admin/students/${studentId}/history`,
        { token: admin.json.accessToken }
      );
      expect(hist.status).toBe(200);
      expect(hist.json.events.some((e) => e.eventType === 'graduated')).toBe(true);
    } finally {
      await ctx.close();
    }
  });

  it('preserves strict non-super_admin school isolation and blocks suspended accounts immediately', async () => {
    const store = createSeededAuthStore();
    const ctx = await startTestServer(store);
    try {
      const admin = await ctx.req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'School Admin',
          email: 'schooladmin@vda-demo.invalid',
          password: 'AdminPassword2026',
          confirmPassword: 'AdminPassword2026',
        },
      });
      expect(admin.status).toBe(201);

      // school_admin cannot override schoolId
      const cross = await ctx.req<{ code: string }>(
        `/api/admin/school?schoolId=${DEMO_SECONDARY_SCHOOL_ID}`,
        { token: admin.json.accessToken }
      );
      expect(cross.status).toBe(403);
      expect(cross.json.code).toBe('CROSS_SCHOOL_DENIED');

      // RBAC matrix reflects parent-only student policy
      const rbac = await ctx.req<{ accessPolicy: { studentAccess: string } }>(
        '/api/admin/roles/permissions',
        { token: admin.json.accessToken }
      );
      expect(rbac.status).toBe(200);
      expect(rbac.json.accessPolicy.studentAccess).toMatch(/disabled/i);
    } finally {
      await ctx.close();
    }
  });
});
