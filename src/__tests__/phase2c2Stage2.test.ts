// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createExpressApp } from '../../server/createApp';
import { createSeededAuthStore } from '../../server/authStore';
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
  return { provider };
}

async function startTestServer() {
  const store = createSeededAuthStore();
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
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

describe('Phase 2C-2 Stage 2 — Teacher assignment & student-class integrity', () => {
  it('validates active teacher, class/year/section/subject links, archived year lock, and syncs classes.classTeacherUid atomically', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await ctx.req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Admin Stage2',
          email: 'admin.stage2@vda-demo.invalid',
          password: 'AdminPassword2026',
          confirmPassword: 'AdminPassword2026',
        },
      });
      const token = admin.json.accessToken;

      const teacher = await ctx.req<{ staff: { uid: string } }>('/api/admin/staff', {
        token,
        body: {
          displayName: 'Anita Sharma',
          email: 'anita.stage2@vda-demo.invalid',
          role: 'teacher',
          initialPassword: 'TeacherPassword2026',
        },
      });
      expect(teacher.status).toBe(201);
      const teacherUid = teacher.json.staff.uid;

      const clsA = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token,
        body: { academicYearId: 'ay-2026-27', gradeName: 'Class XI', sectionName: 'Section A' },
      });
      const clsB = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token,
        body: { academicYearId: 'ay-2026-27', gradeName: 'Class XI', sectionName: 'Section B' },
      });
      expect(clsA.status).toBe(201);
      expect(clsB.status).toBe(201);

      const subMath = await ctx.req<{ subject: { id: string } }>('/api/admin/subjects', {
        token,
        body: {
          name: 'Applied Mathematics',
          code: 'AMATH11',
          academicYearId: 'ay-2026-27',
          classIds: [clsA.json.classSection.id],
        },
      });
      expect(subMath.status).toBe(201);

      // Duplicate class in payload rejected
      const dupCls = await ctx.req<{ code: string }>(
        `/api/admin/teachers/${teacherUid}/assignments`,
        {
          method: 'PUT',
          token,
          body: {
            assignments: [
              {
                classId: clsA.json.classSection.id,
                academicYearId: 'ay-2026-27',
                sectionName: 'Section A',
                subjectIds: [subMath.json.subject.id],
                isClassTeacher: true,
                isActive: true,
              },
              {
                classId: clsA.json.classSection.id,
                academicYearId: 'ay-2026-27',
                sectionName: 'Section A',
                subjectIds: [],
                isClassTeacher: false,
                isActive: true,
              },
            ],
          },
        }
      );
      expect(dupCls.status).toBe(400);
      expect(dupCls.json.code).toBe('DUPLICATE_CLASS_ASSIGNMENT');

      // Subject mapped to clsA cannot be assigned to clsB
      const subMismatch = await ctx.req<{ code: string }>(
        `/api/admin/teachers/${teacherUid}/assignments`,
        {
          method: 'PUT',
          token,
          body: {
            assignments: [
              {
                classId: clsB.json.classSection.id,
                academicYearId: 'ay-2026-27',
                sectionName: 'Section B',
                subjectIds: [subMath.json.subject.id],
                isClassTeacher: false,
                isActive: true,
              },
            ],
          },
        }
      );
      expect(subMismatch.status).toBe(400);
      expect(subMismatch.json.code).toBe('SUBJECT_CLASS_MISMATCH');

      // Section mismatch rejected
      const secMismatch = await ctx.req<{ code: string }>(
        `/api/admin/teachers/${teacherUid}/assignments`,
        {
          method: 'PUT',
          token,
          body: {
            assignments: [
              {
                classId: clsA.json.classSection.id,
                academicYearId: 'ay-2026-27',
                sectionName: 'Section Z',
                subjectIds: [],
                isClassTeacher: false,
                isActive: true,
              },
            ],
          },
        }
      );
      expect(secMismatch.status).toBe(400);
      expect(secMismatch.json.code).toBe('SECTION_MISMATCH');

      // Valid class-teacher assignment updates classes.classTeacherUid atomically
      const validAssign = await ctx.req(`/api/admin/teachers/${teacherUid}/assignments`, {
        method: 'PUT',
        token,
        body: {
          assignments: [
            {
              classId: clsA.json.classSection.id,
              academicYearId: 'ay-2026-27',
              sectionName: 'Section A',
              subjectIds: [subMath.json.subject.id],
              isClassTeacher: true,
              isActive: true,
            },
          ],
        },
      });
      expect(validAssign.status).toBe(200);

      const classesAfterAssign = await ctx.req<{
        classes: Array<{ id: string; classTeacherUid?: string }>;
      }>('/api/admin/classes', { token });
      expect(
        classesAfterAssign.json.classes.find((c) => c.id === clsA.json.classSection.id)
          ?.classTeacherUid
      ).toBe(teacherUid);

      // Removing assignment clears classTeacherUid on class
      const clearAssign = await ctx.req(`/api/admin/teachers/${teacherUid}/assignments`, {
        method: 'PUT',
        token,
        body: { assignments: [] },
      });
      expect(clearAssign.status).toBe(200);
      const classesAfterClear = await ctx.req<{
        classes: Array<{ id: string; classTeacherUid?: string }>;
      }>('/api/admin/classes', { token });
      expect(
        classesAfterClear.json.classes.find((c) => c.id === clsA.json.classSection.id)
          ?.classTeacherUid
      ).toBeUndefined();

      // Suspended teacher cannot receive new assignments
      await ctx.req(`/api/admin/staff/${teacherUid}`, {
        method: 'PATCH',
        token,
        body: { accountStatus: 'suspended', statusReason: 'Leave of absence' },
      });
      const inactiveAssign = await ctx.req<{ code: string }>(
        `/api/admin/teachers/${teacherUid}/assignments`,
        {
          method: 'PUT',
          token,
          body: {
            assignments: [
              {
                classId: clsA.json.classSection.id,
                academicYearId: 'ay-2026-27',
                sectionName: 'Section A',
                subjectIds: [],
                isClassTeacher: false,
                isActive: true,
              },
            ],
          },
        }
      );
      expect(inactiveAssign.status).toBe(409);
      expect(inactiveAssign.json.code).toBe('TEACHER_INACTIVE');
    } finally {
      await ctx.close();
    }
  });

  it('blocks student placement and bulk reassignment into nonexistent, mismatched, or archived classes/years', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await ctx.req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Admin Placement',
          email: 'admin.placement@vda-demo.invalid',
          password: 'AdminPassword2026',
          confirmPassword: 'AdminPassword2026',
        },
      });
      const token = admin.json.accessToken;

      // Create an archived year and class inside it
      const yr = await ctx.req<{ academicYear: { id: string } }>('/api/admin/academic-years', {
        token,
        body: { label: '2024-25', startDateIso: '2024-04-01', endDateIso: '2025-03-31' },
      });
      expect(yr.status).toBe(201);
      const oldCls = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token,
        body: { academicYearId: yr.json.academicYear.id, gradeName: 'Class V', sectionName: 'Section B' },
      });
      expect(oldCls.status).toBe(201);
      const arch = await ctx.req(`/api/admin/academic-years/${yr.json.academicYear.id}`, {
        method: 'PATCH',
        token,
        body: { status: 'archived' },
      });
      expect(arch.status).toBe(200);

      // Cannot create student into archived year
      const archCreate = await ctx.req<{ code: string }>('/api/admin/students', {
        token,
        body: {
          admissionCode: 'DEMO-ARCH-01',
          displayName: 'Archived Student',
          classId: oldCls.json.classSection.id,
          className: 'Class V',
          sectionName: 'Section B',
          rollNumber: 1,
          academicYear: '2024-25',
          parentMobile: '9000003344',
        },
      });
      expect(archCreate.status).toBe(409);
      expect(archCreate.json.code).toBe('ACADEMIC_YEAR_ARCHIVED');

      // Cannot create student into nonexistent explicit classId
      const missingCls = await ctx.req<{ code: string }>('/api/admin/students', {
        token,
        body: {
          admissionCode: 'DEMO-MISS-01',
          displayName: 'Missing Class Student',
          classId: 'cls-does-not-exist',
          className: 'Class XII',
          sectionName: 'Section Z',
          rollNumber: 1,
          academicYear: '2026-27',
          parentMobile: '9000003345',
        },
      });
      expect(missingCls.status).toBe(404);
      expect(missingCls.json.code).toBe('CLASS_NOT_FOUND');

      // Create valid active class + student
      const activeCls = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token,
        body: { academicYearId: 'ay-2026-27', gradeName: 'Class VII', sectionName: 'Section B' },
      });
      const stu = await ctx.req<{ student: { studentId: string } }>('/api/admin/students', {
        token,
        body: {
          admissionCode: 'DEMO-OK-01',
          displayName: 'Valid Student',
          classId: activeCls.json.classSection.id,
          className: 'Class VII',
          sectionName: 'Section B',
          rollNumber: 1,
          academicYear: '2026-27',
          parentMobile: '9000003346',
        },
      });
      expect(stu.status).toBe(201);

      // Cannot bulk reassign into missing or archived class
      const badReassign = await ctx.req<{ code: string }>('/api/admin/students/reassign-class', {
        token,
        body: {
          studentIds: [stu.json.student.studentId],
          targetClassId: 'cls-missing',
          targetClassName: 'Class VII',
          targetSectionName: 'Section B',
          targetAcademicYear: '2026-27',
          reason: 'Invalid move test',
        },
      });
      expect(badReassign.status).toBe(404);
      expect(badReassign.json.code).toBe('CLASS_NOT_FOUND');

      const archReassign = await ctx.req<{ code: string }>('/api/admin/students/reassign-class', {
        token,
        body: {
          studentIds: [stu.json.student.studentId],
          targetClassId: oldCls.json.classSection.id,
          targetClassName: 'Class V',
          targetSectionName: 'Section B',
          targetAcademicYear: '2024-25',
          reason: 'Invalid archived move',
        },
      });
      expect(archReassign.status).toBe(409);
      expect(archReassign.json.code).toBe('ACADEMIC_YEAR_ARCHIVED');
    } finally {
      await ctx.close();
    }
  });
});
