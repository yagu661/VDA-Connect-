// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createExpressApp } from '../../server/createApp';
import {
  createSeededAuthStore,
  DEMO_SECONDARY_SCHOOL_ID,
  DEMO_SYNTHETIC_PARENT_MOBILE,
} from '../../server/authStore';
import { DEMO_SCHOOL } from '../../packages/synthetic-data';
import {
  evaluateHomeworkDueState,
  evaluateNotificationDispatch,
  INDEPENDENT_STUDENT_LOGIN_ENABLED,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  ROLE_PERMISSION_MATRIX,
  sanitizeAttachmentFileName,
  validateHomeworkAttachment,
} from '../../packages/business-logic';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';
import type {
  HomeworkAttachmentDTO,
  HomeworkDTO,
  HomeworkFeedItemDTO,
  HomeworkHistoryEntryDTO,
  HomeworkReminderRunResult,
  ParentHomeworkTrackingDTO,
  PersistedNotificationDTO,
} from '../../packages/types';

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
    return { status: res.status, json, headers: res.headers };
  }

  async function reqRaw(path: string, opts: { token?: string } = {}) {
    const headers: Record<string, string> = { 'X-Requested-With': 'VDA-Connect' };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await fetch(`${baseUrl}${path}`, { method: 'GET', headers });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, bytes };
  }

  return {
    req,
    reqRaw,
    sms,
    store,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function bootstrapAdmin(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  schoolId = DEMO_SCHOOL.id
) {
  const res = await req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
    body: {
      schoolId,
      displayName: 'Principal Admin',
      email: 'principal@vda-demo.invalid',
      password: 'AdminPassword123',
      confirmPassword: 'AdminPassword123',
    },
  });
  expect(res.status).toBe(201);
  return res.json.accessToken;
}

async function registerParent(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  sms: ReturnType<typeof createSmsSpy>,
  schoolId: string,
  mobileNumber: string,
  displayName: string
) {
  const init = await req<{ challengeId: string }>('/api/auth/parent/register/initiate', {
    body: { schoolId, mobileNumber },
  });
  expect(init.status).toBe(200);
  const verify = await req<{ registrationToken: string }>('/api/auth/otp/verify', {
    body: { challengeId: init.json.challengeId, otpCode: sms.lastOtp() },
  });
  expect(verify.status).toBe(200);
  const complete = await req<{ accessToken: string; user: { uid: string } }>(
    '/api/auth/parent/register/complete',
    {
      body: {
        registrationToken: verify.json.registrationToken,
        displayName,
        password: 'ParentPassword123',
        confirmPassword: 'ParentPassword123',
      },
    }
  );
  expect(complete.status).toBe(201);
  return { token: complete.json.accessToken, uid: complete.json.user.uid };
}

async function createAndLoginTeacher(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  adminToken: string,
  email: string,
  displayName: string,
  schoolId = DEMO_SCHOOL.id
) {
  const created = await req<{ staff: { uid: string } }>('/api/admin/staff', {
    token: adminToken,
    body: {
      schoolId,
      displayName,
      email,
      role: 'teacher',
      initialPassword: 'TeacherPassword123',
    },
  });
  expect(created.status).toBe(201);

  const login = await req<{ accessToken: string }>('/api/auth/login/staff', {
    body: {
      schoolId,
      email,
      password: 'TeacherPassword123',
    },
  });
  expect(login.status).toBe(200);
  return { uid: created.json.staff.uid, token: login.json.accessToken };
}

const VALID_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n', 'utf8');
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_TXT_BYTES = Buffer.from('Complete exercises 1 to 10 in your notebook.\n', 'utf8');

describe('Phase 3B — Homework & Assignments', () => {
  it('validates homework attachments with magic-byte checks, safe MIME allowlist, filename sanitization, and 5 MB limit', () => {
    expect(
      validateHomeworkAttachment({
        fileName: '../../Worksheet 4.pdf',
        mimeType: 'application/pdf',
        bytes: VALID_PDF_BYTES,
      })
    ).toMatchObject({ valid: true, sanitizedFileName: 'Worksheet 4.pdf' });

    expect(
      validateHomeworkAttachment({
        fileName: 'diagram.png',
        mimeType: 'image/png',
        bytes: VALID_PNG_BYTES,
      }).valid
    ).toBe(true);

    expect(
      validateHomeworkAttachment({
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        bytes: VALID_TXT_BYTES,
      }).valid
    ).toBe(true);

    // Spoofed PDF content
    expect(
      validateHomeworkAttachment({
        fileName: 'fake.pdf',
        mimeType: 'application/pdf',
        bytes: Buffer.from('<script>alert(1)</script>', 'utf8'),
      }).valid
    ).toBe(false);

    // Blocked active types & executables
    for (const bad of [
      { fileName: 'vector.svg', mimeType: 'image/svg+xml', bytes: Buffer.from('<svg/>') },
      { fileName: 'page.html', mimeType: 'text/html', bytes: Buffer.from('<html>') },
      { fileName: 'runner.exe', mimeType: 'application/octet-stream', bytes: Buffer.from('MZ') },
      { fileName: 'trick.html.txt', mimeType: 'text/plain', bytes: VALID_TXT_BYTES },
    ]) {
      expect(validateHomeworkAttachment(bad).valid).toBe(false);
    }

    // Extension mismatch
    expect(
      validateHomeworkAttachment({
        fileName: 'notes.pdf',
        mimeType: 'text/plain',
        bytes: VALID_TXT_BYTES,
      }).valid
    ).toBe(false);

    // Binary NUL bytes disguised as txt
    expect(
      validateHomeworkAttachment({
        fileName: 'binary.txt',
        mimeType: 'text/plain',
        bytes: new Uint8Array([0x41, 0x00, 0x42]),
      }).valid
    ).toBe(false);

    // Over 5 MB
    expect(
      validateHomeworkAttachment({
        fileName: 'huge.txt',
        mimeType: 'text/plain',
        bytes: new Uint8Array(MAX_HOMEWORK_ATTACHMENT_BYTES + 1).fill(0x41),
      }).valid
    ).toBe(false);

    expect(sanitizeAttachmentFileName('..\\..\\bad:file<name>.pdf')).toBe('bad_file_name_.pdf');
  });

  it('evaluates due states and honors homeworkRemindersEnabled opt-out and quiet hours', () => {
    expect(evaluateHomeworkDueState('2027-01-10', '2027-01-12', 'published')).toBe('overdue');
    expect(evaluateHomeworkDueState('2027-01-12', '2027-01-12', 'published')).toBe('due_today');
    expect(evaluateHomeworkDueState('2027-01-14', '2027-01-12', 'published')).toBe('due_soon');
    expect(evaluateHomeworkDueState('2027-01-20', '2027-01-12', 'published')).toBe('upcoming');
    expect(evaluateHomeworkDueState('2027-01-10', '2027-01-12', 'closed')).toBe('closed');
    expect(evaluateHomeworkDueState('2027-01-10', '2027-01-12', 'archived')).toBe('closed');

    const basePrefs = {
      examCountdownsEnabled: true,
      homeworkRemindersEnabled: false,
      attendanceAlertsEnabled: true,
      feeRemindersEnabled: true,
      timetableUpdatesEnabled: true,
      calendarEventsEnabled: true,
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      countdownIntervalsDays: [30, 7, 1],
    };
    const optedOut = evaluateNotificationDispatch({
      category: 'homework',
      preferences: basePrefs,
      currentTimeHHMM: '10:00',
    });
    expect(optedOut.shouldCreate).toBe(false);

    const quiet = evaluateNotificationDispatch({
      category: 'homework',
      preferences: { ...basePrefs, homeworkRemindersEnabled: true },
      currentTimeHHMM: '23:15',
    });
    expect(quiet.shouldCreate).toBe(true);
    expect(quiet.suppressedByQuietHours).toBe(true);
  });

  it('preserves parent-only authentication and explicit Phase 3B permission boundaries', () => {
    expect(INDEPENDENT_STUDENT_LOGIN_ENABLED).toBe(false);
    expect(ROLE_PERMISSION_MATRIX.student).toEqual([]);
    expect(ROLE_PERMISSION_MATRIX.teacher).toContain('manage_own_homework');
    expect(ROLE_PERMISSION_MATRIX.teacher).not.toContain('manage_all_homework');
    expect(ROLE_PERMISSION_MATRIX.school_admin).toContain('manage_all_homework');
    expect(ROLE_PERMISSION_MATRIX.parent).toContain('view_child_homework');
    expect(ROLE_PERMISSION_MATRIX.parent).not.toContain('manage_own_homework');
  });

  it('enforces teacher class/subject authorization, draft privacy, secure attachments, publish deduplication, parent tracking, deadline reminders, and cross-school isolation', async () => {
    const ctx = await startTestServer();
    try {
      const adminToken = await bootstrapAdmin(ctx.req);
      const secondaryAdminToken = await bootstrapAdmin(ctx.req, DEMO_SECONDARY_SCHOOL_ID);

      // Lookup seeded classes & subjects
      const classesRes = await ctx.req<{ classes: Array<{ id: string; gradeName: string; sectionName: string; academicYearId: string }> }>(
        `/api/admin/classes?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken }
      );
      expect(classesRes.status).toBe(200);
      const class8A = classesRes.json.classes.find((c) => c.gradeName === 'Class VIII' && c.sectionName === 'Section A')!;
      const class5B = classesRes.json.classes.find((c) => c.gradeName === 'Class V' && c.sectionName === 'Section B')!;
      expect(class8A).toBeTruthy();
      expect(class5B).toBeTruthy();

      const subjectsRes = await ctx.req<{ subjects: Array<{ id: string; code: string; name: string }> }>(
        `/api/admin/subjects?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken }
      );
      const math = subjectsRes.json.subjects.find((s) => s.code.toUpperCase().includes('MATH'))!;
      const science = subjectsRes.json.subjects.find((s) => s.code.toUpperCase().includes('SCI'))!;
      expect(math).toBeTruthy();
      expect(science).toBeTruthy();

      // Create teacher A (assigned ONLY to Class VIII-A, Mathematics, NOT class teacher)
      const teacherA = await createAndLoginTeacher(
        ctx.req,
        adminToken,
        'teacher.math@vda-demo.invalid',
        'Ananya Math Teacher'
      );
      // Create teacher B (assigned ONLY to Class V-B)
      const teacherB = await createAndLoginTeacher(
        ctx.req,
        adminToken,
        'teacher.evs@vda-demo.invalid',
        'Suman EVS Teacher'
      );

      expect(
        (
          await ctx.req(`/api/admin/teachers/${teacherA.uid}/assignments`, {
            method: 'PUT',
            token: adminToken,
            body: {
              schoolId: DEMO_SCHOOL.id,
              assignments: [
                {
                  classId: class8A.id,
                  academicYearId: class8A.academicYearId,
                  sectionName: class8A.sectionName,
                  subjectIds: [math.id],
                  isClassTeacher: false,
                  isActive: true,
                },
              ],
            },
          })
        ).status
      ).toBe(200);

      expect(
        (
          await ctx.req(`/api/admin/teachers/${teacherB.uid}/assignments`, {
            method: 'PUT',
            token: adminToken,
            body: {
              schoolId: DEMO_SCHOOL.id,
              assignments: [
                {
                  classId: class5B.id,
                  academicYearId: class5B.academicYearId,
                  sectionName: class5B.sectionName,
                  subjectIds: [math.id],
                  isClassTeacher: true,
                  isActive: true,
                },
              ],
            },
          })
        ).status
      ).toBe(200);

      // Register seeded parent (linked to Class VIII-A and Class V-B synthetic children)
      const parent = await registerParent(
        ctx.req,
        ctx.sms,
        DEMO_SCHOOL.id,
        DEMO_SYNTHETIC_PARENT_MOBILE,
        'Demo Guardian'
      );

      // Compute due date = tomorrow (within 1-day reminder window)
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowIso = tomorrow.toISOString().slice(0, 10);

      // 1. Teacher A cannot create homework for unassigned class or unassigned subject
      const wrongClass = await ctx.req('/api/teacher/homework', {
        token: teacherA.token,
        body: {
          classId: class5B.id,
          subjectId: math.id,
          title: 'Unauthorized Class Homework',
          instructions: 'Should be rejected by class authorization.',
          dueDateIso: tomorrowIso,
        },
      });
      expect(wrongClass.status).toBe(403);

      const wrongSubject = await ctx.req('/api/teacher/homework', {
        token: teacherA.token,
        body: {
          classId: class8A.id,
          subjectId: science.id,
          title: 'Unauthorized Subject Homework',
          instructions: 'Teacher A only teaches Math in Class VIII-A.',
          dueDateIso: tomorrowIso,
        },
      });
      expect(wrongSubject.status).toBe(403);

      // 2. Teacher A creates draft homework for assigned class & subject
      const draftRes = await ctx.req<{ homework: HomeworkDTO }>('/api/teacher/homework', {
        token: teacherA.token,
        body: {
          classId: class8A.id,
          subjectId: math.id,
          title: 'Linear Equations Practice Set',
          instructions: 'Solve Exercise 4.2 questions 1 through 8.',
          dueDateIso: tomorrowIso,
          dueTime: '09:00',
          publishImmediately: false,
        },
      });
      expect(draftRes.status).toBe(201);
      const hwId = draftRes.json.homework.id;
      expect(draftRes.json.homework.status).toBe('draft');

      // 3. Upload valid PDF attachment & reject spoofed PDF
      const badAtt = await ctx.req(`/api/homework/${hwId}/attachments`, {
        token: teacherA.token,
        body: {
          fileName: 'evil.pdf',
          mimeType: 'application/pdf',
          contentBase64: Buffer.from('<html>not a pdf</html>').toString('base64'),
        },
      });
      expect(badAtt.status).toBe(400);

      const goodAttRes = await ctx.req<{ attachment: HomeworkAttachmentDTO; homework: HomeworkDTO }>(
        `/api/homework/${hwId}/attachments`,
        {
          token: teacherA.token,
          body: {
            fileName: '../worksheet-4-2.pdf',
            mimeType: 'application/pdf',
            contentBase64: VALID_PDF_BYTES.toString('base64'),
          },
        }
      );
      expect(goodAttRes.status).toBe(201);
      const att = goodAttRes.json.attachment;
      expect(att.fileName).toBe('worksheet-4-2.pdf');

      // 4. Draft homework & its attachments are hidden from parents and other teachers
      const parentFeedDraft = await ctx.req<{ feed: HomeworkFeedItemDTO[] }>('/api/parent/homework', {
        token: parent.token,
      });
      expect(parentFeedDraft.status).toBe(200);
      expect(parentFeedDraft.json.feed.some((i) => i.homework.id === hwId)).toBe(false);

      const parentDraftDl = await ctx.reqRaw(att.downloadPath, { token: parent.token });
      expect(parentDraftDl.status).toBe(403);

      const teacherBEdit = await ctx.req(`/api/teacher/homework/${hwId}`, {
        method: 'PATCH',
        token: teacherB.token,
        body: { title: 'Tampered Title' },
      });
      expect(teacherBEdit.status).toBe(403);

      // 5. Teacher A publishes -> notifies parent once; re-publish sends 0 duplicates
      const pub1 = await ctx.req<{
        homework: HomeworkDTO;
        notifications: { createdCount: number; skippedDuplicates: number };
      }>(`/api/teacher/homework/${hwId}/publish`, {
        token: teacherA.token,
        body: { notifyParents: true },
      });
      expect(pub1.status).toBe(200);
      expect(pub1.json.homework.status).toBe('published');
      expect(pub1.json.notifications.createdCount).toBe(1);

      const pub2 = await ctx.req<{
        notifications: { createdCount: number; skippedDuplicates: number };
      }>(`/api/teacher/homework/${hwId}/publish`, {
        token: teacherA.token,
        body: { notifyParents: true },
      });
      expect(pub2.status).toBe(200);
      expect(pub2.json.notifications.createdCount).toBe(0);
      expect(pub2.json.notifications.skippedDuplicates).toBeGreaterThanOrEqual(1);

      // 6. Parent can now view published homework & download attachment with safe headers
      const parentFeedPub = await ctx.req<{ feed: HomeworkFeedItemDTO[] }>('/api/parent/homework', {
        token: parent.token,
      });
      const feedItem = parentFeedPub.json.feed.find((i) => i.homework.id === hwId);
      expect(feedItem).toBeTruthy();
      expect(feedItem!.dueState).toBe('due_soon');

      const parentDl = await ctx.reqRaw(att.downloadPath, { token: parent.token });
      expect(parentDl.status).toBe(200);
      expect(parentDl.headers.get('x-content-type-options')).toBe('nosniff');
      expect(parentDl.headers.get('content-disposition')).toContain('attachment;');
      expect(parentDl.headers.get('cache-control')).toContain('no-store');
      expect(Buffer.from(parentDl.bytes).toString('utf8')).toBe(VALID_PDF_BYTES.toString('utf8'));

      // Cross-school admin cannot download (404 avoids leaking existence) or read homework
      const crossSchoolDl = await ctx.reqRaw(att.downloadPath, { token: secondaryAdminToken });
      expect(crossSchoolDl.status).toBe(404);

      const crossSchoolList = await ctx.req(`/api/admin/homework?schoolId=${DEMO_SCHOOL.id}`, {
        token: secondaryAdminToken,
      });
      expect(crossSchoolList.status).toBe(403);

      // 7. Parent cannot hit teacher/admin homework mutation endpoints or track unlinked student
      expect(
        (
          await ctx.req('/api/teacher/homework', {
            token: parent.token,
            body: {
              classId: class8A.id,
              subjectId: math.id,
              title: 'Parent Inject',
              instructions: 'Should be forbidden.',
              dueDateIso: tomorrowIso,
            },
          })
        ).status
      ).toBe(403);

      expect(
        (
          await ctx.req(`/api/parent/homework/${hwId}/tracking`, {
            method: 'PUT',
            token: parent.token,
            body: { studentId: 'stu-nonexistent-other', status: 'completed' },
          })
        ).status
      ).toBe(403);

      // 8. Admin due-date reminder run creates 1 reminder before completion, 0 duplicates on repeat
      const rem1 = await ctx.req<HomeworkReminderRunResult>(
        `/api/admin/homework/send-reminders?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken, body: { daysAhead: 2 } }
      );
      expect(rem1.status).toBe(200);
      expect(rem1.json.createdCount).toBeGreaterThanOrEqual(1);

      const rem2 = await ctx.req<HomeworkReminderRunResult>(
        `/api/admin/homework/send-reminders?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken, body: { daysAhead: 2 } }
      );
      expect(rem2.status).toBe(200);
      expect(rem2.json.createdCount).toBe(0);
      expect(rem2.json.skippedDuplicates).toBeGreaterThanOrEqual(1);

      // 9. Parent marks assignment completed with note -> persisted in feed
      const trackRes = await ctx.req<{ tracking: ParentHomeworkTrackingDTO }>(
        `/api/parent/homework/${hwId}/tracking`,
        {
          method: 'PUT',
          token: parent.token,
          body: {
            studentId: feedItem!.studentId,
            status: 'completed',
            parentNote: 'Completed and signed in diary.',
          },
        }
      );
      expect(trackRes.status).toBe(200);
      expect(trackRes.json.tracking.status).toBe('completed');
      expect(trackRes.json.tracking.parentNote).toBe('Completed and signed in diary.');

      const completedFeed = await ctx.req<{ feed: HomeworkFeedItemDTO[] }>(
        '/api/parent/homework?status=completed',
        { token: parent.token }
      );
      expect(completedFeed.json.feed.some((i) => i.homework.id === hwId)).toBe(true);

      // Notifications persisted for parent
      const ntfs = await ctx.req<{ notifications: PersistedNotificationDTO[] }>(
        '/api/notifications',
        { token: parent.token }
      );
      expect(ntfs.json.notifications.some((n) => n.entityType === 'homework' && n.entityId === hwId)).toBe(true);

      // 10. Teacher deletes attachment, admin inspects history & archives assignment
      const delAtt = await ctx.req<{ homework: HomeworkDTO }>(
        `/api/homework/${hwId}/attachments/${att.id}`,
        { method: 'DELETE', token: teacherA.token }
      );
      expect(delAtt.status).toBe(200);
      expect(delAtt.json.homework.attachments).toHaveLength(0);

      const archRes = await ctx.req<{ homework: HomeworkDTO }>(
        `/api/admin/homework/${hwId}/archive?schoolId=${DEMO_SCHOOL.id}`,
        { method: 'POST', token: adminToken }
      );
      expect(archRes.status).toBe(200);
      expect(archRes.json.homework.status).toBe('archived');

      const histRes = await ctx.req<{ history: HomeworkHistoryEntryDTO[] }>(
        `/api/admin/homework/${hwId}/history?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken }
      );
      expect(histRes.status).toBe(200);
      const actions = histRes.json.history.map((h) => h.action);
      expect(actions).toContain('created_draft');
      expect(actions).toContain('attachment_added');
      expect(actions).toContain('published');
      expect(actions).toContain('attachment_removed');
      expect(actions).toContain('archived');

      // Audit logs record homework actions
      const auditRes = await ctx.req<{ logs: Array<{ entityType: string }> }>(
        `/api/admin/audit-logs?schoolId=${DEMO_SCHOOL.id}&entityType=homework`,
        { token: adminToken }
      );
      expect(auditRes.status).toBe(200);
      expect(auditRes.json.logs.length).toBeGreaterThanOrEqual(3);
    } finally {
      await ctx.close();
    }
  });
});
