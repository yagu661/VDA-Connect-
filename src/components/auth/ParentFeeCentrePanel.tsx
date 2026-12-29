import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Download,
  FileText,
  Receipt,
  SearchCheck,
  ShieldCheck,
} from 'lucide-react';
import { AnimatedModal, Button, Card, EmptyState, Input } from '@packages/ui';
import { formatInrFromPaise, rupeesToPaise } from '@packages/business-logic';
import type { FeeInvoiceDTO, ParentFeeAccountSummaryDTO } from '@packages/types';
import { downloadFinanceBlob, financeApi } from './financeApi';

interface ParentFeeCentrePanelProps {
  accessToken: string;
  studentId: string;
  schoolId?: string;
}

const INVOICE_STATUS_META: Record<string, { label: string; cls: string }> = {
  paid: { label: 'Paid', cls: 'bg-success-soft text-success' },
  partially_paid: { label: 'Partially Paid', cls: 'bg-primary-soft text-primary-soft-ink' },
  issued: { label: 'Due', cls: 'bg-surface-subtle text-ink-secondary' },
  overdue: { label: 'Overdue', cls: 'bg-danger-soft text-danger' },
  cancelled: { label: 'Cancelled', cls: 'bg-surface-subtle text-ink-muted' },
  adjusted: { label: 'Adjusted', cls: 'bg-warning-soft text-warning' },
};

export function ParentFeeCentrePanel({
  accessToken,
  studentId,
  schoolId = 'vda-krishnapur-demo',
}: ParentFeeCentrePanelProps) {
  const [data, setData] = useState<ParentFeeAccountSummaryDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  // Checkout Modal (server-created order + HMAC signature verification)
  const [payInvoice, setPayInvoice] = useState<FeeInvoiceDTO | null>(null);
  const [payAmountRupees, setPayAmountRupees] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState('');

  // Receipt Verification
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyResult, setVerifyResult] = useState<string | null>(null);

  const loadFees = useCallback(async () => {
    if (!studentId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await financeApi.getParentChildFees(accessToken, studentId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load fee account.');
    } finally {
      setLoading(false);
    }
  }, [accessToken, studentId]);

  useEffect(() => {
    void loadFees();
  }, [loadFees]);

  const openPayModal = (inv: FeeInvoiceDTO) => {
    setPayInvoice(inv);
    setPayAmountRupees((inv.balancePaise / 100).toFixed(2));
    setPayError('');
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payInvoice || !data) return;
    setPayError('');
    const amountPaise = rupeesToPaise(Number(payAmountRupees));
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      setPayError('Enter a valid payment amount in INR.');
      return;
    }

    setPayBusy(true);
    try {
      const idempotencyKey = `ui_${payInvoice.id}_${Date.now()}`;
      const orderRes = await financeApi.createPaymentOrder(accessToken, {
        invoiceId: payInvoice.id,
        amountPaise,
        idempotencyKey,
      });

      if (orderRes.order.gatewayMode === 'sandbox_test' && orderRes.sandboxHint) {
        const verified = await financeApi.verifyCheckoutPayment(accessToken, {
          orderId: orderRes.order.id,
          gatewayOrderId: orderRes.order.gatewayOrderId,
          gatewayPaymentId: orderRes.sandboxHint.gatewayPaymentId,
          signature: orderRes.sandboxHint.signature,
          method: 'online_gateway',
        });
        setBanner({
          kind: 'success',
          text: `Sandbox payment verified for ${payInvoice.invoiceNumber}. Receipt ${verified.receipt?.receiptNumber ?? ''} is ready to download.`,
        });
        setPayInvoice(null);
        await loadFees();
      } else {
        setPayError(
          'Live online checkout requires the school payment gateway widget and live merchant credentials. No charge was made.'
        );
      }
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Unable to process payment order.');
    } finally {
      setPayBusy(false);
    }
  };

  const handleDownload = async (path: string, fallbackName: string, key: string) => {
    setDownloadingKey(key);
    setBanner(null);
    try {
      await downloadFinanceBlob(path, accessToken, fallbackName);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Download failed.',
      });
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleVerifyReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyCode.trim()) return;
    setVerifyBusy(true);
    setVerifyResult(null);
    try {
      const res = await financeApi.verifyReceiptByCode(schoolId, verifyCode.trim());
      if (res.verified) {
        setVerifyResult(
          `Verified authentic receipt ${res.receiptNumber} for invoice ${res.invoiceNumber} (${formatInrFromPaise(res.amountPaidPaise ?? 0)}, status: ${res.status}).`
        );
      } else {
        setVerifyResult('No matching receipt was found for this verification code.');
      }
    } catch (err) {
      setVerifyResult(err instanceof Error ? err.message : 'Receipt verification failed.');
    } finally {
      setVerifyBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="py-10 text-center text-xs text-ink-muted">Loading child fee ledger…</div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs p-4 flex items-center justify-between">
        <span>{error}</span>
        <Button size="sm" variant="secondary" onClick={() => void loadFees()}>
          Retry
        </Button>
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-5">
      {/* Transparent gateway mode banner */}
      {data.settings.gatewayMode !== 'live' && (
        <div className="rounded-xl bg-primary-soft border border-primary/20 px-4 py-3 text-xs text-primary-soft-ink flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-primary" aria-hidden="true" />
          <div>
            <p className="font-semibold">
              {data.settings.gatewayMode === 'sandbox_test'
                ? 'Sandbox Test Mode Active — No Real Money Charged'
                : 'Online Payment Gateway Unconfigured'}
            </p>
            <p className="mt-0.5 opacity-90">
              {data.settings.gatewayMode === 'sandbox_test'
                ? 'Payments in this preview run through server-verified HMAC-SHA256 sandbox orders and issue real PDF receipts for testing. Live UPI/Card collection activates only once school merchant credentials are configured.'
                : 'Contact the school accounts office for accepted offline payment methods.'}
            </p>
          </div>
        </div>
      )}

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-xl px-4 py-2.5 text-xs flex items-center gap-2 ${
            banner.kind === 'success'
              ? 'bg-success-soft text-success'
              : 'bg-danger-soft text-danger'
          }`}
        >
          {banner.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Totals Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total Assigned', val: formatInrFromPaise(data.totals.totalAssignedPaise), cls: 'text-ink' },
          { label: 'Discounts', val: formatInrFromPaise(data.totals.totalDiscountsPaise), cls: 'text-success' },
          { label: 'Verified Paid', val: formatInrFromPaise(data.totals.totalPaidPaise), cls: 'text-success' },
          { label: 'Outstanding', val: formatInrFromPaise(data.totals.totalOutstandingPaise), cls: 'text-primary' },
          { label: 'Upcoming Due', val: formatInrFromPaise(data.totals.upcomingPaise), cls: 'text-ink-secondary' },
          { label: 'Overdue', val: formatInrFromPaise(data.totals.overduePaise), cls: data.totals.overduePaise > 0 ? 'text-danger' : 'text-ink-muted' },
        ].map((item) => (
          <div key={item.label} className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] font-medium text-ink-muted uppercase tracking-wide">
              {item.label}
            </p>
            <p className={`mt-1 text-base font-display font-bold tabular-nums ${item.cls}`}>
              {item.val}
            </p>
          </div>
        ))}
      </div>

      {/* Invoices & Instalment Schedule */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="font-display text-sm font-semibold text-ink flex items-center gap-2">
            <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
            Fee Invoices & Instalments ({data.invoices.length})
          </h4>
          {data.settings.allowPartialPayments && (
            <span className="text-[11px] text-ink-muted">
              Partial payments allowed (min {formatInrFromPaise(data.settings.minPartialPaymentPaise)})
            </span>
          )}
        </div>

        {data.invoices.length === 0 ? (
          <EmptyState
            title="No fee invoices published"
            description="Official fee invoices for this student will appear here once issued by the school accounts office."
          />
        ) : (
          <div className="space-y-2.5">
            {data.invoices.map((inv) => {
              const meta = INVOICE_STATUS_META[inv.status] ?? INVOICE_STATUS_META.issued;
              const canPay =
                inv.balancePaise > 0 &&
                inv.status !== 'cancelled' &&
                inv.status !== 'paid' &&
                data.settings.gatewayMode !== 'unconfigured';

              return (
                <div
                  key={inv.id}
                  className="rounded-xl border border-line bg-surface p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-mono font-semibold text-ink">
                        {inv.invoiceNumber}
                      </span>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${meta.cls}`}>
                        {meta.label}
                      </span>
                      <span className="text-[11px] text-ink-muted">{inv.categoryName}</span>
                    </div>
                    <p className="text-sm font-semibold text-ink">
                      {inv.title}
                      {inv.instalmentLabel ? ` · ${inv.instalmentLabel}` : ''}
                    </p>
                    <p className="text-[11px] text-ink-secondary tabular-nums">
                      Due {inv.dueDateIso} · Billed {formatInrFromPaise(inv.originalAmountPaise)}
                      {inv.discountPaise > 0 ? ` · Concession -${formatInrFromPaise(inv.discountPaise)}` : ''}
                      {inv.lateFeePaise - inv.lateFeeWaivedPaise > 0
                        ? ` · Late fee +${formatInrFromPaise(inv.lateFeePaise - inv.lateFeeWaivedPaise)}`
                        : ''}
                      {' · '}Paid {formatInrFromPaise(inv.amountPaidPaise)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <div className="text-right mr-2">
                      <p className="text-[10px] uppercase text-ink-muted">Balance</p>
                      <p className="text-sm font-bold tabular-nums text-ink">
                        {formatInrFromPaise(inv.balancePaise)}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      leftIcon={<Download className="h-3.5 w-3.5" />}
                      disabled={downloadingKey === `inv:${inv.id}`}
                      onClick={() =>
                        void handleDownload(inv.downloadPath, `${inv.invoiceNumber}.pdf`, `inv:${inv.id}`)
                      }
                    >
                      Invoice PDF
                    </Button>
                    {canPay && (
                      <Button
                        size="sm"
                        leftIcon={<CreditCard className="h-3.5 w-3.5" />}
                        onClick={() => openPayModal(inv)}
                      >
                        {data.settings.gatewayMode === 'sandbox_test' ? 'Pay (Sandbox)' : 'Pay Now'}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Approved Concessions */}
      {data.concessions.length > 0 && (
        <div className="space-y-2">
          <h4 className="font-display text-sm font-semibold text-ink">Approved Scholarships & Concessions</h4>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
            {data.concessions.map((c) => (
              <div key={c.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-semibold text-ink capitalize">{c.category.replace('_', ' ')}</span>
                  <span className="text-ink-muted"> · {c.invoiceNumber} · {c.reason}</span>
                </div>
                <span className="font-semibold text-success tabular-nums">
                  - {formatInrFromPaise(c.computedAmountPaise)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Payment History & Receipts */}
      <div className="space-y-2.5">
        <h4 className="font-display text-sm font-semibold text-ink flex items-center gap-2">
          <Receipt className="h-4 w-4 text-success" aria-hidden="true" />
          Digital Receipts & Payment History ({data.receipts.length})
        </h4>
        {data.receipts.length === 0 ? (
          <EmptyState
            title="No payment receipts yet"
            description="Official PDF receipts appear here immediately after a payment is verified."
          />
        ) : (
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            {data.receipts.map((rcp) => (
              <div
                key={rcp.id}
                className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-ink">{rcp.receiptNumber}</span>
                    <span className="bg-success-soft text-success px-1.5 py-0.5 rounded text-[10px] font-semibold">
                      Verified
                    </span>
                    <span className="font-mono text-[10px] text-ink-muted">
                      Verify Code: {rcp.verificationCode}
                    </span>
                  </div>
                  <p className="text-ink-secondary">
                    {rcp.categoryName} · {rcp.invoiceNumber} · {rcp.method.replace('_', ' ').toUpperCase()} · {rcp.paymentDateIso.slice(0, 10)}
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="font-bold text-ink tabular-nums">
                    {formatInrFromPaise(rcp.amountPaidPaise)}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    leftIcon={<Download className="h-3.5 w-3.5" />}
                    disabled={downloadingKey === `rcp:${rcp.id}`}
                    onClick={() =>
                      void handleDownload(rcp.downloadPath, `${rcp.receiptNumber}.pdf`, `rcp:${rcp.id}`)
                    }
                  >
                    Receipt PDF
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Receipt Authenticity Checker */}
      <Card className="p-4 space-y-2.5 bg-surface-subtle/60">
        <div className="flex items-center gap-2 text-xs font-semibold text-ink">
          <SearchCheck className="h-4 w-4 text-primary" aria-hidden="true" />
          Verify an Official Receipt Code
        </div>
        <form onSubmit={handleVerifyReceipt} className="flex flex-col sm:flex-row gap-2">
          <Input
            placeholder="e.g. VDA-VER-8A01-DEMO"
            value={verifyCode}
            onChange={(e) => setVerifyCode(e.target.value)}
            aria-label="Receipt verification code"
          />
          <Button type="submit" size="sm" variant="secondary" disabled={verifyBusy}>
            {verifyBusy ? 'Checking…' : 'Verify'}
          </Button>
        </form>
        {verifyResult && <p className="text-xs text-ink-secondary">{verifyResult}</p>}
      </Card>

      {/* Checkout Modal */}
      <AnimatedModal
        isOpen={Boolean(payInvoice)}
        onClose={() => setPayInvoice(null)}
        title={
          data.settings.gatewayMode === 'sandbox_test'
            ? 'Sandbox Fee Payment Verification'
            : 'Pay School Fee Invoice'
        }
        description={
          payInvoice
            ? `${payInvoice.invoiceNumber} — Remaining balance ${formatInrFromPaise(payInvoice.balancePaise)}`
            : ''
        }
      >
        {payInvoice && (
          <form onSubmit={handleConfirmPayment} className="space-y-4">
            <Input
              label="Payment Amount (INR)"
              type="number"
              step="0.01"
              min="1"
              max={(payInvoice.balancePaise / 100).toFixed(2)}
              value={payAmountRupees}
              onChange={(e) => setPayAmountRupees(e.target.value)}
              hint={
                data.settings.allowPartialPayments
                  ? `Partial payment allowed from ${formatInrFromPaise(data.settings.minPartialPaymentPaise)} up to remaining balance.`
                  : 'Full remaining balance payment is required.'
              }
              required
            />
            {payError && (
              <div role="alert" className="rounded-lg bg-danger-soft text-danger text-xs p-2.5">
                {payError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="ghost" onClick={() => setPayInvoice(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={payBusy}>
                {payBusy
                  ? 'Verifying…'
                  : data.settings.gatewayMode === 'sandbox_test'
                  ? 'Complete Sandbox Payment'
                  : 'Proceed to Payment'}
              </Button>
            </div>
          </form>
        )}
      </AnimatedModal>
    </div>
  );
}
