import fs from 'fs';
import path from 'path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  ref,
  getBytes,
  uploadBytes,
  deleteObject,
} from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const PROJECT_ID = 'demo-vda-connect';
const SCHOOL_A = 'vda-krishnapur-demo';
const SCHOOL_B = 'other-school-demo';

let testEnv: RulesTestEnvironment;

function ctxFor(
  uid: string,
  role: 'super_admin' | 'school_admin' | 'teacher' | 'student' | 'parent' | 'accountant',
  schoolId: string
) {
  return testEnv.authenticatedContext(uid, { role, schoolId });
}

async function seedDatabase() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();

    // School A & B tenant documents
    await setDoc(doc(db, `schools/${SCHOOL_A}`), { name: 'VDA Demo A', isDemoInstance: true });
    await setDoc(doc(db, `schools/${SCHOOL_B}`), { name: 'Other Demo School B', isDemoInstance: true });

    // Users
    await setDoc(doc(db, `schools/${SCHOOL_A}/users/admin-a`), {
      schoolId: SCHOOL_A,
      role: 'school_admin',
      displayName: 'Admin A',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/users/super-a`), {
      schoolId: SCHOOL_A,
      role: 'super_admin',
      displayName: 'Super Admin A',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/users/stu-uid-1`), {
      schoolId: SCHOOL_A,
      role: 'student',
      displayName: 'Aarav Demo',
    });

    // Teacher assignment: teacher-a assigned ONLY to cls-8a in SCHOOL_A
    await setDoc(doc(db, `schools/${SCHOOL_A}/teacherAssignments/teacher-a_cls-8a`), {
      schoolId: SCHOOL_A,
      teacherUid: 'teacher-a',
      classId: 'cls-8a',
      isActive: true,
    });
    // Inactive assignment to cls-7c must NOT grant access
    await setDoc(doc(db, `schools/${SCHOOL_A}/teacherAssignments/teacher-a_cls-7c`), {
      schoolId: SCHOOL_A,
      teacherUid: 'teacher-a',
      classId: 'cls-7c',
      isActive: false,
    });

    // Students in SCHOOL_A (cls-8a assigned, cls-5b unassigned, cls-7c inactive assignment)
    await setDoc(doc(db, `schools/${SCHOOL_A}/students/stu-1`), {
      schoolId: SCHOOL_A,
      userId: 'stu-uid-1',
      classId: 'cls-8a',
      displayName: 'Aarav Demo',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/students/stu-2`), {
      schoolId: SCHOOL_A,
      userId: 'stu-uid-2',
      classId: 'cls-5b',
      displayName: 'Ananya Demo',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/students/stu-3`), {
      schoolId: SCHOOL_A,
      userId: 'stu-uid-3',
      classId: 'cls-7c',
      displayName: 'Rohan Demo',
    });
    // Canonical school-scoped studentHistory path
    await setDoc(doc(db, `schools/${SCHOOL_A}/studentHistory/hst-1`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-1',
      eventType: 'created',
      reason: 'Seeded for emulator test',
      createdAtMs: Date.now(),
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/academicYears/ay-2026-27`), {
      schoolId: SCHOOL_A,
      label: '2026-27',
      status: 'active',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/classes/cls-8a`), {
      schoolId: SCHOOL_A,
      academicYearId: 'ay-2026-27',
      displayName: 'Class VIII - Section A',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/subjects/sub-math`), {
      schoolId: SCHOOL_A,
      academicYearId: 'ay-2026-27',
      code: 'MATH',
      name: 'Mathematics',
    });

    // Student in SCHOOL_B
    await setDoc(doc(db, `schools/${SCHOOL_B}/students/stu-b1`), {
      schoolId: SCHOOL_B,
      userId: 'stu-uid-b1',
      classId: 'cls-8a',
      displayName: 'Other School Student',
    });

    // Parent-child links
    await setDoc(doc(db, `schools/${SCHOOL_A}/parentChildLinks/parent-a_stu-1`), {
      schoolId: SCHOOL_A,
      parentUid: 'parent-a',
      studentId: 'stu-1',
      verificationStatus: 'school_approved',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/parentChildLinks/parent-a_stu-2`), {
      schoolId: SCHOOL_A,
      parentUid: 'parent-a',
      studentId: 'stu-2',
      verificationStatus: 'pending_review',
    });

    // Attendance records
    await setDoc(doc(db, `schools/${SCHOOL_A}/attendance/att-1`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-1',
      studentUid: 'stu-uid-1',
      classId: 'cls-8a',
      dateIso: '2026-12-22',
      status: 'present',
      recordedByUid: 'teacher-a',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/attendance/att-2`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-2',
      studentUid: 'stu-uid-2',
      classId: 'cls-5b',
      dateIso: '2026-12-22',
      status: 'present',
      recordedByUid: 'teacher-other',
    });

    // Results (draft vs published)
    await setDoc(doc(db, `schools/${SCHOOL_A}/results/res-draft`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-1',
      studentUid: 'stu-uid-1',
      classId: 'cls-8a',
      subjectName: 'Mathematics',
      scorePercent: 91,
      isPublished: false,
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/results/res-pub`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-1',
      studentUid: 'stu-uid-1',
      classId: 'cls-8a',
      subjectName: 'Science',
      scorePercent: 89,
      isPublished: true,
    });

    // Fees, payments, receipts, auditLogs
    await setDoc(doc(db, `schools/${SCHOOL_A}/fees/fee-1`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-1',
      amountInr: 4500,
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/payments/pay-1`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-1',
      amountInr: 4500,
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/receipts/rcpt-1`), {
      schoolId: SCHOOL_A,
      studentId: 'stu-1',
      receiptCode: 'DEMO-RCPT-001',
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/auditLogs/aud-1`), {
      schoolId: SCHOOL_A,
      action: 'seed',
    });

    // Notices
    await setDoc(doc(db, `schools/${SCHOOL_A}/notices/not-staff`), {
      schoolId: SCHOOL_A,
      title: 'Staff Only Notice',
      audience: ['teacher', 'school_admin'],
    });
    await setDoc(doc(db, `schools/${SCHOOL_A}/notices/not-stu`), {
      schoolId: SCHOOL_A,
      title: 'Student Notice',
      audience: ['student', 'parent'],
    });

    // Notifications
    await setDoc(doc(db, `schools/${SCHOOL_A}/notifications/ntf-1`), {
      schoolId: SCHOOL_A,
      recipientUid: 'stu-uid-1',
      title: 'Good morning',
      body: 'Synthetic preview',
      isRead: false,
    });

    // Storage seed files
    const storage = ctx.storage();
    await uploadBytes(
      ref(storage, `schools/${SCHOOL_A}/study-materials/notes-a.pdf`),
      new Uint8Array([37, 80, 68, 70]),
      {
        contentType: 'application/pdf',
        customMetadata: { uploadedByUid: 'teacher-a' },
      }
    );
    await uploadBytes(
      ref(storage, `schools/${SCHOOL_A}/study-materials/notes-other.pdf`),
      new Uint8Array([37, 80, 68, 70]),
      {
        contentType: 'application/pdf',
        customMetadata: { uploadedByUid: 'teacher-other' },
      }
    );
    await uploadBytes(
      ref(storage, `schools/${SCHOOL_A}/branding/emblem.png`),
      new Uint8Array([137, 80, 78, 71]),
      { contentType: 'image/png' }
    );
  });
}

describe('VDA Connect — Live Firebase Emulator Security Rules Suite', () => {
  beforeAll(async () => {
    const firestoreRules = fs.readFileSync(
      path.resolve(process.cwd(), 'firebase/firestore.rules'),
      'utf8'
    );
    const storageRules = fs.readFileSync(
      path.resolve(process.cwd(), 'firebase/storage.rules'),
      'utf8'
    );

    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: firestoreRules },
      storage: { rules: storageRules },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.clearStorage();
    await seedDatabase();
  });

  afterAll(async () => {
    await testEnv?.cleanup();
  });

  // 1. Unauthenticated / default-deny
  it('blocks unauthenticated access to Firestore and restricted Storage paths', async () => {
    const unauth = testEnv.unauthenticatedContext();
    await assertFails(getDoc(doc(unauth.firestore(), `schools/${SCHOOL_A}/students/stu-1`)));
    await assertFails(getDoc(doc(unauth.firestore(), `schools/${SCHOOL_A}/notices/not-stu`)));
    await assertFails(getBytes(ref(unauth.storage(), `schools/${SCHOOL_A}/study-materials/notes-a.pdf`)));
  });

  // 2. Teacher scoping on students & classes
  it('allows teachers to read assigned students and blocks unassigned or inactive-class students', async () => {
    const teacherDb = ctxFor('teacher-a', 'teacher', SCHOOL_A).firestore();
    await assertSucceeds(getDoc(doc(teacherDb, `schools/${SCHOOL_A}/students/stu-1`)));
    await assertFails(getDoc(doc(teacherDb, `schools/${SCHOOL_A}/students/stu-2`)));
    await assertFails(getDoc(doc(teacherDb, `schools/${SCHOOL_A}/students/stu-3`)));
  });

  // 3. Teacher scoping on attendance
  it('restricts attendance reads and creates strictly to assigned classes', async () => {
    const teacherDb = ctxFor('teacher-a', 'teacher', SCHOOL_A).firestore();

    // Assigned class allowed
    await assertSucceeds(getDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`)));
    await assertSucceeds(
      setDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-new-ok`), {
        schoolId: SCHOOL_A,
        studentId: 'stu-1',
        studentUid: 'stu-uid-1',
        classId: 'cls-8a',
        dateIso: '2026-12-23',
        status: 'present',
        recordedByUid: 'teacher-a',
      })
    );

    // Unassigned class denied
    await assertFails(getDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-2`)));
    await assertFails(
      setDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-new-bad`), {
        schoolId: SCHOOL_A,
        studentId: 'stu-2',
        studentUid: 'stu-uid-2',
        classId: 'cls-5b',
        dateIso: '2026-12-23',
        status: 'present',
        recordedByUid: 'teacher-a',
      })
    );

    // Spoofing recordedByUid denied
    await assertFails(
      setDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-spoof`), {
        schoolId: SCHOOL_A,
        studentId: 'stu-1',
        studentUid: 'stu-uid-1',
        classId: 'cls-8a',
        dateIso: '2026-12-23',
        status: 'present',
        recordedByUid: 'teacher-other',
      })
    );
  });

  // 4. Attendance correction rules & immutability
  it('requires correctionReason on attendance updates, locks identity fields, and blocks deletes', async () => {
    const teacherDb = ctxFor('teacher-a', 'teacher', SCHOOL_A).firestore();
    const adminDb = ctxFor('admin-a', 'school_admin', SCHOOL_A).firestore();

    // Missing correctionReason denied
    await assertFails(
      updateDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`), {
        status: 'late',
        updatedByUid: 'teacher-a',
      })
    );

    // Blank correctionReason denied
    await assertFails(
      updateDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`), {
        status: 'late',
        updatedByUid: 'teacher-a',
        correctionReason: '',
      })
    );

    // Valid correction allowed
    await assertSucceeds(
      updateDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`), {
        status: 'late',
        updatedByUid: 'teacher-a',
        correctionReason: 'Arrived during morning assembly',
      })
    );

    // Changing immutable identity fields denied (studentId / dateIso / classId)
    await assertFails(
      updateDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`), {
        studentId: 'stu-2',
        status: 'absent',
        updatedByUid: 'teacher-a',
        correctionReason: 'Attempting identity mutation',
      })
    );
    await assertFails(
      updateDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`), {
        dateIso: '2026-12-20',
        status: 'absent',
        updatedByUid: 'teacher-a',
        correctionReason: 'Attempting date mutation',
      })
    );
    await assertFails(
      updateDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`), {
        classId: 'cls-5b',
        status: 'absent',
        updatedByUid: 'teacher-a',
        correctionReason: 'Attempting class mutation',
      })
    );

    // Deletes denied even for admin
    await assertFails(deleteDoc(doc(teacherDb, `schools/${SCHOOL_A}/attendance/att-1`)));
    await assertFails(deleteDoc(doc(adminDb, `schools/${SCHOOL_A}/attendance/att-1`)));
  });

  // 5. Parent-child authorization
  it('allows parents to access ONLY school-approved linked children', async () => {
    const parentDb = ctxFor('parent-a', 'parent', SCHOOL_A).firestore();

    // Approved child allowed
    await assertSucceeds(getDoc(doc(parentDb, `schools/${SCHOOL_A}/students/stu-1`)));
    await assertSucceeds(getDoc(doc(parentDb, `schools/${SCHOOL_A}/attendance/att-1`)));
    await assertSucceeds(getDoc(doc(parentDb, `schools/${SCHOOL_A}/fees/fee-1`)));

    // Pending link denied
    await assertFails(getDoc(doc(parentDb, `schools/${SCHOOL_A}/students/stu-2`)));
    await assertFails(getDoc(doc(parentDb, `schools/${SCHOOL_A}/attendance/att-2`)));

    // Unlinked child denied
    await assertFails(getDoc(doc(parentDb, `schools/${SCHOOL_A}/students/stu-3`)));

    // Parent cannot mutate official student record
    await assertFails(
      updateDoc(doc(parentDb, `schools/${SCHOOL_A}/students/stu-1`), {
        displayName: 'Tampered Name',
      })
    );
  });

  // 6. Student self-access only
  it('allows students to access ONLY their own records and blocks tampering', async () => {
    const stuDb = ctxFor('stu-uid-1', 'student', SCHOOL_A).firestore();

    await assertSucceeds(getDoc(doc(stuDb, `schools/${SCHOOL_A}/students/stu-1`)));
    await assertSucceeds(getDoc(doc(stuDb, `schools/${SCHOOL_A}/attendance/att-1`)));

    // Another student denied
    await assertFails(getDoc(doc(stuDb, `schools/${SCHOOL_A}/students/stu-2`)));
    await assertFails(getDoc(doc(stuDb, `schools/${SCHOOL_A}/attendance/att-2`)));

    // Student cannot mutate own record
    await assertFails(
      updateDoc(doc(stuDb, `schools/${SCHOOL_A}/students/stu-1`), {
        classId: 'cls-5b',
      })
    );
  });

  // 7. Server-only users writes (protects role, schoolId, accountStatus, isActive, tokenVersion, and lock invariants)
  it('blocks all direct client writes to users documents and preserves self/admin reads only', async () => {
    const stuDb = ctxFor('stu-uid-1', 'student', SCHOOL_A).firestore();
    const adminDb = ctxFor('admin-a', 'school_admin', SCHOOL_A).firestore();
    const superDb = ctxFor('super-a', 'super_admin', SCHOOL_A).firestore();
    const otherAdminDb = ctxFor('admin-b', 'school_admin', SCHOOL_B).firestore();

    // Reads: self and same-school admin allowed; cross-school denied
    await assertSucceeds(getDoc(doc(stuDb, `schools/${SCHOOL_A}/users/stu-uid-1`)));
    await assertSucceeds(getDoc(doc(adminDb, `schools/${SCHOOL_A}/users/stu-uid-1`)));
    await assertFails(getDoc(doc(stuDb, `schools/${SCHOOL_A}/users/admin-a`)));
    await assertFails(getDoc(doc(otherAdminDb, `schools/${SCHOOL_A}/users/stu-uid-1`)));

    // All direct client creates, updates, and deletes denied (even school_admin/super_admin)
    await assertFails(
      updateDoc(doc(stuDb, `schools/${SCHOOL_A}/users/stu-uid-1`), { role: 'school_admin' })
    );
    await assertFails(
      setDoc(doc(adminDb, `schools/${SCHOOL_A}/users/new-super`), {
        schoolId: SCHOOL_A,
        role: 'super_admin',
      })
    );
    await assertFails(
      setDoc(doc(adminDb, `schools/${SCHOOL_A}/users/new-teacher`), {
        schoolId: SCHOOL_A,
        role: 'teacher',
        accountStatus: 'active',
        isActive: true,
        tokenVersion: 1,
      })
    );
    await assertFails(
      updateDoc(doc(adminDb, `schools/${SCHOOL_A}/users/super-a`), { role: 'teacher' })
    );
    await assertFails(
      updateDoc(doc(adminDb, `schools/${SCHOOL_A}/users/stu-uid-1`), {
        accountStatus: 'suspended',
        isActive: false,
        tokenVersion: 99,
      })
    );
    await assertFails(
      updateDoc(doc(superDb, `schools/${SCHOOL_A}/users/super-a`), { displayName: 'Super Updated' })
    );
    await assertFails(deleteDoc(doc(superDb, `schools/${SCHOOL_A}/users/stu-uid-1`)));
  });

  // 8. Unpublished results protection
  it('blocks students and parents from reading unpublished results while allowing published results', async () => {
    const stuDb = ctxFor('stu-uid-1', 'student', SCHOOL_A).firestore();
    const parentDb = ctxFor('parent-a', 'parent', SCHOOL_A).firestore();
    const teacherDb = ctxFor('teacher-a', 'teacher', SCHOOL_A).firestore();

    // Draft results denied to student & parent
    await assertFails(getDoc(doc(stuDb, `schools/${SCHOOL_A}/results/res-draft`)));
    await assertFails(getDoc(doc(parentDb, `schools/${SCHOOL_A}/results/res-draft`)));

    // Published results allowed to student & approved parent
    await assertSucceeds(getDoc(doc(stuDb, `schools/${SCHOOL_A}/results/res-pub`)));
    await assertSucceeds(getDoc(doc(parentDb, `schools/${SCHOOL_A}/results/res-pub`)));

    // Assigned teacher can read draft but cannot publish directly
    await assertSucceeds(getDoc(doc(teacherDb, `schools/${SCHOOL_A}/results/res-draft`)));
    await assertFails(
      updateDoc(doc(teacherDb, `schools/${SCHOOL_A}/results/res-draft`), { isPublished: true })
    );
  });

  // 9. Multi-school isolation (Firestore & Storage)
  it('blocks cross-school reads and writes across schoolId boundaries', async () => {
    const adminADb = ctxFor('admin-a', 'school_admin', SCHOOL_A).firestore();
    const stuBStorage = ctxFor('stu-uid-b1', 'student', SCHOOL_B).storage();

    await assertFails(getDoc(doc(adminADb, `schools/${SCHOOL_B}/students/stu-b1`)));
    await assertFails(
      setDoc(doc(adminADb, `schools/${SCHOOL_B}/students/stu-x`), {
        schoolId: SCHOOL_B,
        displayName: 'Cross tenant write',
      })
    );
    await assertFails(
      getBytes(ref(stuBStorage, `schools/${SCHOOL_A}/study-materials/notes-a.pdf`))
    );
  });

  // 10. Server-only collections & notification field restrictions
  it('rejects client writes to server-only collections and locks notification updates to isRead/readAt', async () => {
    const adminDb = ctxFor('admin-a', 'school_admin', SCHOOL_A).firestore();
    const stuDb = ctxFor('stu-uid-1', 'student', SCHOOL_A).firestore();

    await assertFails(
      setDoc(doc(adminDb, `schools/${SCHOOL_A}/parentChildLinks/fake`), {
        schoolId: SCHOOL_A,
        parentUid: 'p',
        studentId: 'stu-1',
        verificationStatus: 'school_approved',
      })
    );
    await assertFails(
      setDoc(doc(adminDb, `schools/${SCHOOL_A}/teacherAssignments/fake`), {
        schoolId: SCHOOL_A,
        teacherUid: 't',
        classId: 'cls-5b',
        isActive: true,
      })
    );
    await assertFails(setDoc(doc(adminDb, `schools/${SCHOOL_A}/fees/fee-x`), { amountInr: 100 }));
    await assertFails(setDoc(doc(adminDb, `schools/${SCHOOL_A}/payments/pay-x`), { amountInr: 100 }));
    await assertFails(setDoc(doc(adminDb, `schools/${SCHOOL_A}/receipts/rcpt-x`), { code: 'X' }));
    await assertFails(setDoc(doc(adminDb, `schools/${SCHOOL_A}/auditLogs/aud-x`), { action: 'X' }));

    // Student notice audience scoping
    await assertSucceeds(getDoc(doc(stuDb, `schools/${SCHOOL_A}/notices/not-stu`)));
    await assertFails(getDoc(doc(stuDb, `schools/${SCHOOL_A}/notices/not-staff`)));

    // Notification: only isRead/readAt update allowed, no body edits, no create/delete
    await assertSucceeds(
      updateDoc(doc(stuDb, `schools/${SCHOOL_A}/notifications/ntf-1`), {
        isRead: true,
        readAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(stuDb, `schools/${SCHOOL_A}/notifications/ntf-1`), {
        title: 'Tampered',
      })
    );
    await assertFails(deleteDoc(doc(stuDb, `schools/${SCHOOL_A}/notifications/ntf-1`)));
  });

  // 11. Firebase Storage upload/modify/delete protections
  it('enforces Storage MIME allowlists, size limits, role checks, and uploader ownership', async () => {
    const stuStorage = ctxFor('stu-uid-1', 'student', SCHOOL_A).storage();
    const teacherStorage = ctxFor('teacher-a', 'teacher', SCHOOL_A).storage();
    const adminStorage = ctxFor('admin-a', 'school_admin', SCHOOL_A).storage();

    // Student cannot upload study materials
    await assertFails(
      uploadBytes(
        ref(stuStorage, `schools/${SCHOOL_A}/study-materials/stu-upload.pdf`),
        new Uint8Array([1, 2, 3]),
        { contentType: 'application/pdf', customMetadata: { uploadedByUid: 'stu-uid-1' } }
      )
    );

    // Teacher CAN upload valid PDF with own uploadedByUid
    await assertSucceeds(
      uploadBytes(
        ref(teacherStorage, `schools/${SCHOOL_A}/study-materials/valid.pdf`),
        new Uint8Array([37, 80, 68, 70]),
        { contentType: 'application/pdf', customMetadata: { uploadedByUid: 'teacher-a' } }
      )
    );

    // Teacher CANNOT upload HTML or SVG active content
    await assertFails(
      uploadBytes(
        ref(teacherStorage, `schools/${SCHOOL_A}/study-materials/xss.html`),
        new Uint8Array([60, 104, 116, 109, 108, 62]),
        { contentType: 'text/html', customMetadata: { uploadedByUid: 'teacher-a' } }
      )
    );
    await assertFails(
      uploadBytes(
        ref(adminStorage, `schools/${SCHOOL_A}/branding/evil.svg`),
        new Uint8Array([60, 115, 118, 103, 62]),
        { contentType: 'image/svg+xml' }
      )
    );

    // Teacher CANNOT overwrite or delete another teacher's file
    await assertFails(
      uploadBytes(
        ref(teacherStorage, `schools/${SCHOOL_A}/study-materials/notes-other.pdf`),
        new Uint8Array([9, 9, 9]),
        { contentType: 'application/pdf', customMetadata: { uploadedByUid: 'teacher-a' } }
      )
    );
    await assertFails(
      deleteObject(ref(teacherStorage, `schools/${SCHOOL_A}/study-materials/notes-other.pdf`))
    );

    // Teacher CAN delete own file; Admin CAN delete any file
    await assertSucceeds(
      deleteObject(ref(teacherStorage, `schools/${SCHOOL_A}/study-materials/notes-a.pdf`))
    );
    await assertSucceeds(
      deleteObject(ref(adminStorage, `schools/${SCHOOL_A}/study-materials/notes-other.pdf`))
    );

    // Admin branding upload PNG succeeds; non-admin fails; >5MB fails
    await assertSucceeds(
      uploadBytes(
        ref(adminStorage, `schools/${SCHOOL_A}/branding/logo-ok.png`),
        new Uint8Array([137, 80, 78, 71]),
        { contentType: 'image/png' }
      )
    );
    await assertFails(
      uploadBytes(
        ref(teacherStorage, `schools/${SCHOOL_A}/branding/teacher-logo.png`),
        new Uint8Array([137, 80, 78, 71]),
        { contentType: 'image/png' }
      )
    );
    await assertFails(
      uploadBytes(
        ref(adminStorage, `schools/${SCHOOL_A}/branding/too-big.png`),
        new Uint8Array(5 * 1024 * 1024 + 10),
        { contentType: 'image/png' }
      )
    );
  });

  it('locks Phase 2A auth collections to server-only and blocks schoolId mutation on users', async () => {
    const adminDb = ctxFor('admin-a', 'school_admin', SCHOOL_A).firestore();
    const superDb = ctxFor('super-a', 'super_admin', SCHOOL_A).firestore();
    const parentDb = ctxFor('parent-a', 'parent', SCHOOL_A).firestore();
    const studentDb = ctxFor('stu-uid-1', 'student', SCHOOL_A).firestore();

    const serverOnlyCollections = [
      `schools/${SCHOOL_A}/admissionMobileIndex/hash-abc`,
      `schools/${SCHOOL_A}/authChallenges/chl-1`,
      `schools/${SCHOOL_A}/registrationTokens/tok-1`,
      `schools/${SCHOOL_A}/studentCredentialMeta/stu-1`,
    ];

    for (const docPath of serverOnlyCollections) {
      await assertFails(getDoc(doc(adminDb, docPath)));
      await assertFails(setDoc(doc(adminDb, docPath), { schoolId: SCHOOL_A }));
      await assertFails(getDoc(doc(superDb, docPath)));
      await assertFails(setDoc(doc(superDb, docPath), { schoolId: SCHOOL_A }));
      await assertFails(getDoc(doc(parentDb, docPath)));
      await assertFails(getDoc(doc(studentDb, docPath)));
    }

    // importBatches: admins may read own school; nobody may write from client
    await assertSucceeds(getDoc(doc(adminDb, `schools/${SCHOOL_A}/importBatches/imp-1`)));
    await assertFails(setDoc(doc(adminDb, `schools/${SCHOOL_A}/importBatches/imp-1`), { schoolId: SCHOOL_A }));
    await assertFails(getDoc(doc(parentDb, `schools/${SCHOOL_A}/importBatches/imp-1`)));

    // importBatches/{batchId}/chunks/{chunkIndex}: strictly server-only
    const chunkPath = `schools/${SCHOOL_A}/importBatches/imp-1/chunks/0`;
    await assertFails(getDoc(doc(adminDb, chunkPath)));
    await assertFails(setDoc(doc(adminDb, chunkPath), { chunkIndex: 0 }));
    await assertFails(getDoc(doc(superDb, chunkPath)));
    await assertFails(setDoc(doc(superDb, chunkPath), { chunkIndex: 0 }));
    await assertFails(getDoc(doc(parentDb, chunkPath)));
    await assertFails(getDoc(doc(studentDb, chunkPath)));

    // school_admin cannot move a user across schoolId boundaries
    await assertFails(
      updateDoc(doc(adminDb, `schools/${SCHOOL_A}/users/stu-uid-1`), { schoolId: SCHOOL_B })
    );
    // school_admin cannot escalate their own role
    await assertFails(
      updateDoc(doc(adminDb, `schools/${SCHOOL_A}/users/admin-a`), { role: 'super_admin' })
    );
  });

  it('locks all Phase 2B top-level auth lookup collections and school-scoped lock collections to server-only', async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const adminDb = ctxFor('admin-a', 'school_admin', SCHOOL_A).firestore();
    const superDb = ctxFor('super-a', 'super_admin', SCHOOL_A).firestore();
    const parentDb = ctxFor('parent-a', 'parent', SCHOOL_A).firestore();
    const studentDb = ctxFor('stu-uid-1', 'student', SCHOOL_A).firestore();

    const phase2bServerOnlyPaths = [
      'authSessions/hash-session-1',
      'authRegistrationTokens/hash-reg-1',
      'authChallenges/chl-top-1',
      'authRateLimits/hash-bucket-1',
      'authFailedLogins/hash-lock-1',
      'authUserDirectory/usr-1',
      `schools/${SCHOOL_A}/parentMobileLocks/hash-mob-1`,
      `schools/${SCHOOL_A}/staffEmailLocks/hash-email-1`,
      `schools/${SCHOOL_A}/admissionCodeLocks/hash-code-1`,
      `schools/${SCHOOL_A}/studentUsernameLocks/hash-user-1`,
      `schools/${SCHOOL_A}/bootstrapLock/initial`,
    ];

    for (const docPath of phase2bServerOnlyPaths) {
      await assertFails(getDoc(doc(unauthDb, docPath)));
      await assertFails(setDoc(doc(unauthDb, docPath), { schoolId: SCHOOL_A }));
      await assertFails(getDoc(doc(adminDb, docPath)));
      await assertFails(setDoc(doc(adminDb, docPath), { schoolId: SCHOOL_A }));
      await assertFails(getDoc(doc(superDb, docPath)));
      await assertFails(setDoc(doc(superDb, docPath), { schoolId: SCHOOL_A }));
      await assertFails(getDoc(doc(parentDb, docPath)));
      await assertFails(setDoc(doc(parentDb, docPath), { schoolId: SCHOOL_A }));
      await assertFails(getDoc(doc(studentDb, docPath)));
      await assertFails(setDoc(doc(studentDb, docPath), { schoolId: SCHOOL_A }));
    }
  });

  it('locks Phase 2C schools, academicYears, classes, subjects, students, and studentHistory writes to server-only', async () => {
    const adminDb = ctxFor('admin-a', 'school_admin', SCHOOL_A).firestore();
    const superDb = ctxFor('super-a', 'super_admin', SCHOOL_A).firestore();
    const otherAdminDb = ctxFor('admin-b', 'school_admin', SCHOOL_B).firestore();
    const parentDb = ctxFor('parent-a', 'parent', SCHOOL_A).firestore();
    const stuDb = ctxFor('stu-uid-1', 'student', SCHOOL_A).firestore();

    const writeDeniedPaths = [
      `schools/${SCHOOL_A}`,
      `schools/${SCHOOL_A}/academicYears/ay-2026-27`,
      `schools/${SCHOOL_A}/classes/cls-8a`,
      `schools/${SCHOOL_A}/subjects/sub-math`,
      `schools/${SCHOOL_A}/students/stu-1`,
      `schools/${SCHOOL_A}/studentHistory/hst-1`,
      `schools/${SCHOOL_A}/students/stu-1/studentHistory/hst-1`,
    ];

    for (const p of writeDeniedPaths) {
      await assertFails(setDoc(doc(adminDb, p), { schoolId: SCHOOL_A, updated: true }));
      await assertFails(setDoc(doc(superDb, p), { schoolId: SCHOOL_A, updated: true }));
      await assertFails(setDoc(doc(parentDb, p), { schoolId: SCHOOL_A, updated: true }));
      await assertFails(setDoc(doc(stuDb, p), { schoolId: SCHOOL_A, updated: true }));
    }

    // Same-school reads allowed for academic structure; cross-school reads denied
    for (const p of [
      `schools/${SCHOOL_A}/academicYears/ay-2026-27`,
      `schools/${SCHOOL_A}/classes/cls-8a`,
      `schools/${SCHOOL_A}/subjects/sub-math`,
    ]) {
      await assertSucceeds(getDoc(doc(adminDb, p)));
      await assertSucceeds(getDoc(doc(parentDb, p)));
      await assertSucceeds(getDoc(doc(stuDb, p)));
      await assertFails(getDoc(doc(otherAdminDb, p)));
    }

    // Canonical studentHistory reads allowed only to same-school admin
    await assertSucceeds(getDoc(doc(adminDb, `schools/${SCHOOL_A}/studentHistory/hst-1`)));
    await assertFails(getDoc(doc(otherAdminDb, `schools/${SCHOOL_A}/studentHistory/hst-1`)));
    await assertFails(getDoc(doc(parentDb, `schools/${SCHOOL_A}/studentHistory/hst-1`)));
    await assertFails(getDoc(doc(stuDb, `schools/${SCHOOL_A}/studentHistory/hst-1`)));

    // Legacy nested studentHistory path denied to everyone by default-deny
    await assertFails(getDoc(doc(adminDb, `schools/${SCHOOL_A}/students/stu-1/studentHistory/hst-1`)));
    await assertFails(getDoc(doc(superDb, `schools/${SCHOOL_A}/students/stu-1/studentHistory/hst-1`)));
    await assertFails(getDoc(doc(parentDb, `schools/${SCHOOL_A}/students/stu-1/studentHistory/hst-1`)));
    await assertFails(getDoc(doc(stuDb, `schools/${SCHOOL_A}/students/stu-1/studentHistory/hst-1`)));
  });
});
