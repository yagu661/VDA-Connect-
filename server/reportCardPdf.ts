import type { ReportCardDTO } from '../packages/types';

/**
 * VDA Connect — Zero-Dependency Pure Server-Side Report Card PDF Generator (Phase 3C)
 *
 * Produces a valid, standards-compliant PDF 1.4 binary document using built-in
 * Helvetica / Helvetica-Bold Type 1 fonts so report cards generate deterministically
 * in milliseconds with zero native addons or external network dependencies.
 */

function toSafePdfText(input: string): string {
  // Keep printable ASCII so WinAnsi/Helvetica glyphs stay crisp without corrupt encoding.
  return input
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .trim();
}

function wrapText(text: string, maxChars: number): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word.slice(0, maxChars);
    } else if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word.slice(0, maxChars);
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface ReportCardPdfSchoolInfo {
  name: string;
  motto?: string;
  location?: string;
  contactEmail?: string;
  contactPhone?: string;
}

export function generateReportCardPdf(
  reportCard: Omit<ReportCardDTO, 'pdfSha256' | 'pdfSizeBytes' | 'downloadPath'>,
  school: ReportCardPdfSchoolInfo
): Buffer {
  const W = 595; // A4 width (pt)
  const H = 842; // A4 height (pt)
  const M = 42;  // margin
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

  const text = (
    str: string,
    x: number,
    y: number,
    size: number,
    bold = false,
    rgb = '0.07 0.12 0.22'
  ) => {
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb} rg 1 0 0 1 ${x} ${y} Tm (${toSafePdfText(str)}) Tj ET`);
  };

  // Top Navy Header Band
  rect(0, H - 108, W, 108, '0.06 0.18 0.35');
  rect(0, H - 112, W, 4, '0.18 0.45 0.82');

  text(school.name.toUpperCase(), M, H - 46, 17, true, '1 1 1');
  const subtitle = [school.location, school.motto].filter(Boolean).join('  |  ')
    || 'Official Academic Progress Report';
  text(subtitle, M, H - 68, 9.5, false, '0.82 0.88 0.96');
  text(
    `ACADEMIC REPORT CARD  -  ${reportCard.academicYearLabel}  -  ${reportCard.termLabel.toUpperCase()}`,
    M,
    H - 92,
    10,
    true,
    '0.95 0.98 1'
  );

  // Status badge on right
  const statusLabel = reportCard.status === 'published' ? 'OFFICIAL PUBLISHED' : 'DRAFT PREVIEW';
  rect(W - M - 134, H - 56, 134, 22, reportCard.status === 'published' ? '0.11 0.52 0.33' : '0.68 0.44 0.08');
  text(statusLabel, W - M - 122, H - 48, 8.5, true, '1 1 1');

  // Student Information Box
  let y = H - 136;
  rect(M, y - 66, W - M * 2, 70, '0.96 0.97 0.99', '0.82 0.86 0.92');

  text('STUDENT DETAILS', M + 14, y - 14, 8, true, '0.18 0.35 0.62');
  text(`Name: ${reportCard.studentName}`, M + 14, y - 32, 10.5, true);
  text(`Admission ID: ${reportCard.admissionCode}`, M + 14, y - 48, 9.5, false);
  text(`Class & Section: ${reportCard.classDisplayName}`, M + 280, y - 32, 9.5, true);
  text(`Roll No: ${reportCard.rollNumber}   |   Version: v${reportCard.version}`, M + 280, y - 48, 9.5, false);

  y -= 92;

  // Subject Performance Table Header
  const colX = {
    subject: M + 10,
    marks: M + 195,
    max: M + 258,
    pass: M + 305,
    pct: M + 356,
    grade: M + 412,
    status: M + 455,
  };

  rect(M, y - 22, W - M * 2, 24, '0.09 0.24 0.46');
  text('SUBJECT', colX.subject, y - 14, 8.5, true, '1 1 1');
  text('MARKS', colX.marks, y - 14, 8.5, true, '1 1 1');
  text('MAX', colX.max, y - 14, 8.5, true, '1 1 1');
  text('PASS', colX.pass, y - 14, 8.5, true, '1 1 1');
  text('%', colX.pct, y - 14, 8.5, true, '1 1 1');
  text('GRADE', colX.grade, y - 14, 8.5, true, '1 1 1');
  text('STATUS', colX.status, y - 14, 8.5, true, '1 1 1');
  y -= 24;

  // Subject rows
  const maxRows = 16;
  const rows = reportCard.subjects.slice(0, maxRows);
  if (rows.length === 0) {
    rect(M, y - 24, W - M * 2, 24, '1 1 1', '0.84 0.87 0.92');
    text('No published assessment entries available for this term yet.', colX.subject, y - 15, 9, false, '0.4 0.45 0.52');
    y -= 24;
  } else {
    rows.forEach((row, idx) => {
      const bg = idx % 2 === 0 ? '1 1 1' : '0.97 0.98 1';
      rect(M, y - 22, W - M * 2, 22, bg, '0.85 0.88 0.92');
      text(row.subjectName.slice(0, 28), colX.subject, y - 14, 9, true);
      text(row.marksObtained !== null ? String(row.marksObtained) : 'N/A', colX.marks, y - 14, 9);
      text(String(row.maxMarks), colX.max, y - 14, 9);
      text(String(row.passingMarks), colX.pass, y - 14, 9);
      text(row.percentage !== null ? `${row.percentage}%` : '—', colX.pct, y - 14, 9);
      text(row.grade, colX.grade, y - 14, 9, true);
      const statusRgb =
        row.status === 'pass'
          ? '0.09 0.48 0.28'
          : row.status === 'fail'
          ? '0.72 0.14 0.14'
          : '0.45 0.36 0.10';
      text(row.status.toUpperCase(), colX.status, y - 14, 8, true, statusRgb);
      y -= 22;
    });
  }

  y -= 18;

  // Overall Summary Strip
  rect(M, y - 58, W - M * 2, 62, '0.95 0.97 1', '0.18 0.45 0.82');
  const colW = (W - M * 2) / 4;
  const drawStat = (idx: number, label: string, val: string, valRgb = '0.06 0.18 0.35') => {
    const sx = M + idx * colW + 12;
    text(label, sx, y - 18, 7.5, true, '0.35 0.42 0.52');
    text(val, sx, y - 39, 13, true, valRgb);
  };
  drawStat(0, 'TOTAL MARKS', reportCard.totalMaxMarks > 0 ? `${reportCard.totalMarksObtained} / ${reportCard.totalMaxMarks}` : 'Pending');
  drawStat(1, 'PERCENTAGE', reportCard.overallPercentage !== null ? `${reportCard.overallPercentage}%` : 'N/A');
  drawStat(2, 'OVERALL GRADE', reportCard.overallGrade);
  drawStat(
    3,
    'RESULT STATUS',
    reportCard.resultStatus.toUpperCase(),
    reportCard.resultStatus === 'pass'
      ? '0.09 0.48 0.28'
      : reportCard.resultStatus === 'fail'
      ? '0.72 0.14 0.14'
      : '0.58 0.38 0.08'
  );
  y -= 78;

  // Completeness / Exceptions note
  const notes: string[] = [];
  if (reportCard.missingAssessmentsCount > 0) {
    notes.push(`${reportCard.missingAssessmentsCount} assessment(s) pending/missing — excluded from percentage (not counted as zero).`);
  }
  if (reportCard.absentCount > 0) {
    notes.push(`${reportCard.absentCount} absent entry/entries recorded — excluded from numeric score ratio.`);
  }
  if (reportCard.exemptCount > 0) {
    notes.push(`${reportCard.exemptCount} exempt entry/entries excluded from total marks.`);
  }
  if (notes.length > 0) {
    text('CALCULATION NOTE:', M, y, 8, true, '0.45 0.32 0.08');
    y -= 13;
    for (const n of notes) {
      for (const ln of wrapText(n, 92)) {
        text(ln, M, y, 8.2, false, '0.32 0.28 0.18');
        y -= 12;
      }
    }
    y -= 8;
  }

  // Authorized Remarks
  const drawRemarks = (heading: string, body?: string) => {
    if (!body || !body.trim()) return;
    rect(M, y - 42, W - M * 2, 44, '0.98 0.98 0.99', '0.85 0.88 0.92');
    text(heading, M + 12, y - 13, 8, true, '0.18 0.35 0.62');
    const wrapped = wrapText(body, 90).slice(0, 2);
    wrapped.forEach((ln, idx) => text(ln, M + 12, y - 26 - idx * 11, 8.5, false));
    y -= 54;
  };
  drawRemarks('TEACHER REMARKS', reportCard.teacherRemarks);
  drawRemarks('ADMINISTRATOR REMARKS', reportCard.adminRemarks);

  // Signatures Area
  const sigY = Math.max(108, Math.min(y - 38, 175));
  line(M, sigY, M + 140, sigY);
  text('Class Teacher', M + 36, sigY - 13, 8.5, false, '0.35 0.40 0.48');
  line(W / 2 - 70, sigY, W / 2 + 70, sigY);
  text('Parent / Guardian', W / 2 - 38, sigY - 13, 8.5, false, '0.35 0.40 0.48');
  line(W - M - 140, sigY, W - M, sigY);
  text('Principal / Authorized', W - M - 118, sigY - 13, 8.5, false, '0.35 0.40 0.48');

  // Footer
  line(M, 64, W - M, 64);
  const pubDate = reportCard.publishedAtIso
    ? `Published: ${reportCard.publishedAtIso.slice(0, 10)}`
    : `Generated: ${reportCard.generatedAtIso.slice(0, 10)}`;
  text(`${school.name}  |  ${pubDate}  |  Report ID: ${reportCard.id} (v${reportCard.version})`, M, 50, 7.5, false, '0.42 0.46 0.54');
  text('System-generated official record from VDA Connect. Verify authenticity inside the parent portal.', M, 38, 7.2, false, '0.52 0.56 0.63');
  if (school.contactEmail || school.contactPhone) {
    text([school.contactEmail, school.contactPhone].filter(Boolean).join('  |  '), M, 26, 7.2, false, '0.52 0.56 0.63');
  }

  const stream = ops.join('\n');
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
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
