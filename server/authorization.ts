import type { AuthSessionUser, TeacherClassStudentRowDTO } from '../packages/types';
import type { StoredStudentAdmission, StoredTeacherAssignment } from './authStore';
import { isSameSchoolScope } from '../packages/business-logic';

/**
 * VDA Connect — Centralized Server-Side Authorization Helpers (Phase 2C-2)
 * Never trusts client-supplied role or schoolId values; operates strictly on verified session state.
 */

export interface AuthorizationErrorLike extends Error {
  statusCode: number;
  code: string;
}

export function createAuthzError(statusCode: number, code: string, message: string): AuthorizationErrorLike {
  const err = new Error(message) as AuthorizationErrorLike;
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export function assertTeacherRole(
  actor: AuthSessionUser,
  errorFactory: (statusCode: number, code: string, message: string) => Error = createAuthzError
): void {
  if (actor.role !== 'teacher') {
    throw errorFactory(
      403,
      'TEACHER_ONLY',
      'Only authenticated teacher accounts may access the teacher workspace.'
    );
  }
  if (!actor.schoolId) {
    throw errorFactory(403, 'SCHOOL_SCOPE_VIOLATION', 'Invalid school scope.');
  }
}

export function assertTeacherAssignedToClass(
  actor: AuthSessionUser,
  classId: string,
  assignments: StoredTeacherAssignment[],
  errorFactory: (statusCode: number, code: string, message: string) => Error = createAuthzError
): StoredTeacherAssignment {
  assertTeacherRole(actor, errorFactory);
  const match = assignments.find(
    (a) =>
      a.isActive === true &&
      a.teacherUid === actor.uid &&
      a.classId === classId &&
      isSameSchoolScope(actor.schoolId, a.schoolId)
  );
  if (!match) {
    throw errorFactory(
      403,
      'CLASS_ACCESS_DENIED',
      'You are not actively assigned to this class in your school.'
    );
  }
  return match;
}

/**
 * Strips all sensitive parent PII, blind indexes, internal account IDs, and administrative
 * correction/exit reasons before returning class roster rows to a teacher.
 */
export function sanitizeTeacherStudentRow(student: StoredStudentAdmission): TeacherClassStudentRowDTO {
  return {
    studentId: student.studentId,
    admissionCode: student.admissionCode,
    displayName: student.displayName,
    rollNumber: student.rollNumber,
    classId: student.classId,
    className: student.className,
    sectionName: student.sectionName,
    academicYear: student.academicYear,
    enrollmentStatus: student.enrollmentStatus ?? 'active',
  };
}
