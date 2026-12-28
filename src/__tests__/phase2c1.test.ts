// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createExpressApp } from '../../server/createApp';
import { createSeededAuthStore, DEMO_SECONDARY_SCHOOL_ID } from '../../server/authStore';
import { InMemoryAuthRepository } from '../../server/inMemoryAuthRepository';
import { generateVdaStudentUsername } from '../../server/crypto';
import { isValidVdaStudentUsername, VDA_STUDENT_USERNAME_REGEX } from '@packages/business-logic';
import { DEMO_SCHOOL } from '@packages/synthetic-data';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';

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
  return { provider, lastOtp: () => sent[sent.length - 1]?.otpCode };
}

async function startTestServer(customRepo?: InMemoryAuthRepository) {
  const store = createSeededAuthStore();
  const sms = createSmsSpy();
  const { app, service } = createExpressApp({
    store,
    repository: customRepo,
    smsProvider: sms.provider,
  });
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

  const close = () =>
    new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return { store, sms, service, req, close };
}

async function bootstrapAdmin(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  schoolId = DEMO_SCHOOL.id
) {
  const res = await req<{ accessToken: string; user: { uid: string } }>(
    '/api/auth/bootstrap-admin',
    {
      body: {
        schoolId,
        displayName: 'Phase 2C-1 Admin',
        email: 'admin@vda-demo.invalid',
        password: 'AdminPassword123',
        confirmPassword: 'AdminPassword123',
      },
    }
  );
  expect(res.status).toBe(201);
  return { token: res.json.accessToken, uid: res.json.user.uid };
}

describe('Phase 2C-1 — Permanent VDA-XXXXXX Usernames, Branding, Subject Associations & Year Locks', () => {
  it('generates collision-free, non-ambiguous CSPRNG VDA-XXXXXX student usernames and rejects ambiguous chars', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const id = generateVdaStudentUsername();
      expect(id).toMatch(VDA_STUDENT_USERNAME_REGEX);
      expect(isValidVdaStudentUsername(id)).toBe(true);
      expect(id).not.toMatch(/[IO01]/);
      generated.add(id);
    }
    expect(generated.size).toBe(200);
    expect(isValidVdaStudentUsername('VDA-R7K291')).toBe(false); // contains ambiguous '1'
    expect(isValidVdaStudentUsername('VDA-O0I123')).toBe(false);
    expect(isValidVdaStudentUsername('VDA-R7K293')).toBe(true);
  });

  it('assigns distinct permanent VDA-XXXXXX usernames across duplicate names, retries on collision, enforces immutability, and supports case-insensitive login', async () => {
    const store = createSeededAuthStore();
    let forcedCollisions = 0;
    const baseRepo = new InMemoryAuthRepository({ store });
    const originalCreate = baseRepo.createStudentAtomic.bind(baseRepo);
    baseRepo.createStudentAtomic = async (input) => {
      if (forcedCollisions === 0) {
        forcedCollisions += 1;
        return {
          ok: false,
          code: 'DUPLICATE_USERNAME',
          statusCode: 409,
          message: 'Simulated concurrent lock collision',
        };
      }
      return originalCreate(input);
    };

    const ctx = await startTestServer(baseRepo);
    try {
      const admin = await bootstrapAdmin(ctx.req);

      // Create two students with identical full names — must get distinct VDA-XXXXXX usernames
      const s1 = await ctx.req<{ student: { studentId: string; username: string; admissionCode: string } }>(
        '/api/admin/students',
        {
          token: admin.token,
          body: {
            admissionCode: 'ADM-2C1-001',
            displayName: 'Rohan Das',
            className: 'Class VIII',
            sectionName: 'Section A',
            rollNumber: 1,
            academicYear: '2026-27',
            parentMobile: '9111122233',
            parentName: 'Parent One',
            relationship: 'father',
          },
        }
      );
      expect(s1.status).toBe(201);
      expect(forcedCollisions).toBe(1); // Verified collision retry occurred without failing request
      expect(s1.json.student.username).toMatch(VDA_STUDENT_USERNAME_REGEX);

      const s2 = await ctx.req<{ student: { studentId: string; username: string } }>(
        '/api/admin/students',
        {
          token: admin.token,
          body: {
            admissionCode: 'ADM-2C1-002',
            displayName: 'Rohan Das',
            className: 'Class VIII',
            sectionName: 'Section A',
            rollNumber: 2,
            academicYear: '2026-27',
            parentMobile: '9111122234',
            parentName: 'Parent Two',
            relationship: 'mother',
          },
        }
      );
      expect(s2.status).toBe(201);
      expect(s2.json.student.username).toMatch(VDA_STUDENT_USERNAME_REGEX);
      expect(s2.json.student.username).not.toBe(s1.json.student.username);

      // Bulk CSV import with duplicate names must also assign unique VDA-XXXXXX IDs
      const csv = [
        'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear',
        'ADM-IMP-101,Rohan Das,Class VII,Section A,10,9222233344,2026-27',
        'ADM-IMP-102,Rohan Das,Class VII,Section A,11,9222233345,2026-27',
      ].join('\n');
      const fileBase64 = Buffer.from(csv, 'utf8').toString('base64');

      const val = await ctx.req<{ canCommit: boolean; previewRows: Array<{ generatedUsername: string }> }>(
        '/api/admin/students/import/validate',
        {
          token: admin.token,
          body: { schoolId: DEMO_SCHOOL.id, academicYear: '2026-27', fileName: 'dup.csv', fileBase64 },
        }
      );
      expect(val.status).toBe(200);
      expect(val.json.canCommit).toBe(true);
      for (const r of val.json.previewRows) {
        expect(r.generatedUsername).toMatch(VDA_STUDENT_USERNAME_REGEX);
      }

      const com = await ctx.req<{ provisionedStudents: Array<{ username: string }> }>(
        '/api/admin/students/import/commit',
        {
          token: admin.token,
          body: { schoolId: DEMO_SCHOOL.id, academicYear: '2026-27', fileName: 'dup.csv', fileBase64 },
        }
      );
      expect(com.status).toBe(201);
      expect(com.json.provisionedStudents.length).toBe(2);
      const allIds = new Set([
        s1.json.student.username,
        s2.json.student.username,
        ...com.json.provisionedStudents.map((p) => p.username),
      ]);
      expect(allIds.size).toBe(4);
      for (const id of allIds) expect(id).toMatch(VDA_STUDENT_USERNAME_REGEX);

      // Username immutability: attempting to mutate username returns 400 USERNAME_IMMUTABLE
      const mutRes = await ctx.req<{ code: string }>(
        `/api/admin/students/${s1.json.student.studentId}`,
        {
          method: 'PATCH',
          token: admin.token,
          body: {
            username: 'VDA-ZZZZZZ',
            correctionReason: 'Attempting unauthorized rename',
          },
        }
      );
      expect(mutRes.status).toBe(400);
      expect(mutRes.json.code).toBe('USERNAME_IMMUTABLE');

      // Editing display name keeps username permanently unchanged
      const editName = await ctx.req<{ student: { username: string; displayName: string } }>(
        `/api/admin/students/${s1.json.student.studentId}`,
        {
          method: 'PATCH',
          token: admin.token,
          body: {
            displayName: 'Rohan Kumar Das',
            correctionReason: 'Middle name correction from register',
          },
        }
      );
      expect(editName.status).toBe(200);
      expect(editName.json.student.username).toBe(s1.json.student.username);
      expect(editName.json.student.displayName).toBe('Rohan Kumar Das');

      // Register parent for s1, issue password, and verify case-insensitive login (UPPER & lower)
      const pInit = await ctx.req<{ challengeId: string }>('/api/auth/parent/register/initiate', {
        body: { schoolId: DEMO_SCHOOL.id, mobileNumber: '9111122233' },
      });
      const pVer = await ctx.req<{ registrationToken: string }>('/api/auth/otp/verify', {
        body: { challengeId: pInit.json.challengeId, otpCode: ctx.sms.lastOtp() },
      });
      const pDone = await ctx.req<{ accessToken: string }>('/api/auth/parent/register/complete', {
        body: {
          registrationToken: pVer.json.registrationToken,
          displayName: 'Parent One',
          password: 'ParentPassword123',
          confirmPassword: 'ParentPassword123',
        },
      });
      expect(pDone.status).toBe(201);

      const childrenRes = await ctx.req<{
        children: Array<{ username: string; studentLoginEnabled: boolean; canResetStudentPassword: boolean }>;
      }>('/api/parent/children', { token: pDone.json.accessToken });
      expect(childrenRes.status).toBe(200);
      expect(childrenRes.json.children[0].username).toBe(s1.json.student.username);
      expect(childrenRes.json.children[0].studentLoginEnabled).toBe(false);
      expect(childrenRes.json.children[0].canResetStudentPassword).toBe(false);

      // Parent-only policy blocks student credential issuance and independent student login
      const cred = await ctx.req<{ code: string }>(
        `/api/parent/students/${s1.json.student.studentId}/reset-password`,
        { method: 'POST', token: pDone.json.accessToken }
      );
      expect(cred.status).toBe(403);
      expect(cred.json.code).toBe('STUDENT_LOGIN_DISABLED');

      const loginUpper = await ctx.req<{ code: string }>('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: s1.json.student.username.toUpperCase(),
          password: 'AnyPassword123',
        },
      });
      expect(loginUpper.status).toBe(403);
      expect(loginUpper.json.code).toBe('STUDENT_LOGIN_DISABLED');

      const loginLower = await ctx.req<{ code: string }>('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: s1.json.student.username.toLowerCase(),
          password: 'AnyPassword123',
        },
      });
      expect(loginLower.status).toBe(403);
      expect(loginLower.json.code).toBe('STUDENT_LOGIN_DISABLED');
    } finally {
      await ctx.close();
    }
  });

  it('validates safe school logoUrl & academicSettings, persists subject associations, and locks archived academic years', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await bootstrapAdmin(ctx.req);

      // Unsafe logo URLs rejected (javascript:, data:, .svg)
      for (const badLogo of [
        'javascript:alert(1)',
        'data:image/png;base64,AAAA',
        'https://example.org/logo.svg',
      ]) {
        const res = await ctx.req('/api/admin/school', {
          method: 'PATCH',
          token: admin.token,
          body: { logoUrl: badLogo },
        });
        expect(res.status).toBe(400);
      }

      // Safe HTTPS logoUrl and academicSettings persisted
      const okSchool = await ctx.req<{
        school: { logoUrl?: string; academicSettings?: { schoolCode?: string; workingDaysPerWeek?: number } };
      }>('/api/admin/school', {
        method: 'PATCH',
        token: admin.token,
        body: {
          logoUrl: 'https://example.org/emblem.png',
          academicSettings: {
            schoolCode: 'VDA-KRP',
            gradingScale: 'CBSE A1-E',
            workingDaysPerWeek: 6,
            defaultClassCapacity: 45,
          },
        },
      });
      expect(okSchool.status).toBe(200);
      expect(okSchool.json.school.logoUrl).toBe('https://example.org/emblem.png');
      expect(okSchool.json.school.academicSettings?.schoolCode).toBe('VDA-KRP');
      expect(okSchool.json.school.academicSettings?.workingDaysPerWeek).toBe(6);

      // Create draft year, class, and associated subject, then archive the year
      const yr = await ctx.req<{ academicYear: { id: string } }>('/api/admin/academic-years', {
        token: admin.token,
        body: { label: '2025-26', startDateIso: '2025-04-01', endDateIso: '2026-03-31' },
      });
      expect(yr.status).toBe(201);

      const cls = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token: admin.token,
        body: {
          academicYearId: yr.json.academicYear.id,
          gradeName: 'Class IX',
          sectionName: 'Section A',
          capacity: 40,
        },
      });
      expect(cls.status).toBe(201);

      const sub = await ctx.req<{
        subject: { id: string; academicYearId?: string; classIds?: string[]; isElective?: boolean; combinationGroup?: string };
      }>('/api/admin/subjects', {
        token: admin.token,
        body: {
          name: 'Computer Science',
          code: 'CS-25',
          department: 'Technology',
          academicYearId: yr.json.academicYear.id,
          classIds: [cls.json.classSection.id],
          isElective: true,
          combinationGroup: 'STEM Electives',
        },
      });
      expect(sub.status).toBe(201);
      expect(sub.json.subject.academicYearId).toBe(yr.json.academicYear.id);
      expect(sub.json.subject.classIds).toEqual([cls.json.classSection.id]);
      expect(sub.json.subject.isElective).toBe(true);
      expect(sub.json.subject.combinationGroup).toBe('STEM Electives');

      // Archive the year
      const arch = await ctx.req<{ academicYear: { status: string } }>(
        `/api/admin/academic-years/${yr.json.academicYear.id}`,
        { method: 'PATCH', token: admin.token, body: { status: 'archived' } }
      );
      expect(arch.status).toBe(200);
      expect(arch.json.academicYear.status).toBe('archived');

      // Block editing metadata on archived year (even with status kept archived)
      const editArchivedYr = await ctx.req<{ code: string }>(
        `/api/admin/academic-years/${yr.json.academicYear.id}`,
        {
          method: 'PATCH',
          token: admin.token,
          body: { endDateIso: '2026-04-30', status: 'archived' },
        }
      );
      expect(editArchivedYr.status).toBe(409);
      expect(editArchivedYr.json.code).toBe('ACADEMIC_YEAR_ARCHIVED');

      // Block creating or editing classes under archived year
      const newClsInArchived = await ctx.req<{ code: string }>('/api/admin/classes', {
        token: admin.token,
        body: {
          academicYearId: yr.json.academicYear.id,
          gradeName: 'Class X',
          sectionName: 'Section B',
        },
      });
      expect(newClsInArchived.status).toBe(409);
      expect(newClsInArchived.json.code).toBe('ACADEMIC_YEAR_ARCHIVED');

      const editClsInArchived = await ctx.req<{ code: string }>(
        `/api/admin/classes/${cls.json.classSection.id}`,
        { method: 'PATCH', token: admin.token, body: { capacity: 50 } }
      );
      expect(editClsInArchived.status).toBe(409);
      expect(editClsInArchived.json.code).toBe('ACADEMIC_YEAR_ARCHIVED');

      // Block editing subject scoped to archived year
      const editSubInArchived = await ctx.req<{ code: string }>(
        `/api/admin/subjects/${sub.json.subject.id}`,
        { method: 'PATCH', token: admin.token, body: { name: 'CS Renamed' } }
      );
      expect(editSubInArchived.status).toBe(409);
      expect(editSubInArchived.json.code).toBe('ACADEMIC_YEAR_ARCHIVED');
    } finally {
      await ctx.close();
    }
  });

  it('enforces cross-entity academic integrity for class teachers, duplicate classes, and subject class/year links', async () => {
    const ctx = await startTestServer();
    try {
      const admin = await bootstrapAdmin(ctx.req);

      // Provision a second school's teacher to verify cross-school reference rejection
      const otherAdmin = await bootstrapAdmin(ctx.req, DEMO_SECONDARY_SCHOOL_ID);
      const otherTeacher = await ctx.req<{ staff: { uid: string } }>('/api/admin/staff', {
        token: otherAdmin.token,
        body: {
          schoolId: DEMO_SECONDARY_SCHOOL_ID,
          displayName: 'Other School Teacher',
          email: 'other-teacher@vda-demo.invalid',
          role: 'teacher',
          initialPassword: 'TeacherPassword123',
        },
      });
      expect(otherTeacher.status).toBe(201);

      // Provision an active teacher and a suspended teacher in primary school
      const teacher = await ctx.req<{ staff: { uid: string } }>('/api/admin/staff', {
        token: admin.token,
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Active Teacher',
          email: 'active-teacher@vda-demo.invalid',
          role: 'teacher',
          initialPassword: 'TeacherPassword123',
        },
      });
      expect(teacher.status).toBe(201);

      const suspendedTeacher = await ctx.req<{ staff: { uid: string } }>('/api/admin/staff', {
        token: admin.token,
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Suspended Teacher',
          email: 'suspended-teacher@vda-demo.invalid',
          role: 'teacher',
          initialPassword: 'TeacherPassword123',
        },
      });
      expect(suspendedTeacher.status).toBe(201);
      const suspendRes = await ctx.req(`/api/admin/staff/${suspendedTeacher.json.staff.uid}`, {
        method: 'PATCH',
        token: admin.token,
        body: { accountStatus: 'suspended', statusReason: 'Temporary leave' },
      });
      expect(suspendRes.status).toBe(200);

      const yr1 = await ctx.req<{ academicYear: { id: string } }>('/api/admin/academic-years', {
        token: admin.token,
        body: { label: '2027-28', startDateIso: '2027-04-01', endDateIso: '2028-03-31' },
      });
      const yr2 = await ctx.req<{ academicYear: { id: string } }>('/api/admin/academic-years', {
        token: admin.token,
        body: { label: '2028-29', startDateIso: '2028-04-01', endDateIso: '2029-03-31' },
      });
      expect(yr1.status).toBe(201);
      expect(yr2.status).toBe(201);

      // Reject cross-school, non-teacher (admin), and suspended classTeacherUid
      for (const badTeacherUid of [
        'missing-teacher-uid',
        otherTeacher.json.staff.uid,
        admin.uid,
        suspendedTeacher.json.staff.uid,
      ]) {
        const res = await ctx.req<{ code: string }>('/api/admin/classes', {
          token: admin.token,
          body: {
            academicYearId: yr1.json.academicYear.id,
            gradeName: 'Class X',
            sectionName: 'Section A',
            classTeacherUid: badTeacherUid,
          },
        });
        expect(res.status).toBe(400);
        expect(res.json.code).toBe('INVALID_CLASS_TEACHER');
      }

      // Accept valid active same-school teacher
      const cls1 = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token: admin.token,
        body: {
          academicYearId: yr1.json.academicYear.id,
          gradeName: 'Class X',
          sectionName: 'Section A',
          classTeacherUid: teacher.json.staff.uid,
        },
      });
      expect(cls1.status).toBe(201);

      const cls2 = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token: admin.token,
        body: {
          academicYearId: yr1.json.academicYear.id,
          gradeName: 'Class X',
          sectionName: 'Section B',
        },
      });
      expect(cls2.status).toBe(201);

      // Reject duplicate grade/section rename inside same academic year
      const dupRename = await ctx.req<{ code: string }>(
        `/api/admin/classes/${cls2.json.classSection.id}`,
        {
          method: 'PATCH',
          token: admin.token,
          body: { gradeName: 'Class X', sectionName: 'Section A' },
        }
      );
      expect(dupRename.status).toBe(409);
      expect(dupRename.json.code).toBe('DUPLICATE_CLASS');

      // Reject invalid classTeacherUid on updateClass
      const badTeacherUpdate = await ctx.req<{ code: string }>(
        `/api/admin/classes/${cls2.json.classSection.id}`,
        {
          method: 'PATCH',
          token: admin.token,
          body: { classTeacherUid: otherTeacher.json.staff.uid },
        }
      );
      expect(badTeacherUpdate.status).toBe(400);
      expect(badTeacherUpdate.json.code).toBe('INVALID_CLASS_TEACHER');

      // Create class in yr2 and verify subject rejects nonexistent or cross-year classIds
      const clsYr2 = await ctx.req<{ classSection: { id: string } }>('/api/admin/classes', {
        token: admin.token,
        body: {
          academicYearId: yr2.json.academicYear.id,
          gradeName: 'Class XI',
          sectionName: 'Section A',
        },
      });
      expect(clsYr2.status).toBe(201);

      const badClassRef = await ctx.req<{ code: string }>('/api/admin/subjects', {
        token: admin.token,
        body: {
          name: 'Physics',
          code: 'PHY-1',
          academicYearId: yr1.json.academicYear.id,
          classIds: ['nonexistent-class'],
        },
      });
      expect(badClassRef.status).toBe(400);
      expect(badClassRef.json.code).toBe('INVALID_CLASS_REFERENCE');

      const mismatchYear = await ctx.req<{ code: string }>('/api/admin/subjects', {
        token: admin.token,
        body: {
          name: 'Physics',
          code: 'PHY-2',
          academicYearId: yr1.json.academicYear.id,
          classIds: [clsYr2.json.classSection.id],
        },
      });
      expect(mismatchYear.status).toBe(400);
      expect(mismatchYear.json.code).toBe('CLASS_ACADEMIC_YEAR_MISMATCH');

      // Create valid subject in yr1 linked to cls1, then reject moving academicYearId to yr2 with stale cls1
      const validSub = await ctx.req<{ subject: { id: string } }>('/api/admin/subjects', {
        token: admin.token,
        body: {
          name: 'Chemistry',
          code: 'CHM-1',
          academicYearId: yr1.json.academicYear.id,
          classIds: [cls1.json.classSection.id],
        },
      });
      expect(validSub.status).toBe(201);

      const staleMove = await ctx.req<{ code: string }>(
        `/api/admin/subjects/${validSub.json.subject.id}`,
        {
          method: 'PATCH',
          token: admin.token,
          body: { academicYearId: yr2.json.academicYear.id },
        }
      );
      expect(staleMove.status).toBe(400);
      expect(staleMove.json.code).toBe('CLASS_ACADEMIC_YEAR_MISMATCH');

      // Archive yr2 and reject linking a school-wide subject to archived class clsYr2
      const archYr2 = await ctx.req(`/api/admin/academic-years/${yr2.json.academicYear.id}`, {
        method: 'PATCH',
        token: admin.token,
        body: { status: 'archived' },
      });
      expect(archYr2.status).toBe(200);

      const archivedClassLink = await ctx.req<{ code: string }>('/api/admin/subjects', {
        token: admin.token,
        body: {
          name: 'Biology',
          code: 'BIO-1',
          classIds: [clsYr2.json.classSection.id],
        },
      });
      expect(archivedClassLink.status).toBe(409);
      expect(archivedClassLink.json.code).toBe('ACADEMIC_YEAR_ARCHIVED');
    } finally {
      await ctx.close();
    }
  });
});
