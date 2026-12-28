// @vitest-environment node
import crypto from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import { DEMO_SCHOOL } from '../../packages/synthetic-data';
import { AuthService } from '../../server/authService';
import { createSeededAuthStore } from '../../server/authStore';
import { InMemoryAuthRepository } from '../../server/inMemoryAuthRepository';
import { parseStudentImportFile } from '../../server/importParser';
import type { SmsOtpProvider } from '../../server/smsProvider';

function createNoopSms(): SmsOtpProvider {
  return {
    isConfigured: true,
    providerName: 'Test-SMS-Noop',
    async sendOtp() {
      return { status: 'sent', providerName: 'Test-SMS-Noop', providerMessageId: 'ref-1' };
    },
  };
}

describe('Phase 2C-2 CI Remediation — Pre-work resumable import lease protection', () => {
  it('acquires lease before validation/scrypt hashing, blocks concurrent resumes with 409 IMPORT_IN_PROGRESS, protects lease ownership, and releases cleanly on validation failure', async () => {
    process.env.AUTH_PHONE_INDEX_SECRET = 'test-phone-secret-0123456789abcdef0123456789';
    process.env.AUTH_SESSION_SECRET = 'test-session-secret-abcdef0123456789abcdef01';
    process.env.AUTH_OTP_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const store = createSeededAuthStore();
    const repo = new InMemoryAuthRepository({ store });
    const service = new AuthService({ repository: repo, smsProvider: createNoopSms() });

    const admin = await service.bootstrapInitialAdmin({
      schoolId: DEMO_SCHOOL.id,
      displayName: 'Lease Admin',
      email: 'lease.admin@vda-demo.invalid',
      password: 'AdminPassword2026',
      confirmPassword: 'AdminPassword2026',
    });

    const lines = [
      'admissionId,fullName,className,sectionName,rollNumber,parentMobile,academicYear,parentName,relationship',
    ];
    for (let i = 1; i <= 60; i += 1) {
      const pad = String(i).padStart(4, '0');
      const mob = `9${String(610000000 + i).slice(0, 9)}`;
      lines.push(`LEASE-2026-${pad},Lease Student ${i},Class VII,Section A,${(i % 40) + 1},${mob},2026-27,Parent ${i},mother`);
    }
    const buf = Buffer.from(lines.join('\n'), 'utf8');
    const fp = crypto.createHash('sha256').update(buf).digest('hex');
    const parsed = await parseStudentImportFile({ fileName: 'lease-60.csv', buffer: buf });
    const importId = 'imp-lease-remediation';

    // Stop before chunk 1 so chunk 0 commits (50 rows) and job becomes partially_completed
    await expect(
      service.commitStudentImport({
        actor: admin.user,
        schoolId: DEMO_SCHOOL.id,
        academicYear: '2026-27',
        fileName: 'lease-60.csv',
        importId,
        contentFingerprint: fp,
        failBeforeChunkIndex: 1,
        records: parsed.records,
      })
    ).rejects.toMatchObject({ code: 'INJECTED_CHUNK_FAILURE' });

    // 1. Concurrent resumes: strictly ONE acquires the lease, ONE rejects immediately with 409 IMPORT_IN_PROGRESS
    const [rA, rB] = await Promise.allSettled([
      service.resumeStudentImport({
        actor: admin.user,
        schoolId: DEMO_SCHOOL.id,
        importId,
        academicYear: '2026-27',
        fileName: 'lease-60.csv',
        contentFingerprint: fp,
        records: parsed.records,
      }),
      service.resumeStudentImport({
        actor: admin.user,
        schoolId: DEMO_SCHOOL.id,
        importId,
        academicYear: '2026-27',
        fileName: 'lease-60.csv',
        contentFingerprint: fp,
        records: parsed.records,
      }),
    ]);
    const fulfilled = [rA, rB].filter((r) => r.status === 'fulfilled');
    const rejected = [rA, rB].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.code).toBe('IMPORT_IN_PROGRESS');
    expect(rejected[0].reason.statusCode).toBe(409);

    // 2. Active lease rejects competing resume BEFORE validateStudentImport runs
    const partialId = 'imp-lease-prework';
    const recordsB = parsed.records.map((r, i) => ({
      ...r,
      data: { ...r.data, admissionId: `LEASEB-2026-${String(i + 1).padStart(4, '0')}` },
    }));
    await expect(
      service.commitStudentImport({
        actor: admin.user,
        schoolId: DEMO_SCHOOL.id,
        academicYear: '2026-27',
        fileName: 'lease-60-b.csv',
        importId: partialId,
        contentFingerprint: fp,
        failBeforeChunkIndex: 0,
        records: recordsB,
      })
    ).rejects.toMatchObject({ code: 'INJECTED_CHUNK_FAILURE' });

    const storedPartial = await repo.getImportBatch(DEMO_SCHOOL.id, partialId);
    expect(storedPartial).not.toBeNull();
    const storedFp = storedPartial!.contentFingerprint;

    const preAcquired = await repo.acquireImportLeaseAtomic({
      schoolId: DEMO_SCHOOL.id,
      batchId: partialId,
      contentFingerprint: storedFp,
      leaseOwner: 'real-active-worker',
    });
    expect(preAcquired.kind).toBe('acquired');

    const validateSpy = vi.spyOn(service, 'validateStudentImport');
    await expect(
      service.resumeStudentImport({
        actor: admin.user,
        schoolId: DEMO_SCHOOL.id,
        importId: partialId,
        academicYear: '2026-27',
        fileName: 'lease-60-b.csv',
        contentFingerprint: fp,
        records: recordsB,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IMPORT_IN_PROGRESS' });
    expect(validateSpy).not.toHaveBeenCalled();
    validateSpy.mockRestore();

    // 3. Wrong leaseOwner cannot release the active owner's lease
    await repo.releaseImportLeaseAtomic({
      schoolId: DEMO_SCHOOL.id,
      batchId: partialId,
      leaseOwner: 'impostor-worker',
      previousStatus: 'failed',
    });
    const stillLeased = await repo.getImportBatch(DEMO_SCHOOL.id, partialId);
    expect(stillLeased?.status).toBe('processing');
    expect(stillLeased?.processingLeaseOwner).toBe('real-active-worker');

    // Real owner releases lease cleanly
    await repo.releaseImportLeaseAtomic({
      schoolId: DEMO_SCHOOL.id,
      batchId: partialId,
      leaseOwner: 'real-active-worker',
      previousStatus: 'failed',
    });
    const released = await repo.getImportBatch(DEMO_SCHOOL.id, partialId);
    expect(released?.status).toBe('failed');
    expect(released?.processingLeaseOwner).toBeUndefined();

    // 4. Pre-commit validation error releases the acquired lease cleanly
    const badRecords = recordsB.map((r, i) =>
      i === 0 ? { ...r, data: { ...r.data, parentMobile: '123' } } : r
    );
    await expect(
      service.resumeStudentImport({
        actor: admin.user,
        schoolId: DEMO_SCHOOL.id,
        importId: partialId,
        academicYear: '2026-27',
        fileName: 'lease-60-b.csv',
        contentFingerprint: fp,
        records: badRecords,
      })
    ).rejects.toMatchObject({ statusCode: 422, code: 'IMPORT_VALIDATION_FAILED' });

    const afterValidationFailure = await repo.getImportBatch(DEMO_SCHOOL.id, partialId);
    expect(afterValidationFailure?.status).toBe('failed');
    expect(afterValidationFailure?.processingLeaseOwner).toBeUndefined();
  }, 30000);
});
