// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createExpressApp } from '../../server/createApp';
import { createSeededAuthStore, DEMO_SECONDARY_SCHOOL_ID } from '../../server/authStore';
import { DEMO_SCHOOL } from '../../packages/synthetic-data';
import { ROLE_PERMISSION_MATRIX } from '../../packages/business-logic';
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

describe('Phase 2C-2 Stage 4 — Authorization matrix & strictly scoped teacher workspace', () => {
  it('enforces read-only teacher workspace isolation, sanitizes student roster rows, and aligns permission matrix', async () => {
    const store = createSeededAuthStore();
    const ctx = await startTestServer(store);
    try {
      // Static permission matrix sanity check
      expect(ROLE_PERMISSION_MATRIX.student).toEqual([]);
      expect(ROLE_PERMISSION_MATRIX.teacher).toContain('view_teacher_workspace');
      expect(ROLE_PERMISSION_MATRIX.teacher).toContain('view_assigned_class_roster');

      // Bootstrap admin in primary school
      const admin = await ctx.req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Admin Stage4',
          email: 'admin.stage4@vda-demo.invalid',
          password: 'AdminPassword2026',
          confirmPassword: 'AdminPassword2026',
        },
      });
      const adminToken = admin.json.accessToken;

      // Bootstrap admin in secondary school for cross-school isolation tests
      const otherAdmin = await ctx.req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
        body: {
          schoolId: DEMO_SECONDARY_SCHOOL_ID,
          displayName: 'Other Admin Stage4',
          email: 'other.admin.stage4@vda-demo.invalid',
          password: 'OtherAdminPassword2026',
          confirmPassword: 'OtherAdminPassword2026',
        },
      });
      const otherAdminToken = otherAdmin.json.accessToken;

      // Permissions matrix API reflects updated matrix
      const matrixRes = await ctx.req<{ matrix: Record<string, string[]> }>(
        '/api/admin/roles/permissions',
        { token: adminToken }
      );
      expect(matrixRes.status).toBe(200);
      expect(matrixRes.json.matrix.student).toEqual([]);
      expect(matrixRes.json.matrix.teacher).toContain('view_teacher_workspace');
      expect(matrixRes.json.matrix.teacher).toContain('view_assigned_class_roster');

      // Create 2 classes in primary school (assigned + unassigned) and 1 inactive-assignment class
      const clsAssigned = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token: adminToken,
        body: { academicYearId: 'ay-2026-27', gradeName: 'Class XI', sectionName: 'Section C' },
      });
      expect(clsAssigned.status).toBe(201);
      const clsUnassigned = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token: adminToken,
        body: { academicYearId: 'ay-2026-27', gradeName: 'Class XI', sectionName: 'Section D' },
      });
      expect(clsUnassigned.status).toBe(201);
      const clsInactiveAssign = await ctx.req<{ classSection: { id: string } }>(
        '/api/admin/classes',
        {
          token: adminToken,
          body: { academicYearId: 'ay-2026-27', gradeName: 'Class XII', sectionName: 'Section C' },
        }
      );
      expect(clsInactiveAssign.status).toBe(201);

      // Create class in secondary school
      const otherYear = await ctx.req<{ academicYear: { id: string } }>(
        '/api/admin/academic-years',
        {
          token: otherAdminToken,
          body: {
            schoolId: DEMO_SECONDARY_SCHOOL_ID,
            label: '2026-27',
            startDateIso: '2026-04-01',
            endDateIso: '2027-03-31',
          },
        }
      );
      const clsOtherSchool = await ctx.req<{ classSection: { id: string } }>(
        '/api/admin/classes',
        {
          token: otherAdminToken,
          body: {
            schoolId: DEMO_SECONDARY_SCHOOL_ID,
            academicYearId: otherYear.json.academicYear.id,
            gradeName: 'Class XI',
            sectionName: 'Section E',
          },
        }
      );
      expect(clsOtherSchool.status).toBe(201);

      // Create subject in primary school
      const subj = await ctx.req<{ subject: { id: string } }>('/api/admin/subjects', {
        token: adminToken,
        body: {
          name: 'Mathematics',
          code: 'MAT09',
          academicYearId: 'ay-2026-27',
          classIds: [clsAssigned.json.classSection.id, clsInactiveAssign.json.classSection.id],
        },
      });

      // Create teacher and accountant
      const teacherCreated = await ctx.req<{ staff: { uid: string } }>('/api/admin/staff', {
        token: adminToken,
        body: {
          displayName: 'Meera Joshi',
          email: 'meera.stage4@vda-demo.invalid',
          role: 'teacher',
          employeeCode: 'TCH-401',
          department: 'Mathematics',
          qualification: 'M.Sc., B.Ed.',
          initialPassword: 'TeacherPassword2026',
        },
      });
      await ctx.req('/api/admin/staff', {
        token: adminToken,
        body: {
          displayName: 'Suresh Accountant',
          email: 'acct.stage4@vda-demo.invalid',
          role: 'accountant',
          initialPassword: 'AccountantPassword2026',
        },
      });

      // Assign teacher: 1 active class, 1 inactive class
      const assignRes = await ctx.req(`/api/admin/teachers/${teacherCreated.json.staff.uid}/assignments`, {
        method: 'PUT',
        token: adminToken,
        body: {
          assignments: [
            {
              classId: clsAssigned.json.classSection.id,
              academicYearId: 'ay-2026-27',
              sectionName: 'Section C',
              subjectIds: [subj.json.subject.id],
              isClassTeacher: true,
              isActive: true,
            },
            {
              classId: clsInactiveAssign.json.classSection.id,
              academicYearId: 'ay-2026-27',
              sectionName: 'Section C',
              subjectIds: [subj.json.subject.id],
              isClassTeacher: false,
              isActive: false,
            },
          ],
        },
      });
      expect(assignRes.status).toBe(200);

      // Enroll 2 active students in assigned class + 1 in unassigned class
      const s1 = await ctx.req('/api/admin/students', {
        token: adminToken,
        body: {
          admissionCode: 'STG4-001',
          displayName: 'Aarav Sharma',
          classId: clsAssigned.json.classSection.id,
          className: 'Class XI',
          sectionName: 'Section C',
          rollNumber: 1,
          academicYear: '2026-27',
          parentMobile: '9000007701',
          parentName: 'Rohan Sharma',
          relationship: 'father',
        },
      });
      expect(s1.status).toBe(201);
      const s2 = await ctx.req('/api/admin/students', {
        token: adminToken,
        body: {
          admissionCode: 'STG4-002',
          displayName: 'Diya Verma',
          classId: clsAssigned.json.classSection.id,
          className: 'Class XI',
          sectionName: 'Section C',
          rollNumber: 2,
          academicYear: '2026-27',
          parentMobile: '9000007702',
          parentName: 'Priya Verma',
          relationship: 'mother',
        },
      });
      expect(s2.status).toBe(201);
      const s3 = await ctx.req('/api/admin/students', {
        token: adminToken,
        body: {
          admissionCode: 'STG4-999',
          displayName: 'Secret Other Class Student',
          classId: clsUnassigned.json.classSection.id,
          className: 'Class XI',
          sectionName: 'Section D',
          rollNumber: 1,
          academicYear: '2026-27',
          parentMobile: '9000007799',
          parentName: 'Hidden Parent',
        },
      });
      expect(s3.status).toBe(201);

      // Log in as teacher, accountant, and parent
      const teacherLogin = await ctx.req<{ accessToken: string }>('/api/auth/login/staff', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          email: 'meera.stage4@vda-demo.invalid',
          password: 'TeacherPassword2026',
        },
      });
      expect(teacherLogin.status).toBe(200);
      const teacherToken = teacherLogin.json.accessToken;

      const acctLogin = await ctx.req<{ accessToken: string }>('/api/auth/login/staff', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          email: 'acct.stage4@vda-demo.invalid',
          password: 'AccountantPassword2026',
        },
      });
      expect(acctLogin.status).toBe(200);
      const acctToken = acctLogin.json.accessToken;

      const pInit = await ctx.req<{ challengeId: string }>('/api/auth/parent/register/initiate', {
        body: { schoolId: DEMO_SCHOOL.id, mobileNumber: '9000007701' },
      });
      const pVer = await ctx.req<{ registrationToken: string }>('/api/auth/otp/verify', {
        body: { challengeId: pInit.json.challengeId, otpCode: ctx.sms.lastOtp() },
      });
      const pReg = await ctx.req<{ accessToken: string }>('/api/auth/parent/register/complete', {
        body: {
          registrationToken: pVer.json.registrationToken,
          displayName: 'Rohan Sharma',
          password: 'ParentPassword2026',
          confirmPassword: 'ParentPassword2026',
        },
      });
      expect(pReg.status).toBe(201);
      const parentToken = pReg.json.accessToken;

      // 1) Teacher sees own profile with active count = 1 (inactive excluded)
      const profRes = await ctx.req<{
        profile: {
          displayName: string;
          employeeCode?: string;
          activeAssignmentCount: number;
          schoolId: string;
        };
      }>('/api/teacher/me/profile', { token: teacherToken });
      expect(profRes.status).toBe(200);
      expect(profRes.json.profile.displayName).toBe('Meera Joshi');
      expect(profRes.json.profile.employeeCode).toBe('TCH-401');
      expect(profRes.json.profile.activeAssignmentCount).toBe(1);
      expect(profRes.json.profile.schoolId).toBe(DEMO_SCHOOL.id);

      // 2) Teacher sees ONLY active assignment
      const listAssign = await ctx.req<{
        assignments: Array<{
          classId: string;
          isClassTeacher: boolean;
          activeStudentCount: number;
          subjects: Array<{ code: string; name: string }>;
        }>;
      }>('/api/teacher/me/assignments', { token: teacherToken });
      expect(listAssign.status).toBe(200);
      expect(listAssign.json.assignments).toHaveLength(1);
      expect(listAssign.json.assignments[0].classId).toBe(clsAssigned.json.classSection.id);
      expect(listAssign.json.assignments[0].isClassTeacher).toBe(true);
      expect(listAssign.json.assignments[0].activeStudentCount).toBe(2);
      expect(listAssign.json.assignments[0].subjects[0].code).toBe('MAT09');

      // 3) Teacher reads assigned class detail & paginated roster without ANY sensitive fields
      const detailRes = await ctx.req<{
        classDetail: { classId: string; activeStudentCount: number; isClassTeacher: boolean };
      }>(`/api/teacher/classes/${clsAssigned.json.classSection.id}`, { token: teacherToken });
      expect(detailRes.status).toBe(200);
      expect(detailRes.json.classDetail.classId).toBe(clsAssigned.json.classSection.id);
      expect(detailRes.json.classDetail.activeStudentCount).toBe(2);

      const page1 = await ctx.req<{
        students: Array<Record<string, unknown>>;
        nextCursor: string | null;
        hasMore: boolean;
      }>(`/api/teacher/classes/${clsAssigned.json.classSection.id}/students?limit=1`, {
        token: teacherToken,
      });
      expect(page1.status).toBe(200);
      expect(page1.json.students).toHaveLength(1);
      expect(page1.json.hasMore).toBe(true);
      expect(page1.json.nextCursor).toBeTruthy();

      const rawPage1 = JSON.stringify(page1.json);
      for (const forbidden of [
        'parentMobileMasked',
        'parentMobileBlindIndex',
        'parentName',
        'userId',
        'exitReason',
        'lastCorrectionReason',
        'passwordHash',
        '9000007701',
        'Rohan Sharma',
      ]) {
        expect(rawPage1).not.toContain(forbidden);
      }

      const page2 = await ctx.req<{
        students: Array<Record<string, unknown>>;
        hasMore: boolean;
      }>(
        `/api/teacher/classes/${clsAssigned.json.classSection.id}/students?limit=1&cursor=${encodeURIComponent(
          page1.json.nextCursor!
        )}`,
        { token: teacherToken }
      );
      expect(page2.status).toBe(200);
      expect(page2.json.students).toHaveLength(1);
      expect(page2.json.hasMore).toBe(false);
      expect(page2.json.students[0].studentId).not.toBe(page1.json.students[0].studentId);

      // 4) Teacher DENIED on inactive assignment, unassigned class, and cross-school class
      for (const forbiddenClassId of [
        clsInactiveAssign.json.classSection.id,
        clsUnassigned.json.classSection.id,
        clsOtherSchool.json.classSection.id,
      ]) {
        const dRes = await ctx.req<{ code: string }>(`/api/teacher/classes/${forbiddenClassId}`, {
          token: teacherToken,
        });
        expect(dRes.status).toBe(403);
        expect(dRes.json.code).toBe('CLASS_ACCESS_DENIED');

        const sRes = await ctx.req<{ code: string }>(
          `/api/teacher/classes/${forbiddenClassId}/students`,
          { token: teacherToken }
        );
        expect(sRes.status).toBe(403);
        expect(sRes.json.code).toBe('CLASS_ACCESS_DENIED');
      }

      // 5) Teacher DENIED on admin endpoints
      for (const adminPath of ['/api/admin/students', '/api/admin/parents', '/api/admin/staff']) {
        const res = await ctx.req(adminPath, { token: teacherToken });
        expect(res.status).toBe(403);
      }

      // 6) Non-teacher roles (parent, school_admin, accountant) DENIED on /api/teacher/*
      for (const nonTeacherToken of [parentToken, adminToken, acctToken]) {
        for (const teacherPath of [
          '/api/teacher/me/profile',
          '/api/teacher/me/assignments',
          `/api/teacher/classes/${clsAssigned.json.classSection.id}`,
          `/api/teacher/classes/${clsAssigned.json.classSection.id}/students`,
        ]) {
          const res = await ctx.req<{ code: string }>(teacherPath, { token: nonTeacherToken });
          expect(res.status).toBe(403);
          expect(res.json.code).toBe('TEACHER_ONLY');
        }
      }
    } finally {
      await ctx.close();
    }
  });
});
