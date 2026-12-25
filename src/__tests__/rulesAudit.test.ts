import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Static contract audit for draft Firebase rules (Phase 1).
 * NOTE: Does NOT replace live Firebase Emulator security-rules tests planned for Phase 2/7.
 */
describe('Draft Firebase security rules contract audit', () => {
  const firestoreRules = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../firebase/firestore.rules'),
    'utf8'
  );
  const storageRules = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../firebase/storage.rules'),
    'utf8'
  );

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

  it('prevents school_admin from granting or modifying super_admin user documents', () => {
    expect(firestoreRules).toContain("request.resource.data.role != 'super_admin' || isSuperAdmin()");
    expect(firestoreRules).toContain("resource.data.role != 'super_admin' || isSuperAdmin()");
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

  it('locks Phase 2C school, academic structure, student, and studentHistory writes strictly to backend Admin SDK', () => {
    expect(firestoreRules).toContain('match /academicYears/{yearId}');
    expect(firestoreRules).toContain('match /classes/{classId}');
    expect(firestoreRules).toContain('match /subjects/{subjectId}');
    expect(firestoreRules).toContain('match /studentHistory/{eventId}');
    expect(firestoreRules).not.toContain('allow create, update: if isAdmin(schoolId) && hasMatchingSchoolId(schoolId);\n        allow delete: if false;\n      }\n\n      // Parent-child links');
  });
});
