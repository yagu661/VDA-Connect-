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
  aggregateEvaluatedResults,
  calculatePercentage,
  canTransitionAssessmentStatus,
  createDefaultGradingConfig,
  evaluateNotificationDispatch,
  evaluateSingleAssessmentResult,
  INDEPENDENT_STUDENT_LOGIN_ENABLED,
  resolveGradeFromPercentage,
  ROLE_PERMISSION_MATRIX,
  roundTwoDecimals,
  validateMarkAgainstAssessment,
} from '../../packages/business-logic';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';
import type {
  AssessmentDTO,
  AssessmentHistoryEntryDTO,
  PersistedNotificationDTO,
  ReportCardDTO,
  ResultCorrectionRequestDTO,
  StudentAcademicProgressDTO,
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
  schoolId = DEMO_SCHOOL.id,
  email = 'principal@vda-demo.invalid'
) {
  const res = await req<{ accessToken: string }>('/api/auth/bootstrap-admin', {
    body: {
      schoolId,
      displayName: 'Principal Admin',
      email,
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
  const complete = await req<{ accessToken: string }>('/api/auth/parent/register/complete', {
    body: {
      registrationToken: verify.json.registrationToken,
      displayName,
      password: 'ParentPassword123',
      confirmPassword: 'ParentPassword123',
    },
  });
  expect(complete.status).toBe(201);
  return complete.json.accessToken;
}

async function createAndAssignTeacher(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  adminToken: string,
  opts: {
    email: string;
    displayName: string;
    classId: string;
    academicYearId: string;
    sectionName: string;
    subjectIds: string[];
  }
) {
  const created = await req<{ staff: { uid: string } }>('/api/admin/staff', {
    token: adminToken,
    body: {
      schoolId: DEMO_SCHOOL.id,
      displayName: opts.displayName,
      email: opts.email,
      role: 'teacher',
      initialPassword: 'TeacherPassword123',
    },
  });
  expect(created.status).toBe(201);

  const assign = await req(
    `/api/admin/teachers/${encodeURIComponent(created.json.staff.uid)}/assignments`,
    {
      method: 'PUT',
      token: adminToken,
      body: {
        schoolId: DEMO_SCHOOL.id,
        assignments: [
          {
            classId: opts.classId,
            academicYearId: opts.academicYearId,
            sectionName: opts.sectionName,
            subjectIds: opts.subjectIds,
            isClassTeacher: false,
            isActive: true,
          },
        ],
      },
    }
  );
  expect(assign.status).toBe(200);

  const login = await req<{ accessToken: string }>('/api/auth/login/staff', {
    body: {
      schoolId: DEMO_SCHOOL.id,
      email: opts.email,
      password: 'TeacherPassword123',
    },
  });
  expect(login.status).toBe(200);
  return { uid: created.json.staff.uid, token: login.json.accessToken };
}

describe('Phase 3C pure results engine & security policies', () => {
  it('preserves parent-only authentication and empty student permissions', () => {
    expect(INDEPENDENT_STUDENT_LOGIN_ENABLED).toBe(false);
    expect(ROLE_PERMISSION_MATRIX.student).toEqual([]);
    expect(ROLE_PERMISSION_MATRIX.parent).toContain('view_child_progress');
    expect(ROLE_PERMISSION_MATRIX.teacher).toContain('manage_own_assessments');
    expect(ROLE_PERMISSION_MATRIX.teacher).toContain('request_result_correction');
    expect(ROLE_PERMISSION_MATRIX.school_admin).toContain('review_and_publish_results');
    expect(ROLE_PERMISSION_MATRIX.super_admin).toContain('review_and_publish_results');
  });

  it('validates marks strictly and never allows negatives, > maxMarks, or non-null absent/exempt', () => {
    expect(validateMarkAgainstAssessment({ status: 'present', marksObtained: -1 }, { maxMarks: 100 }).valid).toBe(false);
    expect(validateMarkAgainstAssessment({ status: 'present', marksObtained: 101 }, { maxMarks: 100 }).valid).toBe(false);
    expect(validateMarkAgainstAssessment({ status: 'present', marksObtained: null }, { maxMarks: 100 }).valid).toBe(false);
    expect(validateMarkAgainstAssessment({ status: 'present', marksObtained: 84.5 }, { maxMarks: 100 }).valid).toBe(true);
    expect(validateMarkAgainstAssessment({ status: 'absent', marksObtained: 0 }, { maxMarks: 100 }).valid).toBe(false);
    expect(validateMarkAgainstAssessment({ status: 'absent', marksObtained: null }, { maxMarks: 100 }).valid).toBe(true);
    expect(validateMarkAgainstAssessment({ status: 'exempt', marksObtained: 10 }, { maxMarks: 100 }).valid).toBe(false);
    expect(validateMarkAgainstAssessment({ status: 'exempt', marksObtained: null }, { maxMarks: 100 }).valid).toBe(true);
  });

  it('computes rounding, normalized percentages, and grade bands accurately', () => {
    const config = createDefaultGradingConfig(DEMO_SCHOOL.id, 'ay-2026-27', '2026-10-01T00:00:00.000Z');
    expect(roundTwoDecimals(66.666)).toBe(66.67);
    expect(calculatePercentage(40, 50)).toBe(80);
    expect(calculatePercentage(10, 0)).toBeNull();
    expect(resolveGradeFromPercentage(95, config).grade).toBe('A1');
    expect(resolveGradeFromPercentage(33, config).pass).toBe(true);
    expect(resolveGradeFromPercentage(32.99, config).grade).toBe('E');
    expect(resolveGradeFromPercentage(32.99, config).pass).toBe(false);
  });

  it('never treats missing or absent entries as zero and excludes exempt cleanly', () => {
    const config = createDefaultGradingConfig(DEMO_SCHOOL.id, 'ay-2026-27', '2026-10-01T00:00:00.000Z');

    const presentResult = {
      maxMarks: 50,
      ...evaluateSingleAssessmentResult(
        { status: 'present', marksObtained: 40 },
        { maxMarks: 50, passingMarks: 17 },
        config
      ),
    };
    const absentResult = {
      maxMarks: 100,
      ...evaluateSingleAssessmentResult(
        { status: 'absent', marksObtained: null },
        { maxMarks: 100, passingMarks: 33 },
        config
      ),
    };
    const missingResult = {
      maxMarks: 100,
      ...evaluateSingleAssessmentResult(
        null,
        { maxMarks: 100, passingMarks: 33 },
        config
      ),
    };
    const exemptResult = {
      maxMarks: 100,
      ...evaluateSingleAssessmentResult(
        { status: 'exempt', marksObtained: null },
        { maxMarks: 100, passingMarks: 33 },
        config
      ),
    };

    expect(absentResult.resultStatus).toBe('absent');
    expect(absentResult.percentage).toBeNull();
    expect(missingResult.resultStatus).toBe('incomplete');
    expect(missingResult.percentage).toBeNull();
    expect(exemptResult.resultStatus).toBe('exempt');
    expect(exemptResult.percentage).toBeNull();

    const agg = aggregateEvaluatedResults(
      [presentResult, absentResult, missingResult, exemptResult],
      config
    );
    // Only the 40/50 present assessment enters total/max -> 80%
    expect(agg.totalMarksObtained).toBe(40);
    expect(agg.totalMaxMarks).toBe(50);
    expect(agg.percentage).toBe(80);
    expect(agg.absentCount).toBe(1);
    expect(agg.missingCount).toBe(1);
    expect(agg.exemptCount).toBe(1);
    expect(agg.isComplete).toBe(false);
    expect(agg.resultStatus).toBe('incomplete');
  });

  it('enforces assessment status transition guards strictly', () => {
    expect(canTransitionAssessmentStatus('draft', 'submitted', 'teacher')).toBe(true);
    expect(canTransitionAssessmentStatus('draft', 'published', 'school_admin')).toBe(false);
    expect(canTransitionAssessmentStatus('submitted', 'reviewed', 'school_admin')).toBe(true);
    expect(canTransitionAssessmentStatus('submitted', 'draft', 'school_admin')).toBe(true);
    expect(canTransitionAssessmentStatus('submitted', 'published', 'school_admin')).toBe(false);
    expect(canTransitionAssessmentStatus('reviewed', 'published', 'school_admin')).toBe(true);
    expect(canTransitionAssessmentStatus('reviewed', 'published', 'teacher')).toBe(false);
    expect(canTransitionAssessmentStatus('published', 'draft', 'school_admin')).toBe(false);
  });

  it('honors resultsUpdatesEnabled preference for results notifications', () => {
    const decision = evaluateNotificationDispatch({
      category: 'results',
      currentTimeHHMM: '10:00',
      preferences: {
        pushEnabledPlanned: false,
        greetingsEnabled: true,
        examCountdownsEnabled: true,
        homeworkRemindersEnabled: true,
        attendanceUpdatesEnabled: true,
        feeRemindersEnabled: true,
        timetableUpdatesEnabled: true,
        calendarEventsEnabled: true,
        resultsUpdatesEnabled: false,
        quietHoursEnabled: false,
        quietHoursStart: '21:00',
        quietHoursEnd: '07:00',
        countdownIntervalsDays: [30, 14, 7, 1],
      },
    });
    expect(decision.shouldCreate).toBe(false);
  });
});

describe('Phase 3C API workflows, RBAC, PDF integrity, and notification privacy', () => {
  it('enforces full draft → submit → reject → resubmit → review → publish → correction → report card PDF lifecycle', async () => {
    const srv = await startTestServer();
    try {
      const adminToken = await bootstrapAdmin(srv.req);
      const otherAdminToken = await bootstrapAdmin(
        srv.req,
        DEMO_SECONDARY_SCHOOL_ID,
        'other@second-demo.invalid'
      );
      const parentToken = await registerParent(
        srv.req,
        srv.sms,
        DEMO_SCHOOL.id,
        DEMO_SYNTHETIC_PARENT_MOBILE,
        'Priya Sen'
      );

      // Find seeded Class VIII-A and Aarav Sen
      const classesRes = await srv.req<{ classes: Array<{ id: string; gradeName: string; sectionName: string; academicYearId: string }> }>(
        `/api/admin/classes?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken }
      );
      expect(classesRes.status).toBe(200);
      const class8A = classesRes.json.classes.find(
        (c) => c.gradeName.includes('VIII') && (c.sectionName === 'A' || c.sectionName === 'Section A')
      )!;
      expect(class8A).toBeTruthy();

      const subjectsRes = await srv.req<{ subjects: Array<{ id: string; code: string }> }>(
        `/api/admin/subjects?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken }
      );
      const mathSub = subjectsRes.json.subjects.find((s) => s.id === 'sub-math')!;
      const sciSub = subjectsRes.json.subjects.find((s) => s.id === 'sub-sci')!;

      const studentsRes = await srv.req<{ students: Array<{ studentId: string; displayName: string; classId: string }> }>(
        `/api/admin/students?schoolId=${DEMO_SCHOOL.id}&classId=${class8A.id}`,
        { token: adminToken }
      );
      const aaravRow = studentsRes.json.students.find((s) => s.displayName.includes('Aarav'))!;
      expect(aaravRow).toBeTruthy();
      const aarav = { ...aaravRow, id: aaravRow.studentId };

      // Create teacher assigned ONLY to Class VIII-A Mathematics
      const mathTeacher = await createAndAssignTeacher(srv.req, adminToken, {
        email: 'math3c@vda-demo.invalid',
        displayName: 'Ananya Verma',
        classId: class8A.id,
        academicYearId: class8A.academicYearId,
        sectionName: class8A.sectionName,
        subjectIds: [mathSub.id],
      });

      // Security: teacher blocked from unassigned subject
      const unassignedRes = await srv.req('/api/teacher/assessments', {
        token: mathTeacher.token,
        body: {
          academicYearId: class8A.academicYearId,
          termId: 'term_2',
          classId: class8A.id,
          subjectId: sciSub.id,
          title: 'Unauthorized Science Test',
          assessmentDateIso: '2026-11-15',
          maxMarks: 50,
          passingMarks: 17,
        },
      });
      expect(unassignedRes.status).toBe(403);

      // Teacher creates draft assessment
      const createdRes = await srv.req<{ assessment: AssessmentDTO }>('/api/teacher/assessments', {
        token: mathTeacher.token,
        body: {
          academicYearId: class8A.academicYearId,
          termId: 'term_2',
          classId: class8A.id,
          subjectId: mathSub.id,
          title: 'Unit Test 3 — Algebra',
          assessmentDateIso: '2026-11-20',
          maxMarks: 50,
          passingMarks: 17,
        },
      });
      expect(createdRes.status).toBe(201);
      const assessmentId = createdRes.json.assessment.id;

      // Duplicate assessment prevention (409)
      const dupRes = await srv.req('/api/teacher/assessments', {
        token: mathTeacher.token,
        body: {
          academicYearId: class8A.academicYearId,
          termId: 'term_2',
          classId: class8A.id,
          subjectId: mathSub.id,
          title: 'Unit Test 3 — Algebra',
          assessmentDateIso: '2026-11-20',
          maxMarks: 50,
          passingMarks: 17,
        },
      });
      expect(dupRes.status).toBe(409);

      // Parent cannot see draft assessment in progress
      const preProg = await srv.req<{ progress: StudentAcademicProgressDTO }>(
        `/api/parent/children/${encodeURIComponent(aarav.id)}/progress`,
        { token: parentToken }
      );
      expect(preProg.status).toBe(200);
      expect(preProg.json.progress.assessments.some((a) => a.assessmentId === assessmentId)).toBe(false);

      // Partial marks save (valid mark 44/50)
      const marksRes = await srv.req<{ assessment: AssessmentDTO }>(
        `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/marks`,
        {
          method: 'PUT',
          token: mathTeacher.token,
          body: {
            entries: [
              {
                studentId: aarav.id,
                status: 'present',
                marksObtained: 44,
                remarks: 'Strong algebraic reasoning.',
              },
            ],
          },
        }
      );
      expect(marksRes.status).toBe(200);
      expect(marksRes.json.assessment.enteredCount).toBe(1);

      // Admin cannot skip review and publish directly from draft (409)
      const skipRes = await srv.req(
        `/api/admin/assessments/${encodeURIComponent(assessmentId)}/publish?schoolId=${DEMO_SCHOOL.id}`,
        { method: 'POST', token: adminToken, body: { notifyParents: true } }
      );
      expect(skipRes.status).toBe(409);

      // Submit for review
      const submitRes = await srv.req<{ assessment: AssessmentDTO }>(
        `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/submit`,
        { method: 'POST', token: mathTeacher.token }
      );
      expect(submitRes.status).toBe(200);
      expect(submitRes.json.assessment.status).toBe('submitted');

      // Admin rejects back to draft
      const rejectRes = await srv.req<{ assessment: AssessmentDTO }>(
        `/api/admin/assessments/${encodeURIComponent(assessmentId)}/review?schoolId=${DEMO_SCHOOL.id}`,
        {
          method: 'POST',
          token: adminToken,
          body: { decision: 'reject', note: 'Double-check question 4 totals.' },
        }
      );
      expect(rejectRes.status).toBe(200);
      expect(rejectRes.json.assessment.status).toBe('draft');

      // Resubmit & approve
      await srv.req(`/api/teacher/assessments/${encodeURIComponent(assessmentId)}/submit`, {
        method: 'POST',
        token: mathTeacher.token,
      });
      const approveRes = await srv.req<{ assessment: AssessmentDTO }>(
        `/api/admin/assessments/${encodeURIComponent(assessmentId)}/review?schoolId=${DEMO_SCHOOL.id}`,
        { method: 'POST', token: adminToken, body: { decision: 'approve', note: 'Verified.' } }
      );
      expect(approveRes.status).toBe(200);
      expect(approveRes.json.assessment.status).toBe('reviewed');

      // Publish & check lock-screen-safe notification (no numeric marks/grades in title or body!)
      const pubRes = await srv.req<{
        assessment: AssessmentDTO;
        notifications: { createdCount: number; skippedDuplicates: number };
      }>(`/api/admin/assessments/${encodeURIComponent(assessmentId)}/publish?schoolId=${DEMO_SCHOOL.id}`, {
        method: 'POST',
        token: adminToken,
        body: { notifyParents: true },
      });
      expect(pubRes.status).toBe(200);
      expect(pubRes.json.assessment.status).toBe('published');
      expect(pubRes.json.notifications.createdCount).toBe(1);

      const notifRes = await srv.req<{ notifications: PersistedNotificationDTO[] }>(
        '/api/notifications',
        { token: parentToken }
      );
      const publishedNotif = notifRes.json.notifications.find((n) => n.entityId === assessmentId)!;
      expect(publishedNotif).toBeTruthy();
      expect(publishedNotif.title).not.toContain('44');
      expect(publishedNotif.body).not.toContain('44');
      expect(publishedNotif.body).not.toContain('88%');
      expect(publishedNotif.body).not.toContain('A2');

      // Re-publishing deduplicates notifications
      const pubAgain = await srv.req<{
        notifications: { createdCount: number; skippedDuplicates: number };
      }>(`/api/admin/assessments/${encodeURIComponent(assessmentId)}/publish?schoolId=${DEMO_SCHOOL.id}`, {
        method: 'POST',
        token: adminToken,
        body: { notifyParents: true },
      });
      expect(pubAgain.json.notifications.createdCount).toBe(0);
      expect(pubAgain.json.notifications.skippedDuplicates).toBeGreaterThanOrEqual(1);

      // Published results are immutable to direct teacher edits (409)
      const editPublished = await srv.req(
        `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/marks`,
        {
          method: 'PUT',
          token: mathTeacher.token,
          body: { entries: [{ studentId: aarav.id, status: 'present', marksObtained: 49 }] },
        }
      );
      expect(editPublished.status).toBe(409);

      // Authorized correction request -> admin approve updates mark, version, history & cache
      const corrCreate = await srv.req<{ correction: ResultCorrectionRequestDTO }>(
        `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/correction-requests`,
        {
          token: mathTeacher.token,
          body: {
            studentId: aarav.id,
            requestedStatus: 'present',
            requestedMarks: 47,
            requestedRemarks: 'Re-evaluation awarded +3 marks.',
            reason: 'Question 5 step-marking added after moderation.',
          },
        }
      );
      expect(corrCreate.status).toBe(201);

      const corrApprove = await srv.req<{ correction: ResultCorrectionRequestDTO }>(
        `/api/admin/correction-requests/${encodeURIComponent(corrCreate.json.correction.id)}/review?schoolId=${DEMO_SCHOOL.id}`,
        {
          method: 'POST',
          token: adminToken,
          body: { decision: 'approve', note: 'Approved post-moderation.', notifyParents: true },
        }
      );
      expect(corrApprove.status).toBe(200);
      expect(corrApprove.json.correction.status).toBe('approved');

      // Parent progress cache reflects corrected 47/50 immediately
      const postCorrProg = await srv.req<{ progress: StudentAcademicProgressDTO }>(
        `/api/parent/children/${encodeURIComponent(aarav.id)}/progress`,
        { token: parentToken }
      );
      const updatedPoint = postCorrProg.json.progress.assessments.find(
        (a) => a.assessmentId === assessmentId
      )!;
      expect(updatedPoint.marksObtained).toBe(47);
      expect(updatedPoint.percentage).toBe(94);

      // Assessment history recorded all lifecycle events
      const histRes = await srv.req<{ history: AssessmentHistoryEntryDTO[] }>(
        `/api/admin/assessments/${encodeURIComponent(assessmentId)}/history?schoolId=${DEMO_SCHOOL.id}`,
        { token: adminToken }
      );
      const actions = histRes.json.history.map((h) => h.action);
      expect(actions).toContain('created_draft');
      expect(actions).toContain('reviewed_rejected');
      expect(actions).toContain('published');
      expect(actions).toContain('correction_applied');

      // Report card generation (draft) -> parent blocked (403) -> admin publish -> parent downloads valid PDF
      const rcGen = await srv.req<{ generated: ReportCardDTO[]; notificationsCreated: number }>(
        `/api/admin/report-cards/generate?schoolId=${DEMO_SCHOOL.id}`,
        {
          token: adminToken,
          body: {
            academicYearId: class8A.academicYearId,
            termId: 'term_2',
            classId: class8A.id,
            studentIds: [aarav.id],
            teacherRemarks: 'Excellent analytical growth.',
            adminRemarks: 'Keep up the strong effort.',
            publishImmediately: false,
            notifyParents: true,
          },
        }
      );
      expect(rcGen.status).toBe(201);
      expect(rcGen.json.generated.length).toBe(1);
      const rc = rcGen.json.generated[0];
      expect(rc.status).toBe('draft');

      // Parent blocked from draft report card PDF (403)
      const draftDl = await srv.reqRaw(rc.downloadPath, { token: parentToken });
      expect(draftDl.status).toBe(403);

      // Cross-school admin blocked (404 prevents ID enumeration)
      const crossDl = await srv.reqRaw(rc.downloadPath, { token: otherAdminToken });
      expect(crossDl.status).toBe(404);

      // Parent blocked from admin/teacher routes (403)
      const parentAdminCheck = await srv.req(
        `/api/admin/assessments?schoolId=${DEMO_SCHOOL.id}`,
        { token: parentToken }
      );
      expect(parentAdminCheck.status).toBe(403);

      // Parent blocked from unrelated student progress (403)
      const unrelatedProg = await srv.req('/api/parent/children/non-existent-student-id/progress', {
        token: parentToken,
      });
      expect(unrelatedProg.status).toBe(403);

      // Publish report card -> parent downloads genuine %PDF-1.4 binary with security headers
      const rcPub = await srv.req<{ reportCard: ReportCardDTO }>(
        `/api/admin/report-cards/${encodeURIComponent(rc.id)}/publish?schoolId=${DEMO_SCHOOL.id}`,
        { method: 'POST', token: adminToken, body: { notifyParents: true } }
      );
      expect(rcPub.status).toBe(200);
      expect(rcPub.json.reportCard.status).toBe('published');

      const pubDl = await srv.reqRaw(rc.downloadPath, { token: parentToken });
      expect(pubDl.status).toBe(200);
      expect(pubDl.headers.get('content-type')).toContain('application/pdf');
      expect(pubDl.headers.get('x-content-type-options')).toBe('nosniff');
      expect(pubDl.headers.get('cache-control')).toContain('no-store');
      expect(pubDl.headers.get('content-disposition')).toContain('attachment;');
      const headerText = new TextDecoder().decode(pubDl.bytes.slice(0, 8));
      expect(headerText.startsWith('%PDF-1.4')).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
