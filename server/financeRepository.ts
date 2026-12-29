import crypto from 'crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type {
  FeeCategoryDTO,
  FeeConcessionDTO,
  FeeInvoiceDTO,
  FeeInvoiceHistoryEntryDTO,
  FeeLedgerEntryDTO,
  FeePaymentDTO,
  FeePaymentOrderDTO,
  FeeReceiptDTO,
  FeeRefundRequestDTO,
  FeeStructureDTO,
  FinanceSettingsDTO,
  PaymentStatus,
  StudentFeeAssignmentDTO,
} from '../packages/types';
import {
  computeInvoiceBalancePaise,
  deriveInvoiceStatus,
} from '../packages/business-logic';
import type { AuthDataStore } from './authStore';

/**
 * VDA Connect — Phase 3D Dual-Mode Atomic Finance Repository (Server Only)
 *
 * Implements strict school-scoped storage and atomic ledger mutations for both
 * `InMemoryFinanceRepository` (development preview / unit tests) and
 * `FirestoreFinanceRepository` (production / Firebase Emulator with chunked PDF blobs).
 */

const PDF_CHUNK_BYTES = 360 * 1024; // stay well below Firestore 1 MB document limit

export interface AtomicPaymentCommitInput {
  schoolId: string;
  invoiceId: string;
  orderId?: string | null;
  payment: FeePaymentDTO;
  receipt?: FeeReceiptDTO;
  receiptPdfBytes?: Buffer;
  invoicePdfBytesFactory?: (updatedInvoice: FeeInvoiceDTO) => Buffer;
  ledgerEntry: FeeLedgerEntryDTO;
  historyEntry: FeeInvoiceHistoryEntryDTO;
  webhookEventId?: string;
  webhookOutcome?: string;
  todayIso: string;
  nowIso: string;
}

export type AtomicPaymentCommitOutcome =
  | {
      ok: true;
      alreadyProcessed: boolean;
      payment: FeePaymentDTO;
      invoice: FeeInvoiceDTO;
      receipt?: FeeReceiptDTO;
    }
  | {
      ok: false;
      statusCode: number;
      code: string;
      message: string;
    };

export interface AtomicRefundCompleteInput {
  schoolId: string;
  refund: FeeRefundRequestDTO;
  ledgerEntry: FeeLedgerEntryDTO;
  historyEntry: FeeInvoiceHistoryEntryDTO;
  invoicePdfBytesFactory?: (updatedInvoice: FeeInvoiceDTO) => Buffer;
  todayIso: string;
  nowIso: string;
}

export interface FinanceRepository {
  getSettings(schoolId: string): Promise<FinanceSettingsDTO | null>;
  saveSettings(settings: FinanceSettingsDTO): Promise<FinanceSettingsDTO>;

  nextSequence(schoolId: string, kind: 'invoice' | 'receipt'): Promise<number>;

  listCategories(schoolId: string): Promise<FeeCategoryDTO[]>;
  getCategory(schoolId: string, categoryId: string): Promise<FeeCategoryDTO | null>;
  saveCategory(category: FeeCategoryDTO): Promise<FeeCategoryDTO>;

  listStructures(schoolId: string): Promise<FeeStructureDTO[]>;
  getStructure(schoolId: string, structureId: string): Promise<FeeStructureDTO | null>;
  saveStructure(structure: FeeStructureDTO): Promise<FeeStructureDTO>;

  listAssignments(schoolId: string, studentId?: string): Promise<StudentFeeAssignmentDTO[]>;
  saveAssignment(assignment: StudentFeeAssignmentDTO): Promise<StudentFeeAssignmentDTO>;

  listInvoices(schoolId: string, filters?: { studentId?: string; classId?: string; status?: string }): Promise<FeeInvoiceDTO[]>;
  getInvoice(schoolId: string, invoiceId: string): Promise<FeeInvoiceDTO | null>;
  saveInvoiceWithLedger(params: {
    invoice: FeeInvoiceDTO;
    ledgerEntry?: FeeLedgerEntryDTO;
    historyEntry?: FeeInvoiceHistoryEntryDTO;
    invoicePdfBytes?: Buffer;
  }): Promise<FeeInvoiceDTO>;
  listInvoiceHistory(schoolId: string, invoiceId: string): Promise<FeeInvoiceHistoryEntryDTO[]>;
  getInvoicePdfBlob(schoolId: string, invoiceId: string): Promise<Buffer | null>;

  listConcessions(schoolId: string, filters?: { studentId?: string; invoiceId?: string; status?: string }): Promise<FeeConcessionDTO[]>;
  getConcession(schoolId: string, concessionId: string): Promise<FeeConcessionDTO | null>;
  saveConcession(concession: FeeConcessionDTO): Promise<FeeConcessionDTO>;

  createPaymentOrder(order: FeePaymentOrderDTO): Promise<FeePaymentOrderDTO>;
  getPaymentOrder(schoolId: string, orderId: string): Promise<FeePaymentOrderDTO | null>;
  findPaymentOrderByGatewayId(schoolId: string, gatewayOrderId: string): Promise<FeePaymentOrderDTO | null>;
  findPaymentOrderByIdempotencyKey(schoolId: string, idempotencyKey: string): Promise<FeePaymentOrderDTO | null>;
  updatePaymentOrderStatus(schoolId: string, orderId: string, status: FeePaymentOrderDTO['status'], updatedAtIso: string): Promise<void>;

  listPayments(schoolId: string, filters?: { studentId?: string; invoiceId?: string; status?: PaymentStatus }): Promise<FeePaymentDTO[]>;
  getPayment(schoolId: string, paymentId: string): Promise<FeePaymentDTO | null>;
  findPaymentByIdempotencyKey(schoolId: string, idempotencyKey: string): Promise<FeePaymentDTO | null>;
  findPaymentByGatewayPaymentId(schoolId: string, gatewayPaymentId: string): Promise<FeePaymentDTO | null>;
  saveNonSettledPayment(payment: FeePaymentDTO): Promise<FeePaymentDTO>;
  commitVerifiedPaymentAtomic(input: AtomicPaymentCommitInput): Promise<AtomicPaymentCommitOutcome>;

  hasWebhookEvent(schoolId: string, eventId: string): Promise<boolean>;
  recordWebhookEvent(schoolId: string, eventId: string, outcome: string, processedAtIso: string): Promise<void>;

  listLedger(schoolId: string, filters?: { studentId?: string; invoiceId?: string }): Promise<FeeLedgerEntryDTO[]>;
  appendLedgerEntry(entry: FeeLedgerEntryDTO): Promise<FeeLedgerEntryDTO>;

  listReceipts(schoolId: string, filters?: { studentId?: string; invoiceId?: string }): Promise<FeeReceiptDTO[]>;
  getReceipt(schoolId: string, receiptId: string): Promise<FeeReceiptDTO | null>;
  findReceiptByVerificationCode(schoolId: string, code: string): Promise<FeeReceiptDTO | null>;
  getReceiptPdfBlob(schoolId: string, receiptId: string): Promise<Buffer | null>;

  listRefunds(schoolId: string, filters?: { studentId?: string; status?: string }): Promise<FeeRefundRequestDTO[]>;
  getRefund(schoolId: string, refundId: string): Promise<FeeRefundRequestDTO | null>;
  saveRefund(refund: FeeRefundRequestDTO): Promise<FeeRefundRequestDTO>;
  completeRefundAtomic(
    input: AtomicRefundCompleteInput
  ): Promise<{ ok: true; refund: FeeRefundRequestDTO; payment: FeePaymentDTO; invoice: FeeInvoiceDTO } | { ok: false; statusCode: number; code: string; message: string }>;
}

/**
 * In-Memory Atomic Repository (development preview & Vitest suites).
 * Single-threaded synchronous execution inside JS event loop guarantees atomic read-modify-write.
 */
export class InMemoryFinanceRepository implements FinanceRepository {
  readonly store: AuthDataStore;

  constructor(store: AuthDataStore) {
    this.store = store;
  }

  async getSettings(schoolId: string): Promise<FinanceSettingsDTO | null> {
    return this.store.financeSettings.get(schoolId) ?? null;
  }

  async saveSettings(settings: FinanceSettingsDTO): Promise<FinanceSettingsDTO> {
    this.store.financeSettings.set(settings.schoolId, settings);
    return settings;
  }

  async nextSequence(schoolId: string, kind: 'invoice' | 'receipt'): Promise<number> {
    const key = `${schoolId}:${kind}`;
    const next = (this.store.financeCounters.get(key) ?? 0) + 1;
    this.store.financeCounters.set(key, next);
    return next;
  }

  async listCategories(schoolId: string): Promise<FeeCategoryDTO[]> {
    return Array.from(this.store.feeCategories.values()).filter((c) => c.schoolId === schoolId);
  }

  async getCategory(schoolId: string, categoryId: string): Promise<FeeCategoryDTO | null> {
    return this.store.feeCategories.get(`${schoolId}:${categoryId}`) ?? null;
  }

  async saveCategory(category: FeeCategoryDTO): Promise<FeeCategoryDTO> {
    this.store.feeCategories.set(`${category.schoolId}:${category.id}`, category);
    return category;
  }

  async listStructures(schoolId: string): Promise<FeeStructureDTO[]> {
    return Array.from(this.store.feeStructures.values())
      .filter((s) => s.schoolId === schoolId)
      .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
  }

  async getStructure(schoolId: string, structureId: string): Promise<FeeStructureDTO | null> {
    return this.store.feeStructures.get(`${schoolId}:${structureId}`) ?? null;
  }

  async saveStructure(structure: FeeStructureDTO): Promise<FeeStructureDTO> {
    this.store.feeStructures.set(`${structure.schoolId}:${structure.id}`, structure);
    return structure;
  }

  async listAssignments(schoolId: string, studentId?: string): Promise<StudentFeeAssignmentDTO[]> {
    return Array.from(this.store.feeAssignments.values()).filter(
      (a) => a.schoolId === schoolId && (!studentId || a.studentId === studentId)
    );
  }

  async saveAssignment(assignment: StudentFeeAssignmentDTO): Promise<StudentFeeAssignmentDTO> {
    this.store.feeAssignments.set(`${assignment.schoolId}:${assignment.id}`, assignment);
    return assignment;
  }

  async listInvoices(
    schoolId: string,
    filters?: { studentId?: string; classId?: string; status?: string }
  ): Promise<FeeInvoiceDTO[]> {
    return Array.from(this.store.feeInvoices.values())
      .filter((inv) => {
        if (inv.schoolId !== schoolId) return false;
        if (filters?.studentId && inv.studentId !== filters.studentId) return false;
        if (filters?.classId && inv.classId !== filters.classId) return false;
        if (filters?.status && inv.status !== filters.status) return false;
        return true;
      })
      .sort((a, b) => a.dueDateIso.localeCompare(b.dueDateIso));
  }

  async getInvoice(schoolId: string, invoiceId: string): Promise<FeeInvoiceDTO | null> {
    return this.store.feeInvoices.get(`${schoolId}:${invoiceId}`) ?? null;
  }

  async saveInvoiceWithLedger(params: {
    invoice: FeeInvoiceDTO;
    ledgerEntry?: FeeLedgerEntryDTO;
    historyEntry?: FeeInvoiceHistoryEntryDTO;
    invoicePdfBytes?: Buffer;
  }): Promise<FeeInvoiceDTO> {
    const key = `${params.invoice.schoolId}:${params.invoice.id}`;
    this.store.feeInvoices.set(key, params.invoice);
    if (params.ledgerEntry) this.store.feeLedger.push(params.ledgerEntry);
    if (params.historyEntry) this.store.feeInvoiceHistory.push(params.historyEntry);
    if (params.invoicePdfBytes) this.store.feeInvoiceBlobs.set(key, params.invoicePdfBytes);
    return params.invoice;
  }

  async listInvoiceHistory(schoolId: string, invoiceId: string): Promise<FeeInvoiceHistoryEntryDTO[]> {
    return this.store.feeInvoiceHistory
      .filter((h) => h.schoolId === schoolId && h.invoiceId === invoiceId)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getInvoicePdfBlob(schoolId: string, invoiceId: string): Promise<Buffer | null> {
    return this.store.feeInvoiceBlobs.get(`${schoolId}:${invoiceId}`) ?? null;
  }

  async listConcessions(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string; status?: string }
  ): Promise<FeeConcessionDTO[]> {
    return Array.from(this.store.feeConcessions.values())
      .filter((c) => {
        if (c.schoolId !== schoolId) return false;
        if (filters?.studentId && c.studentId !== filters.studentId) return false;
        if (filters?.invoiceId && c.invoiceId !== filters.invoiceId) return false;
        if (filters?.status && c.status !== filters.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getConcession(schoolId: string, concessionId: string): Promise<FeeConcessionDTO | null> {
    return this.store.feeConcessions.get(`${schoolId}:${concessionId}`) ?? null;
  }

  async saveConcession(concession: FeeConcessionDTO): Promise<FeeConcessionDTO> {
    this.store.feeConcessions.set(`${concession.schoolId}:${concession.id}`, concession);
    return concession;
  }

  async createPaymentOrder(order: FeePaymentOrderDTO): Promise<FeePaymentOrderDTO> {
    this.store.feePaymentOrders.set(`${order.schoolId}:${order.id}`, order);
    return order;
  }

  async getPaymentOrder(schoolId: string, orderId: string): Promise<FeePaymentOrderDTO | null> {
    return this.store.feePaymentOrders.get(`${schoolId}:${orderId}`) ?? null;
  }

  async findPaymentOrderByGatewayId(
    schoolId: string,
    gatewayOrderId: string
  ): Promise<FeePaymentOrderDTO | null> {
    for (const o of this.store.feePaymentOrders.values()) {
      if (o.schoolId === schoolId && o.gatewayOrderId === gatewayOrderId) return o;
    }
    return null;
  }

  async findPaymentOrderByIdempotencyKey(
    schoolId: string,
    idempotencyKey: string
  ): Promise<FeePaymentOrderDTO | null> {
    for (const o of this.store.feePaymentOrders.values()) {
      if (o.schoolId === schoolId && o.idempotencyKey === idempotencyKey) return o;
    }
    return null;
  }

  async updatePaymentOrderStatus(
    schoolId: string,
    orderId: string,
    status: FeePaymentOrderDTO['status'],
    updatedAtIso: string
  ): Promise<void> {
    const existing = this.store.feePaymentOrders.get(`${schoolId}:${orderId}`);
    if (existing) {
      this.store.feePaymentOrders.set(`${schoolId}:${orderId}`, {
        ...existing,
        status,
        updatedAtIso,
      });
    }
  }

  async listPayments(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string; status?: PaymentStatus }
  ): Promise<FeePaymentDTO[]> {
    return Array.from(this.store.feePayments.values())
      .filter((p) => {
        if (p.schoolId !== schoolId) return false;
        if (filters?.studentId && p.studentId !== filters.studentId) return false;
        if (filters?.invoiceId && p.invoiceId !== filters.invoiceId) return false;
        if (filters?.status && p.status !== filters.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getPayment(schoolId: string, paymentId: string): Promise<FeePaymentDTO | null> {
    return this.store.feePayments.get(`${schoolId}:${paymentId}`) ?? null;
  }

  async findPaymentByIdempotencyKey(
    schoolId: string,
    idempotencyKey: string
  ): Promise<FeePaymentDTO | null> {
    for (const p of this.store.feePayments.values()) {
      if (p.schoolId === schoolId && p.idempotencyKey === idempotencyKey) return p;
    }
    return null;
  }

  async findPaymentByGatewayPaymentId(
    schoolId: string,
    gatewayPaymentId: string
  ): Promise<FeePaymentDTO | null> {
    for (const p of this.store.feePayments.values()) {
      if (p.schoolId === schoolId && p.gatewayPaymentId === gatewayPaymentId) return p;
    }
    return null;
  }

  async saveNonSettledPayment(payment: FeePaymentDTO): Promise<FeePaymentDTO> {
    this.store.feePayments.set(`${payment.schoolId}:${payment.id}`, payment);
    return payment;
  }

  async commitVerifiedPaymentAtomic(
    input: AtomicPaymentCommitInput
  ): Promise<AtomicPaymentCommitOutcome> {
    const invKey = `${input.schoolId}:${input.invoiceId}`;
    const invoice = this.store.feeInvoices.get(invKey);
    if (!invoice) {
      return { ok: false, statusCode: 404, code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' };
    }
    if (invoice.status === 'cancelled' || invoice.status === 'draft') {
      return {
        ok: false,
        statusCode: 409,
        code: 'INVOICE_NOT_PAYABLE',
        message: 'This invoice cannot accept payments in its current status.',
      };
    }

    // Deduplication guards (atomic inside JS turn)
    if (input.webhookEventId) {
      const whKey = `${input.schoolId}:${input.webhookEventId}`;
      if (this.store.paymentWebhookEvents.has(whKey)) {
        const existingPay = Array.from(this.store.feePayments.values()).find(
          (p) =>
            p.schoolId === input.schoolId &&
            (p.idempotencyKey === input.payment.idempotencyKey ||
              (input.payment.gatewayPaymentId && p.gatewayPaymentId === input.payment.gatewayPaymentId))
        );
        return {
          ok: true,
          alreadyProcessed: true,
          payment: existingPay ?? input.payment,
          invoice,
          receipt: existingPay?.receiptId
            ? this.store.feeReceipts.get(`${input.schoolId}:${existingPay.receiptId}`)
            : undefined,
        };
      }
    }

    for (const p of this.store.feePayments.values()) {
      if (p.schoolId !== input.schoolId) continue;
      if (
        p.status === 'verified' &&
        (p.idempotencyKey === input.payment.idempotencyKey ||
          (input.payment.gatewayPaymentId && p.gatewayPaymentId === input.payment.gatewayPaymentId))
      ) {
        return {
          ok: true,
          alreadyProcessed: true,
          payment: p,
          invoice,
          receipt: p.receiptId
            ? this.store.feeReceipts.get(`${input.schoolId}:${p.receiptId}`)
            : undefined,
        };
      }
    }

    const settings = this.store.financeSettings.get(input.schoolId);
    const allowOverpayment = settings?.allowOverpayment ?? false;
    if (!allowOverpayment && input.payment.amountPaise > invoice.balancePaise) {
      return {
        ok: false,
        statusCode: 409,
        code: 'OVERPAYMENT_REJECTED',
        message: 'Payment amount exceeds remaining invoice balance.',
      };
    }

    const nextAmountPaidPaise = invoice.amountPaidPaise + input.payment.amountPaise;
    const bal = computeInvoiceBalancePaise({
      ...invoice,
      amountPaidPaise: nextAmountPaidPaise,
    });
    const nextStatus = deriveInvoiceStatus({
      currentStatus: invoice.status,
      balancePaise: bal.balancePaise,
      netPaidPaise: bal.netPaidPaise,
      dueDateIso: invoice.dueDateIso,
      todayIso: input.todayIso,
    });

    const updatedInvoice: FeeInvoiceDTO = {
      ...invoice,
      amountPaidPaise: nextAmountPaidPaise,
      balancePaise: bal.balancePaise,
      status: nextStatus,
      version: invoice.version + 1,
      updatedAtIso: input.nowIso,
    };

    const settledReceipt = input.receipt
      ? { ...input.receipt, remainingBalancePaise: bal.balancePaise }
      : undefined;

    this.store.feeInvoices.set(invKey, updatedInvoice);
    if (input.invoicePdfBytesFactory) {
      this.store.feeInvoiceBlobs.set(invKey, input.invoicePdfBytesFactory(updatedInvoice));
    }

    this.store.feePayments.set(`${input.schoolId}:${input.payment.id}`, input.payment);
    if (input.orderId) {
      const ordKey = `${input.schoolId}:${input.orderId}`;
      const ord = this.store.feePaymentOrders.get(ordKey);
      if (ord) {
        this.store.feePaymentOrders.set(ordKey, {
          ...ord,
          status: 'paid',
          updatedAtIso: input.nowIso,
        });
      }
    }

    this.store.feeLedger.push(input.ledgerEntry);
    this.store.feeInvoiceHistory.push({
      ...input.historyEntry,
      resultingBalancePaise: bal.balancePaise,
    });

    if (settledReceipt) {
      this.store.feeReceipts.set(`${input.schoolId}:${settledReceipt.id}`, settledReceipt);
      if (input.receiptPdfBytes) {
        this.store.feeReceiptBlobs.set(`${input.schoolId}:${settledReceipt.id}`, input.receiptPdfBytes);
      }
    }

    if (input.webhookEventId) {
      this.store.paymentWebhookEvents.set(`${input.schoolId}:${input.webhookEventId}`, {
        eventId: input.webhookEventId,
        processedAtIso: input.nowIso,
        outcome: input.webhookOutcome ?? 'verified_payment_applied',
      });
    }

    return {
      ok: true,
      alreadyProcessed: false,
      payment: input.payment,
      invoice: updatedInvoice,
      receipt: settledReceipt,
    };
  }

  async hasWebhookEvent(schoolId: string, eventId: string): Promise<boolean> {
    return this.store.paymentWebhookEvents.has(`${schoolId}:${eventId}`);
  }

  async recordWebhookEvent(
    schoolId: string,
    eventId: string,
    outcome: string,
    processedAtIso: string
  ): Promise<void> {
    this.store.paymentWebhookEvents.set(`${schoolId}:${eventId}`, {
      eventId,
      processedAtIso,
      outcome,
    });
  }

  async listLedger(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string }
  ): Promise<FeeLedgerEntryDTO[]> {
    return this.store.feeLedger
      .filter((e) => {
        if (e.schoolId !== schoolId) return false;
        if (filters?.studentId && e.studentId !== filters.studentId) return false;
        if (filters?.invoiceId && e.invoiceId !== filters.invoiceId) return false;
        return true;
      })
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async appendLedgerEntry(entry: FeeLedgerEntryDTO): Promise<FeeLedgerEntryDTO> {
    this.store.feeLedger.push(entry);
    return entry;
  }

  async listReceipts(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string }
  ): Promise<FeeReceiptDTO[]> {
    return Array.from(this.store.feeReceipts.values())
      .filter((r) => {
        if (r.schoolId !== schoolId) return false;
        if (filters?.studentId && r.studentId !== filters.studentId) return false;
        if (filters?.invoiceId && r.invoiceId !== filters.invoiceId) return false;
        return true;
      })
      .sort((a, b) => b.issuedAtIso.localeCompare(a.issuedAtIso));
  }

  async getReceipt(schoolId: string, receiptId: string): Promise<FeeReceiptDTO | null> {
    return this.store.feeReceipts.get(`${schoolId}:${receiptId}`) ?? null;
  }

  async findReceiptByVerificationCode(schoolId: string, code: string): Promise<FeeReceiptDTO | null> {
    const normalized = code.trim().toUpperCase();
    for (const r of this.store.feeReceipts.values()) {
      if (r.schoolId === schoolId && r.verificationCode.toUpperCase() === normalized) return r;
    }
    return null;
  }

  async getReceiptPdfBlob(schoolId: string, receiptId: string): Promise<Buffer | null> {
    return this.store.feeReceiptBlobs.get(`${schoolId}:${receiptId}`) ?? null;
  }

  async listRefunds(
    schoolId: string,
    filters?: { studentId?: string; status?: string }
  ): Promise<FeeRefundRequestDTO[]> {
    return Array.from(this.store.feeRefunds.values())
      .filter((r) => {
        if (r.schoolId !== schoolId) return false;
        if (filters?.studentId && r.studentId !== filters.studentId) return false;
        if (filters?.status && r.status !== filters.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getRefund(schoolId: string, refundId: string): Promise<FeeRefundRequestDTO | null> {
    return this.store.feeRefunds.get(`${schoolId}:${refundId}`) ?? null;
  }

  async saveRefund(refund: FeeRefundRequestDTO): Promise<FeeRefundRequestDTO> {
    this.store.feeRefunds.set(`${refund.schoolId}:${refund.id}`, refund);
    return refund;
  }

  async completeRefundAtomic(
    input: AtomicRefundCompleteInput
  ): Promise<
    | { ok: true; refund: FeeRefundRequestDTO; payment: FeePaymentDTO; invoice: FeeInvoiceDTO }
    | { ok: false; statusCode: number; code: string; message: string }
  > {
    const payKey = `${input.schoolId}:${input.refund.paymentId}`;
    const invKey = `${input.schoolId}:${input.refund.invoiceId}`;
    const payment = this.store.feePayments.get(payKey);
    const invoice = this.store.feeInvoices.get(invKey);
    if (!payment || !invoice) {
      return { ok: false, statusCode: 404, code: 'NOT_FOUND', message: 'Associated payment or invoice not found.' };
    }
    const refundableRemaining = payment.amountPaise - payment.refundedPaise;
    if (input.refund.requestedAmountPaise > refundableRemaining) {
      return {
        ok: false,
        statusCode: 409,
        code: 'REFUND_EXCEEDS_PAID',
        message: 'Refund amount exceeds remaining refundable payment balance.',
      };
    }

    const updatedPayment: FeePaymentDTO = {
      ...payment,
      refundedPaise: payment.refundedPaise + input.refund.requestedAmountPaise,
      status:
        payment.refundedPaise + input.refund.requestedAmountPaise >= payment.amountPaise
          ? 'refunded'
          : 'partially_refunded',
      updatedAtIso: input.nowIso,
    };

    const nextRefundedInv = invoice.refundedPaise + input.refund.requestedAmountPaise;
    const bal = computeInvoiceBalancePaise({
      ...invoice,
      refundedPaise: nextRefundedInv,
    });
    const updatedInvoice: FeeInvoiceDTO = {
      ...invoice,
      refundedPaise: nextRefundedInv,
      balancePaise: bal.balancePaise,
      status: deriveInvoiceStatus({
        currentStatus: invoice.status,
        balancePaise: bal.balancePaise,
        netPaidPaise: bal.netPaidPaise,
        dueDateIso: invoice.dueDateIso,
        todayIso: input.todayIso,
      }),
      version: invoice.version + 1,
      updatedAtIso: input.nowIso,
    };

    // Preserve original receipt immutability; do not delete original payment or receipt.
    this.store.feePayments.set(payKey, updatedPayment);
    this.store.feeInvoices.set(invKey, updatedInvoice);
    if (input.invoicePdfBytesFactory) {
      this.store.feeInvoiceBlobs.set(invKey, input.invoicePdfBytesFactory(updatedInvoice));
    }
    this.store.feeRefunds.set(`${input.schoolId}:${input.refund.id}`, input.refund);
    this.store.feeLedger.push(input.ledgerEntry);
    this.store.feeInvoiceHistory.push({
      ...input.historyEntry,
      resultingBalancePaise: bal.balancePaise,
    });

    return { ok: true, refund: input.refund, payment: updatedPayment, invoice: updatedInvoice };
  }
}

/**
 * Firestore Persistent Atomic Repository (production & Firebase Emulator).
 * Stores all financial documents strictly under `/schools/{schoolId}/...` with chunked PDF blobs.
 */
export class FirestoreFinanceRepository implements FinanceRepository {
  readonly db: Firestore;

  constructor(db: Firestore) {
    this.db = db;
  }

  private schoolRef(schoolId: string) {
    return this.db.collection('schools').doc(schoolId);
  }

  private async saveChunkedBlob(
    schoolId: string,
    collectionName: 'feeReceiptBlobs' | 'feeInvoiceBlobs',
    docId: string,
    bytes: Buffer
  ): Promise<void> {
    const baseRef = this.schoolRef(schoolId).collection(collectionName).doc(docId);
    const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / PDF_CHUNK_BYTES));
    const batch = this.db.batch();
    batch.set(baseRef, {
      chunkCount,
      sizeBytes: bytes.byteLength,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      updatedAtIso: new Date().toISOString(),
    });
    for (let i = 0; i < chunkCount; i += 1) {
      const slice = bytes.subarray(i * PDF_CHUNK_BYTES, (i + 1) * PDF_CHUNK_BYTES);
      batch.set(baseRef.collection('chunks').doc(String(i)), {
        index: i,
        dataBase64: slice.toString('base64'),
      });
    }
    await batch.commit();
  }

  private async readChunkedBlob(
    schoolId: string,
    collectionName: 'feeReceiptBlobs' | 'feeInvoiceBlobs',
    docId: string
  ): Promise<Buffer | null> {
    const baseRef = this.schoolRef(schoolId).collection(collectionName).doc(docId);
    const metaSnap = await baseRef.get();
    if (!metaSnap.exists) return null;
    const chunkSnap = await baseRef.collection('chunks').orderBy('index', 'asc').get();
    if (chunkSnap.empty) return null;
    const parts = chunkSnap.docs.map((d) => Buffer.from(String(d.data().dataBase64 ?? ''), 'base64'));
    return Buffer.concat(parts);
  }

  async getSettings(schoolId: string): Promise<FinanceSettingsDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('financeSettings').doc('default').get();
    return snap.exists ? (snap.data() as FinanceSettingsDTO) : null;
  }

  async saveSettings(settings: FinanceSettingsDTO): Promise<FinanceSettingsDTO> {
    await this.schoolRef(settings.schoolId).collection('financeSettings').doc('default').set(settings);
    return settings;
  }

  async nextSequence(schoolId: string, kind: 'invoice' | 'receipt'): Promise<number> {
    const ref = this.schoolRef(schoolId).collection('financeSettings').doc(`counter_${kind}`);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const next = (snap.exists ? Number(snap.data()?.value ?? 0) : 0) + 1;
      tx.set(ref, { value: next });
      return next;
    });
  }

  async listCategories(schoolId: string): Promise<FeeCategoryDTO[]> {
    const snap = await this.schoolRef(schoolId).collection('feeCategories').get();
    return snap.docs.map((d) => d.data() as FeeCategoryDTO);
  }

  async getCategory(schoolId: string, categoryId: string): Promise<FeeCategoryDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('feeCategories').doc(categoryId).get();
    return snap.exists ? (snap.data() as FeeCategoryDTO) : null;
  }

  async saveCategory(category: FeeCategoryDTO): Promise<FeeCategoryDTO> {
    await this.schoolRef(category.schoolId).collection('feeCategories').doc(category.id).set(category);
    return category;
  }

  async listStructures(schoolId: string): Promise<FeeStructureDTO[]> {
    const snap = await this.schoolRef(schoolId).collection('feeStructures').get();
    return snap.docs
      .map((d) => d.data() as FeeStructureDTO)
      .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
  }

  async getStructure(schoolId: string, structureId: string): Promise<FeeStructureDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('feeStructures').doc(structureId).get();
    return snap.exists ? (snap.data() as FeeStructureDTO) : null;
  }

  async saveStructure(structure: FeeStructureDTO): Promise<FeeStructureDTO> {
    await this.schoolRef(structure.schoolId).collection('feeStructures').doc(structure.id).set(structure);
    return structure;
  }

  async listAssignments(schoolId: string, studentId?: string): Promise<StudentFeeAssignmentDTO[]> {
    const col = this.schoolRef(schoolId).collection('feeAssignments');
    const snap = studentId ? await col.where('studentId', '==', studentId).get() : await col.get();
    return snap.docs.map((d) => d.data() as StudentFeeAssignmentDTO);
  }

  async saveAssignment(assignment: StudentFeeAssignmentDTO): Promise<StudentFeeAssignmentDTO> {
    await this.schoolRef(assignment.schoolId).collection('feeAssignments').doc(assignment.id).set(assignment);
    return assignment;
  }

  async listInvoices(
    schoolId: string,
    filters?: { studentId?: string; classId?: string; status?: string }
  ): Promise<FeeInvoiceDTO[]> {
    let q: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('fees');
    if (filters?.studentId) q = q.where('studentId', '==', filters.studentId);
    if (filters?.classId) q = q.where('classId', '==', filters.classId);
    if (filters?.status) q = q.where('status', '==', filters.status);
    const snap = await q.get();
    return snap.docs
      .map((d) => d.data() as FeeInvoiceDTO)
      .sort((a, b) => a.dueDateIso.localeCompare(b.dueDateIso));
  }

  async getInvoice(schoolId: string, invoiceId: string): Promise<FeeInvoiceDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('fees').doc(invoiceId).get();
    return snap.exists ? (snap.data() as FeeInvoiceDTO) : null;
  }

  async saveInvoiceWithLedger(params: {
    invoice: FeeInvoiceDTO;
    ledgerEntry?: FeeLedgerEntryDTO;
    historyEntry?: FeeInvoiceHistoryEntryDTO;
    invoicePdfBytes?: Buffer;
  }): Promise<FeeInvoiceDTO> {
    const sRef = this.schoolRef(params.invoice.schoolId);
    const batch = this.db.batch();
    batch.set(sRef.collection('fees').doc(params.invoice.id), params.invoice);
    if (params.ledgerEntry) batch.set(sRef.collection('feeLedger').doc(params.ledgerEntry.id), params.ledgerEntry);
    if (params.historyEntry) batch.set(sRef.collection('feeInvoiceHistory').doc(params.historyEntry.id), params.historyEntry);
    await batch.commit();
    if (params.invoicePdfBytes) {
      await this.saveChunkedBlob(params.invoice.schoolId, 'feeInvoiceBlobs', params.invoice.id, params.invoicePdfBytes);
    }
    return params.invoice;
  }

  async listInvoiceHistory(schoolId: string, invoiceId: string): Promise<FeeInvoiceHistoryEntryDTO[]> {
    const snap = await this.schoolRef(schoolId)
      .collection('feeInvoiceHistory')
      .where('invoiceId', '==', invoiceId)
      .get();
    return snap.docs
      .map((d) => d.data() as FeeInvoiceHistoryEntryDTO)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getInvoicePdfBlob(schoolId: string, invoiceId: string): Promise<Buffer | null> {
    return this.readChunkedBlob(schoolId, 'feeInvoiceBlobs', invoiceId);
  }

  async listConcessions(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string; status?: string }
  ): Promise<FeeConcessionDTO[]> {
    let q: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('feeConcessions');
    if (filters?.studentId) q = q.where('studentId', '==', filters.studentId);
    if (filters?.invoiceId) q = q.where('invoiceId', '==', filters.invoiceId);
    if (filters?.status) q = q.where('status', '==', filters.status);
    const snap = await q.get();
    return snap.docs
      .map((d) => d.data() as FeeConcessionDTO)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getConcession(schoolId: string, concessionId: string): Promise<FeeConcessionDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('feeConcessions').doc(concessionId).get();
    return snap.exists ? (snap.data() as FeeConcessionDTO) : null;
  }

  async saveConcession(concession: FeeConcessionDTO): Promise<FeeConcessionDTO> {
    await this.schoolRef(concession.schoolId).collection('feeConcessions').doc(concession.id).set(concession);
    return concession;
  }

  async createPaymentOrder(order: FeePaymentOrderDTO): Promise<FeePaymentOrderDTO> {
    await this.schoolRef(order.schoolId).collection('feePaymentOrders').doc(order.id).set(order);
    return order;
  }

  async getPaymentOrder(schoolId: string, orderId: string): Promise<FeePaymentOrderDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('feePaymentOrders').doc(orderId).get();
    return snap.exists ? (snap.data() as FeePaymentOrderDTO) : null;
  }

  async findPaymentOrderByGatewayId(schoolId: string, gatewayOrderId: string): Promise<FeePaymentOrderDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('feePaymentOrders')
      .where('gatewayOrderId', '==', gatewayOrderId)
      .limit(1)
      .get();
    return snap.empty ? null : (snap.docs[0].data() as FeePaymentOrderDTO);
  }

  async findPaymentOrderByIdempotencyKey(schoolId: string, idempotencyKey: string): Promise<FeePaymentOrderDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('feePaymentOrders')
      .where('idempotencyKey', '==', idempotencyKey)
      .limit(1)
      .get();
    return snap.empty ? null : (snap.docs[0].data() as FeePaymentOrderDTO);
  }

  async updatePaymentOrderStatus(
    schoolId: string,
    orderId: string,
    status: FeePaymentOrderDTO['status'],
    updatedAtIso: string
  ): Promise<void> {
    await this.schoolRef(schoolId).collection('feePaymentOrders').doc(orderId).update({ status, updatedAtIso });
  }

  async listPayments(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string; status?: PaymentStatus }
  ): Promise<FeePaymentDTO[]> {
    let q: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('payments');
    if (filters?.studentId) q = q.where('studentId', '==', filters.studentId);
    if (filters?.invoiceId) q = q.where('invoiceId', '==', filters.invoiceId);
    if (filters?.status) q = q.where('status', '==', filters.status);
    const snap = await q.get();
    return snap.docs
      .map((d) => d.data() as FeePaymentDTO)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getPayment(schoolId: string, paymentId: string): Promise<FeePaymentDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('payments').doc(paymentId).get();
    return snap.exists ? (snap.data() as FeePaymentDTO) : null;
  }

  async findPaymentByIdempotencyKey(schoolId: string, idempotencyKey: string): Promise<FeePaymentDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('payments')
      .where('idempotencyKey', '==', idempotencyKey)
      .limit(1)
      .get();
    return snap.empty ? null : (snap.docs[0].data() as FeePaymentDTO);
  }

  async findPaymentByGatewayPaymentId(schoolId: string, gatewayPaymentId: string): Promise<FeePaymentDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('payments')
      .where('gatewayPaymentId', '==', gatewayPaymentId)
      .limit(1)
      .get();
    return snap.empty ? null : (snap.docs[0].data() as FeePaymentDTO);
  }

  async saveNonSettledPayment(payment: FeePaymentDTO): Promise<FeePaymentDTO> {
    await this.schoolRef(payment.schoolId).collection('payments').doc(payment.id).set(payment);
    return payment;
  }

  async commitVerifiedPaymentAtomic(
    input: AtomicPaymentCommitInput
  ): Promise<AtomicPaymentCommitOutcome> {
    const sRef = this.schoolRef(input.schoolId);
    const invRef = sRef.collection('fees').doc(input.invoiceId);
    const payIdemRef = sRef
      .collection('paymentWebhookEvents')
      .doc(`idem_${crypto.createHash('sha256').update(input.payment.idempotencyKey).digest('hex').slice(0, 32)}`);
    const whRef = input.webhookEventId
      ? sRef.collection('paymentWebhookEvents').doc(`wh_${crypto.createHash('sha256').update(input.webhookEventId).digest('hex').slice(0, 32)}`)
      : null;

    const outcome = await this.db.runTransaction<AtomicPaymentCommitOutcome>(async (tx) => {
      const [invSnap, idemSnap, whSnap, settingsSnap] = await Promise.all([
        tx.get(invRef),
        tx.get(payIdemRef),
        whRef ? tx.get(whRef) : Promise.resolve(null),
        tx.get(sRef.collection('financeSettings').doc('default')),
      ]);
      if (!invSnap.exists) {
        return { ok: false, statusCode: 404, code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' };
      }
      const invoice = invSnap.data() as FeeInvoiceDTO;
      if (invoice.status === 'cancelled' || invoice.status === 'draft') {
        return {
          ok: false,
          statusCode: 409,
          code: 'INVOICE_NOT_PAYABLE',
          message: 'This invoice cannot accept payments in its current status.',
        };
      }
      if (idemSnap.exists || (whSnap && whSnap.exists)) {
        return {
          ok: true,
          alreadyProcessed: true,
          payment: input.payment,
          invoice,
          receipt: input.receipt,
        };
      }
      const allowOverpayment = settingsSnap.exists ? Boolean(settingsSnap.data()?.allowOverpayment) : false;
      if (!allowOverpayment && input.payment.amountPaise > invoice.balancePaise) {
        return {
          ok: false,
          statusCode: 409,
          code: 'OVERPAYMENT_REJECTED',
          message: 'Payment amount exceeds remaining invoice balance.',
        };
      }

      const nextAmountPaidPaise = invoice.amountPaidPaise + input.payment.amountPaise;
      const bal = computeInvoiceBalancePaise({ ...invoice, amountPaidPaise: nextAmountPaidPaise });
      const updatedInvoice: FeeInvoiceDTO = {
        ...invoice,
        amountPaidPaise: nextAmountPaidPaise,
        balancePaise: bal.balancePaise,
        status: deriveInvoiceStatus({
          currentStatus: invoice.status,
          balancePaise: bal.balancePaise,
          netPaidPaise: bal.netPaidPaise,
          dueDateIso: invoice.dueDateIso,
          todayIso: input.todayIso,
        }),
        version: invoice.version + 1,
        updatedAtIso: input.nowIso,
      };
      const settledReceipt = input.receipt
        ? { ...input.receipt, remainingBalancePaise: bal.balancePaise }
        : undefined;

      tx.set(invRef, updatedInvoice);
      tx.set(sRef.collection('payments').doc(input.payment.id), input.payment);
      tx.set(sRef.collection('feeLedger').doc(input.ledgerEntry.id), input.ledgerEntry);
      tx.set(sRef.collection('feeInvoiceHistory').doc(input.historyEntry.id), {
        ...input.historyEntry,
        resultingBalancePaise: bal.balancePaise,
      });
      tx.set(payIdemRef, {
        eventId: input.payment.idempotencyKey,
        processedAtIso: input.nowIso,
        outcome: 'payment_committed',
      });
      if (whRef) {
        tx.set(whRef, {
          eventId: input.webhookEventId,
          processedAtIso: input.nowIso,
          outcome: input.webhookOutcome ?? 'verified_payment_applied',
        });
      }
      if (input.orderId) {
        tx.update(sRef.collection('feePaymentOrders').doc(input.orderId), {
          status: 'paid',
          updatedAtIso: input.nowIso,
        });
      }
      if (settledReceipt) {
        tx.set(sRef.collection('receipts').doc(settledReceipt.id), settledReceipt);
      }

      return {
        ok: true,
        alreadyProcessed: false,
        payment: input.payment,
        invoice: updatedInvoice,
        receipt: settledReceipt,
      };
    });

    if (outcome.ok && !outcome.alreadyProcessed) {
      if (outcome.receipt && input.receiptPdfBytes) {
        await this.saveChunkedBlob(input.schoolId, 'feeReceiptBlobs', outcome.receipt.id, input.receiptPdfBytes);
      }
      if (input.invoicePdfBytesFactory) {
        await this.saveChunkedBlob(
          input.schoolId,
          'feeInvoiceBlobs',
          outcome.invoice.id,
          input.invoicePdfBytesFactory(outcome.invoice)
        );
      }
    }
    return outcome;
  }

  async hasWebhookEvent(schoolId: string, eventId: string): Promise<boolean> {
    const id = `wh_${crypto.createHash('sha256').update(eventId).digest('hex').slice(0, 32)}`;
    const snap = await this.schoolRef(schoolId).collection('paymentWebhookEvents').doc(id).get();
    return snap.exists;
  }

  async recordWebhookEvent(
    schoolId: string,
    eventId: string,
    outcome: string,
    processedAtIso: string
  ): Promise<void> {
    const id = `wh_${crypto.createHash('sha256').update(eventId).digest('hex').slice(0, 32)}`;
    await this.schoolRef(schoolId).collection('paymentWebhookEvents').doc(id).set({
      eventId,
      outcome,
      processedAtIso,
    });
  }

  async listLedger(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string }
  ): Promise<FeeLedgerEntryDTO[]> {
    let q: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('feeLedger');
    if (filters?.studentId) q = q.where('studentId', '==', filters.studentId);
    if (filters?.invoiceId) q = q.where('invoiceId', '==', filters.invoiceId);
    const snap = await q.get();
    return snap.docs
      .map((d) => d.data() as FeeLedgerEntryDTO)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async appendLedgerEntry(entry: FeeLedgerEntryDTO): Promise<FeeLedgerEntryDTO> {
    await this.schoolRef(entry.schoolId).collection('feeLedger').doc(entry.id).set(entry);
    return entry;
  }

  async listReceipts(
    schoolId: string,
    filters?: { studentId?: string; invoiceId?: string }
  ): Promise<FeeReceiptDTO[]> {
    let q: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('receipts');
    if (filters?.studentId) q = q.where('studentId', '==', filters.studentId);
    if (filters?.invoiceId) q = q.where('invoiceId', '==', filters.invoiceId);
    const snap = await q.get();
    return snap.docs
      .map((d) => d.data() as FeeReceiptDTO)
      .sort((a, b) => b.issuedAtIso.localeCompare(a.issuedAtIso));
  }

  async getReceipt(schoolId: string, receiptId: string): Promise<FeeReceiptDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('receipts').doc(receiptId).get();
    return snap.exists ? (snap.data() as FeeReceiptDTO) : null;
  }

  async findReceiptByVerificationCode(schoolId: string, code: string): Promise<FeeReceiptDTO | null> {
    const snap = await this.schoolRef(schoolId)
      .collection('receipts')
      .where('verificationCode', '==', code.trim().toUpperCase())
      .limit(1)
      .get();
    return snap.empty ? null : (snap.docs[0].data() as FeeReceiptDTO);
  }

  async getReceiptPdfBlob(schoolId: string, receiptId: string): Promise<Buffer | null> {
    return this.readChunkedBlob(schoolId, 'feeReceiptBlobs', receiptId);
  }

  async listRefunds(
    schoolId: string,
    filters?: { studentId?: string; status?: string }
  ): Promise<FeeRefundRequestDTO[]> {
    let q: FirebaseFirestore.Query = this.schoolRef(schoolId).collection('feeRefunds');
    if (filters?.studentId) q = q.where('studentId', '==', filters.studentId);
    if (filters?.status) q = q.where('status', '==', filters.status);
    const snap = await q.get();
    return snap.docs
      .map((d) => d.data() as FeeRefundRequestDTO)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async getRefund(schoolId: string, refundId: string): Promise<FeeRefundRequestDTO | null> {
    const snap = await this.schoolRef(schoolId).collection('feeRefunds').doc(refundId).get();
    return snap.exists ? (snap.data() as FeeRefundRequestDTO) : null;
  }

  async saveRefund(refund: FeeRefundRequestDTO): Promise<FeeRefundRequestDTO> {
    await this.schoolRef(refund.schoolId).collection('feeRefunds').doc(refund.id).set(refund);
    return refund;
  }

  async completeRefundAtomic(
    input: AtomicRefundCompleteInput
  ): Promise<
    | { ok: true; refund: FeeRefundRequestDTO; payment: FeePaymentDTO; invoice: FeeInvoiceDTO }
    | { ok: false; statusCode: number; code: string; message: string }
  > {
    const sRef = this.schoolRef(input.schoolId);
    const payRef = sRef.collection('payments').doc(input.refund.paymentId);
    const invRef = sRef.collection('fees').doc(input.refund.invoiceId);

    const outcome = await this.db.runTransaction(async (tx) => {
      const [paySnap, invSnap] = await Promise.all([tx.get(payRef), tx.get(invRef)]);
      if (!paySnap.exists || !invSnap.exists) {
        return { ok: false as const, statusCode: 404, code: 'NOT_FOUND', message: 'Associated payment or invoice not found.' };
      }
      const payment = paySnap.data() as FeePaymentDTO;
      const invoice = invSnap.data() as FeeInvoiceDTO;
      const refundableRemaining = payment.amountPaise - payment.refundedPaise;
      if (input.refund.requestedAmountPaise > refundableRemaining) {
        return {
          ok: false as const,
          statusCode: 409,
          code: 'REFUND_EXCEEDS_PAID',
          message: 'Refund amount exceeds remaining refundable payment balance.',
        };
      }
      const updatedPayment: FeePaymentDTO = {
        ...payment,
        refundedPaise: payment.refundedPaise + input.refund.requestedAmountPaise,
        status:
          payment.refundedPaise + input.refund.requestedAmountPaise >= payment.amountPaise
            ? 'refunded'
            : 'partially_refunded',
        updatedAtIso: input.nowIso,
      };
      const nextRefundedInv = invoice.refundedPaise + input.refund.requestedAmountPaise;
      const bal = computeInvoiceBalancePaise({ ...invoice, refundedPaise: nextRefundedInv });
      const updatedInvoice: FeeInvoiceDTO = {
        ...invoice,
        refundedPaise: nextRefundedInv,
        balancePaise: bal.balancePaise,
        status: deriveInvoiceStatus({
          currentStatus: invoice.status,
          balancePaise: bal.balancePaise,
          netPaidPaise: bal.netPaidPaise,
          dueDateIso: invoice.dueDateIso,
          todayIso: input.todayIso,
        }),
        version: invoice.version + 1,
        updatedAtIso: input.nowIso,
      };
      tx.set(payRef, updatedPayment);
      tx.set(invRef, updatedInvoice);
      tx.set(sRef.collection('feeRefunds').doc(input.refund.id), input.refund);
      tx.set(sRef.collection('feeLedger').doc(input.ledgerEntry.id), input.ledgerEntry);
      tx.set(sRef.collection('feeInvoiceHistory').doc(input.historyEntry.id), {
        ...input.historyEntry,
        resultingBalancePaise: bal.balancePaise,
      });
      return { ok: true as const, refund: input.refund, payment: updatedPayment, invoice: updatedInvoice };
    });

    if (outcome.ok && input.invoicePdfBytesFactory) {
      await this.saveChunkedBlob(
        input.schoolId,
        'feeInvoiceBlobs',
        outcome.invoice.id,
        input.invoicePdfBytesFactory(outcome.invoice)
      );
    }
    return outcome;
  }
}
