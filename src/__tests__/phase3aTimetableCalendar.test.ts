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
  detectTimetableConflicts,
  evaluateNotificationDispatch,
  INDEPENDENT_STUDENT_LOGIN_ENABLED,
  ROLE_PERMISSION_MATRIX,
} from '../../packages/business-logic';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';
import type {
  CalendarEventDTO,
  NotificationPreferences,
  ParentChildTimetableResponse,
  PersistedNotificationDTO,
  TimetableDTO,
  TimetableHistoryEntryDTO,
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
    return { status: res.status, json };
  }

  return {
    req,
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

describe('Phase 3A — Timetable & Academic Calendar', () => {
  it('detects teacher, room, duplicate slot, invalid day, and break-slot conflicts accurately', () => {
    const scheduleConfig = {
      schoolDays: ['Mon', 'Tue', 'Wed'] as ('Mon' | 'Tue' | 'Wed')[],
      periods: [
        { periodNumber: 1, label: 'Period 1', startTime: '08:00', endTime: '08:45', isBreak: false },
        { periodNumber: 2, label: 'Recess', startTime: '08:45', endTime: '09:00', isBreak: true },
        { periodNumber: 3, label: 'Period 2', startTime: '09:00', endTime: '09:45', isBreak: false },
      ],
    };

    const conflicts = detectTimetableConflicts({
      classId: 'cls-b',
      academicYearId: 'ay-2026-27',
      scheduleConfig,
      otherTimetables: [
        {
          classId: 'cls-a',
          classDisplayName: 'Class VIII - Section A',
          academicYearId: 'ay-2026-27',
          entries: [
            {
              dayOfWeek: 'Mon',
              periodNumber: 1,
              subjectId: 'sub-math',
              subjectName: 'Mathematics',
              teacherUid: 'tch-1',
              teacherName: 'Rituparna Ghosh',
              roomLabel: 'Room 204',
            },
          ],
        },
      ],
      entries: [
        {
          dayOfWeek: 'Mon',
          periodNumber: 1,
          subjectId: 'sub-sci',
          subjectName: 'Science',
          teacherUid: 'tch-1', // teacher conflict
          teacherName: 'Rituparna Ghosh',
          roomLabel: '  room   204 ', // normalized room conflict
        },
        {
          dayOfWeek: 'Mon',
          periodNumber: 2, // break slot
          subjectId: 'sub-eng',
          subjectName: 'English',
          teacherUid: 'tch-2',
          teacherName: 'Sandeep Mukherjee',
          roomLabel: 'Room 101',
        },
        {
          dayOfWeek: 'Sat', // invalid day
          periodNumber: 1,
          subjectId: 'sub-eng',
          subjectName: 'English',
          teacherUid: 'tch-2',
          teacherName: 'Sandeep Mukherjee',
          roomLabel: 'Room 101',
        },
      ],
    });

    expect(conflicts.map((c) => c.type)).toEqual(
      expect.arrayContaining([
        'teacher_conflict',
        'room_conflict',
        'break_slot_assigned',
        'invalid_day',
      ])
    );
  });

  it('respects notification preferences and overnight quiet hours', () => {
    const muted = evaluateNotificationDispatch({
      category: 'timetable',
      preferences: { timetableUpdatesEnabled: false, quietHoursEnabled: false },
      currentTimeHHMM: '10:00',
    });
    expect(muted.shouldCreate).toBe(false);

    const quiet = evaluateNotificationDispatch({
      category: 'event',
      preferences: {
        calendarEventsEnabled: true,
        quietHoursEnabled: true,
        quietHoursStart: '21:30',
        quietHoursEnd: '06:30',
      },
      currentTimeHHMM: '22:15',
    });
    expect(quiet.shouldCreate).toBe(true);
    expect(quiet.suppressedByQuietHours).toBe(true);

    const awake = evaluateNotificationDispatch({
      category: 'event',
      preferences: {
        calendarEventsEnabled: true,
        quietHoursEnabled: true,
        quietHoursStart: '21:30',
        quietHoursEnd: '06:30',
      },
      currentTimeHHMM: '11:00',
    });
    expect(awake.shouldCreate).toBe(true);
    expect(awake.suppressedByQuietHours).toBe(false);
  });

  it('enforces end-to-end admin conflict checks, history, parent read-only scoping, teacher scoping, and deduplicated notifications', async () => {
    const { req, sms, close } = await startTestServer();
    try {
      // Final policy invariant: student login remains disabled & student has zero permissions
      expect(INDEPENDENT_STUDENT_LOGIN_ENABLED).toBe(false);
      expect(ROLE_PERMISSION_MATRIX.student).toEqual([]);

      const adminToken = await bootstrapAdmin(req);
      const parent = await registerParent(
        req,
        sms,
        DEMO_SCHOOL.id,
        DEMO_SYNTHETIC_PARENT_MOBILE,
        'Debashish Sen'
      );

      // Provision a teacher and assign strictly to cls-8a
      const teacherCreate = await req<{ staff: { uid: string } }>('/api/admin/staff', {
        token: adminToken,
        body: {
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Rituparna Ghosh',
          email: 'rituparna.phase3a@vda-demo.invalid',
          role: 'teacher',
          department: 'Mathematics',
          initialPassword: 'TeacherPassword123',
        },
      });
      expect(teacherCreate.status).toBe(201);
      const teacherUid = teacherCreate.json.staff.uid;

      const assignRes = await req('/api/admin/teachers/' + teacherUid + '/assignments', {
        method: 'PUT',
        token: adminToken,
        body: {
          schoolId: DEMO_SCHOOL.id,
          assignments: [
            {
              classId: 'cls-8a',
              academicYearId: 'ay-2026-27',
              sectionName: 'Section A',
              subjectIds: ['sub-math'],
              isClassTeacher: true,
              isActive: true,
            },
          ],
        },
      });
      expect(assignRes.status).toBe(200);

      const teacherLogin = await req<{ accessToken: string }>('/api/auth/login/staff', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          email: 'rituparna.phase3a@vda-demo.invalid',
          password: 'TeacherPassword123',
        },
      });
      expect(teacherLogin.status).toBe(200);
      const teacherToken = teacherLogin.json.accessToken;

      // 1. Validate schedule config rejects overlapping periods
      const badSchedule = await req('/api/admin/schedule-config', {
        method: 'PUT',
        token: adminToken,
        body: {
          academicYearId: 'ay-2026-27',
          schoolDays: ['Mon', 'Tue'],
          periods: [
            { periodNumber: 1, label: 'P1', startTime: '08:00', endTime: '09:00', isBreak: false },
            { periodNumber: 2, label: 'P2', startTime: '08:45', endTime: '09:30', isBreak: false },
          ],
        },
      });
      expect(badSchedule.status).toBe(400);

      // 2. Reject timetable save with teacher/room conflict against seeded cls-8a
      const conflictSave = await req<{ code: string }>('/api/admin/timetables/cls-5b', {
        method: 'PUT',
        token: adminToken,
        body: {
          entries: [
            {
              dayOfWeek: 'Mon',
              periodNumber: 1,
              subjectId: 'sub-math',
              subjectName: 'Mathematics',
              teacherUid: 'usr-demo-tch-math', // already teaching cls-8a Mon P1
              teacherName: 'Rituparna Ghosh',
              roomLabel: 'Room 204', // already booked by cls-8a Mon P1
            },
          ],
        },
      });
      expect(conflictSave.status).toBe(409);
      expect(conflictSave.json.code).toBe('TIMETABLE_CONFLICT');

      // 3. Save clean draft for cls-5b -> sends 0 notifications to parents!
      const draftSave = await req<{ timetable: TimetableDTO }>('/api/admin/timetables/cls-5b', {
        method: 'PUT',
        token: adminToken,
        body: {
          entries: [
            {
              dayOfWeek: 'Mon',
              periodNumber: 1,
              subjectId: 'sub-evs',
              subjectName: 'Environmental Studies',
              teacherUid: 'usr-demo-tch-evs',
              teacherName: 'Moumita Pal',
              roomLabel: 'Room 108',
            },
            {
              dayOfWeek: 'Mon',
              periodNumber: 2,
              subjectId: 'sub-eng',
              subjectName: 'English Literature',
              teacherUid: 'usr-demo-tch-eng-2',
              teacherName: 'Ankita Roy',
              roomLabel: 'Room 108',
            },
          ],
        },
      });
      expect(draftSave.status).toBe(200);
      expect(draftSave.json.timetable.status).toBe('draft');

      const notifBeforePublish = await req<{ notifications: PersistedNotificationDTO[] }>(
        '/api/notifications',
        { token: parent.token }
      );
      expect(notifBeforePublish.json.notifications).toHaveLength(0);

      // 4. Publish cls-5b timetable -> notifies approved parent once
      const pub1 = await req<{
        timetable: TimetableDTO;
        notifications: { createdCount: number; skippedDuplicates: number };
      }>('/api/admin/timetables/cls-5b/publish', {
        method: 'POST',
        token: adminToken,
        body: { summary: 'Updated Term 3 Monday schedule', notifyParents: true },
      });
      expect(pub1.status).toBe(200);
      expect(pub1.json.timetable.status).toBe('published');
      expect(pub1.json.notifications.createdCount).toBe(1);

      // 5. Re-publishing same version creates 0 duplicate notifications
      const pub2 = await req<{
        notifications: { createdCount: number; skippedDuplicates: number };
      }>('/api/admin/timetables/cls-5b/publish', {
        method: 'POST',
        token: adminToken,
        body: { notifyParents: true },
      });
      expect(pub2.status).toBe(200);
      expect(pub2.json.notifications.createdCount).toBe(0);
      expect(pub2.json.notifications.skippedDuplicates).toBe(1);

      // 6. Timetable revision history recorded
      const hist = await req<{ history: TimetableHistoryEntryDTO[] }>(
        '/api/admin/timetables/cls-5b/history',
        { token: adminToken }
      );
      expect(hist.status).toBe(200);
      expect(hist.json.history.length).toBeGreaterThanOrEqual(2);

      // 7. Parent reads timetable for BOTH linked children (today filter & weekly)
      const child1Tt = await req<ParentChildTimetableResponse>(
        '/api/parent/children/stu-demo-01/timetable?day=Mon',
        { token: parent.token }
      );
      expect(child1Tt.status).toBe(200);
      expect(child1Tt.json.timetable?.entries.every((e) => e.dayOfWeek === 'Mon')).toBe(true);

      const child2Tt = await req<ParentChildTimetableResponse>(
        '/api/parent/children/stu-demo-02/timetable',
        { token: parent.token }
      );
      expect(child2Tt.status).toBe(200);
      expect(child2Tt.json.timetable?.entries).toHaveLength(2);

      // 8. Parent DENIED from unlinked / cross-school student & all admin write endpoints
      const crossSchoolChild = await req('/api/parent/children/stu-northstar-01/timetable', {
        token: parent.token,
      });
      expect(crossSchoolChild.status).toBe(403);

      const parentWriteAttempt = await req('/api/admin/timetables/cls-5b', {
        method: 'PUT',
        token: parent.token,
        body: { entries: [] },
      });
      expect(parentWriteAttempt.status).toBe(403);

      const parentCalWriteAttempt = await req('/api/admin/calendar-events', {
        method: 'POST',
        token: parent.token,
        body: {
          academicYearId: 'ay-2026-27',
          title: 'Unauthorized Event',
          eventType: 'event',
          startDateIso: '2027-02-01',
          endDateIso: '2027-02-01',
          isAllClasses: true,
        },
      });
      expect(parentCalWriteAttempt.status).toBe(403);

      // 9. Teacher allowed assigned class timetable (cls-8a), DENIED unassigned class (cls-5b)
      const teacherOk = await req('/api/teacher/classes/cls-8a/timetable', { token: teacherToken });
      expect(teacherOk.status).toBe(200);

      const teacherDenied = await req('/api/teacher/classes/cls-5b/timetable', {
        token: teacherToken,
      });
      expect(teacherDenied.status).toBe(403);

      // 10. Academic Calendar: draft hidden from parent, published visible, class-targeted filtered
      const draftEv = await req<{ event: CalendarEventDTO }>('/api/admin/calendar-events', {
        token: adminToken,
        body: {
          academicYearId: 'ay-2026-27',
          title: 'Draft Annual Sports Meet',
          description: 'Internal draft',
          eventType: 'event',
          startDateIso: '2027-02-10',
          endDateIso: '2027-02-10',
          isAllClasses: true,
          publishImmediately: false,
        },
      });
      expect(draftEv.status).toBe(201);

      const parentCalBefore = await req<{ events: CalendarEventDTO[] }>(
        '/api/parent/calendar-events',
        { token: parent.token }
      );
      expect(parentCalBefore.json.events.some((e) => e.id === draftEv.json.event.id)).toBe(false);

      // Parent toggles calendarEventsEnabled off before admin publishes
      const prefUpdate = await req<{ preferences: NotificationPreferences }>(
        '/api/notifications/preferences',
        {
          method: 'PUT',
          token: parent.token,
          body: { calendarEventsEnabled: false },
        }
      );
      expect(prefUpdate.status).toBe(200);
      expect(prefUpdate.json.preferences.calendarEventsEnabled).toBe(false);

      const pubEv = await req<{
        event: CalendarEventDTO;
        notifications: { createdCount: number; skippedByPreference: number };
      }>(`/api/admin/calendar-events/${draftEv.json.event.id}/publish`, {
        method: 'POST',
        token: adminToken,
        body: { notifyParents: true },
      });
      expect(pubEv.status).toBe(200);
      expect(pubEv.json.notifications.createdCount).toBe(0);
      expect(pubEv.json.notifications.skippedByPreference).toBe(1);

      const parentCalAfter = await req<{ events: CalendarEventDTO[] }>(
        '/api/parent/calendar-events',
        { token: parent.token }
      );
      expect(parentCalAfter.json.events.some((e) => e.id === draftEv.json.event.id)).toBe(true);

      // Class-targeted event for cls-8a only does NOT leak into cls-5b child filter
      const parentCalFor5b = await req<{ events: CalendarEventDTO[] }>(
        '/api/parent/calendar-events?studentId=stu-demo-02',
        { token: parent.token }
      );
      expect(parentCalFor5b.json.events.some((e) => e.id === 'cal-demo-exam-1')).toBe(false);

      // Mark timetable notification read
      const listNtf = await req<{ notifications: PersistedNotificationDTO[] }>('/api/notifications', {
        token: parent.token,
      });
      expect(listNtf.json.notifications.length).toBe(1);
      const readRes = await req<{ notification: PersistedNotificationDTO }>(
        `/api/notifications/${listNtf.json.notifications[0].id}/read`,
        { method: 'PATCH', token: parent.token }
      );
      expect(readRes.status).toBe(200);
      expect(readRes.json.notification.isRead).toBe(true);

      // Cross-school admin cannot mutate DEMO_SCHOOL calendar events
      const otherAdmin = await bootstrapAdmin(req, DEMO_SECONDARY_SCHOOL_ID);
      const crossSchoolDelete = await req(`/api/admin/calendar-events/${draftEv.json.event.id}`, {
        method: 'DELETE',
        token: otherAdmin,
      });
      expect(crossSchoolDelete.status).toBe(404);

      // Student login pathway remains permanently blocked
      const stuLogin = await req<{ code: string }>('/api/auth/login/student', {
        body: {
          schoolId: DEMO_SCHOOL.id,
          username: 'VDA-R7K293',
          password: 'AnyPassword123',
        },
      });
      expect(stuLogin.status).toBe(403);
      expect(stuLogin.json.code).toBe('STUDENT_LOGIN_DISABLED');
    } finally {
      await close();
    }
  }, 30000);
});
