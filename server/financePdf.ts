import type { FeeInvoiceDTO, FeeReceiptDTO } from '../packages/types';
import { formatAsciiInrFromPaise } from '../packages/business-logic';

/**
 * VDA Connect — Zero-Dependency Pure Server-Side Invoice & Digital Receipt PDF Generator (Phase 3D)
 *
 * Emits crisp, standards-compliant PDF 1.4 documents in built-in Helvetica / Helvetica-Bold fonts
 * with zero native dependencies or external network calls.
 */

function toSafePdfText(input: string): string {
  return input
    .replace(/\u20B9/g, 'INR ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .trim();
}

function buildPdfFromOps(ops: string[], width = 595, height = 842): Buffer {
  const stream = ops.join('\n');
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

export interface FinancePdfSchoolInfo {
  name: string;
  location?: string;
  contactEmail?: string;
  contactPhone?: string;
}

export function generateFeeInvoicePdf(
  invoice: Omit<FeeInvoiceDTO, 'downloadPath'>,
  school: FinancePdfSchoolInfo
): Buffer {
  const W = 595;
  const H = 842;
  const M = 42;
  const ops: string[] = [];

  const rect = (x: number, y: number, w: number, h: number, fillRgb: string, strokeRgb?: string) => {
    ops.push(`${fillRgb} rg`);
    if (strokeRgb) {
      ops.push(`${strokeRgb} RG 0.75 w ${x} ${y} ${w} ${h} re B`);
    } else {
      ops.push(`${x} ${y} ${w} ${h} re f`);
    }
  };
  const line = (x1: number, y1: number, x2: number, y2: number, strokeRgb = '0.82 0.85 0.90') => {
    ops.push(`${strokeRgb} RG 0.6 w ${x1} ${y1} m ${x2} ${y2} l S`);
  };
  const text = (str: string, x: number, y: number, size: number, bold = false, rgb = '0.07 0.12 0.22') => {
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb} rg 1 0 0 1 ${x} ${y} Tm (${toSafePdfText(str)}) Tj ET`);
  };

  // Navy Header
  rect(0, H - 106, W, 106, '0.06 0.18 0.35');
  rect(0, H - 110, W, 4, '0.18 0.45 0.82');
  text(school.name.toUpperCase(), M, H - 44, 16, true, '1 1 1');
  text(school.location || 'Official Fee Invoice', M, H - 64, 9.5, false, '0.82 0.88 0.96');
  text(`FEE INVOICE  |  ${invoice.invoiceNumber}`, M, H - 88, 10.5, true, '0.95 0.98 1');

  const statusColor =
    invoice.status === 'paid'
      ? '0.11 0.52 0.33'
      : invoice.status === 'overdue' || invoice.status === 'cancelled'
      ? '0.70 0.16 0.16'
      : '0.18 0.45 0.82';
  rect(W - M - 130, H - 54, 130, 22, statusColor);
  text(invoice.status.replace('_', ' ').toUpperCase(), W - M - 118, H - 46, 8.5, true, '1 1 1');

  // Student & Invoice Meta Box
  let y = H - 136;
  rect(M, y - 82, W - M * 2, 86, '0.96 0.97 0.99', '0.82 0.86 0.92');
  text('BILLED TO', M + 14, y - 14, 8, true, '0.18 0.35 0.62');
  text(invoice.studentName, M + 14, y - 32, 11, true);
  text(`Admission ID: ${invoice.admissionCode}`, M + 14, y - 48, 9);
  text(`Class: ${invoice.classDisplayName}`, M + 14, y - 64, 9);

  text('INVOICE DETAILS', M + 300, y - 14, 8, true, '0.18 0.35 0.62');
  text(`Academic Year: ${invoice.academicYearLabel}`, M + 300, y - 32, 9);
  text(`Issue Date: ${invoice.issueDateIso}`, M + 300, y - 48, 9);
  text(`Due Date: ${invoice.dueDateIso}`, M + 300, y - 64, 9, true);

  y -= 112;

  // Line Item Breakdown Table
  rect(M, y - 22, W - M * 2, 24, '0.09 0.24 0.46');
  text('DESCRIPTION', M + 12, y - 14, 8.5, true, '1 1 1');
  text('AMOUNT', W - M - 110, y - 14, 8.5, true, '1 1 1');
  y -= 24;

  const drawRow = (label: string, val: string, bold = false, rgb = '0.07 0.12 0.22') => {
    rect(M, y - 22, W - M * 2, 22, bold ? '0.95 0.97 1' : '1 1 1', '0.85 0.88 0.92');
    text(label, M + 12, y - 14, 9, bold, rgb);
    text(val, W - M - 120, y - 14, 9, bold, rgb);
    y -= 22;
  };

  drawRow(`${invoice.categoryName} - ${invoice.title}${invoice.instalmentLabel ? ` (${invoice.instalmentLabel})` : ''}`, formatAsciiInrFromPaise(invoice.originalAmountPaise));
  if (invoice.discountPaise > 0) {
    drawRow('Approved Discounts / Concessions', `- ${formatAsciiInrFromPaise(invoice.discountPaise)}`, false, '0.09 0.48 0.28');
  }
  if (invoice.lateFeePaise > 0) {
    drawRow('Late Fee Charges Applied', formatAsciiInrFromPaise(invoice.lateFeePaise), false, '0.70 0.16 0.16');
  }
  if (invoice.lateFeeWaivedPaise > 0) {
    drawRow('Late Fee Waived', `- ${formatAsciiInrFromPaise(invoice.lateFeeWaivedPaise)}`, false, '0.09 0.48 0.28');
  }
  if (invoice.adjustmentDebitPaise > 0) {
    drawRow('Authorized Debit Adjustment', formatAsciiInrFromPaise(invoice.adjustmentDebitPaise));
  }
  if (invoice.adjustmentCreditPaise > 0) {
    drawRow('Authorized Credit Adjustment', `- ${formatAsciiInrFromPaise(invoice.adjustmentCreditPaise)}`, false, '0.09 0.48 0.28');
  }
  drawRow('Total Verified Payments Received', `- ${formatAsciiInrFromPaise(invoice.amountPaidPaise)}`, false, '0.09 0.48 0.28');
  if (invoice.refundedPaise > 0) {
    drawRow('Completed Refunds / Reversals', formatAsciiInrFromPaise(invoice.refundedPaise), false, '0.58 0.38 0.08');
  }
  drawRow('REMAINING BALANCE DUE', formatAsciiInrFromPaise(invoice.balancePaise), true, '0.06 0.18 0.35');

  if (invoice.cancelReason) {
    y -= 20;
    text(`Cancellation Reason: ${invoice.cancelReason}`, M, y, 8.5, true, '0.70 0.16 0.16');
  }

  // Footer
  line(M, 74, W - M, 74);
  text(`Invoice ID: ${invoice.id}  |  Version: v${invoice.version}  |  Currency: INR`, M, 58, 7.5, false, '0.42 0.46 0.54');
  text('Official computer-generated invoice from VDA Connect. Payment status reflects server-verified ledger records only.', M, 44, 7.2, false, '0.50 0.55 0.62');
  if (school.contactEmail || school.contactPhone) {
    text([school.contactEmail, school.contactPhone].filter(Boolean).join('  |  '), M, 30, 7.2, false, '0.50 0.55 0.62');
  }

  return buildPdfFromOps(ops, W, H);
}

export function generateFeeReceiptPdf(
  receipt: Omit<FeeReceiptDTO, 'pdfSha256' | 'pdfSizeBytes' | 'downloadPath'>,
  school: FinancePdfSchoolInfo
): Buffer {
  const W = 595;
  const H = 842;
  const M = 42;
  const ops: string[] = [];

  const rect = (x: number, y: number, w: number, h: number, fillRgb: string, strokeRgb?: string) => {
    ops.push(`${fillRgb} rg`);
    if (strokeRgb) {
      ops.push(`${strokeRgb} RG 0.75 w ${x} ${y} ${w} ${h} re B`);
    } else {
      ops.push(`${x} ${y} ${w} ${h} re f`);
    }
  };
  const line = (x1: number, y1: number, x2: number, y2: number, strokeRgb = '0.82 0.85 0.90') => {
    ops.push(`${strokeRgb} RG 0.6 w ${x1} ${y1} m ${x2} ${y2} l S`);
  };
  const text = (str: string, x: number, y: number, size: number, bold = false, rgb = '0.07 0.12 0.22') => {
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb} rg 1 0 0 1 ${x} ${y} Tm (${toSafePdfText(str)}) Tj ET`);
  };

  // Navy Header Band
  rect(0, H - 108, W, 108, '0.06 0.18 0.35');
  rect(0, H - 112, W, 4, '0.11 0.52 0.33');
  text(school.name.toUpperCase(), M, H - 44, 16, true, '1 1 1');
  text(school.location || 'Official Digital Payment Receipt', M, H - 64, 9.5, false, '0.82 0.88 0.96');
  text(`PAYMENT RECEIPT  |  ${receipt.receiptNumber}`, M, H - 88, 10.5, true, '0.95 0.98 1');

  rect(W - M - 134, H - 54, 134, 22, receipt.status === 'refunded' ? '0.68 0.44 0.08' : '0.11 0.52 0.33');
  text(
    receipt.status === 'refunded' ? 'REFUND RECORDED' : 'VERIFIED PAYMENT',
    W - M - 122,
    H - 46,
    8.5,
    true,
    '1 1 1'
  );

  let y = H - 140;
  // Student & Payment Metadata
  rect(M, y - 94, W - M * 2, 98, '0.96 0.97 0.99', '0.82 0.86 0.92');
  text('RECEIVED FROM', M + 14, y - 14, 8, true, '0.18 0.35 0.62');
  text(receipt.studentName, M + 14, y - 32, 11, true);
  text(`Admission ID: ${receipt.admissionCode}`, M + 14, y - 48, 9);
  text(`Class: ${receipt.classDisplayName}`, M + 14, y - 64, 9);
  text(`Academic Year: ${receipt.academicYearLabel}`, M + 14, y - 80, 9);

  text('TRANSACTION DETAILS', M + 295, y - 14, 8, true, '0.18 0.35 0.62');
  text(`Receipt No: ${receipt.receiptNumber}`, M + 295, y - 32, 9, true);
  text(`Payment Date: ${receipt.paymentDateIso.slice(0, 10)}`, M + 295, y - 48, 9);
  text(`Method: ${receipt.method.replace('_', ' ').toUpperCase()}`, M + 295, y - 64, 9);
  text(`Reference: ${receipt.transactionRef}`, M + 295, y - 80, 8.5);

  y -= 124;

  // Highlighted Amount Paid Box
  rect(M, y - 64, W - M * 2, 68, '0.94 0.99 0.96', '0.11 0.52 0.33');
  text('AMOUNT PAID (VERIFIED)', M + 18, y - 20, 8.5, true, '0.09 0.44 0.25');
  text(formatAsciiInrFromPaise(receipt.amountPaidPaise), M + 18, y - 44, 18, true, '0.06 0.18 0.35');
  text(`Remaining Balance on ${receipt.invoiceNumber}:`, M + 275, y - 22, 8.5, false, '0.30 0.36 0.44');
  text(formatAsciiInrFromPaise(receipt.remainingBalancePaise), M + 275, y - 44, 14, true, '0.06 0.18 0.35');

  y -= 92;

  // Payment Allocation Table
  rect(M, y - 22, W - M * 2, 24, '0.09 0.24 0.46');
  text('FEE CATEGORY', M + 12, y - 14, 8.5, true, '1 1 1');
  text('INVOICE REF', M + 240, y - 14, 8.5, true, '1 1 1');
  text('PAID AMOUNT', W - M - 120, y - 14, 8.5, true, '1 1 1');
  y -= 24;
  rect(M, y - 26, W - M * 2, 26, '1 1 1', '0.84 0.87 0.92');
  text(receipt.categoryName, M + 12, y - 16, 9.5, true);
  text(receipt.invoiceNumber, M + 240, y - 16, 9.5);
  text(formatAsciiInrFromPaise(receipt.amountPaidPaise), W - M - 120, y - 16, 9.5, true);
  y -= 52;

  // Verification Code Box
  rect(M, y - 46, W - M * 2, 48, '0.96 0.98 1', '0.18 0.45 0.82');
  text('RECEIPT VERIFICATION CODE', M + 14, y - 16, 8, true, '0.18 0.35 0.62');
  text(receipt.verificationCode, M + 14, y - 34, 11, true, '0.06 0.18 0.35');
  text('Verify inside VDA Connect Parent Fee Centre or Admin Finance Portal.', M + 220, y - 33, 7.8, false, '0.35 0.42 0.52');

  // Footer
  line(M, 78, W - M, 78);
  text(`Issued: ${receipt.issuedAtIso.replace('T', ' ').slice(0, 16)} UTC  |  Receipt ID: ${receipt.id}`, M, 60, 7.5, false, '0.42 0.46 0.54');
  text('Immutable system-generated receipt. No sensitive payment card, CVV, or UPI credentials are stored on this document.', M, 46, 7.2, false, '0.50 0.55 0.62');
  if (school.contactEmail || school.contactPhone) {
    text([school.contactEmail, school.contactPhone].filter(Boolean).join('  |  '), M, 32, 7.2, false, '0.50 0.55 0.62');
  }

  return buildPdfFromOps(ops, W, H);
}
