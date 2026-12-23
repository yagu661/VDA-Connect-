import { readSheet } from 'read-excel-file/node';
import type { StudentImportRow } from '../packages/types';
import { neutralizeCsvCell } from '../packages/business-logic';

/**
 * VDA Connect — Safe CSV & XLSX Student Roster Parser (Server Only)
 * Enforces file-size limits, row-count caps, strict header normalization,
 * and spreadsheet formula-injection neutralization before validation.
 */

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_IMPORT_ROWS = 1000;

export type RawImportRecord = Record<string, string>;

const HEADER_ALIASES: Record<string, keyof Omit<StudentImportRow, 'rowNumber'>> = {
  admissionid: 'admissionId',
  admissioncode: 'admissionId',
  admissionno: 'admissionId',
  admissionnumber: 'admissionId',
  fullname: 'fullName',
  studentname: 'fullName',
  name: 'fullName',
  class: 'className',
  classname: 'className',
  grade: 'className',
  section: 'sectionName',
  sectionname: 'sectionName',
  roll: 'rollNumber',
  rollno: 'rollNumber',
  rollnumber: 'rollNumber',
  parentmobile: 'parentMobile',
  guardianmobile: 'parentMobile',
  mobilenumber: 'parentMobile',
  mobile: 'parentMobile',
  phone: 'parentMobile',
  academicyear: 'academicYear',
  session: 'academicYear',
  schoolid: 'schoolId',
  parentname: 'parentName',
  guardianname: 'parentName',
  relationship: 'relationship',
};

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** RFC 4180-compatible CSV parser handling quoted fields, escaped quotes, and CRLF/LF newlines. */
export function parseCsvText(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = csvText.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function cellToSafeString(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'string') return neutralizeCsvCell(cell.trim());
  if (typeof cell === 'number' && Number.isFinite(cell)) return String(cell);
  if (typeof cell === 'boolean') return String(cell);
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  return neutralizeCsvCell(String(cell).trim());
}

function mapMatrixToRecords(matrix: unknown[][]): {
  records: Array<{ rowNumber: number; data: RawImportRecord }>;
  missingHeaders: string[];
} {
  if (matrix.length < 2) {
    return { records: [], missingHeaders: ['header row + at least one data row'] };
  }

  if (matrix.length - 1 > MAX_IMPORT_ROWS) {
    throw new Error(`Import file exceeds the maximum limit of ${MAX_IMPORT_ROWS} student rows per batch.`);
  }

  const headerCells = matrix[0].map((c) => cellToSafeString(c));
  const mappedHeaders = headerCells.map((raw) => HEADER_ALIASES[normalizeHeader(raw)] || null);

  const requiredFields: Array<keyof Omit<StudentImportRow, 'rowNumber'>> = [
    'admissionId',
    'fullName',
    'className',
    'sectionName',
    'rollNumber',
    'parentMobile',
    'academicYear',
  ];

  const presentSet = new Set(mappedHeaders.filter(Boolean));
  const missingHeaders = requiredFields.filter((f) => !presentSet.has(f));
  if (missingHeaders.length > 0) {
    return { records: [], missingHeaders };
  }

  const records: Array<{ rowNumber: number; data: RawImportRecord }> = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const rawRow = matrix[r];
    if (!rawRow || rawRow.every((c) => cellToSafeString(c) === '')) continue;

    const data: RawImportRecord = {};
    for (let c = 0; c < mappedHeaders.length; c += 1) {
      const key = mappedHeaders[c];
      if (!key) continue;
      data[key] = cellToSafeString(rawRow[c]);
    }
    records.push({ rowNumber: r + 1, data });
  }

  return { records, missingHeaders: [] };
}

export async function parseStudentImportFile(params: {
  fileName: string;
  buffer: Buffer;
}): Promise<{
  records: Array<{ rowNumber: number; data: RawImportRecord }>;
  missingHeaders: string[];
}> {
  if (!params.buffer || params.buffer.length === 0) {
    throw new Error('The uploaded file is empty.');
  }
  if (params.buffer.length > MAX_IMPORT_BYTES) {
    throw new Error('Import file exceeds the 5 MB safety limit.');
  }

  const lowerName = params.fileName.trim().toLowerCase();
  if (lowerName.endsWith('.csv')) {
    const text = params.buffer.toString('utf8');
    const matrix = parseCsvText(text);
    return mapMatrixToRecords(matrix);
  }

  if (lowerName.endsWith('.xlsx')) {
    // Reject obvious non-ZIP files before passing to XLSX reader
    if (
      params.buffer.length < 4 ||
      params.buffer[0] !== 0x50 ||
      params.buffer[1] !== 0x4b
    ) {
      throw new Error('Invalid XLSX file signature. Please upload a genuine .xlsx workbook.');
    }
    const matrix = await readSheet(params.buffer);
    return mapMatrixToRecords(matrix);
  }

  throw new Error('Unsupported file format. Upload a .csv or .xlsx student roster file.');
}
