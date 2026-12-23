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

  it('persists parent registration, sessions, password hashes, and student resets across server restarts', async () => {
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

    // Parent resets linked student password -> persists across restart, zero plaintext stored
    const childId = reg.linkedStudents[0].studentId;
    const reset1 = await s3.service.resetStudentPasswordByParent(reg.user, childId);
    const stuDocSnap = await s3.db.collection(`schools/${DEMO_SCHOOL.id}/students`).doc(childId).get();
    expect(JSON.stringify(stuDocSnap.data())).not.toContain(reset1.oneTimePassword);

    // Restart #4: student signs in with issued password, cannot self-change, cross-school blocked
    const s4 = createFreshService({ smsProvider: spy.provider });
    const stuLogin = await s4.service.loginStudent({
      schoolId: DEMO_SCHOOL.id,
      username: reset1.username,
      password: reset1.oneTimePassword,
    });
    expect(stuLogin.user.role).toBe('student');
    await expect(
      s4.service.resetStudentPasswordByParent(reg.user, 'stu-northstar-01')
    ).rejects.toThrow(/not found|not authorized/i);

    // Second parent reset revokes prior student session across restart
    const reset2 = await s4.service.resetStudentPasswordByParent(reg.user, childId);
    expect(reset2.oneTimePassword).not.toBe(reset1.oneTimePassword);
    const s5 = createFreshService({ smsProvider: spy.provider });
    await expect(s5.service.authenticateToken(stuLogin.accessToken)).rejects.toThrow(/expired|no longer valid/i);
    const stuLogin2 = await s5.service.loginStudent({
      schoolId: DEMO_SCHOOL.id,
      username: reset2.username,
      password: reset2.oneTimePassword,
    });
    expect(stuLogin2.user.role).toBe('student');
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

    // Both Father and Mother can reset password for shared child; Mother is blocked from unlinked child
    const resetByFather = await s.service.resetStudentPasswordByParent(father.user, sharedStudentId);
    expect(resetByFather.oneTimePassword.length).toBeGreaterThanOrEqual(12);
    const resetByMother = await s.service.resetStudentPasswordByParent(mother.user, sharedStudentId);
    expect(resetByMother.oneTimePassword.length).toBeGreaterThanOrEqual(12);
    await expect(
      s.service.resetStudentPasswordByParent(mother.user, unlinkedStudentId)
    ).rejects.toThrow(/not authorized/i);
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
});
