import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

interface FirestoreIndexDef {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order: string }>;
}

/**
 * Static contract audit for draft Firebase rules and composite index consistency.
 * NOTE: Does NOT replace live Firebase Emulator security-rules tests (`npm run test:rules`).
 */
describe('Draft Firebase security rules & index consistency audit', () => {
  const firestoreRules = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../firebase/firestore.rules'),
    'utf8'
  );
  const storageRules = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../firebase/storage.rules'),
    'utf8'
  );
  const firestoreIndexes = JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, '../../firebase/firestore.indexes.json'),
      'utf8'
    )
  ) as { indexes: FirestoreIndexDef[] };

  it('uses default-deny and enforces teacher class assignment scoping on students and attendance', () => {
    expect(firestoreRules).toContain('match /{document=**}');
    expect(firestoreRules).toContain('allow read, write: if false;');
    expect(firestoreRules).toContain('function isTeacherAssignedToClass(schoolId, classId)');
    expect(firestoreRules).toContain('isTeacherAssignedToClass(schoolId, resource.data.classId)');
    expect(firestoreRules).toContain('isTeacherAssignedToClass(schoolId, request.resource.data.classId)');
    expect(firestoreRules).not.toContain('|| isTeacher(schoolId)');
  });

  it('prevents attendance deletion, locks identity fields, and requires correctionReason on updates', () => {
    expect(firestoreRules).toContain('request.resource.data.correctionReason is string');
    expect(firestoreRules).toContain('request.resource.data.updatedByUid == request.auth.uid');
    expect(firestoreRules).toContain('request.resource.data.dateIso == resource.data.dateIso');
    expect(firestoreRules).toContain('allow delete: if false;');
  });

  it('locks users/{userId} writes strictly to backend Admin SDK while preserving self/admin reads', () => {
    const usersMatch = firestoreRules.match(/match \/users\/\{userId\} \{[\s\S]*?\}/);
    expect(usersMatch).not.toBeNull();
    const block = usersMatch![0];
    expect(block).toContain('allow read: if belongsToSchool(schoolId) && (request.auth.uid == userId || isAdmin(schoolId));');
    expect(block).toContain('allow write: if false;');
    expect(block).not.toContain('allow create:');
    expect(block).not.toContain('allow update:');
  });

  it('gates published results and keeps financial, parent-link, assignment, and audit writes server-only', () => {
    expect(firestoreRules).toContain('resource.data.isPublished == true');
    expect(firestoreRules).toContain('match /teacherAssignments/{assignmentId}');
    expect(firestoreRules).toContain('match /payments/{paymentId}');
    expect(firestoreRules).toContain('match /receipts/{receiptId}');
    expect(firestoreRules).toContain('match /auditLogs/{logId}');
  });

  it('restricts Storage uploads to safe MIME types (no SVG/HTML) with size limits and uploader checks', () => {
    expect(storageRules).toContain('isAllowedStudyMaterialType()');
    expect(storageRules).toContain('isAllowedBrandingImageType()');
    expect(storageRules).not.toContain('svg');
    expect(storageRules).toContain('uploadedByUid == request.auth.uid');
    expect(storageRules).toContain('20 * 1024 * 1024');
    expect(storageRules).toContain('5 * 1024 * 1024');
  });

  it('aligns studentHistory rule to canonical school-scoped path (outside students/{studentId})', () => {
    expect(firestoreRules).toContain('match /academicYears/{yearId}');
    expect(firestoreRules).toContain('match /classes/{classId}');
    expect(firestoreRules).toContain('match /subjects/{subjectId}');
    expect(firestoreRules).toContain('match /studentHistory/{eventId}');

    const studentsBlock = firestoreRules.match(/match \/students\/\{studentId\} \{[\s\S]*?\n      \}/);
    expect(studentsBlock).not.toBeNull();
    expect(studentsBlock![0]).not.toContain('studentHistory');
    expect(studentsBlock![0]).toContain('allow write: if false;');

    const historyBlock = firestoreRules.match(/match \/studentHistory\/\{eventId\} \{[\s\S]*?\}/);
    expect(historyBlock).not.toBeNull();
    expect(historyBlock![0]).toContain('allow read: if isAdmin(schoolId);');
    expect(historyBlock![0]).toContain('allow write: if false;');
  });

  it('contains valid, duplicate-free composite indexes covering studentHistory, staff pagination, and all student pagination queries', () => {
    const seen = new Set<string>();
    for (const idx of firestoreIndexes.indexes) {
      expect(idx.queryScope).toBe('COLLECTION');
      // Firestore rejects composite index definitions with fewer than 2 fields
      expect(idx.fields.length).toBeGreaterThanOrEqual(2);
      const sig = `${idx.collectionGroup}:${idx.fields.map((f) => `${f.fieldPath}:${f.order}`).join(',')}`;
      expect(seen.has(sig)).toBe(false);
      seen.add(sig);
    }

    const hasIndex = (
      collectionGroup: string,
      fields: Array<[string, 'ASCENDING' | 'DESCENDING']>
    ) =>
      firestoreIndexes.indexes.some(
        (idx) =>
          idx.collectionGroup === collectionGroup &&
          idx.fields.length === fields.length &&
          fields.every(([fp, order], i) => idx.fields[i].fieldPath === fp && idx.fields[i].order === order)
      );

    // studentHistory composite indexes matching server/firestoreAuthRepository.ts
    expect(
      hasIndex('studentHistory', [
        ['studentId', 'ASCENDING'],
        ['createdAtMs', 'DESCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('studentHistory', [
        ['studentId', 'ASCENDING'],
        ['idempotencyKey', 'ASCENDING'],
      ])
    ).toBe(true);

    // listStaffAccountsPaginated: all 4 filter combos + orderBy(createdAtIso DESC)
    const staffCombos: Array<Array<[string, 'ASCENDING' | 'DESCENDING']>> = [
      [['role', 'ASCENDING'], ['createdAtIso', 'DESCENDING']],
      [['role', 'ASCENDING'], ['isActive', 'ASCENDING'], ['createdAtIso', 'DESCENDING']],
      [['role', 'ASCENDING'], ['accountStatus', 'ASCENDING'], ['createdAtIso', 'DESCENDING']],
      [['role', 'ASCENDING'], ['isActive', 'ASCENDING'], ['accountStatus', 'ASCENDING'], ['createdAtIso', 'DESCENDING']],
    ];
    for (const combo of staffCombos) {
      expect(hasIndex('users', combo)).toBe(true);
    }

    // listStudentsPaginated: every non-empty subset of optional equality filters × sort field
    const filterFields = ['academicYear', 'enrollmentStatus', 'classId', 'sectionName'] as const;
    for (let mask = 1; mask < 1 << filterFields.length; mask += 1) {
      const active = filterFields.filter((_, bit) => (mask & (1 << bit)) !== 0);
      const eqFields = active.map((f): [string, 'ASCENDING'] => [f, 'ASCENDING']);

      // Search by name / default orderBy(displayNameLower ASC)
      expect(hasIndex('students', [...eqFields, ['displayNameLower', 'ASCENDING']])).toBe(true);
      // Search by admissionCode orderBy(admissionCodeLower ASC)
      expect(hasIndex('students', [...eqFields, ['admissionCodeLower', 'ASCENDING']])).toBe(true);
      // No search with classId && sectionName orderBy(rollNumber ASC)
      if (active.includes('classId') && active.includes('sectionName')) {
        expect(hasIndex('students', [...eqFields, ['rollNumber', 'ASCENDING']])).toBe(true);
      }
    }

    // Hotspot-free .count() aggregation query index
    expect(
      hasIndex('students', [
        ['academicYear', 'ASCENDING'],
        ['enrollmentStatus', 'ASCENDING'],
        ['classId', 'ASCENDING'],
        ['sectionName', 'ASCENDING'],
      ])
    ).toBe(true);

    // Phase 3A composite indexes
    expect(
      hasIndex('timetables', [
        ['academicYearId', 'ASCENDING'],
        ['status', 'ASCENDING'],
        ['classDisplayName', 'ASCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('timetableHistory', [
        ['classId', 'ASCENDING'],
        ['version', 'DESCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('calendarEvents', [
        ['academicYearId', 'ASCENDING'],
        ['status', 'ASCENDING'],
        ['startDateIso', 'ASCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('calendarEvents', [
        ['status', 'ASCENDING'],
        ['startDateIso', 'ASCENDING'],
      ])
    ).toBe(true);
  });

  it('keeps Phase 3A scheduleConfigs, timetables, timetableHistory, calendarEvents, and notificationPreferences server-write-only', () => {
    for (const collection of [
      'scheduleConfigs',
      'timetables',
      'timetableHistory',
      'calendarEvents',
      'notificationPreferences',
    ]) {
      const re = new RegExp(`match \\/${collection}\\/\\{[^}]+\\} \\{[\\s\\S]*?\\}`);
      const match = firestoreRules.match(re);
      expect(match).not.toBeNull();
      expect(match![0]).toContain('allow write: if false;');
    }

    const timetableBlock = firestoreRules.match(/match \/timetables\/\{classId\} \{[\s\S]*?\}/);
    expect(timetableBlock![0]).toContain('isAdmin(schoolId) || isTeacherAssignedToClass(schoolId, classId)');

    const historyBlock = firestoreRules.match(/match \/timetableHistory\/\{eventId\} \{[\s\S]*?\}/);
    expect(historyBlock![0]).toContain('allow read: if isAdmin(schoolId);');
  });

  it('locks Phase 3B homework, history, tracking, attachment blobs, and Storage attachment path cleanly', () => {
    const hwBlock = firestoreRules.match(/match \/homework\/\{homeworkId\} \{[\s\S]*?\}/);
    expect(hwBlock).not.toBeNull();
    expect(hwBlock![0]).toContain('isAdmin(schoolId) || isTeacherAssignedToClass(schoolId, resource.data.classId)');
    expect(hwBlock![0]).toContain('allow write: if false;');

    const hwHistoryBlock = firestoreRules.match(/match \/homeworkHistory\/\{eventId\} \{[\s\S]*?\}/);
    expect(hwHistoryBlock).not.toBeNull();
    expect(hwHistoryBlock![0]).toContain('allow read: if isAdmin(schoolId);');
    expect(hwHistoryBlock![0]).toContain('allow write: if false;');

    const trackingBlock = firestoreRules.match(/match \/homeworkTracking\/\{trackingId\} \{[\s\S]*?\}/);
    expect(trackingBlock).not.toBeNull();
    expect(trackingBlock![0]).toContain('isApprovedParentOf(schoolId, resource.data.studentId)');
    expect(trackingBlock![0]).toContain('allow write: if false;');

    const blobBlock = firestoreRules.match(
      /match \/homeworkAttachmentBlobs\/\{attachmentId\} \{[\s\S]*?\n      \}/
    );
    expect(blobBlock).not.toBeNull();
    expect(blobBlock![0]).toContain('allow read, write: if false;');

    const storageHwBlock = storageRules.match(
      /match \/schools\/\{schoolId\}\/homework-attachments\/\{homeworkId\}\/\{fileName\} \{[\s\S]*?\}/
    );
    expect(storageHwBlock).not.toBeNull();
    expect(storageHwBlock![0]).toContain('allow read, write: if false;');

    const hasIndex = (
      collectionGroup: string,
      fields: Array<[string, 'ASCENDING' | 'DESCENDING']>
    ) =>
      firestoreIndexes.indexes.some(
        (idx) =>
          idx.collectionGroup === collectionGroup &&
          idx.fields.length === fields.length &&
          fields.every(([fp, order], i) => idx.fields[i].fieldPath === fp && idx.fields[i].order === order)
      );

    expect(
      hasIndex('homework', [
        ['classId', 'ASCENDING'],
        ['status', 'ASCENDING'],
        ['dueDateIso', 'ASCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('homework', [
        ['status', 'ASCENDING'],
        ['dueDateIso', 'ASCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('homework', [
        ['teacherUid', 'ASCENDING'],
        ['dueDateIso', 'ASCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('homework', [
        ['subjectId', 'ASCENDING'],
        ['status', 'ASCENDING'],
        ['dueDateIso', 'ASCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('homeworkHistory', [
        ['homeworkId', 'ASCENDING'],
        ['version', 'DESCENDING'],
      ])
    ).toBe(true);
    expect(
      hasIndex('homeworkTracking', [
        ['studentId', 'ASCENDING'],
        ['updatedAtIso', 'DESCENDING'],
      ])
    ).toBe(true);
  });

  it('locks Phase 3C grading, assessments, marks, history, corrections, reportCards, PDF blobs, and Storage path', () => {
    for (const pattern of [
      /match \/gradingConfigs\/\{yearId\} \{[\s\S]*?\}/,
      /match \/assessments\/\{assessmentId\} \{[\s\S]*?\}/,
      /match \/assessmentMarks\/\{markId\} \{[\s\S]*?\}/,
      /match \/assessmentHistory\/\{eventId\} \{[\s\S]*?\}/,
      /match \/resultCorrections\/\{requestId\} \{[\s\S]*?\}/,
      /match \/reportCards\/\{reportCardId\} \{[\s\S]*?\}/,
    ]) {
      const m = firestoreRules.match(pattern);
      expect(m).not.toBeNull();
      expect(m![0]).toContain('allow write: if false;');
    }

    const rcBlock = firestoreRules.match(/match \/reportCards\/\{reportCardId\} \{[\s\S]*?\}/);
    expect(rcBlock![0]).toContain("resource.data.status == 'published'");
    expect(rcBlock![0]).toContain('isApprovedParentOf(schoolId, resource.data.studentId)');

    const blobBlock = firestoreRules.match(
      /match \/reportCardBlobs\/\{reportCardId\} \{[\s\S]*?\n      \}/
    );
    expect(blobBlock).not.toBeNull();
    expect(blobBlock![0]).toContain('allow read, write: if false;');

    const storageRcBlock = storageRules.match(
      /match \/schools\/\{schoolId\}\/report-cards\/\{reportCardId\}\/\{fileName\} \{[\s\S]*?\}/
    );
    expect(storageRcBlock).not.toBeNull();
    expect(storageRcBlock![0]).toContain('allow read, write: if false;');

    const hasIndex = (
      collectionGroup: string,
      fields: Array<[string, 'ASCENDING' | 'DESCENDING']>
    ) =>
      firestoreIndexes.indexes.some(
        (idx) =>
          idx.collectionGroup === collectionGroup &&
          idx.fields.length === fields.length &&
          fields.every(([fp, order], i) => idx.fields[i].fieldPath === fp && idx.fields[i].order === order)
      );

    expect(hasIndex('assessments', [['classId', 'ASCENDING'], ['termId', 'ASCENDING'], ['assessmentDateIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('assessments', [['classId', 'ASCENDING'], ['status', 'ASCENDING'], ['assessmentDateIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('assessments', [['academicYearId', 'ASCENDING'], ['status', 'ASCENDING'], ['assessmentDateIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('assessments', [['teacherUid', 'ASCENDING'], ['assessmentDateIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('assessmentMarks', [['assessmentId', 'ASCENDING'], ['rollNumber', 'ASCENDING']])).toBe(true);
    expect(hasIndex('assessmentMarks', [['studentId', 'ASCENDING'], ['updatedAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('assessmentHistory', [['assessmentId', 'ASCENDING'], ['version', 'DESCENDING']])).toBe(true);
    expect(hasIndex('resultCorrections', [['status', 'ASCENDING'], ['createdAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('resultCorrections', [['requestedByUid', 'ASCENDING'], ['createdAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('reportCards', [['studentId', 'ASCENDING'], ['status', 'ASCENDING'], ['generatedAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('reportCards', [['classId', 'ASCENDING'], ['termId', 'ASCENDING'], ['rollNumber', 'ASCENDING']])).toBe(true);
  });

  it('locks Phase 3D finance collections, private blobs, webhook events, Storage paths, and composite indexes', () => {
    // Server-write-only finance collections
    for (const pattern of [
      /match \/financeSettings\/\{settingsId\} \{[\s\S]*?\}/,
      /match \/feeCategories\/\{categoryId\} \{[\s\S]*?\}/,
      /match \/feeStructures\/\{structureId\} \{[\s\S]*?\}/,
      /match \/feeAssignments\/\{assignmentId\} \{[\s\S]*?\}/,
      /match \/feeInvoiceHistory\/\{eventId\} \{[\s\S]*?\}/,
      /match \/feeConcessions\/\{concessionId\} \{[\s\S]*?\}/,
      /match \/feeLedger\/\{entryId\} \{[\s\S]*?\}/,
      /match \/feeRefunds\/\{refundId\} \{[\s\S]*?\}/,
    ]) {
      const m = firestoreRules.match(pattern);
      expect(m).not.toBeNull();
      expect(m![0]).toContain('allow write: if false;');
    }

    // Strict deny-all for payment orders, webhook events, and PDF binary blobs
    const ordersBlock = firestoreRules.match(/match \/feePaymentOrders\/\{orderId\} \{[\s\S]*?\}/);
    expect(ordersBlock).not.toBeNull();
    expect(ordersBlock![0]).toContain('allow read, write: if false;');

    const webhookBlock = firestoreRules.match(/match \/paymentWebhookEvents\/\{eventId\} \{[\s\S]*?\}/);
    expect(webhookBlock).not.toBeNull();
    expect(webhookBlock![0]).toContain('allow read, write: if false;');

    const receiptBlobBlock = firestoreRules.match(/match \/feeReceiptBlobs\/\{receiptId\} \{[\s\S]*?\n      \}/);
    expect(receiptBlobBlock).not.toBeNull();
    expect(receiptBlobBlock![0]).toContain('allow read, write: if false;');

    const invoiceBlobBlock = firestoreRules.match(/match \/feeInvoiceBlobs\/\{invoiceId\} \{[\s\S]*?\n      \}/);
    expect(invoiceBlobBlock).not.toBeNull();
    expect(invoiceBlobBlock![0]).toContain('allow read, write: if false;');

    // Storage deny-all for receipts & invoices
    const storageReceiptBlock = storageRules.match(
      /match \/schools\/\{schoolId\}\/fee-receipts\/\{receiptId\}\/\{fileName\} \{[\s\S]*?\}/
    );
    expect(storageReceiptBlock).not.toBeNull();
    expect(storageReceiptBlock![0]).toContain('allow read, write: if false;');

    const storageInvoiceBlock = storageRules.match(
      /match \/schools\/\{schoolId\}\/fee-invoices\/\{invoiceId\}\/\{fileName\} \{[\s\S]*?\}/
    );
    expect(storageInvoiceBlock).not.toBeNull();
    expect(storageInvoiceBlock![0]).toContain('allow read, write: if false;');

    // All 10 Phase 3D composite indexes
    const hasIndex = (
      collectionGroup: string,
      fields: Array<[string, 'ASCENDING' | 'DESCENDING']>
    ) =>
      firestoreIndexes.indexes.some(
        (idx) =>
          idx.collectionGroup === collectionGroup &&
          idx.fields.length === fields.length &&
          fields.every(([fp, order], i) => idx.fields[i].fieldPath === fp && idx.fields[i].order === order)
      );

    expect(hasIndex('feeStructures', [['academicYearId', 'ASCENDING'], ['status', 'ASCENDING'], ['createdAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('fees', [['studentId', 'ASCENDING'], ['dueDateIso', 'ASCENDING']])).toBe(true);
    expect(hasIndex('fees', [['status', 'ASCENDING'], ['dueDateIso', 'ASCENDING']])).toBe(true);
    expect(hasIndex('fees', [['classId', 'ASCENDING'], ['status', 'ASCENDING'], ['dueDateIso', 'ASCENDING']])).toBe(true);
    expect(hasIndex('payments', [['studentId', 'ASCENDING'], ['createdAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('payments', [['status', 'ASCENDING'], ['createdAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('receipts', [['studentId', 'ASCENDING'], ['issuedAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('feeConcessions', [['status', 'ASCENDING'], ['createdAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('feeRefunds', [['status', 'ASCENDING'], ['createdAtIso', 'DESCENDING']])).toBe(true);
    expect(hasIndex('feeLedger', [['invoiceId', 'ASCENDING'], ['createdAtIso', 'ASCENDING']])).toBe(true);
  });
});

