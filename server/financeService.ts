import crypto from 'crypto';
import {
  buildInstalmentSchedulePaise,
  calculateConcessionAmountPaise,
  calculateLateFeePaise,
  canTransitionRefundStatus,
  computeInvoiceBalancePaise,
  DEFAULT_NOTIFICATION_PREFERENCES,
  deriveInvoiceStatus,
  evaluateNotificationDispatch,
  formatInrFromPaise,
  hasRolePermission,
  isSameSchoolScope,
  type PermissionAction,
  toSafeCsvCell,
  validatePaymentAmountPaise,
} from '../packages/business-logic';
import {
  concessionCreateSchema,
  concessionReviewSchema,
  feeAssignSchema,
  feeCategoryCreateSchema,
  feeStructureCreateSchema,
  feeStructureUpdateSchema,
  financeSettingsUpdateSchema,
  individualChargeCreateSchema,
  invoiceAdjustmentSchema,
  invoiceCancelSchema,
  lateFeeWaiveSchema,
  offlinePaymentRecordSchema,
  paymentOrderCreateSchema,
  paymentVerifySchema,
  refundRequestCreateSchema,
  refundReviewSchema,
} from '../packages/validation';
import type {
  AdminFinanceOverviewDTO,
  AuthSessionUser,
  FeeCategoryDTO,
  FeeConcessionDTO,
  FeeInvoiceDTO,
  FeeLedgerEntryDTO,
  FeePaymentDTO,
  FeePaymentOrderDTO,
  FeeReceiptDTO,
  FeeRefundRequestDTO,
  FeeStructureDTO,
  FinanceReportDTO,
  FinanceReportType,
  FinanceSettingsDTO,
  InvoiceStatus,
  ParentFeeAccountSummaryDTO,
  PersistedNotificationDTO,
  StudentFeeAssignmentDTO,
} from '../packages/types';
import type { AuthRepository } from './authRepository';
import { AuthServiceError } from './authService';
import { generateRandomId } from './crypto';
import { generateFeeInvoicePdf, generateFeeReceiptPdf, type FinancePdfSchoolInfo } from './financePdf';
import type { FinanceRepository } from './financeRepository';
import type { PaymentGatewayAdapter } from './paymentGateway';

/**
 * VDA Connect — Phase 3D Fee Management, Online Payments, Digital Receipts & Financial Admin Service
 *
 * Security & Integrity Guarantees:
 * - Every monetary value uses integer paise (1 INR = 100 paise).
 * - Teachers and students have ZERO financial permissions (403).
 * - Accountants can manage fee structures/invoices/record payments/view reports,
 *   but CANNOT approve concessions or refunds (admin-only permissions).
 * - All cross-school references fail closed (403/404).
 * - All PDF downloads are Bearer-authenticated, server-streamed binary responses.
 * - Notifications are lock-screen safe and honor `feeRemindersEnabled` + quiet hours.
 */

export interface FinanceServiceOptions {
  authRepo: AuthRepository;
  financeRepo: FinanceRepository;
  gateway: PaymentGatewayAdapter;
  clock?: () => number;
}

const DEFAULT_FINANCE_SETTINGS = (
  schoolId: string,
  gateway: PaymentGatewayAdapter,
  nowIso: string
): FinanceSettingsDTO => ({
  schoolId,
  currency: 'INR',
  allowPartialPayments: true,
  minPartialPaymentPaise: 50000, // INR 500
  allowOverpayment: false,
  receiptPrefix: 'VDA-RCP',
  invoicePrefix: 'VDA-INV',
  gatewayProviderName: gateway.providerName,
  gatewayMode: gateway.mode,
  livePaymentsEnabled: gateway.livePaymentsEnabled,
  updatedAtIso: nowIso,
});

function formatShortTs(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' · ').slice(0, 19);
}

function currentTimeHHMM(ms: number): string {
  const dt = new Date(ms);
  return `${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}`;
}

export class FinanceService {
  readonly authRepo: AuthRepository;
  readonly financeRepo: FinanceRepository;
  readonly gateway: PaymentGatewayAdapter;
  private readonly now: () => number;

  constructor(options: FinanceServiceOptions) {
    this.authRepo = options.authRepo;
    this.financeRepo = options.financeRepo;
    this.gateway = options.gateway;
    this.now = options.clock ?? (() => Date.now());
  }

  private nowMs(): number {
    return this.now();
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private todayIso(): string {
    return this.nowIso().slice(0, 10);
  }

  private async getSchoolPdfInfo(schoolId: string): Promise<FinancePdfSchoolInfo> {
    const school = await this.authRepo.getSchool(schoolId);
    return {
      name: school?.name ?? 'Vaishno Devi Academy High School',
      location: school?.location ?? 'Official School Finance Document',
      contactEmail: school?.contactEmail,
      contactPhone: school?.contactPhone,
    };
  }

  private assertPermission(actor: AuthSessionUser, permission: PermissionAction): void {
    if (!hasRolePermission(actor.role, permission)) {
      throw new AuthServiceError(
        403,
        'FORBIDDEN',
        `Your role (${actor.role}) is not authorized to perform this financial action.`
      );
    }
  }

  private resolveSchoolScope(actor: AuthSessionUser, requestedSchoolId?: string): string {
    const target = requestedSchoolId?.trim() || actor.schoolId;
    if (!isSameSchoolScope(actor.schoolId, target)) {
      throw new AuthServiceError(
        403,
        'CROSS_SCHOOL_FORBIDDEN',
        'Access to another school tenant’s financial records is denied.'
      );
    }
    return target;
  }

  private async checkRateLimit(bucketKey: string, limit: number, windowMs = 60_000): Promise<void> {
    const res = await this.authRepo.checkAndIncrementRateLimitAtomic(
      `finance:${bucketKey}`,
      limit,
      windowMs,
      this.nowMs()
    );
    if (!res.allowed) {
      throw new AuthServiceError(
        429,
        'RATE_LIMITED',
        'Too many payment or verification requests. Please wait a moment and try again.'
      );
    }
  }

  private async getOrCreateSettings(schoolId: string): Promise<FinanceSettingsDTO> {
    const existing = await this.financeRepo.getSettings(schoolId);
    if (existing) {
      return {
        ...existing,
        gatewayProviderName: this.gateway.providerName,
        gatewayMode: this.gateway.mode,
        livePaymentsEnabled: this.gateway.livePaymentsEnabled,
      };
    }
    return DEFAULT_FINANCE_SETTINGS(schoolId, this.gateway, this.nowIso());
  }

  private async logAudit(
    actor: AuthSessionUser,
    schoolId: string,
    entityType:
      | 'fee_structure'
      | 'fee_assignment'
      | 'invoice'
      | 'payment'
      | 'concession'
      | 'late_fee'
      | 'refund'
      | 'receipt'
      | 'finance_settings',
    action: string,
    summary: string
  ): Promise<void> {
    const ms = this.nowMs();
    await this.authRepo.appendAuditLog({
      id: generateRandomId('aud'),
      schoolId,
      actorRole: actor.role,
      actorName: actor.displayName,
      action,
      entityType,
      timestampLabel: formatShortTs(ms),
      summary,
      createdAtMs: ms,
    });
  }

  /**
   * Emits lock-screen-safe, deduplicated fee notifications respecting `feeRemindersEnabled` & quiet hours.
   * Never includes card/UPI secrets, detailed financial numbers, or bank credentials.
   */
  private async notifyStudentParentsSafe(params: {
    schoolId: string;
    studentId: string;
    classId?: string;
    entityType: 'invoice' | 'payment' | 'receipt' | 'refund' | 'fee_adjustment';
    entityId: string;
    dedupeSuffix: string;
    title: string;
    safeBody: string;
  }): Promise<{ createdCount: number; skippedDuplicates: number }> {
    const links = await this.authRepo.listApprovedParentsForStudent(params.schoolId, params.studentId);
    if (links.length === 0) return { createdCount: 0, skippedDuplicates: 0 };

    const ms = this.nowMs();
    const nowIso = new Date(ms).toISOString();
    const hhmm = currentTimeHHMM(ms);
    const toCreate: PersistedNotificationDTO[] = [];

    for (const link of links) {
      const prefs =
        (await this.authRepo.getNotificationPreferences(params.schoolId, link.parentUid)) ??
        DEFAULT_NOTIFICATION_PREFERENCES;
      const decision = evaluateNotificationDispatch({
        category: 'fee_reminder',
        preferences: prefs,
        currentTimeHHMM: hhmm,
      });
      if (!decision.shouldCreate) continue;

      toCreate.push({
        id: generateRandomId('ntf'),
        schoolId: params.schoolId,
        recipientUid: link.parentUid,
        recipientRole: 'parent',
        category: 'fee_reminder',
        title: params.title,
        body: params.safeBody,
        entityType: params.entityType,
        entityId: params.entityId,
        dedupeKey: `fee:${params.schoolId}:${params.entityType}:${params.entityId}:${params.dedupeSuffix}:${link.parentUid}`,
        relatedStudentId: params.studentId,
        relatedClassId: params.classId,
        destinationRoute: '/parent/fees',
        suppressedByQuietHours: decision.suppressedByQuietHours,
        isRead: false,
        createdAtIso: nowIso,
        isSyntheticDemo: true,
      });
    }

    if (toCreate.length === 0) return { createdCount: 0, skippedDuplicates: 0 };
    return this.authRepo.createNotificationsDeduplicated(toCreate);
  }

  private async assertParentLinkedToStudent(actor: AuthSessionUser, studentId: string): Promise<void> {
    if (actor.role !== 'parent') {
      throw new AuthServiceError(403, 'FORBIDDEN', 'Only linked parents may access this parent fee endpoint.');
    }
    const links = await this.authRepo.listApprovedParentLinks(actor.schoolId, actor.uid);
    const hasLink = links.some(
      (l) => l.studentId === studentId && l.verificationStatus === 'school_approved' && !l.revokedAtIso
    );
    if (!hasLink) {
      throw new AuthServiceError(
        403,
        'FORBIDDEN_CHILD_ACCESS',
        'You do not have an approved parent link to access fee records for this student.'
      );
    }
  }

  private formatDocNumber(prefix: string, seq: number): string {
    const year = this.todayIso().slice(0, 4);
    return `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
  }

  private parseOrThrow<T>(schema: { safeParse: (d: unknown) => { success: boolean; data?: T; error?: { issues: Array<{ message: string }> } } }, body: unknown): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success || parsed.data === undefined) {
      const msg = parsed.error?.issues?.[0]?.message ?? 'Invalid request payload.';
      throw new AuthServiceError(400, 'VALIDATION_ERROR', msg, parsed.error?.issues);
    }
    return parsed.data;
  }

  // =========================================================================
  // Settings & Fee Categories
  // =========================================================================

  async getSettings(actor: AuthSessionUser, requestedSchoolId?: string): Promise<FinanceSettingsDTO> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.getOrCreateSettings(schoolId);
  }

  async updateSettings(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<FinanceSettingsDTO> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(financeSettingsUpdateSchema, body);
    const current = await this.getOrCreateSettings(schoolId);
    const updated: FinanceSettingsDTO = {
      ...current,
      ...parsed,
      gatewayProviderName: this.gateway.providerName,
      gatewayMode: this.gateway.mode,
      livePaymentsEnabled: this.gateway.livePaymentsEnabled,
      updatedAtIso: this.nowIso(),
      updatedByUid: actor.uid,
      updatedByName: actor.displayName,
    };
    await this.financeRepo.saveSettings(updated);
    await this.logAudit(
      actor,
      schoolId,
      'finance_settings',
      'Updated finance settings',
      `Partial payments: ${updated.allowPartialPayments ? 'enabled' : 'disabled'}, min ${formatInrFromPaise(updated.minPartialPaymentPaise)}, overpayment: ${updated.allowOverpayment ? 'allowed' : 'blocked'}.`
    );
    return updated;
  }

  async listCategories(actor: AuthSessionUser, requestedSchoolId?: string): Promise<FeeCategoryDTO[]> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.financeRepo.listCategories(schoolId);
  }

  async createCategory(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<FeeCategoryDTO> {
    this.assertPermission(actor, 'manage_fee_structures');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(feeCategoryCreateSchema, body);
    const existing = await this.financeRepo.listCategories(schoolId);
    if (existing.some((c) => c.code.toUpperCase() === parsed.code.toUpperCase())) {
      throw new AuthServiceError(409, 'DUPLICATE_CATEGORY', `Fee category code "${parsed.code}" already exists.`);
    }
    const now = this.nowIso();
    const cat: FeeCategoryDTO = {
      id: generateRandomId('cat'),
      schoolId,
      name: parsed.name,
      code: parsed.code.toUpperCase(),
      description: parsed.description,
      isActive: true,
      createdAtIso: now,
      updatedAtIso: now,
    };
    await this.financeRepo.saveCategory(cat);
    await this.logAudit(actor, schoolId, 'fee_structure', 'Created fee category', `Created category "${cat.name}" (${cat.code}).`);
    return cat;
  }

  async toggleCategory(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    categoryId: string,
    isActive: boolean
  ): Promise<FeeCategoryDTO> {
    this.assertPermission(actor, 'manage_fee_structures');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const cat = await this.financeRepo.getCategory(schoolId, categoryId);
    if (!cat) throw new AuthServiceError(404, 'NOT_FOUND', 'Fee category not found.');
    const updated = { ...cat, isActive, updatedAtIso: this.nowIso() };
    await this.financeRepo.saveCategory(updated);
    await this.logAudit(
      actor,
      schoolId,
      'fee_structure',
      isActive ? 'Activated fee category' : 'Deactivated fee category',
      `${cat.name} (${cat.code}) set to ${isActive ? 'active' : 'inactive'}.`
    );
    return updated;
  }

  // =========================================================================
  // Fee Structures (Versioned; Editing never rewrites issued invoices)
  // =========================================================================

  async listStructures(actor: AuthSessionUser, requestedSchoolId?: string): Promise<FeeStructureDTO[]> {
    this.assertPermission(actor, 'manage_fee_structures');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.financeRepo.listStructures(schoolId);
  }

  async createStructure(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<FeeStructureDTO> {
    this.assertPermission(actor, 'manage_fee_structures');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(feeStructureCreateSchema, body);

    const cat = await this.financeRepo.getCategory(schoolId, parsed.categoryId);
    if (!cat) throw new AuthServiceError(404, 'CATEGORY_NOT_FOUND', 'Selected fee category was not found.');

    const ay = await this.authRepo.getAcademicYear(schoolId, parsed.academicYearId);
    if (!ay) throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Selected academic year was not found.');

    let classDisplayName = 'All Classes';
    if (parsed.classId) {
      const cls = await this.authRepo.getClass(schoolId, parsed.classId);
      if (!cls) throw new AuthServiceError(404, 'CLASS_NOT_FOUND', 'Selected class was not found.');
      classDisplayName = cls.displayName;
    }

    const instalments =
      parsed.instalments && parsed.instalments.length > 0
        ? parsed.instalments
        : buildInstalmentSchedulePaise({
            totalAmountPaise: parsed.amountPaise,
            frequency: parsed.frequency,
            firstDueDateIso: parsed.dueDateIso,
          });

    const now = this.nowIso();
    const status = parsed.activateImmediately ? 'active' : 'draft';
    const structure: FeeStructureDTO = {
      id: generateRandomId('fs'),
      schoolId,
      academicYearId: ay.id,
      academicYearLabel: ay.label,
      categoryId: cat.id,
      categoryName: cat.name,
      title: parsed.title,
      description: parsed.description,
      classId: parsed.classId,
      classDisplayName,
      sectionName: parsed.sectionName,
      currency: 'INR',
      amountPaise: parsed.amountPaise,
      frequency: parsed.frequency,
      instalments,
      dueDateIso: parsed.dueDateIso,
      lateFeePolicy: parsed.lateFeePolicy,
      status,
      version: 1,
      history: [
        {
          version: 1,
          action: status === 'active' ? 'activated' : 'created',
          summary: `Created ${status} fee structure (${formatInrFromPaise(parsed.amountPaise)}).`,
          snapshotAmountPaise: parsed.amountPaise,
          snapshotStatus: status,
          actorUid: actor.uid,
          actorName: actor.displayName,
          createdAtIso: now,
        },
      ],
      createdByUid: actor.uid,
      createdByName: actor.displayName,
      createdAtIso: now,
      updatedAtIso: now,
    };

    await this.financeRepo.saveStructure(structure);
    await this.logAudit(actor, schoolId, 'fee_structure', 'Created fee structure', `Created "${structure.title}" (${formatInrFromPaise(structure.amountPaise)}).`);
    return structure;
  }

  async updateStructure(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    structureId: string,
    body: unknown
  ): Promise<FeeStructureDTO> {
    this.assertPermission(actor, 'manage_fee_structures');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const existing = await this.financeRepo.getStructure(schoolId, structureId);
    if (!existing) throw new AuthServiceError(404, 'NOT_FOUND', 'Fee structure not found.');
    if (existing.status !== 'draft') {
      throw new AuthServiceError(
        409,
        'STRUCTURE_LOCKED',
        'Active or inactive fee structures cannot be modified directly because issued invoices must remain immutable. Create a new version instead.'
      );
    }
    const parsed = this.parseOrThrow(feeStructureUpdateSchema, body);
    const nextAmount = parsed.amountPaise ?? existing.amountPaise;
    const nextInstalments =
      parsed.instalments ??
      (parsed.amountPaise || parsed.dueDateIso
        ? buildInstalmentSchedulePaise({
            totalAmountPaise: nextAmount,
            frequency: existing.frequency,
            firstDueDateIso: parsed.dueDateIso ?? existing.dueDateIso,
            customCount: existing.instalments.length,
          })
        : existing.instalments);

    const sum = nextInstalments.reduce((acc, i) => acc + i.amountPaise, 0);
    if (sum !== nextAmount) {
      throw new AuthServiceError(400, 'INSTALMENT_SUM_MISMATCH', 'Instalment amounts must sum exactly to total structure amount.');
    }

    const now = this.nowIso();
    const updated: FeeStructureDTO = {
      ...existing,
      title: parsed.title ?? existing.title,
      description: parsed.description ?? existing.description,
      amountPaise: nextAmount,
      dueDateIso: parsed.dueDateIso ?? existing.dueDateIso,
      lateFeePolicy: parsed.lateFeePolicy ?? existing.lateFeePolicy,
      instalments: nextInstalments,
      version: existing.version + 1,
      updatedAtIso: now,
      history: [
        ...existing.history,
        {
          version: existing.version + 1,
          action: 'updated',
          summary: `Updated draft structure (${formatInrFromPaise(nextAmount)}).`,
          snapshotAmountPaise: nextAmount,
          snapshotStatus: existing.status,
          actorUid: actor.uid,
          actorName: actor.displayName,
          createdAtIso: now,
        },
      ],
    };
    await this.financeRepo.saveStructure(updated);
    await this.logAudit(actor, schoolId, 'fee_structure', 'Updated fee structure draft', `Updated "${updated.title}" to v${updated.version}.`);
    return updated;
  }

  async setStructureStatus(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    structureId: string,
    status: 'active' | 'inactive'
  ): Promise<FeeStructureDTO> {
    this.assertPermission(actor, 'manage_fee_structures');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const existing = await this.financeRepo.getStructure(schoolId, structureId);
    if (!existing) throw new AuthServiceError(404, 'NOT_FOUND', 'Fee structure not found.');

    const now = this.nowIso();
    const updated: FeeStructureDTO = {
      ...existing,
      status,
      version: existing.version + 1,
      updatedAtIso: now,
      history: [
        ...existing.history,
        {
          version: existing.version + 1,
          action: status === 'active' ? 'activated' : 'deactivated',
          summary: `Changed status from ${existing.status} to ${status}.`,
          snapshotAmountPaise: existing.amountPaise,
          snapshotStatus: status,
          actorUid: actor.uid,
          actorName: actor.displayName,
          createdAtIso: now,
        },
      ],
    };
    await this.financeRepo.saveStructure(updated);
    await this.logAudit(actor, schoolId, 'fee_structure', status === 'active' ? 'Activated fee structure' : 'Deactivated fee structure', `"${existing.title}" marked ${status}.`);
    return updated;
  }

  // =========================================================================
  // Assignments & Invoice Generation (Duplicate-safe, immutable once issued)
  // =========================================================================

  async assignFeeStructure(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<{
    assignedCount: number;
    skippedDuplicates: number;
    invoicesCreatedCount: number;
    invoices: FeeInvoiceDTO[];
  }> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(feeAssignSchema, body);

    const structure = await this.financeRepo.getStructure(schoolId, parsed.feeStructureId);
    if (!structure) throw new AuthServiceError(404, 'NOT_FOUND', 'Fee structure not found.');
    if (structure.status !== 'active') {
      throw new AuthServiceError(409, 'STRUCTURE_NOT_ACTIVE', 'Only active fee structures can be assigned to students.');
    }

    const allStudents = await this.authRepo.listStudentsBySchool(schoolId);
    const activeStudents = allStudents.filter((s) => (s.enrollmentStatus ?? 'active') === 'active');

    let targetStudents = activeStudents;
    if (parsed.studentIds && parsed.studentIds.length > 0) {
      const idSet = new Set(parsed.studentIds);
      targetStudents = activeStudents.filter((s) => idSet.has(s.studentId));
    } else if (structure.classId) {
      targetStudents = activeStudents.filter((s) => s.classId === structure.classId);
    }

    const existingAssignments = await this.financeRepo.listAssignments(schoolId);
    const settings = await this.getOrCreateSettings(schoolId);
    const schoolPdfInfo = await this.getSchoolPdfInfo(schoolId);
    const now = this.nowIso();
    const today = this.todayIso();

    let assignedCount = 0;
    let skippedDuplicates = 0;
    const invoicesCreated: FeeInvoiceDTO[] = [];

    for (const student of targetStudents) {
      const alreadyAssigned = existingAssignments.some(
        (a) =>
          a.studentId === student.studentId &&
          a.feeStructureId === structure.id &&
          a.status === 'active'
      );
      if (alreadyAssigned) {
        skippedDuplicates += 1;
        continue;
      }

      const assignment: StudentFeeAssignmentDTO = {
        id: generateRandomId('asgn'),
        schoolId,
        academicYearId: structure.academicYearId,
        academicYearLabel: structure.academicYearLabel,
        studentId: student.studentId,
        studentName: student.displayName,
        admissionCode: student.admissionCode,
        classId: student.classId,
        classDisplayName: `${student.className} - ${student.sectionName}`,
        sectionName: student.sectionName,
        feeStructureId: structure.id,
        categoryId: structure.categoryId,
        categoryName: structure.categoryName,
        title: structure.title,
        currency: 'INR',
        amountPaise: structure.amountPaise,
        discountPaise: 0,
        status: 'active',
        assignedByUid: actor.uid,
        assignedByName: actor.displayName,
        assignedAtIso: now,
        updatedAtIso: now,
      };
      await this.financeRepo.saveAssignment(assignment);
      assignedCount += 1;

      if (parsed.generateInvoices) {
        for (const inst of structure.instalments) {
          const seq = await this.financeRepo.nextSequence(schoolId, 'invoice');
          const invoiceId = generateRandomId('inv');
          const invoiceNumber = this.formatDocNumber(settings.invoicePrefix, seq);
          const status: InvoiceStatus = parsed.issueImmediately
            ? inst.dueDateIso < today
              ? 'overdue'
              : 'issued'
            : 'draft';

          const inv: FeeInvoiceDTO = {
            id: invoiceId,
            schoolId,
            invoiceNumber,
            academicYearId: structure.academicYearId,
            academicYearLabel: structure.academicYearLabel,
            studentId: student.studentId,
            studentName: student.displayName,
            admissionCode: student.admissionCode,
            classId: student.classId,
            classDisplayName: `${student.className} - ${student.sectionName}`,
            sectionName: student.sectionName,
            assignmentId: assignment.id,
            feeStructureId: structure.id,
            categoryId: structure.categoryId,
            categoryName: structure.categoryName,
            title: structure.title,
            frequency: structure.frequency,
            instalmentNumber: inst.instalmentNumber,
            instalmentLabel: inst.label,
            currency: 'INR',
            originalAmountPaise: inst.amountPaise,
            discountPaise: 0,
            lateFeePaise: 0,
            lateFeeWaivedPaise: 0,
            adjustmentDebitPaise: 0,
            adjustmentCreditPaise: 0,
            amountPaidPaise: 0,
            refundedPaise: 0,
            balancePaise: inst.amountPaise,
            issueDateIso: today,
            dueDateIso: inst.dueDateIso,
            status,
            lateFeePolicy: structure.lateFeePolicy,
            lateFeeAppliedCount: 0,
            version: 1,
            downloadPath: `/api/finance/invoices/${invoiceId}/download`,
            createdByUid: actor.uid,
            createdByName: actor.displayName,
            createdAtIso: now,
            updatedAtIso: now,
          };

          const pdfBytes = generateFeeInvoicePdf(inv, schoolPdfInfo);
          await this.financeRepo.saveInvoiceWithLedger({
            invoice: inv,
            ledgerEntry:
              status === 'draft'
                ? undefined
                : {
                    id: generateRandomId('led'),
                    schoolId,
                    studentId: student.studentId,
                    invoiceId,
                    invoiceNumber,
                    entryType: 'invoice_issued',
                    currency: 'INR',
                    debitPaise: inst.amountPaise,
                    creditPaise: 0,
                    referenceId: invoiceId,
                    description: `Issued invoice ${invoiceNumber} (${structure.categoryName} - ${inst.label}).`,
                    actorUid: actor.uid,
                    actorName: actor.displayName,
                    actorRole: actor.role,
                    createdAtIso: now,
                  },
            historyEntry: {
              id: generateRandomId('invh'),
              schoolId,
              invoiceId,
              action: status === 'draft' ? 'created_draft' : 'issued',
              summary: `${status === 'draft' ? 'Created draft' : 'Issued'} invoice ${invoiceNumber}.`,
              deltaPaise: inst.amountPaise,
              resultingBalancePaise: inst.amountPaise,
              actorUid: actor.uid,
              actorName: actor.displayName,
              actorRole: actor.role,
              createdAtIso: now,
            },
            invoicePdfBytes: pdfBytes,
          });
          invoicesCreated.push(inv);
        }

        if (parsed.notifyParents && parsed.issueImmediately) {
          await this.notifyStudentParentsSafe({
            schoolId,
            studentId: student.studentId,
            classId: student.classId,
            entityType: 'invoice',
            entityId: assignment.id,
            dedupeSuffix: 'issued',
            title: 'New school fee invoice available',
            safeBody: 'A new official fee invoice has been published in VDA Connect. Sign in to view details.',
          });
        }
      }
    }

    await this.logAudit(
      actor,
      schoolId,
      'fee_assignment',
      'Assigned fee structure',
      `Assigned "${structure.title}" to ${assignedCount} student(s) (${skippedDuplicates} duplicate(s) skipped, ${invoicesCreated.length} invoice(s) generated).`
    );

    return {
      assignedCount,
      skippedDuplicates,
      invoicesCreatedCount: invoicesCreated.length,
      invoices: invoicesCreated,
    };
  }

  async createIndividualCharge(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<{ assignment: StudentFeeAssignmentDTO; invoice: FeeInvoiceDTO }> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(individualChargeCreateSchema, body);

    const student = await this.authRepo.getStudent(parsed.studentId, schoolId);
    if (!student || student.schoolId !== schoolId) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student record not found in this school.');
    }
    const cat = await this.financeRepo.getCategory(schoolId, parsed.categoryId);
    if (!cat) throw new AuthServiceError(404, 'CATEGORY_NOT_FOUND', 'Fee category not found.');
    const ay = await this.authRepo.getAcademicYear(schoolId, parsed.academicYearId);
    if (!ay) throw new AuthServiceError(404, 'ACADEMIC_YEAR_NOT_FOUND', 'Academic year not found.');

    const settings = await this.getOrCreateSettings(schoolId);
    const seq = await this.financeRepo.nextSequence(schoolId, 'invoice');
    const now = this.nowIso();
    const today = this.todayIso();

    const assignment: StudentFeeAssignmentDTO = {
      id: generateRandomId('asgn'),
      schoolId,
      academicYearId: ay.id,
      academicYearLabel: ay.label,
      studentId: student.studentId,
      studentName: student.displayName,
      admissionCode: student.admissionCode,
      classId: student.classId,
      classDisplayName: `${student.className} - ${student.sectionName}`,
      sectionName: student.sectionName,
      feeStructureId: null,
      categoryId: cat.id,
      categoryName: cat.name,
      title: parsed.title,
      currency: 'INR',
      amountPaise: parsed.amountPaise,
      discountPaise: 0,
      status: 'active',
      notes: parsed.notes,
      assignedByUid: actor.uid,
      assignedByName: actor.displayName,
      assignedAtIso: now,
      updatedAtIso: now,
    };
    await this.financeRepo.saveAssignment(assignment);

    const invoiceId = generateRandomId('inv');
    const invoiceNumber = this.formatDocNumber(settings.invoicePrefix, seq);
    const status: InvoiceStatus = parsed.issueImmediately
      ? parsed.dueDateIso < today
        ? 'overdue'
        : 'issued'
      : 'draft';

    const invoice: FeeInvoiceDTO = {
      id: invoiceId,
      schoolId,
      invoiceNumber,
      academicYearId: ay.id,
      academicYearLabel: ay.label,
      studentId: student.studentId,
      studentName: student.displayName,
      admissionCode: student.admissionCode,
      classId: student.classId,
      classDisplayName: `${student.className} - ${student.sectionName}`,
      sectionName: student.sectionName,
      assignmentId: assignment.id,
      feeStructureId: null,
      categoryId: cat.id,
      categoryName: cat.name,
      title: parsed.title,
      frequency: 'one_time',
      instalmentNumber: 1,
      instalmentLabel: 'Ad-Hoc Charge',
      currency: 'INR',
      originalAmountPaise: parsed.amountPaise,
      discountPaise: 0,
      lateFeePaise: 0,
      lateFeeWaivedPaise: 0,
      adjustmentDebitPaise: 0,
      adjustmentCreditPaise: 0,
      amountPaidPaise: 0,
      refundedPaise: 0,
      balancePaise: parsed.amountPaise,
      issueDateIso: today,
      dueDateIso: parsed.dueDateIso,
      status,
      lateFeePolicy: { type: 'none', value: 0, gracePeriodDays: 0, maxLateFeePaise: 0 },
      lateFeeAppliedCount: 0,
      version: 1,
      downloadPath: `/api/finance/invoices/${invoiceId}/download`,
      createdByUid: actor.uid,
      createdByName: actor.displayName,
      createdAtIso: now,
      updatedAtIso: now,
    };

    const pdfBytes = generateFeeInvoicePdf(invoice, await this.getSchoolPdfInfo(schoolId));
    await this.financeRepo.saveInvoiceWithLedger({
      invoice,
      ledgerEntry:
        status === 'draft'
          ? undefined
          : {
              id: generateRandomId('led'),
              schoolId,
              studentId: student.studentId,
              invoiceId,
              invoiceNumber,
              entryType: 'invoice_issued',
              currency: 'INR',
              debitPaise: parsed.amountPaise,
              creditPaise: 0,
              referenceId: invoiceId,
              description: `Issued ad-hoc charge ${invoiceNumber}: ${parsed.title}.`,
              actorUid: actor.uid,
              actorName: actor.displayName,
              actorRole: actor.role,
              createdAtIso: now,
            },
      historyEntry: {
        id: generateRandomId('invh'),
        schoolId,
        invoiceId,
        action: status === 'draft' ? 'created_draft' : 'issued',
        summary: `Created individual charge ${invoiceNumber} for ${parsed.title}.`,
        deltaPaise: parsed.amountPaise,
        resultingBalancePaise: parsed.amountPaise,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      invoicePdfBytes: pdfBytes,
    });

    if (parsed.notifyParents && parsed.issueImmediately) {
      await this.notifyStudentParentsSafe({
        schoolId,
        studentId: student.studentId,
        classId: student.classId,
        entityType: 'invoice',
        entityId: invoiceId,
        dedupeSuffix: 'issued',
        title: 'New school fee invoice available',
        safeBody: 'A new fee invoice has been issued in VDA Connect. Sign in to review.',
      });
    }

    await this.logAudit(
      actor,
      schoolId,
      'invoice',
      'Created individual fee charge',
      `Issued ${invoiceNumber} (${formatInrFromPaise(parsed.amountPaise)}) for ${student.admissionCode}.`
    );

    return { assignment, invoice };
  }

  async listAdminInvoices(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    filters?: { studentId?: string; classId?: string; status?: string }
  ): Promise<FeeInvoiceDTO[]> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.financeRepo.listInvoices(schoolId, filters);
  }

  async getInvoiceDetail(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    invoiceId: string
  ): Promise<{
    invoice: FeeInvoiceDTO;
    history: Awaited<ReturnType<FinanceRepository['listInvoiceHistory']>>;
    ledger: FeeLedgerEntryDTO[];
    payments: FeePaymentDTO[];
    concessions: FeeConcessionDTO[];
  }> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const invoice = await this.financeRepo.getInvoice(schoolId, invoiceId);
    if (!invoice) throw new AuthServiceError(404, 'NOT_FOUND', 'Invoice not found.');
    const [history, ledger, payments, concessions] = await Promise.all([
      this.financeRepo.listInvoiceHistory(schoolId, invoiceId),
      this.financeRepo.listLedger(schoolId, { invoiceId }),
      this.financeRepo.listPayments(schoolId, { invoiceId }),
      this.financeRepo.listConcessions(schoolId, { invoiceId }),
    ]);
    return { invoice, history, ledger, payments, concessions };
  }

  async adjustInvoice(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    invoiceId: string,
    body: unknown
  ): Promise<FeeInvoiceDTO> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(invoiceAdjustmentSchema, body);
    const invoice = await this.financeRepo.getInvoice(schoolId, invoiceId);
    if (!invoice) throw new AuthServiceError(404, 'NOT_FOUND', 'Invoice not found.');
    if (invoice.status === 'cancelled') {
      throw new AuthServiceError(409, 'INVOICE_CANCELLED', 'Cancelled invoices cannot be adjusted.');
    }

    const nextDebit =
      parsed.direction === 'debit' ? invoice.adjustmentDebitPaise + parsed.amountPaise : invoice.adjustmentDebitPaise;
    const nextCredit =
      parsed.direction === 'credit'
        ? invoice.adjustmentCreditPaise + parsed.amountPaise
        : invoice.adjustmentCreditPaise;

    const bal = computeInvoiceBalancePaise({
      ...invoice,
      adjustmentDebitPaise: nextDebit,
      adjustmentCreditPaise: nextCredit,
    });
    const now = this.nowIso();
    const updated: FeeInvoiceDTO = {
      ...invoice,
      adjustmentDebitPaise: nextDebit,
      adjustmentCreditPaise: nextCredit,
      balancePaise: bal.balancePaise,
      status: deriveInvoiceStatus({
        currentStatus: invoice.status,
        balancePaise: bal.balancePaise,
        netPaidPaise: bal.netPaidPaise,
        dueDateIso: invoice.dueDateIso,
        todayIso: this.todayIso(),
      }),
      version: invoice.version + 1,
      updatedAtIso: now,
    };

    const pdfBytes = generateFeeInvoicePdf(updated, await this.getSchoolPdfInfo(schoolId));
    await this.financeRepo.saveInvoiceWithLedger({
      invoice: updated,
      ledgerEntry: {
        id: generateRandomId('led'),
        schoolId,
        studentId: invoice.studentId,
        invoiceId,
        invoiceNumber: invoice.invoiceNumber,
        entryType: parsed.direction === 'debit' ? 'adjustment_debit' : 'adjustment_credit',
        currency: 'INR',
        debitPaise: parsed.direction === 'debit' ? parsed.amountPaise : 0,
        creditPaise: parsed.direction === 'credit' ? parsed.amountPaise : 0,
        referenceId: generateRandomId('adj'),
        description: `Authorized ${parsed.direction} adjustment: ${parsed.reason}`,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      historyEntry: {
        id: generateRandomId('invh'),
        schoolId,
        invoiceId,
        action: 'adjusted',
        summary: `${parsed.direction.toUpperCase()} adjustment ${formatInrFromPaise(parsed.amountPaise)}: ${parsed.reason}`,
        deltaPaise: parsed.direction === 'debit' ? parsed.amountPaise : -parsed.amountPaise,
        resultingBalancePaise: bal.balancePaise,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      invoicePdfBytes: pdfBytes,
    });

    if (parsed.notifyParents) {
      await this.notifyStudentParentsSafe({
        schoolId,
        studentId: invoice.studentId,
        classId: invoice.classId,
        entityType: 'fee_adjustment',
        entityId: invoiceId,
        dedupeSuffix: `v${updated.version}`,
        title: 'Fee invoice updated',
        safeBody: 'An authorized adjustment was recorded on an invoice in VDA Connect.',
      });
    }

    await this.logAudit(
      actor,
      schoolId,
      'invoice',
      'Adjusted fee invoice',
      `${invoice.invoiceNumber} ${parsed.direction} ${formatInrFromPaise(parsed.amountPaise)} — ${parsed.reason}`
    );
    return updated;
  }

  async cancelInvoice(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    invoiceId: string,
    body: unknown
  ): Promise<FeeInvoiceDTO> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(invoiceCancelSchema, body);
    const invoice = await this.financeRepo.getInvoice(schoolId, invoiceId);
    if (!invoice) throw new AuthServiceError(404, 'NOT_FOUND', 'Invoice not found.');
    if (invoice.amountPaidPaise > invoice.refundedPaise) {
      throw new AuthServiceError(
        409,
        'INVOICE_HAS_PAYMENTS',
        'Invoices with verified payments cannot be cancelled directly. Complete a refund workflow first.'
      );
    }
    if (invoice.status === 'cancelled') return invoice;

    const now = this.nowIso();
    const updated: FeeInvoiceDTO = {
      ...invoice,
      balancePaise: 0,
      status: 'cancelled',
      cancelReason: parsed.reason,
      version: invoice.version + 1,
      updatedAtIso: now,
    };

    const pdfBytes = generateFeeInvoicePdf(updated, await this.getSchoolPdfInfo(schoolId));
    await this.financeRepo.saveInvoiceWithLedger({
      invoice: updated,
      ledgerEntry: {
        id: generateRandomId('led'),
        schoolId,
        studentId: invoice.studentId,
        invoiceId,
        invoiceNumber: invoice.invoiceNumber,
        entryType: 'invoice_cancelled',
        currency: 'INR',
        debitPaise: 0,
        creditPaise: invoice.balancePaise,
        referenceId: invoiceId,
        description: `Invoice cancelled: ${parsed.reason}`,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      historyEntry: {
        id: generateRandomId('invh'),
        schoolId,
        invoiceId,
        action: 'cancelled',
        summary: `Cancelled invoice: ${parsed.reason}`,
        deltaPaise: -invoice.balancePaise,
        resultingBalancePaise: 0,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      invoicePdfBytes: pdfBytes,
    });

    await this.logAudit(actor, schoolId, 'invoice', 'Cancelled fee invoice', `${invoice.invoiceNumber} cancelled: ${parsed.reason}`);
    return updated;
  }

  // =========================================================================
  // Late Fees (Idempotent application + Admin Waiver Workflow)
  // =========================================================================

  async evaluateAndApplyLateFees(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    asOfDateIso?: string
  ): Promise<{ evaluatedCount: number; appliedCount: number; skippedCount: number; totalAddedPaise: number }> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const asOf = asOfDateIso && /^\d{4}-\d{2}-\d{2}$/.test(asOfDateIso) ? asOfDateIso : this.todayIso();
    const invoices = await this.financeRepo.listInvoices(schoolId);
    const schoolPdfInfo = await this.getSchoolPdfInfo(schoolId);
    const now = this.nowIso();

    let evaluatedCount = 0;
    let appliedCount = 0;
    let skippedCount = 0;
    let totalAddedPaise = 0;

    for (const inv of invoices) {
      if (inv.status === 'paid' || inv.status === 'cancelled' || inv.status === 'draft') continue;
      evaluatedCount += 1;
      // Idempotency guard per invoice+date
      if (inv.lastLateFeeAppliedIso === asOf) {
        skippedCount += 1;
        continue;
      }

      const calc = calculateLateFeePaise({
        policy: inv.lateFeePolicy,
        baseAmountPaise: inv.originalAmountPaise - inv.discountPaise,
        dueDateIso: inv.dueDateIso,
        asOfDateIso: asOf,
      });

      const deltaToApply = Math.max(0, calc.lateFeePaise - inv.lateFeePaise);
      if (deltaToApply <= 0) {
        skippedCount += 1;
        continue;
      }

      const nextLateFee = inv.lateFeePaise + deltaToApply;
      const bal = computeInvoiceBalancePaise({ ...inv, lateFeePaise: nextLateFee });
      const updated: FeeInvoiceDTO = {
        ...inv,
        lateFeePaise: nextLateFee,
        balancePaise: bal.balancePaise,
        status: deriveInvoiceStatus({
          currentStatus: inv.status,
          balancePaise: bal.balancePaise,
          netPaidPaise: bal.netPaidPaise,
          dueDateIso: inv.dueDateIso,
          todayIso: asOf,
        }),
        lateFeeAppliedCount: inv.lateFeeAppliedCount + 1,
        lastLateFeeAppliedIso: asOf,
        version: inv.version + 1,
        updatedAtIso: now,
      };

      const pdfBytes = generateFeeInvoicePdf(updated, schoolPdfInfo);
      await this.financeRepo.saveInvoiceWithLedger({
        invoice: updated,
        ledgerEntry: {
          id: generateRandomId('led'),
          schoolId,
          studentId: inv.studentId,
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          entryType: 'late_fee_applied',
          currency: 'INR',
          debitPaise: deltaToApply,
          creditPaise: 0,
          referenceId: `late_${asOf}_${inv.id}`,
          description: `Late fee applied (${calc.billableDays} billable day(s) past grace period as of ${asOf}).`,
          actorUid: actor.uid,
          actorName: actor.displayName,
          actorRole: actor.role,
          createdAtIso: now,
        },
        historyEntry: {
          id: generateRandomId('invh'),
          schoolId,
          invoiceId: inv.id,
          action: 'late_fee_applied',
          summary: `Applied late fee of ${formatInrFromPaise(deltaToApply)} as of ${asOf}.`,
          deltaPaise: deltaToApply,
          resultingBalancePaise: bal.balancePaise,
          actorUid: actor.uid,
          actorName: actor.displayName,
          actorRole: actor.role,
          createdAtIso: now,
        },
        invoicePdfBytes: pdfBytes,
      });

      appliedCount += 1;
      totalAddedPaise += deltaToApply;
    }

    await this.logAudit(
      actor,
      schoolId,
      'late_fee',
      'Evaluated late fees',
      `Evaluated ${evaluatedCount} invoice(s); applied ${formatInrFromPaise(totalAddedPaise)} across ${appliedCount} invoice(s).`
    );

    return { evaluatedCount, appliedCount, skippedCount, totalAddedPaise };
  }

  async waiveLateFee(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    invoiceId: string,
    body: unknown
  ): Promise<FeeInvoiceDTO> {
    this.assertPermission(actor, 'approve_concessions');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(lateFeeWaiveSchema, body);
    const inv = await this.financeRepo.getInvoice(schoolId, invoiceId);
    if (!inv) throw new AuthServiceError(404, 'NOT_FOUND', 'Invoice not found.');

    const maxWaivable = Math.max(0, inv.lateFeePaise - inv.lateFeeWaivedPaise);
    if (maxWaivable === 0) {
      throw new AuthServiceError(409, 'NO_LATE_FEE', 'This invoice has no remaining late fee to waive.');
    }
    const waiveAmount = Math.min(parsed.amountPaise, maxWaivable);
    const nextWaived = inv.lateFeeWaivedPaise + waiveAmount;
    const bal = computeInvoiceBalancePaise({ ...inv, lateFeeWaivedPaise: nextWaived });
    const now = this.nowIso();

    const updated: FeeInvoiceDTO = {
      ...inv,
      lateFeeWaivedPaise: nextWaived,
      balancePaise: bal.balancePaise,
      status: deriveInvoiceStatus({
        currentStatus: inv.status,
        balancePaise: bal.balancePaise,
        netPaidPaise: bal.netPaidPaise,
        dueDateIso: inv.dueDateIso,
        todayIso: this.todayIso(),
      }),
      version: inv.version + 1,
      updatedAtIso: now,
    };

    const pdfBytes = generateFeeInvoicePdf(updated, await this.getSchoolPdfInfo(schoolId));
    await this.financeRepo.saveInvoiceWithLedger({
      invoice: updated,
      ledgerEntry: {
        id: generateRandomId('led'),
        schoolId,
        studentId: inv.studentId,
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber,
        entryType: 'late_fee_waived',
        currency: 'INR',
        debitPaise: 0,
        creditPaise: waiveAmount,
        referenceId: generateRandomId('waive'),
        description: `Late fee waived: ${parsed.reason}`,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      historyEntry: {
        id: generateRandomId('invh'),
        schoolId,
        invoiceId: inv.id,
        action: 'late_fee_waived',
        summary: `Waived late fee of ${formatInrFromPaise(waiveAmount)}: ${parsed.reason}`,
        deltaPaise: -waiveAmount,
        resultingBalancePaise: bal.balancePaise,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      invoicePdfBytes: pdfBytes,
    });

    await this.logAudit(actor, schoolId, 'late_fee', 'Waived late fee', `Waived ${formatInrFromPaise(waiveAmount)} on ${inv.invoiceNumber}: ${parsed.reason}`);
    return updated;
  }

  // =========================================================================
  // Discounts, Scholarships & Concessions (Admin-only approval!)
  // =========================================================================

  async listConcessions(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    status?: string
  ): Promise<FeeConcessionDTO[]> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.financeRepo.listConcessions(schoolId, { status });
  }

  async createConcession(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<FeeConcessionDTO> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(concessionCreateSchema, body);
    const invoice = await this.financeRepo.getInvoice(schoolId, parsed.invoiceId);
    if (!invoice) throw new AuthServiceError(404, 'NOT_FOUND', 'Invoice not found.');
    if (invoice.status === 'cancelled') {
      throw new AuthServiceError(409, 'INVOICE_CANCELLED', 'Cannot apply a concession to a cancelled invoice.');
    }

    const maxEligible = Math.max(0, invoice.originalAmountPaise - invoice.discountPaise);
    const computedAmountPaise = calculateConcessionAmountPaise({
      concessionType: parsed.concessionType,
      value: parsed.value,
      baseAmountPaise: invoice.originalAmountPaise,
      maxEligiblePaise: maxEligible,
    });
    if (computedAmountPaise <= 0) {
      throw new AuthServiceError(400, 'INVALID_CONCESSION', 'Computed concession amount must be greater than zero.');
    }

    if (parsed.approveImmediately) {
      this.assertPermission(actor, 'approve_concessions');
    }

    const now = this.nowIso();
    const concession: FeeConcessionDTO = {
      id: generateRandomId('conc'),
      schoolId,
      studentId: invoice.studentId,
      studentName: invoice.studentName,
      admissionCode: invoice.admissionCode,
      classDisplayName: invoice.classDisplayName,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      category: parsed.category,
      concessionType: parsed.concessionType,
      value: parsed.value,
      computedAmountPaise,
      reason: parsed.reason,
      status: parsed.approveImmediately ? 'approved' : 'pending',
      requestedByUid: actor.uid,
      requestedByName: actor.displayName,
      ...(parsed.approveImmediately
        ? { approvedByUid: actor.uid, approvedByName: actor.displayName, reviewedAtIso: now }
        : {}),
      createdAtIso: now,
    };

    await this.financeRepo.saveConcession(concession);
    if (parsed.approveImmediately) {
      await this.applyApprovedConcessionToInvoice(actor, invoice, concession, true);
    }

    await this.logAudit(
      actor,
      schoolId,
      'concession',
      parsed.approveImmediately ? 'Created and approved concession' : 'Requested concession',
      `${parsed.category} concession (${formatInrFromPaise(computedAmountPaise)}) on ${invoice.invoiceNumber}.`
    );
    return concession;
  }

  async reviewConcession(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    concessionId: string,
    body: unknown
  ): Promise<FeeConcessionDTO> {
    this.assertPermission(actor, 'approve_concessions');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(concessionReviewSchema, body);
    const existing = await this.financeRepo.getConcession(schoolId, concessionId);
    if (!existing) throw new AuthServiceError(404, 'NOT_FOUND', 'Concession request not found.');
    if (existing.status !== 'pending') {
      throw new AuthServiceError(409, 'ALREADY_REVIEWED', 'This concession request has already been reviewed.');
    }

    const now = this.nowIso();
    const updated: FeeConcessionDTO = {
      ...existing,
      status: parsed.decision === 'approve' ? 'approved' : 'rejected',
      approvedByUid: actor.uid,
      approvedByName: actor.displayName,
      reviewNote: parsed.note,
      reviewedAtIso: now,
    };
    await this.financeRepo.saveConcession(updated);

    if (parsed.decision === 'approve') {
      const inv = await this.financeRepo.getInvoice(schoolId, existing.invoiceId);
      if (inv && inv.status !== 'cancelled') {
        await this.applyApprovedConcessionToInvoice(actor, inv, updated, parsed.notifyParents);
      }
    }

    await this.logAudit(
      actor,
      schoolId,
      'concession',
      parsed.decision === 'approve' ? 'Approved concession' : 'Rejected concession',
      `Concession ${existing.id} (${formatInrFromPaise(existing.computedAmountPaise)}) on ${existing.invoiceNumber} ${updated.status}.`
    );
    return updated;
  }

  private async applyApprovedConcessionToInvoice(
    actor: AuthSessionUser,
    invoice: FeeInvoiceDTO,
    concession: FeeConcessionDTO,
    notifyParents: boolean
  ): Promise<void> {
    const cappedAdd = Math.min(
      concession.computedAmountPaise,
      Math.max(0, invoice.originalAmountPaise - invoice.discountPaise)
    );
    if (cappedAdd <= 0) return;

    const nextDiscount = invoice.discountPaise + cappedAdd;
    const bal = computeInvoiceBalancePaise({ ...invoice, discountPaise: nextDiscount });
    const now = this.nowIso();
    const updated: FeeInvoiceDTO = {
      ...invoice,
      discountPaise: nextDiscount,
      balancePaise: bal.balancePaise,
      status: deriveInvoiceStatus({
        currentStatus: invoice.status,
        balancePaise: bal.balancePaise,
        netPaidPaise: bal.netPaidPaise,
        dueDateIso: invoice.dueDateIso,
        todayIso: this.todayIso(),
      }),
      version: invoice.version + 1,
      updatedAtIso: now,
    };

    const pdfBytes = generateFeeInvoicePdf(updated, await this.getSchoolPdfInfo(invoice.schoolId));
    await this.financeRepo.saveInvoiceWithLedger({
      invoice: updated,
      ledgerEntry: {
        id: generateRandomId('led'),
        schoolId: invoice.schoolId,
        studentId: invoice.studentId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        entryType: 'concession_applied',
        currency: 'INR',
        debitPaise: 0,
        creditPaise: cappedAdd,
        referenceId: concession.id,
        description: `Approved ${concession.category} concession: ${concession.reason}`,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      historyEntry: {
        id: generateRandomId('invh'),
        schoolId: invoice.schoolId,
        invoiceId: invoice.id,
        action: 'concession_applied',
        summary: `Applied approved ${concession.category} concession (${formatInrFromPaise(cappedAdd)}).`,
        deltaPaise: -cappedAdd,
        resultingBalancePaise: bal.balancePaise,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      invoicePdfBytes: pdfBytes,
    });

    if (notifyParents) {
      await this.notifyStudentParentsSafe({
        schoolId: invoice.schoolId,
        studentId: invoice.studentId,
        classId: invoice.classId,
        entityType: 'fee_adjustment',
        entityId: invoice.id,
        dedupeSuffix: `conc_${concession.id}`,
        title: 'Fee concession approved',
        safeBody: 'An approved scholarship or fee concession has been applied in VDA Connect.',
      });
    }
  }

  // =========================================================================
  // Parent Fee Centre (Approved-link gated, single authoritative account)
  // =========================================================================

  async getParentChildFeeSummary(
    actor: AuthSessionUser,
    studentId: string
  ): Promise<ParentFeeAccountSummaryDTO> {
    await this.assertParentLinkedToStudent(actor, studentId);
    const student = await this.authRepo.getStudent(studentId, actor.schoolId);
    if (!student || student.schoolId !== actor.schoolId) {
      throw new AuthServiceError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
    }

    const [settings, allInvoices, payments, receipts, allConcessions] = await Promise.all([
      this.getOrCreateSettings(actor.schoolId),
      this.financeRepo.listInvoices(actor.schoolId, { studentId }),
      this.financeRepo.listPayments(actor.schoolId, { studentId }),
      this.financeRepo.listReceipts(actor.schoolId, { studentId }),
      this.financeRepo.listConcessions(actor.schoolId, { studentId, status: 'approved' }),
    ]);

    const visibleInvoices = allInvoices.filter((inv) => inv.status !== 'draft');
    const today = this.todayIso();

    let totalAssignedPaise = 0;
    let totalDiscountsPaise = 0;
    let totalLateFeesPaise = 0;
    let totalPaidPaise = 0;
    let totalRefundedPaise = 0;
    let totalOutstandingPaise = 0;
    let upcomingPaise = 0;
    let overduePaise = 0;

    for (const inv of visibleInvoices) {
      if (inv.status === 'cancelled') continue;
      totalAssignedPaise += inv.originalAmountPaise + inv.adjustmentDebitPaise;
      totalDiscountsPaise += inv.discountPaise + inv.adjustmentCreditPaise + inv.lateFeeWaivedPaise;
      totalLateFeesPaise += inv.lateFeePaise;
      totalPaidPaise += inv.amountPaidPaise;
      totalRefundedPaise += inv.refundedPaise;
      totalOutstandingPaise += inv.balancePaise;
      if (inv.balancePaise > 0) {
        if (inv.dueDateIso < today || inv.status === 'overdue') {
          overduePaise += inv.balancePaise;
        } else {
          upcomingPaise += inv.balancePaise;
        }
      }
    }

    return {
      student: {
        studentId: student.studentId,
        displayName: student.displayName,
        admissionCode: student.admissionCode,
        classId: student.classId,
        classDisplayName: `${student.className} - ${student.sectionName}`,
        sectionName: student.sectionName,
        academicYear: student.academicYear,
      },
      settings: {
        currency: settings.currency,
        allowPartialPayments: settings.allowPartialPayments,
        minPartialPaymentPaise: settings.minPartialPaymentPaise,
        gatewayProviderName: settings.gatewayProviderName,
        gatewayMode: settings.gatewayMode,
        livePaymentsEnabled: settings.livePaymentsEnabled,
      },
      totals: {
        totalAssignedPaise,
        totalDiscountsPaise,
        totalLateFeesPaise,
        totalPaidPaise,
        totalRefundedPaise,
        totalOutstandingPaise,
        upcomingPaise,
        overduePaise,
      },
      invoices: visibleInvoices,
      payments,
      receipts,
      concessions: allConcessions,
    };
  }

  // =========================================================================
  // Online Payment Orders, Checkout Verification & Webhook Handling
  // =========================================================================

  async createPaymentOrder(
    actor: AuthSessionUser,
    body: unknown
  ): Promise<{
    order: FeePaymentOrderDTO;
    publicKeyId?: string;
    sandboxHint?: { gatewayPaymentId: string; signature: string };
  }> {
    this.assertPermission(actor, 'view_child_fees');
    await this.checkRateLimit(`order:${actor.uid}`, 20, 60_000);

    const parsed = this.parseOrThrow(paymentOrderCreateSchema, body);
    const existingOrder = await this.financeRepo.findPaymentOrderByIdempotencyKey(
      actor.schoolId,
      parsed.idempotencyKey
    );
    if (existingOrder) {
      await this.assertParentLinkedToStudent(actor, existingOrder.studentId);
      return { order: existingOrder };
    }

    const invoice = await this.financeRepo.getInvoice(actor.schoolId, parsed.invoiceId);
    if (!invoice) throw new AuthServiceError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    await this.assertParentLinkedToStudent(actor, invoice.studentId);

    if (invoice.status === 'draft' || invoice.status === 'cancelled' || invoice.status === 'paid') {
      throw new AuthServiceError(409, 'INVOICE_NOT_PAYABLE', 'This invoice is not open for payment.');
    }

    if (this.gateway.mode === 'unconfigured') {
      throw new AuthServiceError(
        503,
        'PAYMENT_GATEWAY_UNCONFIGURED',
        'Online payment gateway is not configured for this environment. Please contact the school accounts office.'
      );
    }

    const settings = await this.getOrCreateSettings(actor.schoolId);
    const validation = validatePaymentAmountPaise({
      requestedPaise: parsed.amountPaise,
      balancePaise: invoice.balancePaise,
      allowPartialPayments: settings.allowPartialPayments,
      minPartialPaymentPaise: settings.minPartialPaymentPaise,
      allowOverpayment: settings.allowOverpayment,
    });
    if (!validation.valid) {
      throw new AuthServiceError(400, 'INVALID_PAYMENT_AMOUNT', validation.reason ?? 'Invalid payment amount.');
    }

    const gwOrder = await this.gateway.createOrder({
      schoolId: actor.schoolId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      amountPaise: parsed.amountPaise,
      currency: 'INR',
      receiptRef: parsed.idempotencyKey,
    });

    const nowMs = this.nowMs();
    const order: FeePaymentOrderDTO = {
      id: generateRandomId('ord'),
      schoolId: actor.schoolId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      studentId: invoice.studentId,
      parentUid: actor.uid,
      currency: 'INR',
      amountPaise: parsed.amountPaise,
      gatewayProvider: gwOrder.providerName,
      gatewayMode: gwOrder.mode,
      gatewayOrderId: gwOrder.gatewayOrderId,
      idempotencyKey: parsed.idempotencyKey,
      status: 'created',
      expiresAtIso: new Date(nowMs + 30 * 60 * 1000).toISOString(),
      createdAtIso: new Date(nowMs).toISOString(),
      updatedAtIso: new Date(nowMs).toISOString(),
    };
    await this.financeRepo.createPaymentOrder(order);

    // Sandbox test helper returns deterministic signed test proof ONLY in explicit sandbox_test mode
    let sandboxHint: { gatewayPaymentId: string; signature: string } | undefined;
    if (this.gateway.mode === 'sandbox_test' && this.gateway.signSandboxPayload) {
      const gatewayPaymentId = `pay_sandbox_${crypto.randomBytes(6).toString('hex')}`;
      sandboxHint = {
        gatewayPaymentId,
        signature: this.gateway.signSandboxPayload(`${gwOrder.gatewayOrderId}|${gatewayPaymentId}`),
      };
    }

    return { order, publicKeyId: gwOrder.publicKeyId, sandboxHint };
  }

  async verifyCheckoutPayment(
    actor: AuthSessionUser,
    body: unknown
  ): Promise<{
    alreadyProcessed: boolean;
    payment: FeePaymentDTO;
    invoice: FeeInvoiceDTO;
    receipt?: FeeReceiptDTO;
  }> {
    this.assertPermission(actor, 'view_child_fees');
    await this.checkRateLimit(`verify:${actor.uid}`, 25, 60_000);

    const parsed = this.parseOrThrow(paymentVerifySchema, body);
    const order = await this.financeRepo.getPaymentOrder(actor.schoolId, parsed.orderId);
    if (!order || order.schoolId !== actor.schoolId) {
      throw new AuthServiceError(404, 'ORDER_NOT_FOUND', 'Payment order not found.');
    }
    await this.assertParentLinkedToStudent(actor, order.studentId);

    if (order.gatewayOrderId !== parsed.gatewayOrderId) {
      throw new AuthServiceError(400, 'ORDER_MISMATCH', 'Payment gateway order reference does not match.');
    }

    const sigOk = this.gateway.verifyCheckoutSignature({
      gatewayOrderId: parsed.gatewayOrderId,
      gatewayPaymentId: parsed.gatewayPaymentId,
      signature: parsed.signature,
    });
    if (!sigOk) {
      throw new AuthServiceError(401, 'INVALID_SIGNATURE', 'Payment signature verification failed.');
    }

    return this.settleVerifiedGatewayPayment({
      schoolId: actor.schoolId,
      order,
      gatewayPaymentId: parsed.gatewayPaymentId,
      method: parsed.method,
      actorUid: actor.uid,
      actorName: actor.displayName,
      actorRole: actor.role,
    });
  }

  /**
   * Server-to-server payment webhook handler with strict raw-body HMAC-SHA256 verification.
   * Never trusts client-reported success; never credits failed or pending events.
   */
  async handlePaymentWebhook(params: {
    rawBody: string;
    signatureHeader: string;
    clientKey: string;
  }): Promise<{ accepted: boolean; outcome: string; duplicate?: boolean }> {
    await this.checkRateLimit(`webhook:${params.clientKey}`, 120, 60_000);

    if (!this.gateway.verifyWebhookSignature(params.rawBody, params.signatureHeader)) {
      throw new AuthServiceError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook HMAC signature verification failed.');
    }

    let payload: {
      eventId?: string;
      event?: string;
      schoolId?: string;
      gatewayOrderId?: string;
      gatewayPaymentId?: string;
      amountPaise?: number;
      currency?: string;
      method?: string;
      failureReason?: string;
    };
    try {
      payload = JSON.parse(params.rawBody);
    } catch {
      throw new AuthServiceError(400, 'INVALID_JSON', 'Malformed webhook payload.');
    }

    const { eventId, event, schoolId, gatewayOrderId, gatewayPaymentId, amountPaise, currency } = payload;
    if (!eventId || !event || !schoolId || !gatewayOrderId) {
      throw new AuthServiceError(400, 'MISSING_WEBHOOK_FIELDS', 'Required webhook fields are missing.');
    }

    if (await this.financeRepo.hasWebhookEvent(schoolId, eventId)) {
      return { accepted: true, outcome: 'duplicate_ignored', duplicate: true };
    }

    const order = await this.financeRepo.findPaymentOrderByGatewayId(schoolId, gatewayOrderId);
    if (!order) {
      throw new AuthServiceError(404, 'ORDER_NOT_FOUND', 'No matching payment order for this webhook.');
    }

    const now = this.nowIso();

    if (currency && currency !== order.currency) {
      await this.financeRepo.recordWebhookEvent(schoolId, eventId, 'currency_mismatch_rejected', now);
      throw new AuthServiceError(400, 'CURRENCY_MISMATCH', 'Webhook currency does not match order currency.');
    }
    if (amountPaise !== undefined && Math.round(amountPaise) !== order.amountPaise) {
      await this.financeRepo.recordWebhookEvent(schoolId, eventId, 'amount_tamper_rejected', now);
      throw new AuthServiceError(400, 'AMOUNT_MISMATCH', 'Webhook amount does not match server order amount.');
    }

    if (event === 'payment.failed') {
      const failedPay: FeePaymentDTO = {
        id: generateRandomId('pay'),
        schoolId,
        orderId: order.id,
        gatewayOrderId,
        gatewayPaymentId: gatewayPaymentId ?? null,
        invoiceId: order.invoiceId,
        invoiceNumber: order.invoiceNumber,
        studentId: order.studentId,
        studentName: 'Verified Student',
        admissionCode: '',
        classId: '',
        classDisplayName: '',
        categoryName: '',
        payerUid: order.parentUid,
        payerName: 'Parent',
        payerRole: 'parent',
        currency: 'INR',
        amountPaise: order.amountPaise,
        refundedPaise: 0,
        method: 'online_gateway',
        status: 'failed',
        gatewayMode: this.gateway.mode,
        transactionRef: gatewayPaymentId ?? gatewayOrderId,
        idempotencyKey: `wh_fail_${eventId}`,
        failureReason: payload.failureReason ?? 'Gateway reported payment failure.',
        createdAtIso: now,
        updatedAtIso: now,
      };
      const inv = await this.financeRepo.getInvoice(schoolId, order.invoiceId);
      if (inv) {
        failedPay.studentName = inv.studentName;
        failedPay.admissionCode = inv.admissionCode;
        failedPay.classId = inv.classId;
        failedPay.classDisplayName = inv.classDisplayName;
        failedPay.categoryName = inv.categoryName;
      }
      await this.financeRepo.saveNonSettledPayment(failedPay);
      await this.financeRepo.updatePaymentOrderStatus(schoolId, order.id, 'failed', now);
      await this.financeRepo.recordWebhookEvent(schoolId, eventId, 'payment_failed_recorded', now);
      return { accepted: true, outcome: 'payment_failed_recorded' };
    }

    if (event === 'payment.pending') {
      const pendingPay: FeePaymentDTO = {
        id: generateRandomId('pay'),
        schoolId,
        orderId: order.id,
        gatewayOrderId,
        gatewayPaymentId: gatewayPaymentId ?? null,
        invoiceId: order.invoiceId,
        invoiceNumber: order.invoiceNumber,
        studentId: order.studentId,
        studentName: '',
        admissionCode: '',
        classId: '',
        classDisplayName: '',
        categoryName: '',
        payerUid: order.parentUid,
        payerName: 'Parent',
        payerRole: 'parent',
        currency: 'INR',
        amountPaise: order.amountPaise,
        refundedPaise: 0,
        method: 'online_gateway',
        status: 'pending',
        gatewayMode: this.gateway.mode,
        transactionRef: gatewayPaymentId ?? gatewayOrderId,
        idempotencyKey: `wh_pend_${eventId}`,
        createdAtIso: now,
        updatedAtIso: now,
      };
      const inv = await this.financeRepo.getInvoice(schoolId, order.invoiceId);
      if (inv) {
        pendingPay.studentName = inv.studentName;
        pendingPay.admissionCode = inv.admissionCode;
        pendingPay.classId = inv.classId;
        pendingPay.classDisplayName = inv.classDisplayName;
        pendingPay.categoryName = inv.categoryName;
      }
      await this.financeRepo.saveNonSettledPayment(pendingPay);
      await this.financeRepo.recordWebhookEvent(schoolId, eventId, 'payment_pending_recorded', now);
      return { accepted: true, outcome: 'payment_pending_recorded' };
    }

    if (event === 'payment.captured') {
      if (!gatewayPaymentId) {
        throw new AuthServiceError(400, 'MISSING_PAYMENT_ID', 'Captured webhook requires gatewayPaymentId.');
      }
      const res = await this.settleVerifiedGatewayPayment({
        schoolId,
        order,
        gatewayPaymentId,
        method: (payload.method as FeePaymentDTO['method']) || 'online_gateway',
        actorUid: order.parentUid,
        actorName: 'Verified Parent (Gateway)',
        actorRole: 'parent',
        webhookEventId: eventId,
      });
      return {
        accepted: true,
        outcome: res.alreadyProcessed ? 'duplicate_ignored' : 'payment_verified_and_receipt_issued',
        duplicate: res.alreadyProcessed,
      };
    }

    await this.financeRepo.recordWebhookEvent(schoolId, eventId, `ignored_${event}`, now);
    return { accepted: true, outcome: `ignored_${event}` };
  }

  private async settleVerifiedGatewayPayment(params: {
    schoolId: string;
    order: FeePaymentOrderDTO;
    gatewayPaymentId: string;
    method: FeePaymentDTO['method'];
    actorUid: string;
    actorName: string;
    actorRole: AuthSessionUser['role'];
    webhookEventId?: string;
  }): Promise<{
    alreadyProcessed: boolean;
    payment: FeePaymentDTO;
    invoice: FeeInvoiceDTO;
    receipt?: FeeReceiptDTO;
  }> {
    const invoice = await this.financeRepo.getInvoice(params.schoolId, params.order.invoiceId);
    if (!invoice) throw new AuthServiceError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');

    const existingPay = await this.financeRepo.findPaymentByGatewayPaymentId(
      params.schoolId,
      params.gatewayPaymentId
    );
    if (existingPay && existingPay.status === 'verified') {
      const rcp = existingPay.receiptId
        ? await this.financeRepo.getReceipt(params.schoolId, existingPay.receiptId)
        : undefined;
      return { alreadyProcessed: true, payment: existingPay, invoice, receipt: rcp ?? undefined };
    }

    const settings = await this.getOrCreateSettings(params.schoolId);
    const schoolPdfInfo = await this.getSchoolPdfInfo(params.schoolId);
    const rcpSeq = await this.financeRepo.nextSequence(params.schoolId, 'receipt');
    const receiptId = generateRandomId('rcp');
    const receiptNumber = this.formatDocNumber(settings.receiptPrefix, rcpSeq);
    const verificationCode = `VDA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const paymentId = generateRandomId('pay');
    const now = this.nowIso();

    const projectedBal = Math.max(0, invoice.balancePaise - params.order.amountPaise);
    const receiptBase = {
      id: receiptId,
      schoolId: params.schoolId,
      receiptNumber,
      verificationCode,
      paymentId,
      transactionRef: params.gatewayPaymentId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      studentId: invoice.studentId,
      studentName: invoice.studentName,
      admissionCode: invoice.admissionCode,
      classDisplayName: invoice.classDisplayName,
      sectionName: invoice.sectionName,
      academicYearLabel: invoice.academicYearLabel,
      categoryName: invoice.categoryName,
      currency: 'INR' as const,
      amountPaidPaise: params.order.amountPaise,
      remainingBalancePaise: projectedBal,
      method: params.method,
      status: 'issued' as const,
      paymentDateIso: now,
      issuedAtIso: now,
      issuedByUid: 'system-ledger',
      issuedByName: 'VDA Connect Verified Ledger',
    };
    const rcpPdfBytes = generateFeeReceiptPdf(receiptBase, schoolPdfInfo);
    const receipt: FeeReceiptDTO = {
      ...receiptBase,
      pdfSha256: crypto.createHash('sha256').update(rcpPdfBytes).digest('hex'),
      pdfSizeBytes: rcpPdfBytes.byteLength,
      downloadPath: `/api/finance/receipts/${receiptId}/download`,
    };

    const payment: FeePaymentDTO = {
      id: paymentId,
      schoolId: params.schoolId,
      orderId: params.order.id,
      gatewayOrderId: params.order.gatewayOrderId,
      gatewayPaymentId: params.gatewayPaymentId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      studentId: invoice.studentId,
      studentName: invoice.studentName,
      admissionCode: invoice.admissionCode,
      classId: invoice.classId,
      classDisplayName: invoice.classDisplayName,
      categoryName: invoice.categoryName,
      payerUid: params.actorUid,
      payerName: params.actorName,
      payerRole: params.actorRole,
      currency: 'INR',
      amountPaise: params.order.amountPaise,
      refundedPaise: 0,
      method: params.method,
      status: 'verified',
      gatewayMode: params.order.gatewayMode,
      transactionRef: params.gatewayPaymentId,
      idempotencyKey: params.order.idempotencyKey,
      receiptId,
      receiptNumber,
      reconciledAtIso: now,
      paidAtIso: now,
      createdAtIso: now,
      updatedAtIso: now,
    };

    const outcome = await this.financeRepo.commitVerifiedPaymentAtomic({
      schoolId: params.schoolId,
      invoiceId: invoice.id,
      orderId: params.order.id,
      payment,
      receipt,
      receiptPdfBytes: rcpPdfBytes,
      invoicePdfBytesFactory: (updatedInv) => generateFeeInvoicePdf(updatedInv, schoolPdfInfo),
      ledgerEntry: {
        id: generateRandomId('led'),
        schoolId: params.schoolId,
        studentId: invoice.studentId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        entryType: 'payment_verified',
        currency: 'INR',
        debitPaise: 0,
        creditPaise: params.order.amountPaise,
        referenceId: paymentId,
        description: `Verified ${params.order.gatewayMode} payment ${params.gatewayPaymentId} (${receiptNumber}).`,
        actorUid: params.actorUid,
        actorName: params.actorName,
        actorRole: params.actorRole,
        createdAtIso: now,
      },
      historyEntry: {
        id: generateRandomId('invh'),
        schoolId: params.schoolId,
        invoiceId: invoice.id,
        action: 'payment_applied',
        summary: `Verified payment of ${formatInrFromPaise(params.order.amountPaise)} (Receipt ${receiptNumber}).`,
        deltaPaise: -params.order.amountPaise,
        resultingBalancePaise: projectedBal,
        actorUid: params.actorUid,
        actorName: params.actorName,
        actorRole: params.actorRole,
        createdAtIso: now,
      },
      webhookEventId: params.webhookEventId,
      todayIso: this.todayIso(),
      nowIso: now,
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    if (!outcome.alreadyProcessed) {
      await this.notifyStudentParentsSafe({
        schoolId: params.schoolId,
        studentId: invoice.studentId,
        classId: invoice.classId,
        entityType: 'receipt',
        entityId: receiptId,
        dedupeSuffix: 'issued',
        title: 'Fee payment received',
        safeBody: 'Your payment has been verified and an official receipt is ready inside VDA Connect.',
      });
    }

    return {
      alreadyProcessed: outcome.alreadyProcessed,
      payment: outcome.payment,
      invoice: outcome.invoice,
      receipt: outcome.receipt,
    };
  }

  // =========================================================================
  // Offline Payments (Cash / Bank Transfer / Cheque / Verified UPI)
  // =========================================================================

  async recordOfflinePayment(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<{
    alreadyProcessed: boolean;
    payment: FeePaymentDTO;
    invoice: FeeInvoiceDTO;
    receipt?: FeeReceiptDTO;
  }> {
    this.assertPermission(actor, 'verify_payments');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(offlinePaymentRecordSchema, body);

    const existing = await this.financeRepo.findPaymentByIdempotencyKey(schoolId, parsed.idempotencyKey);
    if (existing) {
      const inv = await this.financeRepo.getInvoice(schoolId, existing.invoiceId);
      const rcp = existing.receiptId ? await this.financeRepo.getReceipt(schoolId, existing.receiptId) : undefined;
      return { alreadyProcessed: true, payment: existing, invoice: inv!, receipt: rcp ?? undefined };
    }

    const invoice = await this.financeRepo.getInvoice(schoolId, parsed.invoiceId);
    if (!invoice) throw new AuthServiceError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (invoice.status === 'cancelled' || invoice.status === 'draft') {
      throw new AuthServiceError(409, 'INVOICE_NOT_PAYABLE', 'This invoice cannot accept payments.');
    }

    const settings = await this.getOrCreateSettings(schoolId);
    const validation = validatePaymentAmountPaise({
      requestedPaise: parsed.amountPaise,
      balancePaise: invoice.balancePaise,
      allowPartialPayments: settings.allowPartialPayments,
      minPartialPaymentPaise: settings.minPartialPaymentPaise,
      allowOverpayment: settings.allowOverpayment,
    });
    if (!validation.valid) {
      throw new AuthServiceError(400, 'INVALID_PAYMENT_AMOUNT', validation.reason ?? 'Invalid payment amount.');
    }

    const schoolPdfInfo = await this.getSchoolPdfInfo(schoolId);
    const rcpSeq = await this.financeRepo.nextSequence(schoolId, 'receipt');
    const receiptId = generateRandomId('rcp');
    const receiptNumber = this.formatDocNumber(settings.receiptPrefix, rcpSeq);
    const verificationCode = `VDA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const paymentId = generateRandomId('pay');
    const now = this.nowIso();
    const paidAtIso = parsed.paidAtIso && !Number.isNaN(Date.parse(parsed.paidAtIso)) ? parsed.paidAtIso : now;
    const projectedBal = Math.max(0, invoice.balancePaise - parsed.amountPaise);

    const receiptBase = {
      id: receiptId,
      schoolId,
      receiptNumber,
      verificationCode,
      paymentId,
      transactionRef: parsed.transactionRef,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      studentId: invoice.studentId,
      studentName: invoice.studentName,
      admissionCode: invoice.admissionCode,
      classDisplayName: invoice.classDisplayName,
      sectionName: invoice.sectionName,
      academicYearLabel: invoice.academicYearLabel,
      categoryName: invoice.categoryName,
      currency: 'INR' as const,
      amountPaidPaise: parsed.amountPaise,
      remainingBalancePaise: projectedBal,
      method: parsed.method,
      status: 'issued' as const,
      paymentDateIso: paidAtIso,
      issuedAtIso: now,
      issuedByUid: actor.uid,
      issuedByName: actor.displayName,
    };
    const rcpPdfBytes = generateFeeReceiptPdf(receiptBase, schoolPdfInfo);
    const receipt: FeeReceiptDTO = {
      ...receiptBase,
      pdfSha256: crypto.createHash('sha256').update(rcpPdfBytes).digest('hex'),
      pdfSizeBytes: rcpPdfBytes.byteLength,
      downloadPath: `/api/finance/receipts/${receiptId}/download`,
    };

    const payment: FeePaymentDTO = {
      id: paymentId,
      schoolId,
      orderId: null,
      gatewayOrderId: null,
      gatewayPaymentId: null,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      studentId: invoice.studentId,
      studentName: invoice.studentName,
      admissionCode: invoice.admissionCode,
      classId: invoice.classId,
      classDisplayName: invoice.classDisplayName,
      categoryName: invoice.categoryName,
      payerUid: actor.uid,
      payerName: actor.displayName,
      payerRole: actor.role,
      currency: 'INR',
      amountPaise: parsed.amountPaise,
      refundedPaise: 0,
      method: parsed.method,
      status: 'verified',
      gatewayMode: settings.gatewayMode,
      transactionRef: parsed.transactionRef,
      idempotencyKey: parsed.idempotencyKey,
      receiptId,
      receiptNumber,
      reconciledAtIso: now,
      paidAtIso,
      createdAtIso: now,
      updatedAtIso: now,
    };

    const outcome = await this.financeRepo.commitVerifiedPaymentAtomic({
      schoolId,
      invoiceId: invoice.id,
      payment,
      receipt,
      receiptPdfBytes: rcpPdfBytes,
      invoicePdfBytesFactory: (updatedInv) => generateFeeInvoicePdf(updatedInv, schoolPdfInfo),
      ledgerEntry: {
        id: generateRandomId('led'),
        schoolId,
        studentId: invoice.studentId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        entryType: 'payment_verified',
        currency: 'INR',
        debitPaise: 0,
        creditPaise: parsed.amountPaise,
        referenceId: paymentId,
        description: `Verified ${parsed.method} payment Ref ${parsed.transactionRef} (${receiptNumber}).`,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      historyEntry: {
        id: generateRandomId('invh'),
        schoolId,
        invoiceId: invoice.id,
        action: 'payment_applied',
        summary: `Recorded ${parsed.method} payment of ${formatInrFromPaise(parsed.amountPaise)} (Receipt ${receiptNumber}).`,
        deltaPaise: -parsed.amountPaise,
        resultingBalancePaise: projectedBal,
        actorUid: actor.uid,
        actorName: actor.displayName,
        actorRole: actor.role,
        createdAtIso: now,
      },
      todayIso: this.todayIso(),
      nowIso: now,
    });

    if (!outcome.ok) {
      throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
    }

    if (parsed.notifyParents && !outcome.alreadyProcessed) {
      await this.notifyStudentParentsSafe({
        schoolId,
        studentId: invoice.studentId,
        classId: invoice.classId,
        entityType: 'receipt',
        entityId: receiptId,
        dedupeSuffix: 'issued',
        title: 'Fee payment received',
        safeBody: 'Your payment has been recorded and an official receipt is ready in VDA Connect.',
      });
    }

    await this.logAudit(
      actor,
      schoolId,
      'payment',
      'Recorded offline verified payment',
      `${invoice.invoiceNumber} — ${formatInrFromPaise(parsed.amountPaise)} via ${parsed.method} (Ref ${parsed.transactionRef}).`
    );

    return {
      alreadyProcessed: outcome.alreadyProcessed,
      payment: outcome.payment,
      invoice: outcome.invoice,
      receipt: outcome.receipt,
    };
  }

  async listAdminPayments(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    filters?: { status?: FeePaymentDTO['status']; invoiceId?: string }
  ): Promise<FeePaymentDTO[]> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.financeRepo.listPayments(schoolId, filters);
  }

  // =========================================================================
  // Refunds & Reversals (Preserves original payment & receipt immutability!)
  // =========================================================================

  async listRefunds(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    status?: string
  ): Promise<FeeRefundRequestDTO[]> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.financeRepo.listRefunds(schoolId, { status });
  }

  async createRefundRequest(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    body: unknown
  ): Promise<FeeRefundRequestDTO> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(refundRequestCreateSchema, body);
    const payment = await this.financeRepo.getPayment(schoolId, parsed.paymentId);
    if (!payment) throw new AuthServiceError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
    if (payment.status !== 'verified' && payment.status !== 'partially_refunded') {
      throw new AuthServiceError(409, 'PAYMENT_NOT_REFUNDABLE', 'Only verified payments can be refunded.');
    }
    const remaining = payment.amountPaise - payment.refundedPaise;
    if (parsed.requestedAmountPaise > remaining) {
      throw new AuthServiceError(
        400,
        'REFUND_EXCEEDS_PAID',
        `Refund cannot exceed remaining refundable amount (${formatInrFromPaise(remaining)}).`
      );
    }

    const now = this.nowIso();
    const refund: FeeRefundRequestDTO = {
      id: generateRandomId('rfnd'),
      schoolId,
      paymentId: payment.id,
      transactionRef: payment.transactionRef,
      invoiceId: payment.invoiceId,
      invoiceNumber: payment.invoiceNumber,
      studentId: payment.studentId,
      studentName: payment.studentName,
      classDisplayName: payment.classDisplayName,
      currency: 'INR',
      originalPaidPaise: payment.amountPaise,
      requestedAmountPaise: parsed.requestedAmountPaise,
      reason: parsed.reason,
      status: 'requested',
      gatewayMode: payment.gatewayMode,
      requestedByUid: actor.uid,
      requestedByName: actor.displayName,
      createdAtIso: now,
      updatedAtIso: now,
    };
    await this.financeRepo.saveRefund(refund);
    await this.logAudit(
      actor,
      schoolId,
      'refund',
      'Created refund request',
      `Requested refund of ${formatInrFromPaise(parsed.requestedAmountPaise)} on ${payment.transactionRef}.`
    );
    return refund;
  }

  async reviewRefundRequest(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    refundId: string,
    body: unknown
  ): Promise<FeeRefundRequestDTO> {
    // Only school_admin / super_admin may approve, reject, or finalize refunds
    this.assertPermission(actor, 'approve_refunds');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const parsed = this.parseOrThrow(refundReviewSchema, body);
    const existing = await this.financeRepo.getRefund(schoolId, refundId);
    if (!existing) throw new AuthServiceError(404, 'NOT_FOUND', 'Refund request not found.');

    const targetStatus =
      parsed.decision === 'approve'
        ? 'approved'
        : parsed.decision === 'reject'
        ? 'rejected'
        : parsed.decision === 'complete'
        ? 'completed'
        : 'failed';

    if (!canTransitionRefundStatus(existing.status, targetStatus)) {
      throw new AuthServiceError(
        409,
        'INVALID_REFUND_TRANSITION',
        `Cannot transition refund from "${existing.status}" to "${targetStatus}".`
      );
    }

    const now = this.nowIso();
    const updated: FeeRefundRequestDTO = {
      ...existing,
      status: targetStatus,
      reviewedByUid: actor.uid,
      reviewedByName: actor.displayName,
      reviewNote: parsed.note ?? existing.reviewNote,
      gatewayRefundId: parsed.gatewayRefundId ?? existing.gatewayRefundId,
      updatedAtIso: now,
    };

    if (targetStatus === 'completed') {
      const payment = await this.financeRepo.getPayment(schoolId, existing.paymentId);
      if (payment?.gatewayPaymentId && !updated.gatewayRefundId) {
        const gwRes = await this.gateway.initiateRefund({
          gatewayPaymentId: payment.gatewayPaymentId,
          amountPaise: existing.requestedAmountPaise,
          reason: existing.reason,
          idempotencyKey: `refund_${existing.id}`,
        });
        updated.gatewayRefundId = gwRes.gatewayRefundId;
      }
      updated.completedAtIso = now;
      const schoolPdfInfo = await this.getSchoolPdfInfo(schoolId);
      const outcome = await this.financeRepo.completeRefundAtomic({
        schoolId,
        refund: updated,
        ledgerEntry: {
          id: generateRandomId('led'),
          schoolId,
          studentId: existing.studentId,
          invoiceId: existing.invoiceId,
          invoiceNumber: existing.invoiceNumber,
          entryType: 'refund_completed',
          currency: 'INR',
          debitPaise: existing.requestedAmountPaise,
          creditPaise: 0,
          referenceId: existing.id,
          description: `Completed refund ${updated.gatewayRefundId ?? existing.id}: ${existing.reason}`,
          actorUid: actor.uid,
          actorName: actor.displayName,
          actorRole: actor.role,
          createdAtIso: now,
        },
        historyEntry: {
          id: generateRandomId('invh'),
          schoolId,
          invoiceId: existing.invoiceId,
          action: 'refund_reversed',
          summary: `Completed refund of ${formatInrFromPaise(existing.requestedAmountPaise)} (${existing.reason}).`,
          deltaPaise: existing.requestedAmountPaise,
          resultingBalancePaise: 0, // overwritten inside transaction
          actorUid: actor.uid,
          actorName: actor.displayName,
          actorRole: actor.role,
          createdAtIso: now,
        },
        invoicePdfBytesFactory: (inv) => generateFeeInvoicePdf(inv, schoolPdfInfo),
        todayIso: this.todayIso(),
        nowIso: now,
      });

      if (!outcome.ok) {
        throw new AuthServiceError(outcome.statusCode, outcome.code, outcome.message);
      }

      if (parsed.notifyParents) {
        await this.notifyStudentParentsSafe({
          schoolId,
          studentId: existing.studentId,
          entityType: 'refund',
          entityId: existing.id,
          dedupeSuffix: 'completed',
          title: 'Fee refund update',
          safeBody: 'A refund update has been posted to your fee ledger in VDA Connect.',
        });
      }
    } else {
      await this.financeRepo.saveRefund(updated);
    }

    await this.logAudit(
      actor,
      schoolId,
      'refund',
      `Refund ${targetStatus}`,
      `Refund ${existing.id} (${formatInrFromPaise(existing.requestedAmountPaise)}) on ${existing.invoiceNumber} marked ${targetStatus}.`
    );
    return updated;
  }

  // =========================================================================
  // Receipts, PDF Downloads & Minimal Non-PII Verification
  // =========================================================================

  async listAdminReceipts(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined
  ): Promise<FeeReceiptDTO[]> {
    this.assertPermission(actor, 'manage_fees');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    return this.financeRepo.listReceipts(schoolId);
  }

  async downloadInvoicePdf(
    actor: AuthSessionUser,
    invoiceId: string
  ): Promise<{ fileName: string; bytes: Buffer }> {
    const invoice = await this.financeRepo.getInvoice(actor.schoolId, invoiceId);
    if (!invoice) {
      throw new AuthServiceError(404, 'NOT_FOUND', 'Invoice not found.');
    }
    if (actor.role === 'parent') {
      await this.assertParentLinkedToStudent(actor, invoice.studentId);
      if (invoice.status === 'draft') {
        throw new AuthServiceError(404, 'NOT_FOUND', 'Invoice not found.');
      }
    } else {
      this.assertPermission(actor, 'manage_fees');
    }

    let bytes = await this.financeRepo.getInvoicePdfBlob(actor.schoolId, invoiceId);
    if (!bytes) {
      bytes = generateFeeInvoicePdf(invoice, await this.getSchoolPdfInfo(actor.schoolId));
    }
    return {
      fileName: `${invoice.invoiceNumber}.pdf`,
      bytes,
    };
  }

  async downloadReceiptPdf(
    actor: AuthSessionUser,
    receiptId: string
  ): Promise<{ fileName: string; bytes: Buffer }> {
    const receipt = await this.financeRepo.getReceipt(actor.schoolId, receiptId);
    if (!receipt) {
      throw new AuthServiceError(404, 'NOT_FOUND', 'Receipt not found.');
    }
    if (actor.role === 'parent') {
      await this.assertParentLinkedToStudent(actor, receipt.studentId);
    } else {
      this.assertPermission(actor, 'manage_fees');
    }

    let bytes = await this.financeRepo.getReceiptPdfBlob(actor.schoolId, receiptId);
    if (!bytes) {
      bytes = generateFeeReceiptPdf(receipt, await this.getSchoolPdfInfo(actor.schoolId));
    }
    return {
      fileName: `${receipt.receiptNumber}.pdf`,
      bytes,
    };
  }

  async verifyReceiptByCode(
    schoolId: string,
    code: string,
    clientKey: string
  ): Promise<{
    verified: boolean;
    receiptNumber?: string;
    invoiceNumber?: string;
    issuedAtIso?: string;
    amountPaidPaise?: number;
    currency?: 'INR';
    status?: FeeReceiptDTO['status'];
  }> {
    await this.checkRateLimit(`verify-rcp:${clientKey}`, 30, 60_000);
    if (!code || code.trim().length < 6) {
      return { verified: false };
    }
    const receipt = await this.financeRepo.findReceiptByVerificationCode(schoolId, code);
    if (!receipt) return { verified: false };
    // Minimal non-PII confirmation: intentionally omits student name, parent info & admission ID.
    return {
      verified: true,
      receiptNumber: receipt.receiptNumber,
      invoiceNumber: receipt.invoiceNumber,
      issuedAtIso: receipt.issuedAtIso,
      amountPaidPaise: receipt.amountPaidPaise,
      currency: receipt.currency,
      status: receipt.status,
    };
  }

  // =========================================================================
  // Admin Financial Overview & 9 Real-Data Reports + Formula-Safe CSV
  // =========================================================================

  async getAdminOverview(
    actor: AuthSessionUser,
    requestedSchoolId?: string
  ): Promise<AdminFinanceOverviewDTO> {
    this.assertPermission(actor, 'view_finance_reports');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const [invoices, payments, concessions, refunds] = await Promise.all([
      this.financeRepo.listInvoices(schoolId),
      this.financeRepo.listPayments(schoolId),
      this.financeRepo.listConcessions(schoolId, { status: 'pending' }),
      this.financeRepo.listRefunds(schoolId, { status: 'requested' }),
    ]);

    const invoiceCounts: Record<InvoiceStatus, number> = {
      draft: 0,
      issued: 0,
      partially_paid: 0,
      paid: 0,
      overdue: 0,
      cancelled: 0,
      adjusted: 0,
    };

    let totalAssignedPaise = 0;
    let totalVerifiedCollectedPaise = 0;
    let totalOutstandingPaise = 0;
    let totalOverduePaise = 0;
    let totalDiscountsPaise = 0;
    let totalLateFeesPaise = 0;
    let totalRefundedPaise = 0;
    const today = this.todayIso();

    const byClass = new Map<string, { classId: string; classDisplayName: string; assignedPaise: number; collectedPaise: number; outstandingPaise: number }>();

    for (const inv of invoices) {
      invoiceCounts[inv.status] = (invoiceCounts[inv.status] ?? 0) + 1;
      if (inv.status === 'cancelled' || inv.status === 'draft') continue;
      totalAssignedPaise += inv.originalAmountPaise + inv.adjustmentDebitPaise;
      totalDiscountsPaise += inv.discountPaise + inv.adjustmentCreditPaise + inv.lateFeeWaivedPaise;
      totalLateFeesPaise += inv.lateFeePaise;
      totalOutstandingPaise += inv.balancePaise;
      totalRefundedPaise += inv.refundedPaise;
      if (inv.balancePaise > 0 && (inv.dueDateIso < today || inv.status === 'overdue')) {
        totalOverduePaise += inv.balancePaise;
      }

      const clsAgg = byClass.get(inv.classId) ?? {
        classId: inv.classId,
        classDisplayName: inv.classDisplayName,
        assignedPaise: 0,
        collectedPaise: 0,
        outstandingPaise: 0,
      };
      clsAgg.assignedPaise += inv.originalAmountPaise + inv.adjustmentDebitPaise;
      clsAgg.collectedPaise += Math.max(0, inv.amountPaidPaise - inv.refundedPaise);
      clsAgg.outstandingPaise += inv.balancePaise;
      byClass.set(inv.classId, clsAgg);
    }

    const monthlyMap = new Map<string, number>();
    let pendingVerificationsCount = 0;
    let failedPaymentsCount = 0;
    for (const p of payments) {
      if (p.status === 'pending' || p.status === 'created') pendingVerificationsCount += 1;
      if (p.status === 'failed') failedPaymentsCount += 1;
      if (p.status === 'verified' || p.status === 'partially_refunded' || p.status === 'refunded') {
        const net = Math.max(0, p.amountPaise - p.refundedPaise);
        totalVerifiedCollectedPaise += net;
        const ym = (p.paidAtIso ?? p.createdAtIso).slice(0, 7);
        monthlyMap.set(ym, (monthlyMap.get(ym) ?? 0) + net);
      }
    }

    const monthlyTrend = Array.from(monthlyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, collectedPaise]) => ({
        month,
        collectedPaise,
        collectedInr: Math.round(collectedPaise) / 100,
      }));

    return {
      currency: 'INR',
      totalAssignedPaise,
      totalVerifiedCollectedPaise,
      totalOutstandingPaise,
      totalOverduePaise,
      totalDiscountsPaise,
      totalLateFeesPaise,
      totalRefundedPaise,
      invoiceCounts,
      pendingVerificationsCount,
      failedPaymentsCount,
      pendingConcessionsCount: concessions.length,
      pendingRefundsCount: refunds.length,
      monthlyTrend,
      classWiseCollection: Array.from(byClass.values()).sort((a, b) =>
        a.classDisplayName.localeCompare(b.classDisplayName)
      ),
    };
  }

  async generateReport(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    reportType: FinanceReportType
  ): Promise<FinanceReportDTO> {
    this.assertPermission(actor, 'view_finance_reports');
    const schoolId = this.resolveSchoolScope(actor, requestedSchoolId);
    const [invoices, payments, concessions, refunds] = await Promise.all([
      this.financeRepo.listInvoices(schoolId),
      this.financeRepo.listPayments(schoolId),
      this.financeRepo.listConcessions(schoolId),
      this.financeRepo.listRefunds(schoolId),
    ]);
    const now = this.nowIso();
    const today = this.todayIso();

    if (reportType === 'daily_collection' || reportType === 'monthly_collection') {
      const sliceLen = reportType === 'daily_collection' ? 10 : 7;
      const bucket = new Map<string, { count: number; totalPaise: number }>();
      for (const p of payments) {
        if (p.status !== 'verified' && p.status !== 'partially_refunded' && p.status !== 'refunded') continue;
        const key = (p.paidAtIso ?? p.createdAtIso).slice(0, sliceLen);
        const cur = bucket.get(key) ?? { count: 0, totalPaise: 0 };
        cur.count += 1;
        cur.totalPaise += Math.max(0, p.amountPaise - p.refundedPaise);
        bucket.set(key, cur);
      }
      const rows = Array.from(bucket.entries())
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([period, v]) => ({
          period,
          transactions: v.count,
          collectedInr: (v.totalPaise / 100).toFixed(2),
        }));
      const totalPaise = Array.from(bucket.values()).reduce((s, v) => s + v.totalPaise, 0);
      return {
        type: reportType,
        generatedAtIso: now,
        currency: 'INR',
        columns: ['period', 'transactions', 'collectedInr'],
        rows,
        totals: { totalCollectedInr: (totalPaise / 100).toFixed(2) },
      };
    }

    if (reportType === 'class_wise_collection') {
      const map = new Map<string, { classDisplayName: string; assignedPaise: number; collectedPaise: number; balancePaise: number }>();
      for (const inv of invoices) {
        if (inv.status === 'draft' || inv.status === 'cancelled') continue;
        const cur = map.get(inv.classId) ?? { classDisplayName: inv.classDisplayName, assignedPaise: 0, collectedPaise: 0, balancePaise: 0 };
        cur.assignedPaise += inv.originalAmountPaise + inv.adjustmentDebitPaise;
        cur.collectedPaise += Math.max(0, inv.amountPaidPaise - inv.refundedPaise);
        cur.balancePaise += inv.balancePaise;
        map.set(inv.classId, cur);
      }
      const rows = Array.from(map.values()).map((c) => ({
        class: c.classDisplayName,
        assignedInr: (c.assignedPaise / 100).toFixed(2),
        collectedInr: (c.collectedPaise / 100).toFixed(2),
        outstandingInr: (c.balancePaise / 100).toFixed(2),
      }));
      return {
        type: reportType,
        generatedAtIso: now,
        currency: 'INR',
        columns: ['class', 'assignedInr', 'collectedInr', 'outstandingInr'],
        rows,
        totals: { classes: rows.length },
      };
    }

    if (reportType === 'student_outstanding') {
      const rows = invoices
        .filter((inv) => inv.status !== 'draft' && inv.status !== 'cancelled' && inv.balancePaise > 0)
        .map((inv) => ({
          invoiceNumber: inv.invoiceNumber,
          studentName: inv.studentName,
          admissionCode: inv.admissionCode,
          class: inv.classDisplayName,
          dueDate: inv.dueDateIso,
          outstandingInr: (inv.balancePaise / 100).toFixed(2),
          status: inv.status,
        }));
      const totalOut = invoices
        .filter((inv) => inv.status !== 'draft' && inv.status !== 'cancelled')
        .reduce((s, inv) => s + inv.balancePaise, 0);
      return {
        type: reportType,
        generatedAtIso: now,
        currency: 'INR',
        columns: ['invoiceNumber', 'studentName', 'admissionCode', 'class', 'dueDate', 'outstandingInr', 'status'],
        rows,
        totals: { totalOutstandingInr: (totalOut / 100).toFixed(2), openInvoices: rows.length },
      };
    }

    if (reportType === 'fee_category') {
      const map = new Map<string, { category: string; invoices: number; billedPaise: number; collectedPaise: number }>();
      for (const inv of invoices) {
        if (inv.status === 'draft' || inv.status === 'cancelled') continue;
        const cur = map.get(inv.categoryId) ?? { category: inv.categoryName, invoices: 0, billedPaise: 0, collectedPaise: 0 };
        cur.invoices += 1;
        cur.billedPaise += inv.originalAmountPaise;
        cur.collectedPaise += Math.max(0, inv.amountPaidPaise - inv.refundedPaise);
        map.set(inv.categoryId, cur);
      }
      return {
        type: reportType,
        generatedAtIso: now,
        currency: 'INR',
        columns: ['category', 'invoices', 'billedInr', 'collectedInr'],
        rows: Array.from(map.values()).map((c) => ({
          category: c.category,
          invoices: c.invoices,
          billedInr: (c.billedPaise / 100).toFixed(2),
          collectedInr: (c.collectedPaise / 100).toFixed(2),
        })),
        totals: { categories: map.size },
      };
    }

    if (reportType === 'overdue') {
      const rows = invoices
        .filter((inv) => inv.status !== 'draft' && inv.status !== 'cancelled' && inv.balancePaise > 0 && (inv.dueDateIso < today || inv.status === 'overdue'))
        .map((inv) => ({
          invoiceNumber: inv.invoiceNumber,
          studentName: inv.studentName,
          class: inv.classDisplayName,
          dueDate: inv.dueDateIso,
          lateFeeInr: (inv.lateFeePaise / 100).toFixed(2),
          balanceInr: (inv.balancePaise / 100).toFixed(2),
        }));
      return {
        type: reportType,
        generatedAtIso: now,
        currency: 'INR',
        columns: ['invoiceNumber', 'studentName', 'class', 'dueDate', 'lateFeeInr', 'balanceInr'],
        rows,
        totals: { overdueCount: rows.length },
      };
    }

    if (reportType === 'concessions') {
      const rows = concessions.map((c) => ({
        invoiceNumber: c.invoiceNumber,
        studentName: c.studentName,
        category: c.category,
        type: c.concessionType,
        amountInr: (c.computedAmountPaise / 100).toFixed(2),
        status: c.status,
      }));
      return {
        type: reportType,
        generatedAtIso: now,
        currency: 'INR',
        columns: ['invoiceNumber', 'studentName', 'category', 'type', 'amountInr', 'status'],
        rows,
        totals: { totalRequests: rows.length },
      };
    }

    if (reportType === 'refunds') {
      const rows = refunds.map((r) => ({
        invoiceNumber: r.invoiceNumber,
        studentName: r.studentName,
        transactionRef: r.transactionRef,
        amountInr: (r.requestedAmountPaise / 100).toFixed(2),
        status: r.status,
        reason: r.reason,
      }));
      return {
        type: reportType,
        generatedAtIso: now,
        currency: 'INR',
        columns: ['invoiceNumber', 'studentName', 'transactionRef', 'amountInr', 'status', 'reason'],
        rows,
        totals: { totalRefunds: rows.length },
      };
    }

    // reconciliation
    const rows = payments.map((p) => ({
      transactionRef: p.transactionRef,
      invoiceNumber: p.invoiceNumber,
      method: p.method,
      status: p.status,
      gatewayMode: p.gatewayMode,
      amountInr: (p.amountPaise / 100).toFixed(2),
      refundedInr: (p.refundedPaise / 100).toFixed(2),
      receiptNumber: p.receiptNumber ?? '',
    }));
    return {
      type: 'reconciliation',
      generatedAtIso: now,
      currency: 'INR',
      columns: ['transactionRef', 'invoiceNumber', 'method', 'status', 'gatewayMode', 'amountInr', 'refundedInr', 'receiptNumber'],
      rows,
      totals: { totalPayments: rows.length },
    };
  }

  async exportReportCsv(
    actor: AuthSessionUser,
    requestedSchoolId: string | undefined,
    reportType: FinanceReportType
  ): Promise<{ fileName: string; csv: string }> {
    const report = await this.generateReport(actor, requestedSchoolId, reportType);
    const header = report.columns.map(toSafeCsvCell).join(',');
    const bodyLines = report.rows.map((row) => report.columns.map((col) => toSafeCsvCell(row[col])).join(','));
    return {
      fileName: `vda-finance-${reportType}-${this.todayIso()}.csv`,
      csv: [header, ...bodyLines].join('\r\n'),
    };
  }
}
