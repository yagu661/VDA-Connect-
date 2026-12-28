// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { AuthService, OTP_MAX_ATTEMPTS, OTP_TTL_MS, OTP_RESEND_COOLDOWN_MS } from '../../server/authService';
import { createSeededAuthStore, DEMO_SECONDARY_SCHOOL_ID, DEMO_SYNTHETIC_PARENT_MOBILE } from '../../server/authStore';
import { createEnvSmsProvider, type SmsOtpDispatchRequest, type SmsOtpProvider } from '../../server/smsProvider';
import { parseStudentImportFile } from '../../server/importParser';
import { createExpressApp } from '../../server/createApp';
import { FirebaseConfigError, validateRuntimeAuthConfig } from '../../server/firebaseAdmin';
import { assertProductionCryptoSecrets, computeMobileBlindIndex, hashSecret } from '../../server/crypto';
import { InMemoryAuthRepository } from '../../server/inMemoryAuthRepository';
import { DEMO_SCHOOL } from '@packages/synthetic-data';
import { canAssignRole, canManageAccount, generateStudentUsername, neutralizeCsvCell } from '@packages/business-logic';

function createTestSmsSpy(): {
  provider: SmsOtpProvider;
  sent: SmsOtpDispatchRequest[];
  lastOtpFor: (mobileE164: string) => string | undefined;
} {
  const sent: SmsOtpDispatchRequest[] = [];
  const provider: SmsOtpProvider = {
    isConfigured: true,
    providerName: 'test-spy-only',
    async sendOtp(req) {
      sent.push(req);
      return {
        status: 'sent',
        providerName: 'test-spy-only',
        providerMessageId: `spy-${sent.length}`,
      };
    },
  };
  return {
    provider,
    sent,
    lastOtpFor(mobileE164: string) {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        if (sent[i].mobileE164 === mobileE164) return sent[i].otpCode;
      }
      return undefined;
    },
  };
}

describe('Phase 2A/2B — Secure Auth, OTP Lifecycle, Student Provisioning, Import & Fail-Closed Config', () => {
  it('never fakes SMS OTP delivery when no live SMS provider is configured', async () => {
    const prevProvider = process.env.SMS_PROVIDER;
    const prevKey = process.env.SMS_API_KEY;
    delete process.env.SMS_PROVIDER;
    delete process.env.SMS_API_KEY;

    try {
      const envProvider = createEnvSmsProvider();
      expect(envProvider.isConfigured).toBe(false);

      const service = new AuthService({
        store: createSeededAuthStore(),
        smsProvider: envProvider,
      });

      const res = await service.initiateParentOtpChallenge(
        { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
        'parent_registration',
        '127.0.0.1'
      );
      expect(res.deliveryStatus).toBe('provider_not_configured');
      expect(res.smsConfigured).toBe(false);
      // Challenge stores null OTP hash when delivery did not succeed
      const challenge = service.store.challenges.get(res.challengeId);
      expect(challenge?.otpHash).toBeNull();
    } finally {
      if (prevProvider !== undefined) process.env.SMS_PROVIDER = prevProvider;
      if (prevKey !== undefined) process.env.SMS_API_KEY = prevKey;
    }
  });

  it('prevents mobile enumeration and blocks unauthorized registration for unregistered numbers', async () => {
    const spy = createTestSmsSpy();
    const service = new AuthService({ store: createSeededAuthStore(), smsProvider: spy.provider });

    const unregistered = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: '9111111111' },
      'parent_registration',
      'client-1'
    );
    const registered = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'client-2'
    );

    // Response shape and message are identical regardless of admission existence
    expect(unregistered.message).toBe(registered.message);
    expect(unregistered.expiresInSeconds).toBe(registered.expiresInSeconds);
    expect(unregistered.maxAttempts).toBe(registered.maxAttempts);

    // No SMS dispatched for unregistered mobile
    expect(spy.lastOtpFor('+919111111111')).toBeUndefined();
    expect(spy.lastOtpFor(`+91${DEMO_SYNTHETIC_PARENT_MOBILE}`)).toMatch(/^\d{6}$/);

    // Cannot verify unregistered challenge even with guessed codes
    await expect(
      service.verifyOtpChallenge({ challengeId: unregistered.challengeId, otpCode: '123456' }, 'client-1')
    ).rejects.toThrow(/Invalid or expired/i);
  });

  it('enforces OTP expiry, attempt limits, resend cooldown, salted scrypt hashing, and encrypted resend lookup', async () => {
    let fakeNow = Date.parse('2026-12-23T06:00:00Z');
    const spy = createTestSmsSpy();
    const service = new AuthService({
      store: createSeededAuthStore(),
      smsProvider: spy.provider,
      clock: () => fakeNow,
    });

    const init = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-1'
    );
    const realE164 = `+91${DEMO_SYNTHETIC_PARENT_MOBILE}`;
    const realOtp = spy.lastOtpFor(realE164)!;

    // Plaintext OTP AND plaintext mobile number must NEVER appear inside stored challenge
    const stored = service.store.challenges.get(init.challengeId)!;
    const storedJson = JSON.stringify(stored);
    expect(storedJson).not.toContain(realOtp);
    expect(storedJson).not.toContain(DEMO_SYNTHETIC_PARENT_MOBILE);
    expect(stored.otpHash?.algorithm).toBe('scrypt');
    expect(stored.encryptedMobileDestination?.algorithm).toBe('aes-256-gcm');

    // Resend cooldown enforced before 60s
    await expect(service.resendParentOtpChallenge(init.challengeId, 'ip-1')).rejects.toThrow(/wait/i);

    // Exhaust attempt limit with wrong OTPs -> wipes otpHash and encrypted destination
    const wrongOtp = realOtp === '000000' ? '999999' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS - 1; i += 1) {
      await expect(
        service.verifyOtpChallenge({ challengeId: init.challengeId, otpCode: wrongOtp }, 'ip-1')
      ).rejects.toThrow(/Invalid verification code/i);
    }
    await expect(
      service.verifyOtpChallenge({ challengeId: init.challengeId, otpCode: wrongOtp }, 'ip-1')
    ).rejects.toThrow(/Too many incorrect attempts/i);
    const storedAfterMax = service.store.challenges.get(init.challengeId)!;
    expect(storedAfterMax.otpHash).toBeNull();
    expect(storedAfterMax.encryptedMobileDestination).toBeNull();

    // Even the real OTP is now rejected because challenge was consumed on max attempts
    await expect(
      service.verifyOtpChallenge({ challengeId: init.challengeId, otpCode: realOtp }, 'ip-1')
    ).rejects.toThrow(/Invalid or expired/i);

    // Test OTP expiry -> wipes otpHash and encrypted destination
    const init2 = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-2'
    );
    const realOtp2 = spy.lastOtpFor(realE164)!;
    fakeNow += OTP_TTL_MS + 1000;
    await expect(
      service.verifyOtpChallenge({ challengeId: init2.challengeId, otpCode: realOtp2 }, 'ip-2')
    ).rejects.toThrow(/expired/i);
    const stored2 = service.store.challenges.get(init2.challengeId)!;
    expect(stored2.otpHash).toBeNull();
    expect(stored2.encryptedMobileDestination).toBeNull();

    // Verify resend decrypts real E.164 destination (never a placeholder!) and verifies new OTP
    spy.sent.length = 0;
    const init3 = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-3'
    );
    const initialOtp3 = spy.lastOtpFor(realE164)!;
    fakeNow += OTP_RESEND_COOLDOWN_MS + 500;
    const resent = await service.resendParentOtpChallenge(init3.challengeId, 'ip-3');
    expect(resent.deliveryStatus).toBe('sent');
    expect(spy.sent).toHaveLength(2);
    expect(spy.sent[1].mobileE164).toBe(realE164);
    expect(spy.sent[1].mobileE164).not.toContain('placeholder');
    expect(spy.sent[1].mobileE164).not.toContain('lookup');

    const resentOtp3 = spy.sent[1].otpCode;
    // Verify using resent OTP succeeds and wipes encrypted destination + OTP hash
    if (resentOtp3 !== initialOtp3) {
      await expect(
        service.verifyOtpChallenge({ challengeId: init3.challengeId, otpCode: initialOtp3 }, 'ip-3')
      ).rejects.toThrow(/Invalid verification code/i);
    }
    const verified3 = await service.verifyOtpChallenge({ challengeId: init3.challengeId, otpCode: resentOtp3 }, 'ip-3');
    expect(verified3.verified).toBe(true);
    const stored3 = service.store.challenges.get(init3.challengeId)!;
    expect(stored3.otpHash).toBeNull();
    expect(stored3.encryptedMobileDestination).toBeNull();

    // Tampered encrypted destination must fail cleanly and wipe the challenge
    const init4 = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-4'
    );
    const stored4 = service.store.challenges.get(init4.challengeId)!;
    stored4.encryptedMobileDestination = {
      ...stored4.encryptedMobileDestination!,
      ciphertextHex: stored4.encryptedMobileDestination!.ciphertextHex.replace(/^./, (c) =>
        c === '0' ? '1' : '0'
      ),
    };
    fakeNow += OTP_RESEND_COOLDOWN_MS + 500;
    await expect(service.resendParentOtpChallenge(init4.challengeId, 'ip-4')).rejects.toThrow(/invalid or expired/i);
    const stored4After = service.store.challenges.get(init4.challengeId)!;
    expect(stored4After.consumed).toBe(true);
    expect(stored4After.encryptedMobileDestination).toBeNull();
  });

  it('completes parent registration, links all eligible children, blocks duplicates, and enforces parent-only student password resets', async () => {
    const spy = createTestSmsSpy();
    const service = new AuthService({ store: createSeededAuthStore(), smsProvider: spy.provider });

    const init = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-reg'
    );
    const otp = spy.lastOtpFor(`+91${DEMO_SYNTHETIC_PARENT_MOBILE}`)!;
    const verified = await service.verifyOtpChallenge({ challengeId: init.challengeId, otpCode: otp }, 'ip-reg');

    const reg = await service.completeParentRegistration({
      registrationToken: verified.registrationToken,
      displayName: 'Debashish Sen',
      password: 'ParentPassword2026',
      confirmPassword: 'ParentPassword2026',
    });

    expect(reg.user.role).toBe('parent');
    expect(reg.linkedStudentCount).toBe(2);

    // Reusing the single-use token must fail
    await expect(
      service.completeParentRegistration({
        registrationToken: verified.registrationToken,
        password: 'AnotherPassword99',
        confirmPassword: 'AnotherPassword99',
      })
    ).rejects.toThrow(/expired/i);

    // Duplicate registration for the same school + mobile must NOT send a registration OTP
    spy.sent.length = 0;
    const dupInit = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-dup'
    );
    expect(spy.sent).toHaveLength(0);
    expect(dupInit.message).toMatch(/If this mobile number is registered/i);

    // Linked parent can view linked children, and independent student login & password issuance are disabled (parent-only policy)
    const childId = reg.linkedStudents[0].studentId;
    const children = await service.listLinkedChildrenForParent(reg.user);
    expect(children).toHaveLength(reg.linkedStudents.length);
    const matchedChild = children.find((c) => c.studentId === childId)!;
    expect(matchedChild).toBeTruthy();
    expect(matchedChild.studentLoginEnabled).toBe(false);
    expect(matchedChild.canResetStudentPassword).toBe(false);

    await expect(service.resetStudentPasswordByParent(reg.user, childId)).rejects.toMatchObject({
      statusCode: 403,
      code: 'STUDENT_LOGIN_DISABLED',
    });

    const storeSnapshot = JSON.stringify({
      users: Array.from(service.store.users.values()),
      meta: Array.from(service.store.studentCredentialMeta.values()),
      logs: service.store.auditLogs,
    });
    expect(storeSnapshot).not.toContain('ParentPassword2026');

    // Direct student login is blocked by policy (403 STUDENT_LOGIN_DISABLED)
    await expect(
      service.loginStudent({
        schoolId: DEMO_SCHOOL.id,
        username: children[0].username,
        password: 'AnyPassword123',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'STUDENT_LOGIN_DISABLED',
    });

    // Repository-level cross-school isolation for parent password reset remains enforced
    const otherSchoolParent = {
      ...reg.user,
      uid: 'usr-par-other',
      schoolId: DEMO_SECONDARY_SCHOOL_ID,
    };
    const otherReset = await service.repo.resetStudentPasswordAtomic({
      actorUid: otherSchoolParent.uid,
      actorName: otherSchoolParent.displayName,
      actorRole: otherSchoolParent.role,
      actorSchoolId: otherSchoolParent.schoolId,
      studentId: childId,
      nowIso: new Date().toISOString(),
      nowMs: Date.now(),
      newStudentUidIfMissing: 'usr-stu-test-cross',
      newPasswordHash: hashSecret('UnusedCrossPass123'),
      auditLogId: 'aud-cross-test',
      auditTimestampLabel: 'test',
    });
    expect(otherReset.ok).toBe(false);
    if (!otherReset.ok) {
      expect([403, 404]).toContain(otherReset.statusCode);
    }

    const crossSchoolLink = await service.repo.resetStudentPasswordAtomic({
      actorUid: reg.user.uid,
      actorName: reg.user.displayName,
      actorRole: reg.user.role,
      actorSchoolId: reg.user.schoolId,
      studentId: 'stu-northstar-01',
      nowIso: new Date().toISOString(),
      nowMs: Date.now(),
      newStudentUidIfMissing: 'usr-stu-test-cross2',
      newPasswordHash: hashSecret('UnusedCrossPass123'),
      auditLogId: 'aud-cross-test-2',
      auditTimestampLabel: 'test',
    });
    expect(crossSchoolLink.ok).toBe(false);
    if (!crossSchoolLink.ok) {
      expect([403, 404]).toContain(crossSchoolLink.statusCode);
    }
  });

  it('prevents role escalation, enforces bootstrap locking, and isolates school administrators by schoolId', async () => {
    const spy = createTestSmsSpy();
    const service = new AuthService({ store: createSeededAuthStore(), smsProvider: spy.provider });

    // One-time bootstrap succeeds once and immediately locks
    const adminRes = await service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Admin One',
      email: 'admin1@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });
    expect(adminRes.user.role).toBe('school_admin');

    await expect(
      service.bootstrapInitialAdmin({
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Attacker',
        email: 'attacker@vda-demo.invalid',
        password: 'EvilPassword2026',
        confirmPassword: 'EvilPassword2026',
      })
    ).rejects.toThrow(/locked/i);

    // school_admin CANNOT create super_admin
    await expect(
      service.createStaffAccount(adminRes.user, {
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Fake Super',
        email: 'super@vda-demo.invalid',
        role: 'super_admin',
        initialPassword: 'StrongPassword99',
      })
    ).rejects.toThrow(/permission/i);

    // school_admin CANNOT access or create staff in another school
    await expect(service.listStaffAccounts(adminRes.user, DEMO_SECONDARY_SCHOOL_ID)).rejects.toThrow(/another school/i);
    await expect(
      service.createStaffAccount(adminRes.user, {
        schoolId: DEMO_SECONDARY_SCHOOL_ID,
        displayName: 'Cross School Staff',
        email: 'cross@nsa-demo.invalid',
        role: 'teacher',
        initialPassword: 'StrongPassword99',
      })
    ).rejects.toThrow(/another school/i);

    // school_admin can create a teacher in their own school and deactivate them (revoking sessions)
    const teacher = await service.createStaffAccount(adminRes.user, {
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Rituparna Ghosh',
      email: 'rituparna@vda-demo.invalid',
      role: 'teacher',
      initialPassword: 'TeacherPassword9',
    });
    const teacherLogin = await service.loginStaff({
      schoolId: DEMO_SCHOOL.id,
      email: teacher.email,
      password: 'TeacherPassword9',
    });
    expect((await service.authenticateToken(teacherLogin.accessToken)).uid).toBe(teacher.uid);

    await service.updateStaffAccount(adminRes.user, teacher.uid, { isActive: false });
    await expect(service.authenticateToken(teacherLogin.accessToken)).rejects.toThrow(/expired|no longer valid/i);

    // school_admin cannot deactivate themselves or escalate own role
    await expect(service.updateStaffAccount(adminRes.user, adminRes.user.uid, { isActive: false })).rejects.toThrow(/not authorized/i);
    expect(canAssignRole({ actorRole: 'school_admin', actorSchoolId: DEMO_SCHOOL.id, targetSchoolId: DEMO_SCHOOL.id, targetRole: 'super_admin' })).toBe(false);
    expect(canManageAccount({ actorUid: adminRes.user.uid, actorRole: 'school_admin', actorSchoolId: DEMO_SCHOOL.id, targetUid: adminRes.user.uid, targetRole: 'school_admin', targetSchoolId: DEMO_SCHOOL.id })).toBe(false);
  });

  it('validates CSV imports, blocks duplicates/conflicts/cross-school rows, neutralizes formulas, and commits clean batches with auto-linking', async () => {
    const spy = createTestSmsSpy();
    const service = new AuthService({ store: createSeededAuthStore(), smsProvider: spy.provider });
    const admin = await service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Admin One',
      email: 'admin1@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });

    // Reject spoofed non-ZIP .xlsx file
    await expect(
      parseStudentImportFile({
        fileName: 'fake.xlsx',
        buffer: Buffer.from('not a real zip workbook', 'utf8'),
      })
    ).rejects.toThrow(/Invalid XLSX/i);

    // Neutralize formula-injection strings
    expect(neutralizeCsvCell('=CMD("calc")')).toBe('\'=CMD("calc")');

    // Duplicate username collision resolution
    const u = generateStudentUsername({
      fullName: 'Aarav Sen',
      admissionId: 'DEMO-2026-0142',
      existingUsernames: new Set(['aarav.sen.0142']),
    });
    expect(u).toBe('aarav.sen.0142.2');

    // Invalid batch with duplicate in file, conflicting existing mobile, cross-school row, and bad mobile
    const badCsv = [
      'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,schoolId',
      'DEMO-2026-0142,Aarav Conflict,Class VIII,Section A,14,9123456789,2026-27,vda-krishnapur-demo',
      'DUP-2026-001,Rina Pal,Class VI,Section A,5,9000007777,2026-27,vda-krishnapur-demo',
      'DUP-2026-001,Rina Pal,Class VI,Section A,5,9000008888,2026-27,vda-krishnapur-demo',
      'XSCH-2026-001,Cross School,Class VI,Section A,8,9000009999,2026-27,other-school-demo',
      'BAD-2026-001,Bad Mobile,Class VI,Section A,9,12345,2026-27,vda-krishnapur-demo',
    ].join('\n');

    const parsedBad = await parseStudentImportFile({
      fileName: 'bad-roster.csv',
      buffer: Buffer.from(badCsv, 'utf8'),
    });
    const badReport = await service.validateStudentImport({
      actor: admin.user,
      schoolId: DEMO_SCHOOL.id,
      academicYear: '2026-27',
      fileName: 'bad-roster.csv',
      records: parsedBad.records,
    });
    expect(badReport.canCommit).toBe(false);
    expect(badReport.issues.some((i) => i.code === 'CONFLICTING_PARENT_MOBILE')).toBe(true);
    expect(badReport.issues.some((i) => i.code === 'SCHOOL_MISMATCH')).toBe(true);
    expect(badReport.issues.some((i) => i.code === 'INVALID_FIELD')).toBe(true);

    // Register parent first to verify auto-linking on clean commit
    const init = await service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-import'
    );
    const otp = spy.lastOtpFor(`+91${DEMO_SYNTHETIC_PARENT_MOBILE}`)!;
    const ver = await service.verifyOtpChallenge({ challengeId: init.challengeId, otpCode: otp }, 'ip-import');
    await service.completeParentRegistration({
      registrationToken: ver.registrationToken,
      password: 'ParentPassword2026',
      confirmPassword: 'ParentPassword2026',
    });

    // Clean batch including a sibling sharing the verified parent mobile
    const goodCsv = [
      'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
      `DEMO-2026-0950,Ishaan Sen,Class III,Section A,4,${DEMO_SYNTHETIC_PARENT_MOBILE},2026-27,Debashish Sen,father`,
      'DEMO-2026-0951,Kabir Chatterjee,Class VI,Section A,12,9000007123,2026-27,Sujit Chatterjee,father',
    ].join('\n');

    const parsedGood = await parseStudentImportFile({
      fileName: 'clean-roster.csv',
      buffer: Buffer.from(goodCsv, 'utf8'),
    });
    const commit = await service.commitStudentImport({
      actor: admin.user,
      schoolId: DEMO_SCHOOL.id,
      academicYear: '2026-27',
      fileName: 'clean-roster.csv',
      records: parsedGood.records,
    });

    expect(commit.importedCount).toBe(2);
    expect(commit.linkedParentsCount).toBe(1); // Ishaan auto-linked to Debashish
    expect(commit.auditLogId).toBeTruthy();
  });

  it('enforces HTTP auth guards, HttpOnly SameSite=None Partitioned cookies, CSRF protection, and security headers', async () => {
    const spy = createTestSmsSpy();
    const { app } = createExpressApp({ smsProvider: spy.provider });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const unauthRes = await fetch(`${baseUrl}/api/admin/staff`);
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(unauthRes.headers.get('cache-control')).toBe('no-store');

      const statusRes = await fetch(`${baseUrl}/api/auth/status?schoolId=${DEMO_SCHOOL.id}`);
      expect(statusRes.status).toBe(200);
      const statusJson = await statusRes.json();
      expect(statusJson.adminBootstrapRequired).toBe(true);
      expect(statusJson.smsProviderConfigured).toBe(true);
      expect(statusJson.storageBackend).toBe('memory_preview');
      expect(statusJson.productionReady).toBe(false);

      // Bootstrap emits hardened HttpOnly; Secure; SameSite=None; Partitioned session cookie
      const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          displayName: 'Admin Cookie Test',
          email: 'cookie-admin@vda-demo.invalid',
          password: 'AdminPassword2026',
          confirmPassword: 'AdminPassword2026',
        }),
      });
      expect(bootRes.status).toBe(201);
      const setCookie = bootRes.headers.get('set-cookie') || '';
      expect(setCookie).toContain('vda_session=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('SameSite=None');
      expect(setCookie).toContain('Partitioned');
      const cookiePair = setCookie.split(';')[0];

      // Cookie-authenticated GET succeeds
      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: cookiePair },
      });
      expect(meRes.status).toBe(200);

      // Cookie-authenticated mutating POST WITHOUT Origin or X-Requested-With is blocked (CSRF)
      const csrfFail = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookiePair },
      });
      expect(csrfFail.status).toBe(403);
      const csrfFailJson = await csrfFail.json();
      expect(csrfFailJson.code).toBe('CSRF_REJECTED');

      // Cookie-authenticated mutating POST WITH X-Requested-With: VDA-Connect succeeds & clears cookie
      const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookiePair, 'X-Requested-With': 'VDA-Connect' },
      });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get('set-cookie') || '').toContain('Max-Age=0');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('fails closed in production on missing Firebase credentials, memory mode, emulator flag, or weak/ephemeral secrets', () => {
    // 1. Missing everything in production -> throws FirebaseConfigError
    expect(() =>
      validateRuntimeAuthConfig({ NODE_ENV: 'production' })
    ).toThrow(FirebaseConfigError);

    // 2. Explicit AUTH_STORAGE_MODE=memory forbidden in production
    try {
      validateRuntimeAuthConfig({
        NODE_ENV: 'production',
        AUTH_STORAGE_MODE: 'memory',
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(FirebaseConfigError);
      expect((err as FirebaseConfigError).issues.join(' ')).toMatch(/memory/i);
    }

    // 3. FIRESTORE_EMULATOR_HOST forbidden in production
    try {
      validateRuntimeAuthConfig({
        NODE_ENV: 'production',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(FirebaseConfigError);
      expect((err as FirebaseConfigError).issues.join(' ')).toMatch(/emulator/i);
    }

    // 4. Placeholder secrets rejected
    expect(() =>
      assertProductionCryptoSecrets({
        AUTH_PHONE_INDEX_SECRET: 'MY_PLACEHOLDER_SECRET_CHANGE_ME_123456',
        AUTH_SESSION_SECRET: 'short',
        AUTH_OTP_ENCRYPTION_KEY: '',
      })
    ).toThrow(/Invalid production cryptographic configuration/i);

    // 5. Ephemeral key fallback and InMemoryAuthRepository blocked under NODE_ENV=production
    const prevNodeEnv = process.env.NODE_ENV;
    const prevPhoneSecret = process.env.AUTH_PHONE_INDEX_SECRET;
    process.env.NODE_ENV = 'production';
    delete process.env.AUTH_PHONE_INDEX_SECRET;
    try {
      expect(() => computeMobileBlindIndex(DEMO_SCHOOL.id, '+919000004321')).toThrow(/ephemeral fallback is forbidden/i);
      expect(() => new InMemoryAuthRepository()).toThrow(/strictly forbidden/i);
      expect(() => new AuthService({ smsProvider: createEnvSmsProvider() })).toThrow(/FirestoreAuthRepository/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevPhoneSecret !== undefined) process.env.AUTH_PHONE_INDEX_SECRET = prevPhoneSecret;
    }

    // 6. Valid production config passes
    const valid = validateRuntimeAuthConfig({
      NODE_ENV: 'production',
      AUTH_STORAGE_MODE: 'firestore',
      FIREBASE_PROJECT_ID: 'vda-connect-live-9012',
      FIREBASE_CLIENT_EMAIL: 'auth-service@vda-connect-live-9012.iam.gserviceaccount.com',
      FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0\n-----END PRIVATE KEY-----\n',
      AUTH_PHONE_INDEX_SECRET: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
      AUTH_SESSION_SECRET: 'z9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k4j3i2h1g0',
      AUTH_OTP_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    });
    expect(valid.mode).toBe('firestore');
    expect(valid.isProduction).toBe(true);
  });

  it('supports cursor pagination, cross-school isolation, stripped blind indexes, and multi-parent linking', async () => {
    const { provider } = createTestSmsSpy();
    const { app, service } = createExpressApp({ smsProvider: provider });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/api`;

    try {
      const admin = await service.bootstrapInitialAdmin({
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Scale Admin',
        email: 'scale-admin@vda-demo.invalid',
        password: 'AdminPassword2026',
        confirmPassword: 'AdminPassword2026',
      });
      const authHeader = {
        Authorization: `Bearer ${admin.accessToken}`,
        'Content-Type': 'application/json',
      };

      // Import 6 synthetic students (split across 2 families)
      const csvRows = [
        'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
        'SCL-2026-0001,Arjun Roy,Class VIII,Section A,1,9000011101,2026-27,Suman Roy,father',
        'SCL-2026-0002,Diya Roy,Class VI,Section B,2,9000011101,2026-27,Suman Roy,father',
        'SCL-2026-0003,Riya Pal,Class VIII,Section A,3,9000011102,2026-27,Neha Pal,mother',
        'SCL-2026-0004,Kabir Dutta,Class IX,Section A,4,9000011103,2026-27,Raju Dutta,father',
        'SCL-2026-0005,Meera Sen,Class X,Section A,5,9000011104,2026-27,Bani Sen,mother',
        'SCL-2026-0006,Rohan Ghosh,Class VIII,Section A,6,9000011105,2026-27,Amit Ghosh,father',
      ].join('\n');

      const commitRes = await fetch(`${base}/admin/students/import/commit`, {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          academicYear: '2026-27',
          fileName: 'scale-check.csv',
          fileBase64: Buffer.from(csvRows, 'utf8').toString('base64'),
        }),
      });
      expect(commitRes.status).toBe(201);
      const commitBody = await commitRes.json();
      expect(commitBody.importedCount).toBe(6);

      // Walk paginated student endpoint (limit=3) with zero duplicates and no blind-index leaks
      const seenIds = new Set<string>();
      let cursor: string | null = null;
      let pages = 0;
      do {
        const qs = new URLSearchParams({
          schoolId: DEMO_SCHOOL.id,
          limit: '3',
          ...(cursor ? { cursor } : {}),
        });
        const pageRes = await fetch(`${base}/admin/students?${qs.toString()}`, {
          headers: authHeader,
        });
        expect(pageRes.status).toBe(200);
        const pageBody = await pageRes.json();
        expect(pageBody.students.length).toBeLessThanOrEqual(3);
        for (const s of pageBody.students) {
          expect(seenIds.has(s.studentId)).toBe(false);
          expect(s.parentMobileBlindIndex).toBeUndefined();
          seenIds.add(s.studentId);
        }
        cursor = pageBody.hasMore ? pageBody.nextCursor : null;
        pages += 1;
      } while (cursor && pages < 10);
      expect(seenIds.size).toBe(8); // 2 seeded + 6 imported
      expect(pages).toBe(3);

      // Search by admissionCode prefix
      const searchRes = await fetch(
        `${base}/admin/students?schoolId=${DEMO_SCHOOL.id}&search=SCL-2026-0003&searchField=admissionCode`,
        { headers: authHeader }
      );
      const searchBody = await searchRes.json();
      expect(searchBody.students).toHaveLength(1);
      expect(searchBody.students[0].admissionCode).toBe('SCL-2026-0003');

      // Cross-school denial on paginated students
      const crossRes = await fetch(
        `${base}/admin/students?schoolId=${DEMO_SECONDARY_SCHOOL_ID}&limit=5`,
        { headers: authHeader }
      );
      expect(crossRes.status).toBe(403);

      // Paginated staff & audit logs return expected envelope
      const staffRes = await fetch(`${base}/admin/staff?schoolId=${DEMO_SCHOOL.id}&limit=10`, {
        headers: authHeader,
      });
      expect(staffRes.status).toBe(200);
      const staffBody = await staffRes.json();
      expect(Array.isArray(staffBody.staff)).toBe(true);
      expect(typeof staffBody.hasMore).toBe('boolean');

      const logRes = await fetch(`${base}/admin/audit-logs?schoolId=${DEMO_SCHOOL.id}&limit=2`, {
        headers: authHeader,
      });
      expect(logRes.status).toBe(200);
      const logBody = await logRes.json();
      expect(logBody.logs.length).toBeLessThanOrEqual(2);

      // Verify O(batch) import validator catches existing admissionCode conflict
      const dupRes = await fetch(`${base}/admin/students/import/validate`, {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          academicYear: '2026-27',
          fileName: 'dup.csv',
          fileBase64: Buffer.from(
            'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear\nSCL-2026-0001,Arjun Roy,Class VIII,Section A,1,9000011101,2026-27',
            'utf8'
          ).toString('base64'),
        }),
      });
      expect(dupRes.status).toBe(200);
      const dupBody = await dupRes.json();
      expect(dupBody.canCommit).toBe(false);
      expect(dupBody.errorCount).toBe(1);

      // Parent-link endpoint rejects malformed IDs containing '/', cross-school requests, and non-admins
      const badIdRes = await fetch(`${base}/admin/parent-links`, {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          parentUid: 'bad/uid',
          studentId: 'stu-1',
        }),
      });
      expect(badIdRes.status).toBe(400);

      const crossLinkRes = await fetch(`${base}/admin/parent-links`, {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify({
          schoolId: DEMO_SECONDARY_SCHOOL_ID,
          parentUid: 'usr-par-x',
          studentId: 'stu-northstar-01',
        }),
      });
      expect(crossLinkRes.status).toBe(403);

      const teacher = await service.createStaffAccount(admin.user, {
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Test Teacher',
        email: 'review-teacher@vda-demo.invalid',
        role: 'teacher',
        initialPassword: 'TeacherPassword2026',
      });
      const teacherLogin = await service.loginStaff({
        schoolId: DEMO_SCHOOL.id,
        email: teacher.email,
        password: 'TeacherPassword2026',
      });
      const nonAdminLinkRes = await fetch(`${base}/admin/parent-links`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${teacherLogin.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          parentUid: 'usr-par-x',
          studentId: 'stu-1',
        }),
      });
      expect(nonAdminLinkRes.status).toBe(403);

      // Inactive parent cannot be linked
      const inactiveParentId = 'usr-par-inactive';
      service.store.users.set(inactiveParentId, {
        uid: inactiveParentId,
        schoolId: DEMO_SCHOOL.id,
        role: 'parent',
        displayName: 'Inactive Parent',
        firstName: 'Inactive',
        passwordHash: { algorithm: 'scrypt', saltHex: '00', hashHex: '00' },
        isActive: false,
        tokenVersion: 1,
        isSyntheticDemo: true,
        createdAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      });
      const targetStuId = commitBody.provisionedStudents[0].studentId;
      const inactiveRes = await fetch(`${base}/admin/parent-links`, {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          parentUid: inactiveParentId,
          studentId: targetStuId,
          relationship: 'guardian',
        }),
      });
      expect(inactiveRes.status).toBe(409);
      expect((await inactiveRes.json()).code).toBe('PARENT_INACTIVE');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('exposes school-scoped resumable import job inspection and resume HTTP endpoints with fingerprint and RBAC enforcement', async () => {
    const { provider } = createTestSmsSpy();
    const { app, service } = createExpressApp({ smsProvider: provider });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/api`;

    try {
      const adminA = await service.bootstrapInitialAdmin({
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Import HTTP Admin A',
        email: 'imp-http-a@vda-demo.invalid',
        password: 'AdminPassword2026',
        confirmPassword: 'AdminPassword2026',
      });
      const adminB = await service.bootstrapInitialAdmin({
        schoolId: DEMO_SECONDARY_SCHOOL_ID,
        displayName: 'Import HTTP Admin B',
        email: 'imp-http-b@northstar-demo.invalid',
        password: 'AdminPassword2026',
        confirmPassword: 'AdminPassword2026',
      });
      const teacher = await service.createStaffAccount(adminA.user, {
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Non Admin Teacher',
        email: 'imp-teacher@vda-demo.invalid',
        role: 'teacher',
        initialPassword: 'TeacherPassword2026',
      });
      const teacherLogin = await service.loginStaff({
        schoolId: DEMO_SCHOOL.id,
        email: teacher.email,
        password: 'TeacherPassword2026',
      });

      const headersA = { Authorization: `Bearer ${adminA.accessToken}`, 'Content-Type': 'application/json' };
      const headersB = { Authorization: `Bearer ${adminB.accessToken}`, 'Content-Type': 'application/json' };
      const headersT = { Authorization: `Bearer ${teacherLogin.accessToken}`, 'Content-Type': 'application/json' };

      const csvLines = [
        'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
      ];
      for (let i = 1; i <= 60; i += 1) {
        const pad = String(i).padStart(4, '0');
        csvLines.push(
          `HTTP-2026-${pad},Http Student${i},Class VI,Section A,${(i % 40) + 1},9${String(510000000 + i).slice(0, 9)},2026-27,Parent ${i},mother`
        );
      }
      const csvBuf = Buffer.from(csvLines.join('\n'), 'utf8');
      const modifiedBuf = Buffer.from(csvLines.join('\n').replace('Http Student1,', 'Changed Student1,'), 'utf8');
      const importId = 'imp-http-resumable-60';

      // Commit via HTTP with custom importId -> succeeds and returns job metadata
      const commitRes = await fetch(`${base}/admin/students/import/commit`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          academicYear: '2026-27',
          fileName: 'http-60.csv',
          importId,
          fileBase64: csvBuf.toString('base64'),
        }),
      });
      expect(commitRes.status).toBe(201);
      const commitBody = await commitRes.json();
      expect(commitBody.importId).toBe(importId);
      expect(commitBody.status).toBe('completed');
      expect(commitBody.totalRows).toBe(60);
      expect(commitBody.importedCount).toBe(60);
      expect(commitBody.totalChunks).toBe(2);
      expect(commitBody.lastCommittedChunkIndex).toBe(1);
      expect(commitBody.remainingRowsCount).toBe(0);

      // List & inspect import jobs
      const listRes = await fetch(`${base}/admin/students/imports?schoolId=${DEMO_SCHOOL.id}`, {
        headers: headersA,
      });
      expect(listRes.status).toBe(200);
      const listBody = await listRes.json();
      expect(listBody.imports).toHaveLength(1);
      expect(listBody.imports[0].importId).toBe(importId);
      expect(JSON.stringify(listBody)).not.toContain('Http Student1');

      const getRes = await fetch(`${base}/admin/students/imports/${importId}?schoolId=${DEMO_SCHOOL.id}`, {
        headers: headersA,
      });
      expect(getRes.status).toBe(200);
      const getBody = await getRes.json();
      expect(getBody.importJob.status).toBe('completed');

      // Retrying completed import via /resume is an idempotent no-op
      const resumeOkRes = await fetch(`${base}/admin/students/import/${importId}/resume`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          academicYear: '2026-27',
          fileName: 'http-60.csv',
          fileBase64: csvBuf.toString('base64'),
        }),
      });
      expect(resumeOkRes.status).toBe(200);
      const resumeOkBody = await resumeOkRes.json();
      expect(resumeOkBody.chunksCommitted).toBe(0);
      expect(resumeOkBody.chunksSkipped).toBe(2);
      expect(resumeOkBody.importedCount).toBe(60);

      // Modified file using same importId rejected with 409 IMPORT_FINGERPRINT_MISMATCH
      const mismatchRes = await fetch(`${base}/admin/students/import/${importId}/resume`, {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({
          schoolId: DEMO_SCHOOL.id,
          academicYear: '2026-27',
          fileName: 'http-60.csv',
          fileBase64: modifiedBuf.toString('base64'),
        }),
      });
      expect(mismatchRes.status).toBe(409);
      expect((await mismatchRes.json()).code).toBe('IMPORT_FINGERPRINT_MISMATCH');

      // Non-admin teacher denied (403)
      const teacherListRes = await fetch(`${base}/admin/students/imports?schoolId=${DEMO_SCHOOL.id}`, {
        headers: headersT,
      });
      expect(teacherListRes.status).toBe(403);

      // Cross-school admin denied (403 querying School A, 404 querying School B)
      const crossGetRes = await fetch(`${base}/admin/students/imports/${importId}?schoolId=${DEMO_SCHOOL.id}`, {
        headers: headersB,
      });
      expect(crossGetRes.status).toBe(403);
      const crossOwnRes = await fetch(`${base}/admin/students/imports/${importId}?schoolId=${DEMO_SECONDARY_SCHOOL_ID}`, {
        headers: headersB,
      });
      expect(crossOwnRes.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
