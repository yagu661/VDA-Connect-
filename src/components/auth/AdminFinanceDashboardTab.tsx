import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  IndianRupee,
  Layers,
  Receipt,
  RefreshCw,
  RotateCcw,
  Settings,
  Tag,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button, Card, EmptyState, Input } from '@packages/ui';
import { formatInrFromPaise, rupeesToPaise } from '@packages/business-logic';
import type {
  AdminFinanceOverviewDTO,
  FeeCategoryDTO,
  FeeConcessionDTO,
  FeeInvoiceDTO,
  FeePaymentDTO,
  FeeReceiptDTO,
  FeeRefundRequestDTO,
  FeeStructureDTO,
  FinanceReportDTO,
  FinanceReportType,
  FinanceSettingsDTO,
  UserRole,
} from '@packages/types';
import { authApi } from './authApi';
import { downloadFinanceBlob, financeApi } from './financeApi';

interface AdminFinanceDashboardTabProps {
  accessToken: string;
  schoolId: string;
  userRole: UserRole;
  onDataChanged?: () => void;
}

type SubTab =
  | 'overview'
  | 'structures'
  | 'invoices'
  | 'payments'
  | 'concessions'
  | 'refunds'
  | 'receipts'
  | 'reports'
  | 'settings';

const REPORT_TYPES: Array<{ id: FinanceReportType; label: string }> = [
  { id: 'daily_collection', label: 'Daily Collection' },
  { id: 'monthly_collection', label: 'Monthly Collection' },
  { id: 'class_wise_collection', label: 'Class-wise Collection' },
  { id: 'student_outstanding', label: 'Student Outstanding' },
  { id: 'fee_category', label: 'Fee Category' },
  { id: 'overdue', label: 'Overdue Fees' },
  { id: 'concessions', label: 'Concessions' },
  { id: 'refunds', label: 'Refunds' },
  { id: 'reconciliation', label: 'Payment Reconciliation' },
];

export function AdminFinanceDashboardTab({
  accessToken,
  schoolId,
  userRole,
  onDataChanged,
}: AdminFinanceDashboardTabProps) {
  const [subTab, setSubTab] = useState<SubTab>('overview');
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  const [overview, setOverview] = useState<AdminFinanceOverviewDTO | null>(null);
  const [settings, setSettings] = useState<FinanceSettingsDTO | null>(null);
  const [categories, setCategories] = useState<FeeCategoryDTO[]>([]);
  const [structures, setStructures] = useState<FeeStructureDTO[]>([]);
  const [invoices, setInvoices] = useState<FeeInvoiceDTO[]>([]);
  const [payments, setPayments] = useState<FeePaymentDTO[]>([]);
  const [concessions, setConcessions] = useState<FeeConcessionDTO[]>([]);
  const [refunds, setRefunds] = useState<FeeRefundRequestDTO[]>([]);
  const [receipts, setReceipts] = useState<FeeReceiptDTO[]>([]);
  const [classes, setClasses] = useState<Array<{ id: string; displayName: string }>>([]);

  // Quick creation forms
  const [newCatName, setNewCatName] = useState('');
  const [newCatCode, setNewCatCode] = useState('');

  const [fsTitle, setFsTitle] = useState('');
  const [fsCategoryId, setFsCategoryId] = useState('');
  const [fsClassId, setFsClassId] = useState('');
  const [fsAmountRupees, setFsAmountRupees] = useState('4000');
  const [fsFrequency, setFsFrequency] = useState('quarterly');
  const [fsDueDate, setFsDueDate] = useState('2026-10-15');

  const [offlineInvId, setOfflineInvId] = useState('');
  const [offlineAmount, setOfflineAmount] = useState('');
  const [offlineMethod, setOfflineMethod] = useState<'cash' | 'bank_transfer' | 'cheque' | 'upi'>('bank_transfer');
  const [offlineRef, setOfflineRef] = useState('');

  const [concInvId, setConcInvId] = useState('');
  const [concType, setConcType] = useState<'fixed' | 'percentage'>('fixed');
  const [concVal, setConcVal] = useState('500');
  const [concReason, setConcReason] = useState('');

  const [reportType, setReportType] = useState<FinanceReportType>('class_wise_collection');
  const [report, setReport] = useState<FinanceReportDTO | null>(null);

  const canApproveAdminActions = userRole === 'school_admin' || userRole === 'super_admin';

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, st, cats, strs, invs, pays, concs, rfnds, rcps, cls] = await Promise.all([
        financeApi.getOverview(accessToken, schoolId),
        financeApi.getSettings(accessToken, schoolId),
        financeApi.listCategories(accessToken, schoolId),
        financeApi.listStructures(accessToken, schoolId),
        financeApi.listInvoices(accessToken, schoolId),
        financeApi.listPayments(accessToken, schoolId),
        financeApi.listConcessions(accessToken, schoolId),
        financeApi.listRefunds(accessToken, schoolId),
        financeApi.listReceipts(accessToken, schoolId),
        authApi.listClasses(accessToken, { schoolId }),
      ]);
      setOverview(ov.overview);
      setSettings(st.settings);
      setCategories(cats.categories);
      setStructures(strs.structures);
      setInvoices(invs.invoices);
      setPayments(pays.payments);
      setConcessions(concs.concessions);
      setRefunds(rfnds.refunds);
      setReceipts(rcps.receipts);
      setClasses(cls.classes.map((c) => ({ id: c.id, displayName: c.displayName })));
      if (!fsCategoryId && cats.categories[0]) setFsCategoryId(cats.categories[0].id);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load financial dashboard.',
      });
    } finally {
      setLoading(false);
    }
  }, [accessToken, schoolId, fsCategoryId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (subTab === 'reports') {
      void financeApi
        .getReport(accessToken, schoolId, reportType)
        .then((res) => setReport(res.report))
        .catch(() => setReport(null));
    }
  }, [accessToken, schoolId, subTab, reportType]);

  const notify = (kind: 'success' | 'error', text: string) => {
    setBanner({ kind, text });
    if (kind === 'success') onDataChanged?.();
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await financeApi.createCategory(accessToken, schoolId, { name: newCatName, code: newCatCode });
      setNewCatName('');
      setNewCatCode('');
      notify('success', 'Fee category created.');
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not create category.');
    }
  };

  const handleCreateStructure = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await financeApi.createStructure(accessToken, schoolId, {
        academicYearId: 'ay-2026-27',
        categoryId: fsCategoryId,
        classId: fsClassId || null,
        title: fsTitle,
        amountPaise: rupeesToPaise(Number(fsAmountRupees)),
        frequency: fsFrequency,
        dueDateIso: fsDueDate,
        activateImmediately: true,
      });
      setFsTitle('');
      notify('success', 'Fee structure created and activated.');
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not create fee structure.');
    }
  };

  const handleAssignStructure = async (structureId: string) => {
    try {
      const res = await financeApi.assignStructure(accessToken, schoolId, {
        feeStructureId: structureId,
        issueImmediately: true,
        notifyParents: true,
      });
      notify(
        'success',
        `Assigned to ${res.assignedCount} student(s) (${res.skippedDuplicates} duplicates skipped, ${res.invoicesCreatedCount} invoices issued).`
      );
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not assign fee structure.');
    }
  };

  const handleApplyLateFees = async () => {
    try {
      const res = await financeApi.applyLateFees(accessToken, schoolId);
      notify(
        'success',
        `Evaluated ${res.evaluatedCount} invoice(s). Applied ${formatInrFromPaise(res.totalAddedPaise)} across ${res.appliedCount} invoice(s).`
      );
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Late fee evaluation failed.');
    }
  };

  const handleOfflinePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await financeApi.recordOfflinePayment(accessToken, schoolId, {
        invoiceId: offlineInvId,
        amountPaise: rupeesToPaise(Number(offlineAmount)),
        method: offlineMethod,
        transactionRef: offlineRef,
        idempotencyKey: `off_${offlineInvId}_${Date.now()}`,
      });
      setOfflineAmount('');
      setOfflineRef('');
      notify('success', `Recorded verified payment. Receipt ${res.receipt?.receiptNumber ?? ''} issued.`);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Offline payment recording failed.');
    }
  };

  const handleCreateConcession = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const val = concType === 'fixed' ? rupeesToPaise(Number(concVal)) : Number(concVal);
      await financeApi.createConcession(accessToken, schoolId, {
        invoiceId: concInvId,
        category: 'scholarship',
        concessionType: concType,
        value: val,
        reason: concReason,
        approveImmediately: false,
      });
      setConcReason('');
      notify('success', 'Concession request submitted for administrator review.');
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Concession creation failed.');
    }
  };

  const handleReviewConcession = async (id: string, decision: 'approve' | 'reject') => {
    try {
      await financeApi.reviewConcession(
        accessToken,
        schoolId,
        id,
        decision,
        decision === 'reject' ? 'Rejected after administrator review.' : 'Approved by administrator.'
      );
      notify('success', `Concession ${decision === 'approve' ? 'approved' : 'rejected'}.`);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Review failed.');
    }
  };

  const handleReviewRefund = async (id: string, decision: 'approve' | 'reject' | 'complete') => {
    try {
      await financeApi.reviewRefund(
        accessToken,
        schoolId,
        id,
        decision,
        decision === 'reject' ? 'Declined after verification.' : 'Processed by administrator.'
      );
      notify('success', `Refund updated to ${decision}.`);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Refund review failed.');
    }
  };

  const handleTogglePartial = async () => {
    if (!settings) return;
    try {
      const updated = await financeApi.updateSettings(accessToken, schoolId, {
        allowPartialPayments: !settings.allowPartialPayments,
      });
      setSettings(updated.settings);
      notify('success', 'Finance settings updated.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Settings update failed.');
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Finance administration sections"
          className="inline-flex flex-wrap p-1 rounded-xl bg-surface-subtle gap-1"
        >
          {(
            [
              { id: 'overview', label: 'Overview', icon: BarChart3 },
              { id: 'structures', label: 'Structures', icon: Layers },
              { id: 'invoices', label: 'Invoices', icon: IndianRupee },
              { id: 'payments', label: 'Payments', icon: CheckCircle2 },
              { id: 'concessions', label: 'Concessions', icon: Tag },
              { id: 'refunds', label: 'Refunds', icon: RotateCcw },
              { id: 'receipts', label: 'Receipts', icon: Receipt },
              { id: 'reports', label: 'Reports & CSV', icon: Download },
              { id: 'settings', label: 'Settings', icon: Settings },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={subTab === t.id}
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  subTab === t.id ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {t.label}
              </button>
            );
          })}
        </div>
        <Button size="sm" variant="ghost" leftIcon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void loadAll()}>
          Refresh
        </Button>
      </div>

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-xl px-4 py-2.5 text-xs flex items-center gap-2 ${
            banner.kind === 'success' ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger'
          }`}
        >
          {banner.kind === 'success' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span>{banner.text}</span>
        </div>
      )}

      {loading && !overview && <div className="py-10 text-center text-xs text-ink-muted">Loading finance data…</div>}

      {/* OVERVIEW */}
      {subTab === 'overview' && overview && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: 'Total Billed', val: formatInrFromPaise(overview.totalAssignedPaise), cls: 'text-ink' },
              { label: 'Verified Collected', val: formatInrFromPaise(overview.totalVerifiedCollectedPaise), cls: 'text-success' },
              { label: 'Outstanding', val: formatInrFromPaise(overview.totalOutstandingPaise), cls: 'text-primary' },
              { label: 'Overdue', val: formatInrFromPaise(overview.totalOverduePaise), cls: overview.totalOverduePaise > 0 ? 'text-danger' : 'text-ink-muted' },
            ].map((k) => (
              <Card key={k.label} className="p-4">
                <p className="text-[11px] uppercase text-ink-muted font-medium">{k.label}</p>
                <p className={`text-xl font-display font-bold tabular-nums mt-1 ${k.cls}`}>{k.val}</p>
              </Card>
            ))}
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-3">
              <h4 className="font-display text-sm font-semibold text-ink">Monthly Verified Collections (INR)</h4>
              <div className="h-56">
                {overview.monthlyTrend.length === 0 ? (
                  <EmptyState title="No collections yet" description="Verified payments appear in this trend chart." />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={overview.monthlyTrend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="collectedInr" name="Collected (INR)" fill="#1D4ED8" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </Card>
            <Card className="p-4 space-y-3">
              <h4 className="font-display text-sm font-semibold text-ink">Class-wise Collection Summary</h4>
              <div className="divide-y divide-line">
                {overview.classWiseCollection.map((c) => (
                  <div key={c.classId} className="py-2.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-ink">{c.classDisplayName}</span>
                    <div className="text-right tabular-nums">
                      <span className="text-success font-semibold">{formatInrFromPaise(c.collectedPaise)}</span>
                      <span className="text-ink-muted"> / {formatInrFromPaise(c.assignedPaise)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* STRUCTURES & CATEGORIES */}
      {subTab === 'structures' && (
        <div className="grid lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <h4 className="font-display text-sm font-semibold text-ink">Fee Categories ({categories.length})</h4>
            <form onSubmit={handleCreateCategory} className="flex gap-2">
              <Input placeholder="Category name" value={newCatName} onChange={(e) => setNewCatName(e.target.value)} required />
              <Input placeholder="CODE" value={newCatCode} onChange={(e) => setNewCatCode(e.target.value)} required />
              <Button type="submit" size="sm">Add</Button>
            </form>
            <div className="divide-y divide-line max-h-60 overflow-y-auto">
              {categories.map((c) => (
                <div key={c.id} className="py-2 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-semibold text-ink">{c.name}</span>
                    <span className="ml-2 font-mono text-[10px] text-ink-muted">{c.code}</span>
                  </div>
                  <span className={c.isActive ? 'text-success' : 'text-ink-muted'}>
                    {c.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <h4 className="font-display text-sm font-semibold text-ink">Create Fee Structure</h4>
            <form onSubmit={handleCreateStructure} className="space-y-2.5">
              <Input label="Title" value={fsTitle} onChange={(e) => setFsTitle(e.target.value)} placeholder="e.g. Annual Science Lab Fee" required />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-ink-secondary mb-1">Category</label>
                  <select value={fsCategoryId} onChange={(e) => setFsCategoryId(e.target.value)} className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs">
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-ink-secondary mb-1">Class</label>
                  <select value={fsClassId} onChange={(e) => setFsClassId(e.target.value)} className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs">
                    <option value="">All Classes</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>{c.displayName}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Input label="Amount (INR)" type="number" min="1" value={fsAmountRupees} onChange={(e) => setFsAmountRupees(e.target.value)} required />
                <div>
                  <label className="block text-[11px] font-medium text-ink-secondary mb-1">Frequency</label>
                  <select value={fsFrequency} onChange={(e) => setFsFrequency(e.target.value)} className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs">
                    <option value="one_time">One-Time</option>
                    <option value="quarterly">Quarterly</option>
                    <option value="half_yearly">Half-Yearly</option>
                    <option value="monthly">Monthly</option>
                    <option value="annual">Annual</option>
                  </select>
                </div>
                <Input label="First Due Date" type="date" value={fsDueDate} onChange={(e) => setFsDueDate(e.target.value)} required />
              </div>
              <Button type="submit" size="sm">Create & Activate</Button>
            </form>
          </Card>

          <Card className="p-4 lg:col-span-2 space-y-3">
            <h4 className="font-display text-sm font-semibold text-ink">Active & Draft Structures ({structures.length})</h4>
            <div className="divide-y divide-line">
              {structures.map((s) => (
                <div key={s.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-semibold text-ink">{s.title}</p>
                    <p className="text-ink-muted">
                      {s.categoryName} · {s.classDisplayName} · {s.frequency.replace('_', ' ')} · {formatInrFromPaise(s.amountPaise)} · {s.instalments.length} instalment(s)
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-surface-subtle text-[10px] font-semibold uppercase">{s.status}</span>
                    {s.status === 'active' && (
                      <Button size="sm" variant="secondary" onClick={() => void handleAssignStructure(s.id)}>
                        Assign & Issue Invoices
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* INVOICES */}
      {subTab === 'invoices' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h4 className="font-display text-sm font-semibold text-ink">Student Invoices ({invoices.length})</h4>
            <Button size="sm" variant="secondary" onClick={() => void handleApplyLateFees()}>
              Evaluate & Apply Late Fees
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-line text-ink-muted">
                  <th className="py-2 pr-3">Invoice</th>
                  <th className="py-2 pr-3">Student</th>
                  <th className="py-2 pr-3">Category</th>
                  <th className="py-2 pr-3">Due Date</th>
                  <th className="py-2 pr-3 text-right">Billed</th>
                  <th className="py-2 pr-3 text-right">Balance</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="py-2.5 pr-3 font-mono font-semibold text-ink">{inv.invoiceNumber}</td>
                    <td className="py-2.5 pr-3">{inv.studentName}</td>
                    <td className="py-2.5 pr-3 text-ink-secondary">{inv.categoryName}</td>
                    <td className="py-2.5 pr-3">{inv.dueDateIso}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{formatInrFromPaise(inv.originalAmountPaise)}</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums font-semibold">{formatInrFromPaise(inv.balancePaise)}</td>
                    <td className="py-2.5 pr-3 uppercase text-[10px] font-semibold">{inv.status.replace('_', ' ')}</td>
                    <td className="py-2.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void downloadFinanceBlob(inv.downloadPath, accessToken, `${inv.invoiceNumber}.pdf`)}
                      >
                        PDF
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* PAYMENTS */}
      {subTab === 'payments' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <h4 className="font-display text-sm font-semibold text-ink">Record Verified Offline Payment</h4>
            <form onSubmit={handleOfflinePayment} className="grid sm:grid-cols-5 gap-2 items-end">
              <div>
                <label className="block text-[11px] font-medium text-ink-secondary mb-1">Open Invoice</label>
                <select value={offlineInvId} onChange={(e) => setOfflineInvId(e.target.value)} className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs" required>
                  <option value="">Select invoice…</option>
                  {invoices.filter((i) => i.balancePaise > 0 && i.status !== 'cancelled').map((i) => (
                    <option key={i.id} value={i.id}>{i.invoiceNumber} ({formatInrFromPaise(i.balancePaise)})</option>
                  ))}
                </select>
              </div>
              <Input label="Amount (INR)" type="number" step="0.01" min="1" value={offlineAmount} onChange={(e) => setOfflineAmount(e.target.value)} required />
              <div>
                <label className="block text-[11px] font-medium text-ink-secondary mb-1">Method</label>
                <select value={offlineMethod} onChange={(e) => setOfflineMethod(e.target.value as typeof offlineMethod)} className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs">
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="cash">Cash</option>
                  <option value="cheque">Cheque</option>
                  <option value="upi">UPI (Verified)</option>
                </select>
              </div>
              <Input label="Reference" value={offlineRef} onChange={(e) => setOfflineRef(e.target.value)} placeholder="NEFT/Chq/UTR" required />
              <Button type="submit" size="sm">Record & Issue Receipt</Button>
            </form>
          </Card>

          <Card className="p-4 space-y-2">
            <h4 className="font-display text-sm font-semibold text-ink">Payment Ledger ({payments.length})</h4>
            <div className="divide-y divide-line">
              {payments.map((p) => (
                <div key={p.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-mono font-semibold text-ink">{p.transactionRef}</span>
                    <span className="text-ink-muted"> · {p.invoiceNumber} · {p.studentName} · {p.method.replace('_', ' ')}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="uppercase text-[10px] font-semibold">{p.status}</span>
                    <span className="font-bold tabular-nums">{formatInrFromPaise(p.amountPaise)}</span>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* CONCESSIONS */}
      {subTab === 'concessions' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <h4 className="font-display text-sm font-semibold text-ink">Request Discount / Scholarship Concession</h4>
            <form onSubmit={handleCreateConcession} className="grid sm:grid-cols-5 gap-2 items-end">
              <div>
                <label className="block text-[11px] font-medium text-ink-secondary mb-1">Invoice</label>
                <select value={concInvId} onChange={(e) => setConcInvId(e.target.value)} className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs" required>
                  <option value="">Select invoice…</option>
                  {invoices.filter((i) => i.status !== 'cancelled').map((i) => (
                    <option key={i.id} value={i.id}>{i.invoiceNumber} — {i.studentName}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-ink-secondary mb-1">Type</label>
                <select value={concType} onChange={(e) => setConcType(e.target.value as 'fixed' | 'percentage')} className="w-full h-9 rounded-lg border border-line bg-surface px-2.5 text-xs">
                  <option value="fixed">Fixed INR</option>
                  <option value="percentage">Percentage %</option>
                </select>
              </div>
              <Input label={concType === 'fixed' ? 'Amount (INR)' : 'Percent (%)'} type="number" value={concVal} onChange={(e) => setConcVal(e.target.value)} required />
              <Input label="Reason" value={concReason} onChange={(e) => setConcReason(e.target.value)} placeholder="Merit / sibling / need" required />
              <Button type="submit" size="sm">Submit Request</Button>
            </form>
          </Card>
          <Card className="p-4 divide-y divide-line">
            {concessions.map((c) => (
              <div key={c.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-semibold text-ink">{c.studentName}</span>
                  <span className="text-ink-muted"> · {c.invoiceNumber} · {c.category} · {c.reason}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-bold tabular-nums">{formatInrFromPaise(c.computedAmountPaise)}</span>
                  <span className="px-2 py-0.5 rounded bg-surface-subtle text-[10px] font-semibold uppercase">{c.status}</span>
                  {c.status === 'pending' && canApproveAdminActions && (
                    <>
                      <Button size="sm" onClick={() => void handleReviewConcession(c.id, 'approve')}>Approve</Button>
                      <Button size="sm" variant="ghost" onClick={() => void handleReviewConcession(c.id, 'reject')}>Reject</Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </Card>
        </div>
      )}

      {/* REFUNDS */}
      {subTab === 'refunds' && (
        <Card className="p-4 space-y-3">
          <h4 className="font-display text-sm font-semibold text-ink">Refund Requests & Reversals ({refunds.length})</h4>
          {refunds.length === 0 ? (
            <EmptyState title="No refund requests" description="Refund requests preserve the original payment and receipt ledger records immutably." />
          ) : (
            <div className="divide-y divide-line">
              {refunds.map((r) => (
                <div key={r.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-semibold text-ink">{r.studentName}</span>
                    <span className="text-ink-muted"> · {r.transactionRef} · {r.reason}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold tabular-nums">{formatInrFromPaise(r.requestedAmountPaise)}</span>
                    <span className="px-2 py-0.5 rounded bg-surface-subtle text-[10px] font-semibold uppercase">{r.status}</span>
                    {canApproveAdminActions && r.status === 'requested' && (
                      <Button size="sm" onClick={() => void handleReviewRefund(r.id, 'approve')}>Approve</Button>
                    )}
                    {canApproveAdminActions && r.status === 'approved' && (
                      <Button size="sm" onClick={() => void handleReviewRefund(r.id, 'complete')}>Complete</Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* RECEIPTS */}
      {subTab === 'receipts' && (
        <Card className="p-4 divide-y divide-line">
          {receipts.map((r) => (
            <div key={r.id} className="py-2.5 flex items-center justify-between text-xs">
              <div>
                <span className="font-mono font-semibold text-ink">{r.receiptNumber}</span>
                <span className="text-ink-muted"> · {r.studentName} · Code: {r.verificationCode}</span>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-bold tabular-nums">{formatInrFromPaise(r.amountPaidPaise)}</span>
                <Button size="sm" variant="secondary" onClick={() => void downloadFinanceBlob(r.downloadPath, accessToken, `${r.receiptNumber}.pdf`)}>
                  Download PDF
                </Button>
              </div>
            </div>
          ))}
        </Card>
      )}

      {/* REPORTS & CSV */}
      {subTab === 'reports' && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              aria-label="Select finance report"
              value={reportType}
              onChange={(e) => setReportType(e.target.value as FinanceReportType)}
              className="h-9 rounded-lg border border-line bg-surface px-3 text-xs"
            >
              {REPORT_TYPES.map((rt) => (
                <option key={rt.id} value={rt.id}>{rt.label}</option>
              ))}
            </select>
            <Button
              size="sm"
              leftIcon={<Download className="h-3.5 w-3.5" />}
              onClick={() =>
                void downloadFinanceBlob(
                  `/api/finance/reports/${reportType}?schoolId=${encodeURIComponent(schoolId)}&format=csv`,
                  accessToken,
                  `vda-finance-${reportType}.csv`
                )
              }
            >
              Export Safe CSV
            </Button>
          </div>
          {report && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-line text-ink-muted">
                    {report.columns.map((col) => (
                      <th key={col} className="py-2 pr-3 capitalize">{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {report.rows.map((row, idx) => (
                    <tr key={idx}>
                      {report.columns.map((col) => (
                        <td key={col} className="py-2 pr-3 tabular-nums">{String(row[col] ?? '')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* SETTINGS */}
      {subTab === 'settings' && settings && (
        <Card className="p-5 space-y-4 max-w-xl">
          <h4 className="font-display text-sm font-semibold text-ink">Finance & Payment Gateway Settings</h4>
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-line pb-2.5">
              <span>Payment Gateway Mode</span>
              <span className="font-mono font-semibold uppercase text-primary">{settings.gatewayMode}</span>
            </div>
            <div className="flex items-center justify-between border-b border-line pb-2.5">
              <span>Live Money Collection</span>
              <span className={settings.livePaymentsEnabled ? 'text-success font-semibold' : 'text-ink-muted'}>
                {settings.livePaymentsEnabled ? 'Enabled (Env Credentials Verified)' : 'Disabled (Sandbox / Unconfigured)'}
              </span>
            </div>
            <div className="flex items-center justify-between border-b border-line pb-2.5">
              <span>Allow Partial Payments (min {formatInrFromPaise(settings.minPartialPaymentPaise)})</span>
              <Button size="sm" variant="secondary" onClick={() => void handleTogglePartial()}>
                {settings.allowPartialPayments ? 'Disable' : 'Enable'}
              </Button>
            </div>
            <div className="flex items-center justify-between">
              <span>Prevent Overpayments</span>
              <span className="text-success font-semibold">{!settings.allowOverpayment ? 'Enforced' : 'Disabled'}</span>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
