// @vitest-environment node
import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { createExpressApp } from '../../server/createApp';
import {
  createSeededAuthStore,
  DEMO_SECONDARY_SCHOOL_ID,
  DEMO_SYNTHETIC_PARENT_MOBILE,
} from '../../server/authStore';
import { HmacPaymentGatewayAdapter } from '../../server/paymentGateway';
import { DEMO_SCHOOL } from '../../packages/synthetic-data';
import {
  buildInstalmentSchedulePaise,
  calculateConcessionAmountPaise,
  calculateLateFeePaise,
  computeInvoiceBalancePaise,
  deriveInvoiceStatus,
  evaluateNotificationDispatch,
  INDEPENDENT_STUDENT_LOGIN_ENABLED,
  ROLE_PERMISSION_MATRIX,
  rupeesToPaise,
  toSafeCsvCell,
  validatePaymentAmountPaise,
} from '../../packages/business-logic';
import type { SmsOtpDispatchRequest, SmsOtpProvider } from '../../server/smsProvider';
import type {
  FeeCategoryDTO,
  FeeConcessionDTO,
  FeeInvoiceDTO,
  FeePaymentDTO,
  FeePaymentOrderDTO,
  FeeReceiptDTO,
  FeeRefundRequestDTO,
  FeeStructureDTO,
  FinanceReportDTO,
  FinanceReportType,
  ParentFeeAccountSummaryDTO,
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

function createTestGateway() {
  const keySecret = crypto.randomBytes(32).toString('hex');
  const webhookSecret = crypto.randomBytes(32).toString('hex');
  return new HmacPaymentGatewayAdapter({
    providerName: 'test_hmac_sandbox',
    mode: 'sandbox_test',
    keyId: 'test_public_key',
    keySecret,
    webhookSecret,
  });
}

async function startTestServer(store = createSeededAuthStore()) {
  const sms = createSmsSpy();
  const gateway = createTestGateway();
  const { app, financeService } = createExpressApp({
    store,
    smsProvider: sms.provider,
    paymentGateway: gateway,
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req<T = Record<string, unknown>>(
    path: string,
    opts: {
      method?: string;
      body?: unknown;
      rawBody?: string;
      token?: string;
      headers?: Record<string, string>;
    } = {}
  ) {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Requested-With': 'VDA-Connect',
      ...(opts.headers || {}),
    };
    if (opts.body !== undefined || opts.rawBody !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method || (opts.body !== undefined || opts.rawBody !== undefined ? 'POST' : 'GET'),
      headers,
      body:
        opts.rawBody !== undefined
          ? opts.rawBody
          : opts.body !== undefined
            ? JSON.stringify(opts.body)
            : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, json, headers: res.headers };
  }

  async function reqRaw(path: string, opts: { token?: string } = {}) {
    const headers: Record<string, string> = { 'X-Requested-With': 'VDA-Connect' };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await fetch(`${baseUrl}${path}`, { method: 'GET', headers });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    return { status: res.status, headers: res.headers, bytes, text };
  }

  return {
    req,
    reqRaw,
    sms,
    gateway,
    store,
    financeService,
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

async function createStaffAndLogin(
  req: Awaited<ReturnType<typeof startTestServer>>['req'],
  adminToken: string,
  opts: { role: 'teacher' | 'accountant'; email: string; displayName: string }
) {
  const created = await req<{ staff: { uid: string } }>('/api/admin/staff', {
    token: adminToken,
    body: {
      schoolId: DEMO_SCHOOL.id,
      displayName: opts.displayName,
      email: opts.email,
      role: opts.role,
      initialPassword: 'StaffPassword123',
    },
  });
  expect(created.status).toBe(201);

  const login = await req<{ accessToken: string }>('/api/auth/login/staff', {
    body: {
      schoolId: DEMO_SCHOOL.id,
      email: opts.email,
      password: 'StaffPassword123',
    },
  });
  expect(login.status).toBe(200);
  return { uid: created.json.staff.uid, token: login.json.accessToken };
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

describe('Phase 3D pure financial calculations & RBAC boundaries', () => {
  it('performs exact integer-paise arithmetic, instalment splits, concessions, late fees, and formula-safe CSV', () => {
    expect(rupeesToPaise(1234.56)).toBe(123456);
    expect(rupeesToPaise(99.99)).toBe(9999);

    const schedule = buildInstalmentSchedulePaise({
      totalAmountPaise: 100000,
      frequency: 'custom',
      firstDueDateIso: '2026-04-10',
      customCount: 3,
    });
    expect(schedule).toHaveLength(3);
    expect(schedule.reduce((acc, s) => acc + s.amountPaise, 0)).toBe(100000);

    expect(
      calculateConcessionAmountPaise({
        concessionType: 'percentage',
        value: 25,
        baseAmountPaise: 500000,
      })
    ).toBe(125000);
    expect(
      calculateConcessionAmountPaise({
        concessionType: 'fixed',
        value: 999999,
        baseAmountPaise: 500000,
      })
    ).toBe(500000);

    // Late fee honors grace period and max cap
    expect(
      calculateLateFeePaise({
        policy: { type: 'daily', value: 5000, gracePeriodDays: 5, maxLateFeePaise: 15000 },
        baseAmountPaise: 100000,
        dueDateIso: '2026-04-01',
        asOfDateIso: '2026-04-05',
      }).lateFeePaise
    ).toBe(0);
    expect(
      calculateLateFeePaise({
        policy: { type: 'daily', value: 5000, gracePeriodDays: 5, maxLateFeePaise: 15000 },
        baseAmountPaise: 100000,
        dueDateIso: '2026-04-01',
        asOfDateIso: '2026-04-20',
      }).lateFeePaise
    ).toBe(15000);

    const balance = computeInvoiceBalancePaise({
      originalAmountPaise: 500000,
      discountPaise: 50000,
      lateFeePaise: 10000,
      lateFeeWaivedPaise: 5000,
      adjustmentDebitPaise: 0,
      adjustmentCreditPaise: 0,
      amountPaidPaise: 200000,
      refundedPaise: 50000,
    });
    expect(balance.balancePaise).toBe(305000);

    expect(
      deriveInvoiceStatus({
        currentStatus: 'issued',
        balancePaise: 0,
        netPaidPaise: 300000,
        dueDateIso: '2026-04-01',
        todayIso: '2026-05-01',
      })
    ).toBe('paid');

    expect(
      validatePaymentAmountPaise({
        requestedPaise: 500000,
        balancePaise: 300000,
        allowPartialPayments: true,
        minPartialPaymentPaise: 10000,
        allowOverpayment: false,
      }).valid
    ).toBe(false);

    // Formula injection neutralization
    expect(toSafeCsvCell('=SUM(A1:A2)')).toBe('"\'=SUM(A1:A2)"');
    expect(toSafeCsvCell('+1+2')).toBe('"\'+1+2"');
    expect(toSafeCsvCell('-cmd')).toBe('"\'-cmd"');
    expect(toSafeCsvCell('@evil')).toBe('"\'@evil"');
  });

  it('enforces strict role permissions and keeps student login permanently disabled', () => {
    expect(INDEPENDENT_STUDENT_LOGIN_ENABLED).toBe(false);
    expect(ROLE_PERMISSION_MATRIX.student).toEqual([]);

    // Teachers get ZERO finance permissions
    const teacherPerms = ROLE_PERMISSION_MATRIX.teacher;
    for (const p of [
      'manage_fees',
      'manage_fee_structures',
      'verify_payments',
      'approve_concessions',
      'approve_refunds',
      'view_finance_reports',
      'view_child_fees',
    ] as const) {
      expect(teacherPerms).not.toContain(p);
    }

    // Accountants can manage fees/structures/reports, but CANNOT approve concessions or refunds
    expect(ROLE_PERMISSION_MATRIX.accountant).toContain('manage_fees');
    expect(ROLE_PERMISSION_MATRIX.accountant).toContain('view_finance_reports');
    expect(ROLE_PERMISSION_MATRIX.accountant).not.toContain('approve_concessions');
    expect(ROLE_PERMISSION_MATRIX.accountant).not.toContain('approve_refunds');

    // Parents only get view_child_fees
    expect(ROLE_PERMISSION_MATRIX.parent).toContain('view_child_fees');
    expect(ROLE_PERMISSION_MATRIX.parent).not.toContain('manage_fees');

    // Notification preferences honor feeRemindersEnabled: false
    const suppressed = evaluateNotificationDispatch({
      category: 'fee_reminder',
      preferences: {
        pushEnabledPlanned: false,
        greetingsEnabled: true,
        examCountdownsEnabled: true,
        homeworkRemindersEnabled: true,
        attendanceUpdatesEnabled: true,
        feeRemindersEnabled: false,
        timetableUpdatesEnabled: true,
        calendarEventsEnabled: true,
        quietHoursEnabled: false,
        quietHoursStart: '21:00',
        quietHoursEnd: '07:00',
        countdownIntervalsDays: [30, 14, 7, 1],
      },
      currentTimeHHMM: '12:00',
    });
    expect(suppressed.shouldCreate).toBe(false);
  });
});

describe('Phase 3D end-to-end financial API, HMAC payments, PDFs, refunds & reports', () => {
  it('enforces full lifecycle: versioned structures, batch assign, concessions, late fees, partial/full HMAC payments, refunds, PDFs, and 9 CSV reports', async () => {
    const srv = await startTestServer();
    try {
      const adminToken = await bootstrapAdmin(srv.req);
      const teacher = await createStaffAndLogin(srv.req, adminToken, {
        role: 'teacher',
        email: 'teacher.finance@vda-demo.invalid',
        displayName: 'Test Teacher',
      });
      const accountant = await createStaffAndLogin(srv.req, adminToken, {
        role: 'accountant',
        email: 'accountant.finance@vda-demo.invalid',
        displayName: 'School Accountant',
      });
      const parentToken = await registerParent(
        srv.req,
        srv.sms,
        DEMO_SCHOOL.id,
        DEMO_SYNTHETIC_PARENT_MOBILE,
        'Meera Sharma'
      );

      // 1. Role guards: teacher blocked from finance endpoints
      expect((await srv.req('/api/finance/overview', { token: teacher.token })).status).toBe(403);
      expect((await srv.req('/api/finance/invoices', { token: teacher.token })).status).toBe(403);
      expect((await srv.req('/api/finance/categories', { token: teacher.token })).status).toBe(403);

      // 2. Categories & versioned fee structures
      const catRes = await srv.req<{ category: FeeCategoryDTO }>('/api/finance/categories', {
        token: accountant.token,
        body: {
          name: 'Robotics Lab',
          code: 'ROBOTICS',
          description: 'Annual robotics workshop fee',
        },
      });
      expect(catRes.status).toBe(201);

      const structRes = await srv.req<{ structure: FeeStructureDTO }>('/api/finance/structures', {
        token: accountant.token,
        body: {
          academicYearId: 'ay-2026-27',
          categoryId: catRes.json.category.id,
          title: 'Robotics Workshop Fee',
          description: 'Two-instalment lab fee',
          classId: 'cls-8a',
          amountPaise: 400000, // ₹4,000
          frequency: 'half_yearly',
          dueDateIso: '2026-04-01', // past date so late fee test triggers cleanly
          instalments: [
            { instalmentNumber: 1, label: 'Term 1', amountPaise: 200000, dueDateIso: '2026-04-01' },
            { instalmentNumber: 2, label: 'Term 2', amountPaise: 200000, dueDateIso: '2026-10-15' },
          ],
          lateFeePolicy: {
            type: 'fixed',
            value: 15000, // ₹150
            gracePeriodDays: 3,
            maxLateFeePaise: 15000,
          },
          activateImmediately: false,
        },
      });
      expect(structRes.status).toBe(201);
      const structureId = structRes.json.structure.id;

      // Editing draft succeeds
      const editDraft = await srv.req<{ structure: FeeStructureDTO }>(
        `/api/finance/structures/${structureId}`,
        {
          method: 'PATCH',
          token: accountant.token,
          body: { description: 'Updated draft description' },
        }
      );
      expect(editDraft.status).toBe(200);

      // Activate structure; editing active structure returns 409 STRUCTURE_LOCKED
      const actRes = await srv.req<{ structure: FeeStructureDTO }>(
        `/api/finance/structures/${structureId}/status`,
        {
          token: adminToken,
          body: { status: 'active' },
        }
      );
      expect(actRes.status).toBe(200);
      expect(actRes.json.structure.status).toBe('active');

      const editLocked = await srv.req<{ code: string }>(
        `/api/finance/structures/${structureId}`,
        {
          method: 'PATCH',
          token: adminToken,
          body: { title: 'Illegal Edit' },
        }
      );
      expect(editLocked.status).toBe(409);
      expect(editLocked.json.code).toBe('STRUCTURE_LOCKED');

      // 3. Batch assign + duplicate prevention
      const assign1 = await srv.req<{
        assignedCount: number;
        skippedDuplicates: number;
        invoices: FeeInvoiceDTO[];
      }>('/api/finance/assignments', {
        token: accountant.token,
        body: {
          feeStructureId: structureId,
          studentIds: ['stu-demo-01'],
          generateInvoices: true,
          issueImmediately: true,
          notifyParents: true,
        },
      });
      expect(assign1.status).toBe(201);
      expect(assign1.json.assignedCount).toBe(1);
      expect(assign1.json.invoices.length).toBe(2);

      const assignDup = await srv.req<{ assignedCount: number; skippedDuplicates: number }>(
        '/api/finance/assignments',
        {
          token: accountant.token,
          body: {
            feeStructureId: structureId,
            studentIds: ['stu-demo-01'],
            generateInvoices: true,
          },
        }
      );
      expect(assignDup.status).toBe(201);
      expect(assignDup.json.assignedCount).toBe(0);
      expect(assignDup.json.skippedDuplicates).toBe(1);

      const term1Invoice = assign1.json.invoices[0];
      expect(term1Invoice.balancePaise).toBe(200000);

      // 4. Concession: accountant requests, accountant blocked from approving, admin approves
      const concReq = await srv.req<{ concession: FeeConcessionDTO }>('/api/finance/concessions', {
        token: accountant.token,
        body: {
          invoiceId: term1Invoice.id,
          category: 'merit',
          concessionType: 'fixed',
          value: 20000, // ₹200
          reason: 'District robotics finalist merit grant',
        },
      });
      expect(concReq.status).toBe(201);
      expect(concReq.json.concession.status).toBe('pending');

      const accApproveConc = await srv.req(`/api/finance/concessions/${concReq.json.concession.id}/review`, {
        token: accountant.token,
        body: { decision: 'approve' },
      });
      expect(accApproveConc.status).toBe(403);

      const adminApproveConc = await srv.req<{ concession: FeeConcessionDTO }>(
        `/api/finance/concessions/${concReq.json.concession.id}/review`,
        {
          token: adminToken,
          body: { decision: 'approve', note: 'Approved by principal' },
        }
      );
      expect(adminApproveConc.status).toBe(200);
      expect(adminApproveConc.json.concession.status).toBe('approved');

      // 5. Late fee evaluation (idempotent on repeated run) & admin-only waiver
      const lf1 = await srv.req<{ appliedCount: number }>('/api/finance/late-fees/apply', {
        token: accountant.token,
        body: { asOfDateIso: '2026-04-20' },
      });
      expect(lf1.status).toBe(200);
      expect(lf1.json.appliedCount).toBeGreaterThanOrEqual(1);

      const invAfterLf = await srv.req<{ invoice: FeeInvoiceDTO }>(
        `/api/finance/invoices/${term1Invoice.id}`,
        { token: accountant.token }
      );
      expect(invAfterLf.json.invoice.lateFeePaise).toBe(15000);
      expect(invAfterLf.json.invoice.balancePaise).toBe(195000); // 200000 - 20000 + 15000

      // Idempotent second run on same invoice
      await srv.req('/api/finance/late-fees/apply', {
        token: accountant.token,
        body: { asOfDateIso: '2026-04-20' },
      });
      const invAfterLf2 = await srv.req<{ invoice: FeeInvoiceDTO }>(
        `/api/finance/invoices/${term1Invoice.id}`,
        { token: accountant.token }
      );
      expect(invAfterLf2.json.invoice.lateFeePaise).toBe(15000);

      // Accountant blocked from waiving late fee; admin allowed
      expect(
        (
          await srv.req(`/api/finance/invoices/${term1Invoice.id}/waive-late-fee`, {
            token: accountant.token,
            body: { amountPaise: 15000, reason: 'Attempted unauthorized waiver' },
          })
        ).status
      ).toBe(403);

      const waived = await srv.req<{ invoice: FeeInvoiceDTO }>(
        `/api/finance/invoices/${term1Invoice.id}/waive-late-fee`,
        {
          token: adminToken,
          body: { amountPaise: 15000, reason: 'First-time courtesy waiver' },
        }
      );
      expect(waived.status).toBe(200);
      expect(waived.json.invoice.balancePaise).toBe(180000); // 200000 - 20000

      // 6. Parent partial payment order + HMAC verify + receipt PDF download
      const order1 = await srv.req<{
        order: FeePaymentOrderDTO;
        sandboxHint?: { gatewayPaymentId: string; signature: string };
      }>('/api/parent/fees/orders', {
        token: parentToken,
        body: {
          invoiceId: term1Invoice.id,
          amountPaise: 100000, // ₹1,000 partial
          idempotencyKey: 'idem-order-partial-1',
        },
      });
      expect(order1.status).toBe(201);
      expect(order1.json.sandboxHint).toBeDefined();

      // Bad signature rejected 401
      const badSig = await srv.req('/api/parent/fees/verify', {
        token: parentToken,
        body: {
          orderId: order1.json.order.id,
          gatewayOrderId: order1.json.order.gatewayOrderId,
          gatewayPaymentId: order1.json.sandboxHint!.gatewayPaymentId,
          signature: 'deadbeef'.repeat(8),
        },
      });
      expect(badSig.status).toBe(401);

      // Concurrent verify + webhook for the exact same gatewayPaymentId => exactly ONE credit!
      const capturedPayload = JSON.stringify({
        eventId: 'evt_concurrent_1',
        event: 'payment.captured',
        schoolId: DEMO_SCHOOL.id,
        gatewayOrderId: order1.json.order.gatewayOrderId,
        gatewayPaymentId: order1.json.sandboxHint!.gatewayPaymentId,
        amountPaise: 100000,
        currency: 'INR',
        method: 'upi',
      });
      const whSig = srv.gateway.signSandboxWebhook(capturedPayload);

      const [verifyRes, webhookRes] = await Promise.all([
        srv.req<{ payment: FeePaymentDTO; invoice: FeeInvoiceDTO; receipt?: FeeReceiptDTO }>(
          '/api/parent/fees/verify',
          {
            token: parentToken,
            body: {
              orderId: order1.json.order.id,
              gatewayOrderId: order1.json.order.gatewayOrderId,
              gatewayPaymentId: order1.json.sandboxHint!.gatewayPaymentId,
              signature: order1.json.sandboxHint!.signature,
              method: 'upi',
            },
          }
        ),
        srv.req('/api/finance/webhooks/payment', {
          rawBody: capturedPayload,
          headers: { 'x-vda-signature': whSig },
        }),
      ]);
      expect([200]).toContain(verifyRes.status);
      expect([200]).toContain(webhookRes.status);

      const invAfterPartial = await srv.req<{ invoice: FeeInvoiceDTO }>(
        `/api/finance/invoices/${term1Invoice.id}`,
        { token: accountant.token }
      );
      expect(invAfterPartial.json.invoice.status).toBe('partially_paid');
      expect(invAfterPartial.json.invoice.amountPaidPaise).toBe(100000);
      expect(invAfterPartial.json.invoice.balancePaise).toBe(80000);

      // Duplicate webhook ignored idempotently
      const dupWh = await srv.req<{ duplicate?: boolean }>('/api/finance/webhooks/payment', {
        rawBody: capturedPayload,
        headers: { 'x-vda-signature': whSig },
      });
      expect(dupWh.status).toBe(200);
      expect(dupWh.json.duplicate).toBe(true);

      // Download receipt PDF & verify headers and PDF magic bytes
      const parentSummary = await srv.req<ParentFeeAccountSummaryDTO>(
        '/api/parent/children/stu-demo-01/fees',
        { token: parentToken }
      );
      expect(parentSummary.status).toBe(200);
      const latestReceipt = parentSummary.json.receipts.find(
        (r) => r.invoiceId === term1Invoice.id
      )!;
      expect(latestReceipt).toBeDefined();

      const pdfRes = await srv.reqRaw(`/api/finance/receipts/${latestReceipt.id}/download`, {
        token: parentToken,
      });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type')).toContain('application/pdf');
      expect(pdfRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(pdfRes.headers.get('cache-control')).toBe('private, no-store');
      expect(pdfRes.headers.get('content-disposition')).toContain('attachment');
      expect(pdfRes.text.startsWith('%PDF-1.4')).toBe(true);

      // Public receipt authenticity verification returns non-PII confirmation; fake code => 404
      const verOk = await srv.req<{ verified: boolean }>(`/api/finance/receipts/verify?schoolId=${DEMO_SCHOOL.id}&code=${encodeURIComponent(latestReceipt.verificationCode)}`);
      expect(verOk.status).toBe(200);
      expect(verOk.json.verified).toBe(true);
      expect(JSON.stringify(verOk.json)).not.toContain('9000004321');
      const verBad = await srv.req<{ verified: boolean }>(`/api/finance/receipts/verify?schoolId=${DEMO_SCHOOL.id}&code=FAKE-CODE-000`);
      expect(verBad.status).toBe(404);
      expect(verBad.json.verified).toBe(false);

      // 7. Offline payment settles the remaining ₹800 => invoice becomes paid
      const offlineRes = await srv.req<{ invoice: FeeInvoiceDTO; payment: FeePaymentDTO; receipt: FeeReceiptDTO }>(
        '/api/finance/payments/offline',
        {
          token: accountant.token,
          body: {
            invoiceId: term1Invoice.id,
            amountPaise: 80000,
            method: 'bank_transfer',
            transactionRef: 'NEFT-TEST-9988',
            idempotencyKey: 'offline-idem-term1-final',
          },
        }
      );
      expect(offlineRes.status).toBe(201);
      expect(offlineRes.json.invoice.status).toBe('paid');
      expect(offlineRes.json.invoice.balancePaise).toBe(0);

      // 8. Refund workflow: accountant requests, accountant blocked from approving, admin approves & completes
      const refundReq = await srv.req<{ refund: FeeRefundRequestDTO }>('/api/finance/refunds', {
        token: accountant.token,
        body: {
          paymentId: offlineRes.json.payment.id,
          requestedAmountPaise: 30000, // ₹300 partial refund
          reason: 'Adjusted workshop kit fee excess',
        },
      });
      expect(refundReq.status).toBe(201);
      const refundId = refundReq.json.refund.id;

      expect(
        (
          await srv.req(`/api/finance/refunds/${refundId}/review`, {
            token: accountant.token,
            body: { decision: 'approve' },
          })
        ).status
      ).toBe(403);

      const refApprove = await srv.req<{ refund: FeeRefundRequestDTO }>(
        `/api/finance/refunds/${refundId}/review`,
        { token: adminToken, body: { decision: 'approve', note: 'Approved refund' } }
      );
      expect(refApprove.status).toBe(200);
      expect(refApprove.json.refund.status).toBe('approved');

      const refComplete = await srv.req<{ refund: FeeRefundRequestDTO }>(
        `/api/finance/refunds/${refundId}/review`,
        { token: adminToken, body: { decision: 'complete', note: 'Transferred back' } }
      );
      expect(refComplete.status).toBe(200);
      expect(refComplete.json.refund.status).toBe('completed');

      // Original payment & receipt remain preserved immutably; invoice shows refundedPaise=30000
      const invAfterRefund = await srv.req<{ invoice: FeeInvoiceDTO; ledger: Array<{ entryType: string }> }>(
        `/api/finance/invoices/${term1Invoice.id}`,
        { token: accountant.token }
      );
      expect(invAfterRefund.json.invoice.refundedPaise).toBe(30000);
      expect(invAfterRefund.json.ledger.some((l) => l.entryType === 'refund_completed')).toBe(true);

      // 9. Webhook security: invalid signature, amount tampering, currency mismatch, failed/pending
      const term2Invoice = assign1.json.invoices[1];
      const order2 = await srv.req<{ order: FeePaymentOrderDTO }>('/api/parent/fees/orders', {
        token: parentToken,
        body: {
          invoiceId: term2Invoice.id,
          amountPaise: 200000,
          idempotencyKey: 'idem-order-security-2',
        },
      });
      expect(order2.status).toBe(201);

      const badWh = await srv.req('/api/finance/webhooks/payment', {
        rawBody: JSON.stringify({
          eventId: 'evt_bad_sig',
          event: 'payment.captured',
          schoolId: DEMO_SCHOOL.id,
          gatewayOrderId: order2.json.order.gatewayOrderId,
          gatewayPaymentId: 'pay_bad',
          amountPaise: 200000,
          currency: 'INR',
        }),
        headers: { 'x-vda-signature': '00'.repeat(32) },
      });
      expect(badWh.status).toBe(401);

      const tamperBody = JSON.stringify({
        eventId: 'evt_tamper_amt',
        event: 'payment.captured',
        schoolId: DEMO_SCHOOL.id,
        gatewayOrderId: order2.json.order.gatewayOrderId,
        gatewayPaymentId: 'pay_tamper',
        amountPaise: 100, // tampered!
        currency: 'INR',
      });
      expect(
        (
          await srv.req('/api/finance/webhooks/payment', {
            rawBody: tamperBody,
            headers: { 'x-vda-signature': srv.gateway.signSandboxWebhook(tamperBody) },
          })
        ).status
      ).toBe(400);

      const currBody = JSON.stringify({
        eventId: 'evt_bad_curr',
        event: 'payment.captured',
        schoolId: DEMO_SCHOOL.id,
        gatewayOrderId: order2.json.order.gatewayOrderId,
        gatewayPaymentId: 'pay_curr',
        amountPaise: 200000,
        currency: 'USD',
      });
      expect(
        (
          await srv.req('/api/finance/webhooks/payment', {
            rawBody: currBody,
            headers: { 'x-vda-signature': srv.gateway.signSandboxWebhook(currBody) },
          })
        ).status
      ).toBe(400);

      // Failed & pending webhooks do NOT reduce balance
      for (const evt of ['payment.failed', 'payment.pending']) {
        const body = JSON.stringify({
          eventId: `evt_${evt}`,
          event: evt,
          schoolId: DEMO_SCHOOL.id,
          gatewayOrderId: order2.json.order.gatewayOrderId,
          gatewayPaymentId: `pay_${evt}`,
          amountPaise: 200000,
          currency: 'INR',
        });
        const r = await srv.req('/api/finance/webhooks/payment', {
          rawBody: body,
          headers: { 'x-vda-signature': srv.gateway.signSandboxWebhook(body) },
        });
        expect(r.status).toBe(200);
      }
      const term2Check = await srv.req<{ invoice: FeeInvoiceDTO }>(
        `/api/finance/invoices/${term2Invoice.id}`,
        { token: accountant.token }
      );
      expect(term2Check.json.invoice.amountPaidPaise).toBe(0);
      expect(term2Check.json.invoice.balancePaise).toBe(200000);

      // 10. Parent isolation & cross-school isolation
      expect(
        (await srv.req('/api/parent/children/stu-vda-502/fees', { token: parentToken })).status
      ).toBe(403);
      expect(
        (
          await srv.req(`/api/finance/overview?schoolId=${DEMO_SECONDARY_SCHOOL_ID}`, {
            token: accountant.token,
          })
        ).status
      ).toBe(403);

      // 11. All 9 reports + CSV export safety check
      const reportTypes: FinanceReportType[] = [
        'daily_collection',
        'monthly_collection',
        'class_wise_collection',
        'student_outstanding',
        'fee_category',
        'overdue',
        'concessions',
        'refunds',
        'reconciliation',
      ];
      for (const rt of reportTypes) {
        const rep = await srv.req<{ report: FinanceReportDTO }>(`/api/finance/reports/${rt}`, {
          token: accountant.token,
        });
        expect(rep.status).toBe(200);
        expect(rep.json.report.type).toBe(rt);
        expect(rep.json.report.columns.length).toBeGreaterThan(0);

        const csv = await srv.reqRaw(`/api/finance/reports/${rt}?format=csv`, {
          token: accountant.token,
        });
        expect(csv.status).toBe(200);
        expect(csv.headers.get('content-type')).toContain('text/csv');
        expect(csv.headers.get('x-content-type-options')).toBe('nosniff');
      }

      // 12. Lock-screen-safe notifications (no card/CVV/UPI PIN)
      const notifs = await srv.req<{ notifications: Array<{ title: string; body: string }> }>(
        '/api/notifications',
        { token: parentToken }
      );
      expect(notifs.status).toBe(200);
      const serializedNotifs = JSON.stringify(notifs.json).toLowerCase();
      expect(serializedNotifs).not.toContain('cvv');
      expect(serializedNotifs).not.toContain('upi pin');
      expect(serializedNotifs).not.toContain('card number');
    } finally {
      await srv.close();
    }
  });
});
