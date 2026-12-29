import type {
  AdminFinanceOverviewDTO,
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
  FinanceReportDTO,
  FinanceReportType,
  FinanceSettingsDTO,
  ParentFeeAccountSummaryDTO,
  StudentFeeAssignmentDTO,
} from '@packages/types';

/**
 * VDA Connect — Phase 3D Finance API Client (Bearer-only, zero secrets in browser storage)
 */

async function financeJson<T>(
  path: string,
  token: string | null,
  options?: RequestInit
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'VDA-Connect',
    ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options?.headers as Record<string, string>) || {}),
  };

  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function downloadFinanceBlob(
  downloadPath: string,
  token: string,
  fallbackFileName: string
): Promise<void> {
  const res = await fetch(downloadPath, {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Requested-With': 'VDA-Connect',
    },
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const cd = res.headers.get('content-disposition');
  const match = cd?.match(/filename="([^"]+)"/i);
  a.download = match ? match[1] : fallbackFileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

const withSchool = (path: string, schoolId?: string) => {
  if (!schoolId) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}schoolId=${encodeURIComponent(schoolId)}`;
};

export const financeApi = {
  // Parent Fee Centre
  getParentChildFees(token: string, studentId: string) {
    return financeJson<ParentFeeAccountSummaryDTO>(
      `/parent/children/${encodeURIComponent(studentId)}/fees`,
      token
    );
  },

  createPaymentOrder(
    token: string,
    payload: { invoiceId: string; amountPaise: number; idempotencyKey: string }
  ) {
    return financeJson<{
      order: FeePaymentOrderDTO;
      publicKeyId?: string;
      sandboxHint?: { gatewayPaymentId: string; signature: string };
    }>('/parent/fees/orders', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifyCheckoutPayment(
    token: string,
    payload: {
      orderId: string;
      gatewayOrderId: string;
      gatewayPaymentId: string;
      signature: string;
      method?: FeePaymentDTO['method'];
    }
  ) {
    return financeJson<{
      alreadyProcessed: boolean;
      payment: FeePaymentDTO;
      invoice: FeeInvoiceDTO;
      receipt?: FeeReceiptDTO;
    }>('/parent/fees/verify', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifyReceiptByCode(schoolId: string, code: string) {
    return financeJson<{
      verified: boolean;
      receiptNumber?: string;
      invoiceNumber?: string;
      issuedAtIso?: string;
      amountPaidPaise?: number;
      currency?: 'INR';
      status?: FeeReceiptDTO['status'];
    }>(
      `/finance/receipts/verify?schoolId=${encodeURIComponent(schoolId)}&code=${encodeURIComponent(code)}`,
      null
    );
  },

  // Admin & Accountant
  getOverview(token: string, schoolId?: string) {
    return financeJson<{ overview: AdminFinanceOverviewDTO }>(
      withSchool('/finance/overview', schoolId),
      token
    );
  },

  getSettings(token: string, schoolId?: string) {
    return financeJson<{ settings: FinanceSettingsDTO }>(
      withSchool('/finance/settings', schoolId),
      token
    );
  },

  updateSettings(
    token: string,
    schoolId: string,
    payload: Partial<
      Pick<
        FinanceSettingsDTO,
        'allowPartialPayments' | 'minPartialPaymentPaise' | 'allowOverpayment' | 'receiptPrefix' | 'invoicePrefix'
      >
    >
  ) {
    return financeJson<{ settings: FinanceSettingsDTO }>(
      withSchool('/finance/settings', schoolId),
      token,
      { method: 'PUT', body: JSON.stringify({ ...payload, schoolId }) }
    );
  },

  listCategories(token: string, schoolId?: string) {
    return financeJson<{ categories: FeeCategoryDTO[] }>(
      withSchool('/finance/categories', schoolId),
      token
    );
  },

  createCategory(token: string, schoolId: string, payload: { name: string; code: string; description?: string }) {
    return financeJson<{ category: FeeCategoryDTO }>(
      withSchool('/finance/categories', schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ ...payload, schoolId }) }
    );
  },

  toggleCategory(token: string, schoolId: string, categoryId: string, isActive: boolean) {
    return financeJson<{ category: FeeCategoryDTO }>(
      withSchool(`/finance/categories/${encodeURIComponent(categoryId)}`, schoolId),
      token,
      { method: 'PATCH', body: JSON.stringify({ isActive, schoolId }) }
    );
  },

  listStructures(token: string, schoolId?: string) {
    return financeJson<{ structures: FeeStructureDTO[] }>(
      withSchool('/finance/structures', schoolId),
      token
    );
  },

  createStructure(token: string, schoolId: string, payload: Record<string, unknown>) {
    return financeJson<{ structure: FeeStructureDTO }>(
      withSchool('/finance/structures', schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ ...payload, schoolId }) }
    );
  },

  setStructureStatus(token: string, schoolId: string, structureId: string, status: 'active' | 'inactive') {
    return financeJson<{ structure: FeeStructureDTO }>(
      withSchool(`/finance/structures/${encodeURIComponent(structureId)}/status`, schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ status, schoolId }) }
    );
  },

  assignStructure(token: string, schoolId: string, payload: { feeStructureId: string; studentIds?: string[]; issueImmediately?: boolean; notifyParents?: boolean }) {
    return financeJson<{
      assignedCount: number;
      skippedDuplicates: number;
      invoicesCreatedCount: number;
      invoices: FeeInvoiceDTO[];
    }>(withSchool('/finance/assignments', schoolId), token, {
      method: 'POST',
      body: JSON.stringify({ ...payload, schoolId }),
    });
  },

  createIndividualCharge(token: string, schoolId: string, payload: Record<string, unknown>) {
    return financeJson<{ assignment: StudentFeeAssignmentDTO; invoice: FeeInvoiceDTO }>(
      withSchool('/finance/charges', schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ ...payload, schoolId }) }
    );
  },

  listInvoices(token: string, schoolId?: string, status?: string) {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return financeJson<{ invoices: FeeInvoiceDTO[] }>(
      withSchool(`/finance/invoices${qs}`, schoolId),
      token
    );
  },

  getInvoiceDetail(token: string, schoolId: string, invoiceId: string) {
    return financeJson<{
      invoice: FeeInvoiceDTO;
      history: FeeInvoiceHistoryEntryDTO[];
      ledger: FeeLedgerEntryDTO[];
      payments: FeePaymentDTO[];
      concessions: FeeConcessionDTO[];
    }>(withSchool(`/finance/invoices/${encodeURIComponent(invoiceId)}`, schoolId), token);
  },

  adjustInvoice(
    token: string,
    schoolId: string,
    invoiceId: string,
    payload: { direction: 'debit' | 'credit'; amountPaise: number; reason: string }
  ) {
    return financeJson<{ invoice: FeeInvoiceDTO }>(
      withSchool(`/finance/invoices/${encodeURIComponent(invoiceId)}/adjust`, schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ ...payload, schoolId }) }
    );
  },

  cancelInvoice(token: string, schoolId: string, invoiceId: string, reason: string) {
    return financeJson<{ invoice: FeeInvoiceDTO }>(
      withSchool(`/finance/invoices/${encodeURIComponent(invoiceId)}/cancel`, schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ reason, schoolId }) }
    );
  },

  applyLateFees(token: string, schoolId: string, asOfDateIso?: string) {
    return financeJson<{
      evaluatedCount: number;
      appliedCount: number;
      skippedCount: number;
      totalAddedPaise: number;
    }>(withSchool('/finance/late-fees/apply', schoolId), token, {
      method: 'POST',
      body: JSON.stringify({ asOfDateIso, schoolId }),
    });
  },

  waiveLateFee(token: string, schoolId: string, invoiceId: string, amountPaise: number, reason: string) {
    return financeJson<{ invoice: FeeInvoiceDTO }>(
      withSchool(`/finance/invoices/${encodeURIComponent(invoiceId)}/waive-late-fee`, schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ amountPaise, reason, schoolId }) }
    );
  },

  listConcessions(token: string, schoolId?: string) {
    return financeJson<{ concessions: FeeConcessionDTO[] }>(
      withSchool('/finance/concessions', schoolId),
      token
    );
  },

  createConcession(token: string, schoolId: string, payload: Record<string, unknown>) {
    return financeJson<{ concession: FeeConcessionDTO }>(
      withSchool('/finance/concessions', schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ ...payload, schoolId }) }
    );
  },

  reviewConcession(
    token: string,
    schoolId: string,
    concessionId: string,
    decision: 'approve' | 'reject',
    note?: string
  ) {
    return financeJson<{ concession: FeeConcessionDTO }>(
      withSchool(`/finance/concessions/${encodeURIComponent(concessionId)}/review`, schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ decision, note, schoolId }) }
    );
  },

  listPayments(token: string, schoolId?: string) {
    return financeJson<{ payments: FeePaymentDTO[] }>(
      withSchool('/finance/payments', schoolId),
      token
    );
  },

  recordOfflinePayment(token: string, schoolId: string, payload: Record<string, unknown>) {
    return financeJson<{
      alreadyProcessed: boolean;
      payment: FeePaymentDTO;
      invoice: FeeInvoiceDTO;
      receipt?: FeeReceiptDTO;
    }>(withSchool('/finance/payments/offline', schoolId), token, {
      method: 'POST',
      body: JSON.stringify({ ...payload, schoolId }),
    });
  },

  listReceipts(token: string, schoolId?: string) {
    return financeJson<{ receipts: FeeReceiptDTO[] }>(
      withSchool('/finance/receipts', schoolId),
      token
    );
  },

  listRefunds(token: string, schoolId?: string) {
    return financeJson<{ refunds: FeeRefundRequestDTO[] }>(
      withSchool('/finance/refunds', schoolId),
      token
    );
  },

  createRefundRequest(token: string, schoolId: string, payload: { paymentId: string; requestedAmountPaise: number; reason: string }) {
    return financeJson<{ refund: FeeRefundRequestDTO }>(
      withSchool('/finance/refunds', schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ ...payload, schoolId }) }
    );
  },

  reviewRefund(
    token: string,
    schoolId: string,
    refundId: string,
    decision: 'approve' | 'reject' | 'complete' | 'mark_failed',
    note?: string
  ) {
    return financeJson<{ refund: FeeRefundRequestDTO }>(
      withSchool(`/finance/refunds/${encodeURIComponent(refundId)}/review`, schoolId),
      token,
      { method: 'POST', body: JSON.stringify({ decision, note, schoolId }) }
    );
  },

  getReport(token: string, schoolId: string, reportType: FinanceReportType) {
    return financeJson<{ report: FinanceReportDTO }>(
      withSchool(`/finance/reports/${encodeURIComponent(reportType)}`, schoolId),
      token
    );
  },
};
