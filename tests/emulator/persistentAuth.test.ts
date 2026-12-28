import crypto from 'crypto';
import { deleteApp } from 'firebase-admin/app';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_SCHOOL } from '../../packages/synthetic-data';
import { AuthService, OTP_MAX_ATTEMPTS, OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS } from '../../server/authService';
import { DEMO_SECONDARY_SCHOOL_ID, DEMO_SYNTHETIC_PARENT_MOBILE } from '../../server/authStore';
import { initFirebaseAdminFirestore } from '../../server/firebaseAdmin';
import { FirestoreAuthRepository } from '../../server/firestoreAuthRepository';
import { parseStudentImportFile } from '../../server/importParser';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';

/**
 * VDA Connect — Phase 2B Persistent Firestore Authentication Integration Tests
 *
 * Runs against the REAL Firebase Firestore Emulator (FIRESTORE_EMULATOR_HOST).
 * Simulates server restarts by creating fresh Firebase Admin apps, fresh
 * FirestoreAuthRepository instances, and fresh AuthService instances.
 */

const PROJECT_ID = 'demo-vda-connect';
const TEST_PHONE_SECRET = 'test-phone-secret-0123456789abcdef0123456789';
const TEST_SESSION_SECRET = 'test-session-secret-abcdef0123456789abcdef01';
const TEST_OTP_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

let instanceCounter = 0;
const createdApps: Array<ReturnType<typeof initFirebaseAdminFirestore>['app']> = [];

function createTestSmsSpy(): {
  provider: SmsOtpProvider;
  sent: SmsOtpDispatchRequest[];
  lastOtpFor: (mobileE164: string) => string | undefined;
} {
  const sent: SmsOtpDispatchRequest[] = [];
  return {
    sent,
    provider: {
      isConfigured: true,
      providerName: 'emulator-test-spy',
      async sendOtp(req) {
        sent.push(req);
        return {
          status: 'sent',
          providerName: 'emulator-test-spy',
          providerMessageId: `em-spy-${sent.length}`,
        };
      },
    },
    lastOtpFor(mobileE164: string) {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        if (sent[i].mobileE164 === mobileE164) return sent[i].otpCode;
      }
      return undefined;
    },
  };
}

function createFreshService(opts: {
  smsProvider: SmsOtpProvider;
  clock?: () => number;
}) {
  instanceCounter += 1;
  const appName = `vda-phase2b-test-${instanceCounter}-${Date.now()}`;
  const { app, db } = initFirebaseAdminFirestore({
    appName,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AUTH_STORAGE_MODE: 'emulator',
      FIREBASE_PROJECT_ID: PROJECT_ID,
      FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
    },
  });
  createdApps.push(app);
  const repository = new FirestoreAuthRepository(db);
  const service = new AuthService({
    repository,
    smsProvider: opts.smsProvider,
    clock: opts.clock,
    storageBackend: 'firestore_emulator',
  });
  return { db, repository, service };
}

async function clearEmulatorFirestore() {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host) throw new Error('FIRESTORE_EMULATOR_HOST must be set for persistentAuth tests.');
  const res = await fetch(
    `http://${host}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: 'DELETE' }
  );
  if (!res.ok) {
    throw new Error(`Failed to clear Firestore emulator: ${res.status}`);
  }
}

describe('Phase 2B — Persistent Firestore Auth Repository (Live Emulator)', () => {
  beforeEach(async () => {
    process.env.AUTH_PHONE_INDEX_SECRET = TEST_PHONE_SECRET;
    process.env.AUTH_SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.AUTH_OTP_ENCRYPTION_KEY = TEST_OTP_KEY;
    await clearEmulatorFirestore();
    const spy = createTestSmsSpy();
    const boot = createFreshService({ smsProvider: spy.provider });
    await boot.repository.seedSyntheticDemo();
  });

  afterAll(async () => {
    await Promise.all(createdApps.map((a) => deleteApp(a).catch(() => undefined)));
  });

  it('persists OTP challenges across restarts with AES-256-GCM resend lookup and zero plaintext secrets', async () => {
    let fakeNow = Date.parse('2026-12-23T08:00:00Z');
    const spy = createTestSmsSpy();
    const realE164 = `+91${DEMO_SYNTHETIC_PARENT_MOBILE}`;

    // Server instance #1 initiates OTP challenge
    const s1 = createFreshService({ smsProvider: spy.provider, clock: () => fakeNow });
    const init = await s1.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-restart-1'
    );
    const firstOtp = spy.lastOtpFor(realE164)!;
    expect(firstOtp).toMatch(/^\d{6}$/);

    // Verify raw Firestore document contains ZERO plaintext OTP or mobile number
    const rawDoc = await s1.db.collection('authChallenges').doc(init.challengeId).get();
    expect(rawDoc.exists).toBe(true);
    const rawJson = JSON.stringify(rawDoc.data());
    expect(rawJson).not.toContain(firstOtp);
    expect(rawJson).not.toContain(DEMO_SYNTHETIC_PARENT_MOBILE);
    expect(rawDoc.data()?.otpHash?.algorithm).toBe('scrypt');
    expect(rawDoc.data()?.encryptedMobileDestination?.algorithm).toBe('aes-256-gcm');

    // Simulate FULL server restart -> Server instance #2 resends using encrypted Firestore destination
    fakeNow += OTP_RESEND_COOLDOWN_MS + 1000;
    const s2 = createFreshService({ smsProvider: spy.provider, clock: () => fakeNow });
    const resent = await s2.service.resendParentOtpChallenge(init.challengeId, 'ip-restart-2');
    expect(resent.deliveryStatus).toBe('sent');
    expect(spy.sent).toHaveLength(2);
    expect(spy.sent[1].mobileE164).toBe(realE164);

    // Simulate restart #3 -> wrong OTPs decrement persisted attempt budget
    const s3 = createFreshService({ smsProvider: spy.provider, clock: () => fakeNow });
    const resentOtp = spy.sent[1].otpCode;
    const wrongOtp = resentOtp === '000000' ? '999999' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS - 1; i += 1) {
      await expect(
        s3.service.verifyOtpChallenge({ challengeId: init.challengeId, otpCode: wrongOtp }, 'ip-restart-3')
      ).rejects.toThrow(/Invalid verification code/i);
    }

    // Restart #4 -> final wrong attempt locks out challenge and wipes secrets in Firestore
    const s4 = createFreshService({ smsProvider: spy.provider, clock: () => fakeNow });
    await expect(
      s4.service.verifyOtpChallenge({ challengeId: init.challengeId, otpCode: wrongOtp }, 'ip-restart-4')
    ).rejects.toThrow(/Too many incorrect attempts/i);

    const lockedDoc = await s4.db.collection('authChallenges').doc(init.challengeId).get();
    expect(lockedDoc.data()?.consumed).toBe(true);
    expect(lockedDoc.data()?.otpHash).toBeNull();
    expect(lockedDoc.data()?.encryptedMobileDestination).toBeNull();

    // Expiry enforcement across restart
    const initExp = await s4.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-exp-1'
    );
    const expOtp = spy.lastOtpFor(realE164)!;
    fakeNow += OTP_TTL_MS + 1000;
    const s5 = createFreshService({ smsProvider: spy.provider, clock: () => fakeNow });
    await expect(
      s5.service.verifyOtpChallenge({ challengeId: initExp.challengeId, otpCode: expOtp }, 'ip-exp-2')
    ).rejects.toThrow(/expired/i);
    const expDoc = await s5.db.collection('authChallenges').doc(initExp.challengeId).get();
    expect(expDoc.data()?.consumed).toBe(true);
    expect(expDoc.data()?.otpHash).toBeNull();
    expect(expDoc.data()?.encryptedMobileDestination).toBeNull();
  });

  it('persists parent registration, sessions, and password hashes while enforcing parent-only access across server restarts', async () => {
    const spy = createTestSmsSpy();
    const realE164 = `+91${DEMO_SYNTHETIC_PARENT_MOBILE}`;

    // Server instance #1 completes OTP + registration
    const s1 = createFreshService({ smsProvider: spy.provider });
    const init = await s1.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-reg-1'
    );
    const ver = await s1.service.verifyOtpChallenge(
      { challengeId: init.challengeId, otpCode: spy.lastOtpFor(realE164)! },
      'ip-reg-1'
    );
    const reg = await s1.service.completeParentRegistration({
      registrationToken: ver.registrationToken,
      displayName: 'Debashish Sen',
      password: 'ParentPassword2026',
      confirmPassword: 'ParentPassword2026',
    });
    expect(reg.linkedStudentCount).toBe(2);

    // Server instance #2 (simulated restart): session & registration-token replay check
    const s2 = createFreshService({ smsProvider: spy.provider });
    const authedAfterRestart = await s2.service.authenticateToken(reg.accessToken);
    expect(authedAfterRestart.uid).toBe(reg.user.uid);
    expect(authedAfterRestart.linkedStudentIds).toHaveLength(2);

    // Replay of single-use registration token MUST fail after restart
    await expect(
      s2.service.completeParentRegistration({
        registrationToken: ver.registrationToken,
        password: 'AnotherPassword99',
        confirmPassword: 'AnotherPassword99',
      })
    ).rejects.toThrow(/expired/i);

    // Password hash persisted: parent can log in fresh after restart
    const parentLogin = await s2.service.loginParent({
      schoolId: DEMO_SCHOOL.id,
      mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE,
      password: 'ParentPassword2026',
    });
    expect(parentLogin.user.uid).toBe(reg.user.uid);

    // Logout revokes ONLY the logged-out session persistently
    await s2.service.logout(parentLogin.accessToken);
    const s3 = createFreshService({ smsProvider: spy.provider });
    await expect(s3.service.authenticateToken(parentLogin.accessToken)).rejects.toThrow(/expired/i);
    expect((await s3.service.authenticateToken(reg.accessToken)).uid).toBe(reg.user.uid);

    // Parent-only policy across restarts: linked children remain readable without student login
    const childId = reg.linkedStudents[0].studentId;
    const childUsername = reg.linkedStudents[0].username;
    const childrenAfterRestart = await s3.service.listLinkedChildrenForParent(reg.user);
    expect(childrenAfterRestart).toHaveLength(2);
    expect(childrenAfterRestart[0].studentLoginEnabled).toBe(false);
    expect(childrenAfterRestart[0].canResetStudentPassword).toBe(false);

    // Historical student user record and permanent username lock remain preserved safely
    const stuDocSnap = await s3.db.collection(`schools/${DEMO_SCHOOL.id}/students`).doc(childId).get();
    expect(stuDocSnap.exists).toBe(true);
    const lockId = crypto
      .createHash('sha256')
      .update(childUsername.toLowerCase(), 'utf8')
      .digest('hex');
    const lockSnap = await s3.db.doc(`schools/${DEMO_SCHOOL.id}/studentUsernameLocks/${lockId}`).get();
    expect(lockSnap.exists).toBe(true);

    // Student password reset, direct student login, and student self-profile MUST be blocked
    const s4 = createFreshService({ smsProvider: spy.provider });
    await expect(
      s4.service.resetStudentPasswordByParent(reg.user, childId)
    ).rejects.toMatchObject({ statusCode: 403, code: 'STUDENT_LOGIN_DISABLED' });
    await expect(
      s4.service.resetStudentPasswordByParent(reg.user, 'stu-northstar-01')
    ).rejects.toMatchObject({ statusCode: 403, code: 'STUDENT_LOGIN_DISABLED' });
    await expect(
      s4.service.loginStudent({
        schoolId: DEMO_SCHOOL.id,
        username: childUsername,
        password: 'AnyPassword2026',
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'STUDENT_LOGIN_DISABLED' });
    await expect(
      s4.service.getStudentSelfProfile({
        uid: 'usr-legacy-stu',
        schoolId: DEMO_SCHOOL.id,
        role: 'student',
        displayName: 'Legacy Student',
        firstName: 'Legacy',
        studentId: childId,
        isActive: true,
        isSyntheticDemo: true,
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'STUDENT_LOGIN_DISABLED' });

    // Any legacy persisted student session is rejected AND deleted immediately on restart
    const legacyRawToken = 'legacy-student-session-token-emulator-check';
    const legacyTokenHash = crypto
      .createHmac('sha256', TEST_SESSION_SECRET)
      .update(legacyRawToken)
      .digest('hex');
    await s4.db.doc(`authSessions/${legacyTokenHash}`).set({
      tokenHash: legacyTokenHash,
      uid: (stuDocSnap.data() as { userId?: string }).userId || 'usr-legacy-stu',
      schoolId: DEMO_SCHOOL.id,
      role: 'student',
      tokenVersion: 1,
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60 * 60 * 1000,
    });
    const s5 = createFreshService({ smsProvider: spy.provider });
    await expect(s5.service.authenticateToken(legacyRawToken)).rejects.toMatchObject({
      statusCode: 403,
      code: 'STUDENT_LOGIN_DISABLED',
    });
    const deletedSessionSnap = await s5.db.doc(`authSessions/${legacyTokenHash}`).get();
    expect(deletedSessionSnap.exists).toBe(false);
  });

  it('guarantees atomic uniqueness under concurrent parent registrations, admin bootstraps, and OTP verifications', async () => {
    const spy = createTestSmsSpy();
    const realE164 = `+91${DEMO_SYNTHETIC_PARENT_MOBILE}`;
    const s = createFreshService({ smsProvider: spy.provider });

    // 1. Concurrent admin bootstrap: strictly ONE succeeds, one fails with BOOTSTRAP_LOCKED
    const bootResults = await Promise.allSettled([
      s.service.bootstrapInitialAdmin({
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Admin Race 1',
        email: 'race1@vda-demo.invalid',
        password: 'AdminPassword2026',
        confirmPassword: 'AdminPassword2026',
      }),
      s.service.bootstrapInitialAdmin({
        schoolId: DEMO_SCHOOL.id,
        displayName: 'Admin Race 2',
        email: 'race2@vda-demo.invalid',
        password: 'AdminPassword2026',
        confirmPassword: 'AdminPassword2026',
      }),
    ]);
    const bootFulfilled = bootResults.filter((r) => r.status === 'fulfilled');
    const bootRejected = bootResults.filter((r) => r.status === 'rejected');
    expect(bootFulfilled).toHaveLength(1);
    expect(bootRejected).toHaveLength(1);
    expect((bootRejected[0] as PromiseRejectedResult).reason.code).toBe('BOOTSTRAP_LOCKED');

    // 2. Two independent OTP challenges initiated before parent exists -> concurrent verify & register
    const initA = await s.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-race-a'
    );
    const otpA = spy.lastOtpFor(realE164)!;
    const initB = await s.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-race-b'
    );
    const otpB = spy.lastOtpFor(realE164)!;

    // Concurrent OTP verification on the SAME challenge -> strictly 1 succeeds
    const verRace = await Promise.allSettled([
      s.service.verifyOtpChallenge({ challengeId: initA.challengeId, otpCode: otpA }, 'ip-vr-1'),
      s.service.verifyOtpChallenge({ challengeId: initA.challengeId, otpCode: otpA }, 'ip-vr-2'),
    ]);
    expect(verRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(verRace.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const tokenA = (verRace.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ registrationToken: string }>).value.registrationToken;

    const verB = await s.service.verifyOtpChallenge(
      { challengeId: initB.challengeId, otpCode: otpB },
      'ip-vr-3'
    );

    // Concurrent registration with TWO distinct valid tokens for the same mobile -> parentMobileLock allows strictly 1!
    const regRace = await Promise.allSettled([
      s.service.completeParentRegistration({
        registrationToken: tokenA,
        displayName: 'Race Parent A',
        password: 'ParentPassword2026',
        confirmPassword: 'ParentPassword2026',
      }),
      s.service.completeParentRegistration({
        registrationToken: verB.registrationToken,
        displayName: 'Race Parent B',
        password: 'ParentPassword2026',
        confirmPassword: 'ParentPassword2026',
      }),
    ]);
    const regFulfilled = regRace.filter((r) => r.status === 'fulfilled');
    const regRejected = regRace.filter((r) => r.status === 'rejected');
    expect(regFulfilled).toHaveLength(1);
    expect(regRejected).toHaveLength(1);
    expect((regRejected[0] as PromiseRejectedResult).reason.code).toBe('DUPLICATE_PARENT');
  });

  it('enforces cross-school isolation and atomic CSV student import auto-linking in Firestore', async () => {
    const spy = createTestSmsSpy();
    const s = createFreshService({ smsProvider: spy.provider });

    const admin = await s.service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'VDA Admin',
      email: 'vda-admin@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });

    // Cross-school read/create denied
    await expect(
      s.service.listStaffAccounts(admin.user, DEMO_SECONDARY_SCHOOL_ID)
    ).rejects.toThrow(/another school/i);
    await expect(
      s.service.listAuditLogs(admin.user, DEMO_SECONDARY_SCHOOL_ID)
    ).rejects.toThrow(/another school/i);

    // Register parent first, then import sibling row -> auto-linked atomically in Firestore
    const init = await s.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-imp-1'
    );
    const ver = await s.service.verifyOtpChallenge(
      { challengeId: init.challengeId, otpCode: spy.lastOtpFor(`+91${DEMO_SYNTHETIC_PARENT_MOBILE}`)! },
      'ip-imp-1'
    );
    const parent = await s.service.completeParentRegistration({
      registrationToken: ver.registrationToken,
      password: 'ParentPassword2026',
      confirmPassword: 'ParentPassword2026',
    });

    const csv = [
      'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
      `DEMO-2026-0990,Ishaan Sen,Class III,Section A,4,${DEMO_SYNTHETIC_PARENT_MOBILE},2026-27,Debashish Sen,father`,
      'DEMO-2026-0991,Kabir Chatterjee,Class VI,Section A,12,9000007123,2026-27,Sujit Chatterjee,father',
    ].join('\n');
    const parsed = await parseStudentImportFile({
      fileName: 'phase2b-roster.csv',
      buffer: Buffer.from(csv, 'utf8'),
    });

    const committed = await s.service.commitStudentImport({
      actor: admin.user,
      schoolId: DEMO_SCHOOL.id,
      academicYear: '2026-27',
      fileName: 'phase2b-roster.csv',
      records: parsed.records,
    });
    expect(committed.importedCount).toBe(2);
    expect(committed.linkedParentsCount).toBe(1);

    // Verify persistence after restart
    const sRestart = createFreshService({ smsProvider: spy.provider });
    const children = await sRestart.service.listLinkedChildrenForParent(parent.user);
    expect(children).toHaveLength(3); // 2 seeded + 1 newly imported sibling
    const logs = await sRestart.service.listAuditLogs(admin.user, DEMO_SCHOOL.id);
    expect(logs.length).toBeGreaterThanOrEqual(3);
  });

  it('supports multiple verified parents linked to the same student and chunked imports exceeding 50 rows', async () => {
    const spy = createTestSmsSpy();
    const s = createFreshService({ smsProvider: spy.provider });

    const admin = await s.service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Multi-Parent Admin',
      email: 'mp-admin@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });

    // Register Father (mobile 1, owns 2 seeded children)
    const initF = await s.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-mp-1'
    );
    const verF = await s.service.verifyOtpChallenge(
      { challengeId: initF.challengeId, otpCode: spy.lastOtpFor(`+91${DEMO_SYNTHETIC_PARENT_MOBILE}`)! },
      'ip-mp-1'
    );
    const father = await s.service.completeParentRegistration({
      registrationToken: verF.registrationToken,
      displayName: 'Debashish Sen (Father)',
      password: 'ParentPassword2026',
      confirmPassword: 'ParentPassword2026',
    });

    // Import 60 synthetic students -> MUST commit across 2 Firestore transaction chunks (50 + 10)
    const motherMobile = '9000022211';
    const csvLines = [
      'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
    ];
    for (let i = 1; i <= 60; i += 1) {
      const pad = String(i).padStart(4, '0');
      const mob = i === 1 ? motherMobile : `9${String(120000000 + i).slice(0, 9)}`;
      csvLines.push(
        `CHK-2026-${pad},Student${i} Demo,Class VIII,Section A,${(i % 40) + 1},${mob},2026-27,Parent ${i},mother`
      );
    }
    const parsed = await parseStudentImportFile({
      fileName: 'chunked-60.csv',
      buffer: Buffer.from(csvLines.join('\n'), 'utf8'),
    });

    const tImportStart = Date.now();
    const committed = await s.service.commitStudentImport({
      actor: admin.user,
      schoolId: DEMO_SCHOOL.id,
      academicYear: '2026-27',
      fileName: 'chunked-60.csv',
      records: parsed.records,
    });
    const importMs = Date.now() - tImportStart;
    console.info(`[emulator-measure] chunked 60-row CSV import: ${importMs}ms (${committed.chunksCommitted} tx chunks)`);

    expect(committed.importedCount).toBe(60);
    expect(committed.chunksCommitted).toBe(2);

    // Register Mother (mobile 2, linked initially to imported Student1)
    const initM = await s.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: motherMobile },
      'parent_registration',
      'ip-mp-2'
    );
    const verM = await s.service.verifyOtpChallenge(
      { challengeId: initM.challengeId, otpCode: spy.lastOtpFor(`+91${motherMobile}`)! },
      'ip-mp-2'
    );
    const mother = await s.service.completeParentRegistration({
      registrationToken: verM.registrationToken,
      displayName: 'Rituparna Sen (Mother)',
      password: 'ParentPassword2026',
      confirmPassword: 'ParentPassword2026',
    });

    // Admin links Mother to Father's first seeded child (now BOTH parents share that student)
    const sharedStudentId = father.linkedStudents[0].studentId;
    const unlinkedStudentId = father.linkedStudents[1].studentId;
    await s.service.linkApprovedParentToStudent(admin.user, {
      schoolId: DEMO_SCHOOL.id,
      parentUid: mother.user.uid,
      studentId: sharedStudentId,
      relationship: 'mother',
    });

    const linkedParents = await s.service.listApprovedParentsForStudent(
      admin.user,
      DEMO_SCHOOL.id,
      sharedStudentId
    );
    expect(linkedParents.map((p) => p.parentUid).sort()).toEqual(
      [father.user.uid, mother.user.uid].sort()
    );

    // Both Father and Mother see the shared child read-only; Mother does NOT see the unlinked child
    const fatherChildren = await s.service.listLinkedChildrenForParent(father.user);
    const motherChildren = await s.service.listLinkedChildrenForParent(mother.user);
    expect(fatherChildren.some((c) => c.studentId === sharedStudentId)).toBe(true);
    expect(fatherChildren.some((c) => c.studentId === unlinkedStudentId)).toBe(true);
    expect(motherChildren.some((c) => c.studentId === sharedStudentId)).toBe(true);
    expect(motherChildren.some((c) => c.studentId === unlinkedStudentId)).toBe(false);
    expect(motherChildren.every((c) => c.studentLoginEnabled === false && c.canResetStudentPassword === false)).toBe(true);

    // Retired student credential reset remains blocked with 403 STUDENT_LOGIN_DISABLED for all parents
    await expect(
      s.service.resetStudentPasswordByParent(father.user, sharedStudentId)
    ).rejects.toMatchObject({ statusCode: 403, code: 'STUDENT_LOGIN_DISABLED' });
    await expect(
      s.service.resetStudentPasswordByParent(mother.user, sharedStudentId)
    ).rejects.toMatchObject({ statusCode: 403, code: 'STUDENT_LOGIN_DISABLED' });
    await expect(
      s.service.resetStudentPasswordByParent(mother.user, unlinkedStudentId)
    ).rejects.toMatchObject({ statusCode: 403, code: 'STUDENT_LOGIN_DISABLED' });

    // Revoking Mother's link removes access immediately while Father retains full read access
    const motherLink = linkedParents.find((p) => p.parentUid === mother.user.uid)!;
    await s.service.revokeParentLink(admin.user, DEMO_SCHOOL.id, motherLink.id, {
      reason: 'Emulator test link revocation check',
    });
    const motherChildrenAfterRevoke = await s.service.listLinkedChildrenForParent(mother.user);
    const fatherChildrenAfterRevoke = await s.service.listLinkedChildrenForParent(father.user);
    expect(motherChildrenAfterRevoke.some((c) => c.studentId === sharedStudentId)).toBe(false);
    expect(fatherChildrenAfterRevoke.some((c) => c.studentId === sharedStudentId)).toBe(true);
  }, 60000);

  it('stores and paginates 5,000 synthetic students cleanly with tenant isolation in Firestore Emulator', async () => {
    const spy = createTestSmsSpy();
    const s = createFreshService({ smsProvider: spy.provider });

    const admin = await s.service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Scale Benchmark Admin',
      email: 'scale5k@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });

    // Bulk write 5,000 synthetic students in safe WriteBatch chunks (<= 360 ops/batch)
    const tSeedStart = Date.now();
    const seeded = await s.repository.seedSyntheticScaleStudents(DEMO_SCHOOL.id, 5000);
    const seedDurationMs = Date.now() - tSeedStart;
    expect(seeded.created).toBe(5000);
    expect(seeded.batchesCommitted).toBe(Math.ceil(5000 / 180));

    // Fresh repository instance simulates server restart before querying
    const sAfter = createFreshService({ smsProvider: spy.provider });

    // 1. Walk first 4 pages (limit=100) + verify zero duplicates and bounded reads
    const tPageStart = Date.now();
    let cursor: string | undefined;
    const fetchedIds = new Set<string>();
    for (let p = 0; p < 4; p += 1) {
      const page = await sAfter.service.listStudentsPaginated(admin.user, {
        schoolId: DEMO_SCHOOL.id,
        limit: 100,
        cursor,
      });
      expect(page.items).toHaveLength(100);
      expect(page.hasMore).toBe(true);
      expect(page.nextCursor).toBeTruthy();
      for (const item of page.items) {
        expect(item.schoolId).toBe(DEMO_SCHOOL.id);
        expect(fetchedIds.has(item.studentId)).toBe(false);
        fetchedIds.add(item.studentId);
      }
      cursor = page.nextCursor!;
    }
    const fourPagesMs = Date.now() - tPageStart;
    expect(fetchedIds.size).toBe(400);

    // 2. Verify full count stored directly via aggregation count() without loading all docs into RAM
    const aggSnap = await sAfter.db
      .collection(`schools/${DEMO_SCHOOL.id}/students`)
      .count()
      .get();
    // 2 seeded demo students + 5,000 synthetic scale students
    expect(aggSnap.data().count).toBe(5002);

    // 3. Filtered class + section query with rollNumber ordering
    const tFilterStart = Date.now();
    const classPage = await sAfter.service.listStudentsPaginated(admin.user, {
      schoolId: DEMO_SCHOOL.id,
      classId: 'cls-8a',
      sectionName: 'Section A',
      limit: 50,
    });
    const filterMs = Date.now() - tFilterStart;
    expect(classPage.items.length).toBeGreaterThan(0);
    expect(classPage.items.every((i) => i.classId === 'cls-8a' && i.sectionName === 'Section A')).toBe(true);

    // 4. Prefix search by admission code across 5,002 students
    const tSearchStart = Date.now();
    const codeSearch = await sAfter.service.listStudentsPaginated(admin.user, {
      schoolId: DEMO_SCHOOL.id,
      search: 'SYN-2026-0499',
      searchField: 'admissionCode',
      limit: 20,
    });
    const searchMs = Date.now() - tSearchStart;
    expect(codeSearch.items).toHaveLength(10); // 04990..04999
    expect(codeSearch.items.every((i) => i.admissionCode.startsWith('SYN-2026-0499'))).toBe(true);

    // 5. Cross-school isolation: DEMO_SCHOOL admin CANNOT read DEMO_SECONDARY_SCHOOL_ID
    await expect(
      sAfter.service.listStudentsPaginated(admin.user, {
        schoolId: DEMO_SECONDARY_SCHOOL_ID,
        limit: 25,
      })
    ).rejects.toThrow(/another school/i);

    console.info(
      `[emulator-measure] 5,000 students: seed=${seedDurationMs}ms (${seeded.batchesCommitted} batches), ` +
        `4x100-page walk=${fourPagesMs}ms, class-filter=${filterMs}ms, admission-prefix-search=${searchMs}ms`
    );
  }, 120000);

  it('protects studentUsernameLocks from overwrite, rejects inactive parent links, and exposes partial-chunk import behavior', async () => {
    const spy = createTestSmsSpy();
    const s = createFreshService({ smsProvider: spy.provider });

    const admin = await s.service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Review Admin',
      email: 'review-admin@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });

    // 1. Pre-seed conflicting studentUsernameLock owned by another student for the first seeded student
    const firstStuSnap = await s.db
      .collection(`schools/${DEMO_SCHOOL.id}/students`)
      .limit(1)
      .get();
    const firstStu = firstStuSnap.docs[0].data() as { studentId: string; username: string };
    const lockId = crypto
      .createHash('sha256')
      .update(firstStu.username.toLowerCase(), 'utf8')
      .digest('hex');
    const lockRef = s.db.doc(`schools/${DEMO_SCHOOL.id}/studentUsernameLocks/${lockId}`);
    await lockRef.set({
      schoolId: DEMO_SCHOOL.id,
      studentId: 'other-student-owner',
      userId: 'other-user-owner',
      createdAtIso: new Date().toISOString(),
    });

    // Parent registration MUST fail with DUPLICATE_USERNAME and leave existing lock untouched
    const init = await s.service.initiateParentOtpChallenge(
      { schoolId: DEMO_SCHOOL.id, mobileNumber: DEMO_SYNTHETIC_PARENT_MOBILE },
      'parent_registration',
      'ip-lock-1'
    );
    const ver = await s.service.verifyOtpChallenge(
      { challengeId: init.challengeId, otpCode: spy.lastOtpFor(`+91${DEMO_SYNTHETIC_PARENT_MOBILE}`)! },
      'ip-lock-1'
    );
    await expect(
      s.service.completeParentRegistration({
        registrationToken: ver.registrationToken,
        displayName: 'Blocked Parent',
        password: 'ParentPassword2026',
        confirmPassword: 'ParentPassword2026',
      })
    ).rejects.toMatchObject({ code: 'DUPLICATE_USERNAME' });

    const lockAfter = (await lockRef.get()).data();
    expect(lockAfter?.studentId).toBe('other-student-owner');
    expect(lockAfter?.userId).toBe('other-user-owner');

    // Inactive parent linking MUST fail with PARENT_INACTIVE
    await s.db.doc(`schools/${DEMO_SCHOOL.id}/users/usr-par-inactive`).set({
      uid: 'usr-par-inactive',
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
    await expect(
      s.service.linkApprovedParentToStudent(admin.user, {
        schoolId: DEMO_SCHOOL.id,
        parentUid: 'usr-par-inactive',
        studentId: firstStu.studentId,
        relationship: 'guardian',
      })
    ).rejects.toMatchObject({ code: 'PARENT_INACTIVE' });

    // Remove conflicting lock & verify registration then works cleanly
    await lockRef.delete();
    const regOk = await s.service.completeParentRegistration({
      registrationToken: ver.registrationToken,
      displayName: 'Recovered Parent',
      password: 'ParentPassword2026',
      confirmPassword: 'ParentPassword2026',
    });
    expect(regOk.linkedStudentCount).toBe(2);
    const lockNow = (await lockRef.get()).data();
    expect(lockNow?.studentId).toBe(firstStu.studentId);

    // 2. Verify chunked import mid-batch failure records partially_completed job & resumes safely
    const rows = Array.from({ length: 55 }, (_, idx) => {
      const n = idx + 1;
      const pad = String(n).padStart(4, '0');
      const rowId = `row-partial-${pad}`;
      return {
        rowIndex: idx,
        rowNumber: n,
        rowId,
        admission: {
          studentId: `stu-partial-${pad}`,
          schoolId: DEMO_SCHOOL.id,
          admissionCode: `PRT-2026-${pad}`,
          admissionCodeLower: `prt-2026-${pad}`,
          username: `partial.user.${pad}`,
          displayName: `Partial User ${pad}`,
          displayNameLower: `partial user ${pad}`,
          firstName: 'Partial',
          classId: 'cls-8a',
          className: 'Class VIII',
          sectionName: 'Section A',
          rollNumber: (n % 40) + 1,
          academicYear: '2026-27',
          parentMobileBlindIndex: `blind-mob-${pad}`,
          parentMobileMasked: '+91 ******0000',
          relationship: 'guardian' as const,
          isSyntheticDemo: true,
          createdAtIso: new Date().toISOString(),
        },
        provisionUserUid: `usr-stu-partial-${pad}`,
        provisionPasswordHash: { algorithm: 'scrypt' as const, saltHex: '00', hashHex: '00' },
      };
    });
    const conflictLockId = crypto
      .createHash('sha256')
      .update('partial.user.0052', 'utf8')
      .digest('hex');
    const conflictLockRef = s.db.doc(`schools/${DEMO_SCHOOL.id}/studentUsernameLocks/${conflictLockId}`);
    await conflictLockRef.set({
      schoolId: DEMO_SCHOOL.id,
      studentId: 'pre-existing-other',
      userId: 'pre-existing-user',
      createdAtIso: new Date().toISOString(),
    });

    const partialOutcome = await s.repository.commitStudentImportAtomic({
      schoolId: DEMO_SCHOOL.id,
      academicYear: '2026-27',
      fileName: 'partial-55.csv',
      batchId: 'imp-partial-test',
      committedByUid: admin.user.uid,
      committedByName: admin.user.displayName,
      nowIso: new Date().toISOString(),
      nowMs: Date.now(),
      auditLogId: 'aud-partial-test',
      auditTimestampLabel: 'test',
      rows,
    });
    expect(partialOutcome.ok).toBe(false);
    if (!partialOutcome.ok) {
      expect(partialOutcome.code).toBe('DUPLICATE_USERNAME');
      expect(partialOutcome.details?.batch.status).toBe('partially_completed');
      expect(partialOutcome.details?.batch.importedCount).toBe(50);
      expect(partialOutcome.details?.batch.failedRowsCount).toBe(5);
      expect(partialOutcome.details?.batch.remainingRowsCount).toBe(5);
      expect(partialOutcome.details?.batch.lastCommittedChunkIndex).toBe(0);
      expect(partialOutcome.details?.failedRowNumbers).toEqual([51, 52, 53, 54, 55]);
    }
    const chunk1First = await s.db.doc(`schools/${DEMO_SCHOOL.id}/students/stu-partial-0001`).get();
    const chunk2First = await s.db.doc(`schools/${DEMO_SCHOOL.id}/students/stu-partial-0051`).get();
    const batchDoc = await s.db.doc(`schools/${DEMO_SCHOOL.id}/importBatches/imp-partial-test`).get();
    const chunk0Doc = await s.db.doc(`schools/${DEMO_SCHOOL.id}/importBatches/imp-partial-test/chunks/0`).get();
    expect(chunk1First.exists).toBe(true);
    expect(chunk2First.exists).toBe(false);
    expect(batchDoc.exists).toBe(true);
    expect(batchDoc.data()?.status).toBe('partially_completed');
    expect(chunk0Doc.exists).toBe(true);

    // Separate batchId with same rows still rejects existing admission codes (uniqueness preserved)
    const separateBatchOutcome = await s.repository.commitStudentImportAtomic({
      schoolId: DEMO_SCHOOL.id,
      academicYear: '2026-27',
      fileName: 'partial-55.csv',
      batchId: 'imp-partial-retry',
      committedByUid: admin.user.uid,
      committedByName: admin.user.displayName,
      nowIso: new Date().toISOString(),
      nowMs: Date.now(),
      auditLogId: 'aud-partial-retry',
      auditTimestampLabel: 'test',
      rows,
    });
    expect(separateBatchOutcome.ok).toBe(false);
    if (!separateBatchOutcome.ok) expect(separateBatchOutcome.code).toBe('DUPLICATE_ADMISSION_EXISTING');

    // Clear the conflicting lock & resume the SAME importId -> skips chunk 0, commits chunk 1
    await conflictLockRef.delete();
    const resumedOutcome = await s.repository.commitStudentImportAtomic({
      schoolId: DEMO_SCHOOL.id,
      academicYear: '2026-27',
      fileName: 'partial-55.csv',
      batchId: 'imp-partial-test',
      committedByUid: admin.user.uid,
      committedByName: admin.user.displayName,
      nowIso: new Date().toISOString(),
      nowMs: Date.now(),
      auditLogId: 'aud-partial-resume',
      auditTimestampLabel: 'test',
      rows,
    });
    expect(resumedOutcome.ok).toBe(true);
    if (resumedOutcome.ok) {
      expect(resumedOutcome.value.batch.status).toBe('completed');
      expect(resumedOutcome.value.batch.importedCount).toBe(55);
      expect(resumedOutcome.value.batch.remainingRowsCount).toBe(0);
      expect(resumedOutcome.value.chunksSkipped).toBe(1);
      expect(resumedOutcome.value.chunksCommitted).toBe(1);
    }
  }, 60000);

  it('supports full resumable 120-row (3-chunk) imports: mid-batch failure, restart recovery, idempotent retry, lease conflict, fingerprint check, uniqueness, reporting, and cross-school isolation', async () => {
    const spy = createTestSmsSpy();
    const s1 = createFreshService({ smsProvider: spy.provider });

    const adminA = await s1.service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Import Admin A',
      email: 'imp-admin-a@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });
    const adminB = await s1.service.bootstrapInitialAdmin({
      schoolId: DEMO_SECONDARY_SCHOOL_ID,
      displayName: 'Import Admin B',
      email: 'imp-admin-b@northstar-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });

    // Build 120 synthetic students -> 3 chunks (50 + 50 + 20)
    const buildCsv = (mutateRow?: { index: number; fullName: string }) => {
      const lines = [
        'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
      ];
      for (let i = 1; i <= 120; i += 1) {
        const pad = String(i).padStart(4, '0');
        const mob = `9${String(340000000 + i).slice(0, 9)}`;
        const name = mutateRow && mutateRow.index === i ? mutateRow.fullName : `Resumable Student${i}`;
        lines.push(`RES-2026-${pad},${name},Class VII,Section A,${(i % 40) + 1},${mob},2026-27,Parent ${i},mother`);
      }
      return Buffer.from(lines.join('\n'), 'utf8');
    };

    const csvBuf = buildCsv();
    const fingerprint = crypto.createHash('sha256').update(csvBuf).digest('hex');
    const parsed = await parseStudentImportFile({ fileName: 'roster-120.csv', buffer: csvBuf });
    const importId = 'imp-resumable-120';

    // 1. Failure on chunk 2 (3rd chunk) after chunks 0 and 1 commit (100 rows saved, 20 remaining)
    let caughtErr: unknown;
    try {
      await s1.service.commitStudentImport({
        actor: adminA.user,
        schoolId: DEMO_SCHOOL.id,
        academicYear: '2026-27',
        fileName: 'roster-120.csv',
        importId,
        contentFingerprint: fingerprint,
        failBeforeChunkIndex: 2,
        records: parsed.records,
      });
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeDefined();
    const failErr = caughtErr as {
      statusCode: number;
      code: string;
      details?: {
        importJob: {
          status: string;
          importedCount: number;
          failedRowsCount: number;
          remainingRowsCount: number;
          lastCommittedChunkIndex: number;
          committedChunks: number[];
          totalRows: number;
          totalChunks: number;
        };
        failedChunkIndex: number;
        failedRowsCount: number;
      };
    };
    expect(failErr.code).toBe('INJECTED_CHUNK_FAILURE');
    expect(failErr.details?.importJob.status).toBe('partially_completed');
    expect(failErr.details?.importJob.totalRows).toBe(120);
    expect(failErr.details?.importJob.totalChunks).toBe(3);
    expect(failErr.details?.importJob.importedCount).toBe(100);
    expect(failErr.details?.importJob.failedRowsCount).toBe(20);
    expect(failErr.details?.importJob.remainingRowsCount).toBe(20);
    expect(failErr.details?.importJob.lastCommittedChunkIndex).toBe(1);
    expect(failErr.details?.importJob.committedChunks).toEqual([0, 1]);
    expect(failErr.details?.failedChunkIndex).toBe(2);
    expect(failErr.details?.failedRowsCount).toBe(20);

    // Ensure NO student PII (names or parent mobiles) leaked into importBatches or chunks metadata
    const rawBatch = (await s1.db.doc(`schools/${DEMO_SCHOOL.id}/importBatches/${importId}`).get()).data();
    const rawChunk0 = (await s1.db.doc(`schools/${DEMO_SCHOOL.id}/importBatches/${importId}/chunks/0`).get()).data();
    expect(JSON.stringify(rawBatch)).not.toContain('Resumable Student1');
    expect(JSON.stringify(rawBatch)).not.toContain('934000001');
    expect(JSON.stringify(rawChunk0)).not.toContain('Resumable Student1');
    expect(JSON.stringify(rawChunk0)).not.toContain('934000001');

    // 7. Accurate partial-import reporting via getImportJob
    const jobBeforeResume = await s1.service.getImportJob(adminA.user, DEMO_SCHOOL.id, importId);
    expect(jobBeforeResume.status).toBe('partially_completed');
    expect(jobBeforeResume.importedCount).toBe(100);
    expect(jobBeforeResume.remainingRowsCount).toBe(20);
    expect(jobBeforeResume.lastCommittedChunkIndex).toBe(1);

    // 8. Cross-school import isolation: Admin B CANNOT inspect or resume School A's import job
    await expect(
      s1.service.getImportJob(adminB.user, DEMO_SCHOOL.id, importId)
    ).rejects.toMatchObject({ statusCode: 403, code: 'CROSS_SCHOOL_DENIED' });
    await expect(
      s1.service.getImportJob(adminB.user, DEMO_SECONDARY_SCHOOL_ID, importId)
    ).rejects.toMatchObject({ statusCode: 404, code: 'IMPORT_NOT_FOUND' });
    await expect(
      s1.service.resumeStudentImport({
        actor: adminB.user,
        schoolId: DEMO_SECONDARY_SCHOOL_ID,
        importId,
        academicYear: '2026-27',
        fileName: 'roster-120.csv',
        contentFingerprint: fingerprint,
        records: parsed.records,
      })
    ).rejects.toMatchObject({ statusCode: 404, code: 'IMPORT_NOT_FOUND' });

    // 5. Different file content using the same importId MUST be rejected
    const modifiedBuf = buildCsv({ index: 110, fullName: 'Tampered Student110' });
    const modifiedFp = crypto.createHash('sha256').update(modifiedBuf).digest('hex');
    const parsedModified = await parseStudentImportFile({ fileName: 'roster-120.csv', buffer: modifiedBuf });
    await expect(
      s1.service.resumeStudentImport({
        actor: adminA.user,
        schoolId: DEMO_SCHOOL.id,
        importId,
        academicYear: '2026-27',
        fileName: 'roster-120.csv',
        contentFingerprint: modifiedFp,
        records: parsedModified.records,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IMPORT_FINGERPRINT_MISMATCH' });

    // 4. Concurrent resume protection: active processing lease rejects competing resume with 409 IMPORT_IN_PROGRESS
    const s2 = createFreshService({ smsProvider: spy.provider });
    const batchRef = s2.db.doc(`schools/${DEMO_SCHOOL.id}/importBatches/${importId}`);
    await batchRef.update({
      status: 'processing',
      processingLeaseOwner: 'other-active-worker',
      processingLeaseUntilMs: Date.now() + 30_000,
    });
    await expect(
      s2.service.resumeStudentImport({
        actor: adminA.user,
        schoolId: DEMO_SCHOOL.id,
        importId,
        academicYear: '2026-27',
        fileName: 'roster-120.csv',
        contentFingerprint: fingerprint,
        records: parsed.records,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IMPORT_IN_PROGRESS' });

    // Expire the lease to simulate crashed worker recovery across restart
    await batchRef.update({
      processingLeaseUntilMs: Date.now() - 1000,
    });

    // 2. Resume after simulated server restart (fresh app + repo + service)
    const s3 = createFreshService({ smsProvider: spy.provider });
    const resumed = await s3.service.resumeStudentImport({
      actor: adminA.user,
      schoolId: DEMO_SCHOOL.id,
      importId,
      academicYear: '2026-27',
      fileName: 'roster-120.csv',
      contentFingerprint: fingerprint,
      records: parsed.records,
    });
    expect(resumed.status).toBe('completed');
    expect(resumed.importedCount).toBe(120);
    expect(resumed.failedRowsCount).toBe(0);
    expect(resumed.remainingRowsCount).toBe(0);
    expect(resumed.lastCommittedChunkIndex).toBe(2);
    expect(resumed.chunksSkipped).toBe(2);
    expect(resumed.chunksCommitted).toBe(1);
    expect(resumed.provisionedStudents).toHaveLength(20); // Only chunk 2 rows newly written

    // Confirm exact student count (2 seeded + 120 imported = 122, ZERO duplicates)
    const countSnap = await s3.db.collection(`schools/${DEMO_SCHOOL.id}/students`).count().get();
    expect(countSnap.data().count).toBe(122);

    // 3. Retrying an already completed import/chunk is an idempotent no-op
    const retryDone = await s3.service.resumeStudentImport({
      actor: adminA.user,
      schoolId: DEMO_SCHOOL.id,
      importId,
      academicYear: '2026-27',
      fileName: 'roster-120.csv',
      contentFingerprint: fingerprint,
      records: parsed.records,
    });
    expect(retryDone.status).toBe('completed');
    expect(retryDone.importedCount).toBe(120);
    expect(retryDone.chunksCommitted).toBe(0);
    expect(retryDone.chunksSkipped).toBe(3);
    expect(retryDone.provisionedStudents).toHaveLength(0);

    const countAfterRetry = await s3.db.collection(`schools/${DEMO_SCHOOL.id}/students`).count().get();
    expect(countAfterRetry.data().count).toBe(122);

    // 6. Parallel concurrent resume test on a fresh partially_completed import (lease race)
    const raceImportId = 'imp-race-resume-120';
    await expect(
      s3.service.commitStudentImport({
        actor: adminA.user,
        schoolId: DEMO_SCHOOL.id,
        academicYear: '2026-27',
        fileName: 'roster-120-race.csv',
        importId: raceImportId,
        contentFingerprint: fingerprint,
        records: parsed.records,
      })
    ).rejects.toMatchObject({ statusCode: 422, code: 'IMPORT_VALIDATION_FAILED' }); // Already imported!

    // Fresh 110-row batch that stops at chunk 1, then 2 concurrent resumes fire simultaneously
    const raceLines = [
      'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
    ];
    for (let i = 1; i <= 110; i += 1) {
      const pad = String(i).padStart(4, '0');
      const mob = `9${String(450000000 + i).slice(0, 9)}`;
      raceLines.push(`RACE-2026-${pad},Race Student${i},Class V,Section A,${(i % 40) + 1},${mob},2026-27,Parent ${i},father`);
    }
    const raceBuf = Buffer.from(raceLines.join('\n'), 'utf8');
    const raceFp = crypto.createHash('sha256').update(raceBuf).digest('hex');
    const raceParsed = await parseStudentImportFile({ fileName: 'race-110.csv', buffer: raceBuf });
    await expect(
      s3.service.commitStudentImport({
        actor: adminA.user,
        schoolId: DEMO_SCHOOL.id,
        academicYear: '2026-27',
        fileName: 'race-110.csv',
        importId: 'imp-concurrent-race',
        contentFingerprint: raceFp,
        failBeforeChunkIndex: 1,
        records: raceParsed.records,
      })
    ).rejects.toMatchObject({ code: 'INJECTED_CHUNK_FAILURE' });

    const [rA, rB] = await Promise.allSettled([
      s3.service.resumeStudentImport({
        actor: adminA.user,
        schoolId: DEMO_SCHOOL.id,
        importId: 'imp-concurrent-race',
        academicYear: '2026-27',
        fileName: 'race-110.csv',
        contentFingerprint: raceFp,
        records: raceParsed.records,
      }),
      s3.service.resumeStudentImport({
        actor: adminA.user,
        schoolId: DEMO_SCHOOL.id,
        importId: 'imp-concurrent-race',
        academicYear: '2026-27',
        fileName: 'race-110.csv',
        contentFingerprint: raceFp,
        records: raceParsed.records,
      }),
    ]);
    const fulfilled = [rA, rB].filter((r) => r.status === 'fulfilled');
    const rejected = [rA, rB].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.code).toBe('IMPORT_IN_PROGRESS');
    expect(rejected[0].reason.statusCode).toBe(409);

    const finalCount = await s3.db.collection(`schools/${DEMO_SCHOOL.id}/students`).count().get();
    expect(finalCount.data().count).toBe(122 + 110);
  }, 120000);
});
