import type {
  AcademicYearDTO,
  AcademicYearStatus,
  AssessmentDTO,
  AssessmentHistoryEntryDTO,
  AssessmentMarkEntryDTO,
  AssessmentStatus,
  AssessmentTermId,
  AuditLogEntry,
  AuthSessionUser,
  CalendarEventDTO,
  CalendarEventStatus,
  CalendarEventType,
  ClassSectionDTO,
  CorrectionRequestStatus,
  DayOfWeek,
  GradeBandDTO,
  GradingConfigDTO,
  HomeworkAttachmentDTO,
  HomeworkDTO,
  HomeworkFeedItemDTO,
  HomeworkHistoryEntryDTO,
  HomeworkReminderRunResult,
  HomeworkStatus,
  HomeworkTrackingStatus,
  NotificationPreferences,
  OneTimeStudentCredential,
  OtpVerifyResponse,
  ParentChildLink,
  ParentChildTimetableResponse,
  ParentDetailDTO,
  ParentDirectoryItemDTO,
  ParentHomeworkTrackingDTO,
  ParentRegistrationCompleteResponse,
  ParentRegistrationInitResponse,
  PeriodSlotDTO,
  PersistedNotificationDTO,
  ReportCardDTO,
  ReportCardStatus,
  ResultCorrectionRequestDTO,
  ScheduleConfigDTO,
  SchoolProfileDTO,
  StaffAccountStatus,
  StaffAccountSummary,
  StudentAcademicProgressDTO,
  StudentEnrollmentStatus,
  StudentHistoryEventDTO,
  StudentImportCommitResult,
  StudentImportJobSummary,
  StudentImportValidationReport,
  StudentParentLinkDTO,
  StudentSelfProfileDTO,
  StudentSummaryDTO,
  SubjectDTO,
  MarkEntryStatus,
  TeacherAssignmentDTO,
  TeacherClassDetailDTO,
  TeacherClassStudentRowDTO,
  TeacherWorkspaceAssignmentDTO,
  TeacherWorkspaceProfileDTO,
  TimetableConflictDTO,
  TimetableDTO,
  TimetableEntryDTO,
  TimetableHistoryEntryDTO,
  UserRole,
} from '@packages/types';

/**
 * VDA Connect — Client Auth & School Administration API Wrapper (Phase 2C)
 * Session bearer tokens are kept strictly in React memory (never localStorage/sessionStorage).
 */

export interface AuthPublicStatus {
  schools: Array<{
    id: string;
    name: string;
    shortName: string;
    academicYear: string;
    isDemoInstance: boolean;
  }>;
  smsProviderConfigured: boolean;
  smsProviderName: string;
  firebaseAdminConfigured: boolean;
  storageBackend?: 'firestore' | 'firestore_emulator' | 'memory_preview';
  ephemeralPreviewSecrets: boolean;
  adminBootstrapRequired: boolean;
  adminEnvOverrideActive: boolean;
  independentStudentLoginEnabled?: boolean;
  productionReady?: boolean;
}

export interface LinkedChildSummary {
  studentId: string;
  admissionCode: string;
  displayName: string;
  className: string;
  sectionName: string;
  rollNumber?: number;
  academicYear?: string;
  enrollmentStatus?: StudentEnrollmentStatus;
  isActiveEnrollment?: boolean;
  classTeacherName?: string;
  subjects?: Array<{ name: string; code: string }>;
  username: string;
  relationship: 'mother' | 'father' | 'guardian';
  initialCredentialIssued?: boolean;
  resetCount: number;
  lastResetAtIso?: string;
  studentCanChangePassword: false;
  studentLoginEnabled?: boolean;
  canResetStudentPassword?: boolean;
}

export interface RolePermissionsMatrixResponse {
  matrix: Record<UserRole, readonly string[]>;
  accessPolicy: {
    parentAccess: string;
    studentAccess: string;
  };
}

export interface PaginatedResponse {
  nextCursor: string | null;
  hasMore: boolean;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'VDA-Connect',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(path, {
    method: options.method || (options.body !== undefined ? 'POST' : 'GET'),
    headers,
    credentials: 'same-origin',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const errObj =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    throw new ApiClientError(
      res.status,
      typeof errObj.code === 'string' ? errObj.code : 'REQUEST_FAILED',
      typeof errObj.error === 'string'
        ? errObj.error
        : 'Unable to complete this request. Check your connection and try again.',
      errObj.details
    );
  }

  return payload as T;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      qs.set(k, String(v));
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const authApi = {
  getStatus: (schoolId: string) =>
    apiRequest<AuthPublicStatus>(`/api/auth/status${buildQuery({ schoolId })}`),

  bootstrapAdmin: (body: {
    schoolId: string;
    displayName: string;
    email: string;
    password: string;
    confirmPassword: string;
  }) =>
    apiRequest<{ user: AuthSessionUser; accessToken: string }>('/api/auth/bootstrap-admin', {
      body,
    }),

  initiateParentRegister: (body: { schoolId: string; mobileNumber: string }) =>
    apiRequest<ParentRegistrationInitResponse>('/api/auth/parent/register/initiate', { body }),

  resendParentRegisterOtp: (challengeId: string) =>
    apiRequest<ParentRegistrationInitResponse>('/api/auth/parent/register/resend', {
      body: { challengeId },
    }),

  verifyOtp: (body: { challengeId: string; otpCode: string }) =>
    apiRequest<OtpVerifyResponse>('/api/auth/otp/verify', { body }),

  completeParentRegister: (body: {
    registrationToken: string;
    displayName?: string;
    password: string;
    confirmPassword: string;
  }) =>
    apiRequest<ParentRegistrationCompleteResponse>('/api/auth/parent/register/complete', {
      body,
    }),

  initiateForgotPassword: (body: { schoolId: string; mobileNumber: string }) =>
    apiRequest<ParentRegistrationInitResponse>('/api/auth/forgot-password/initiate', { body }),

  completeForgotPassword: (body: {
    registrationToken: string;
    newPassword: string;
    confirmPassword: string;
  }) =>
    apiRequest<{ reset: true; message: string }>('/api/auth/forgot-password/complete', { body }),

  loginParent: (body: { schoolId: string; mobileNumber: string; password: string }) =>
    apiRequest<{ user: AuthSessionUser; accessToken: string }>('/api/auth/login/parent', { body }),

  loginStudent: (body: { schoolId: string; username: string; password: string }) =>
    apiRequest<{ user: AuthSessionUser; accessToken: string }>('/api/auth/login/student', { body }),

  loginStaff: (body: { schoolId: string; email: string; password: string }) =>
    apiRequest<{ user: AuthSessionUser; accessToken: string }>('/api/auth/login/staff', { body }),

  me: (token: string) => apiRequest<{ user: AuthSessionUser }>('/api/auth/me', { token }),

  logout: (token: string | null) =>
    apiRequest<{ signedOut: true }>('/api/auth/logout', { method: 'POST', token }),

  // Student read-only profile
  getStudentProfile: (token: string) =>
    apiRequest<{ profile: StudentSelfProfileDTO }>('/api/student/profile', { token }),

  // Parent linked children & parent-only student password issuance/reset
  listLinkedChildren: (token: string) =>
    apiRequest<{ children: LinkedChildSummary[] }>('/api/parent/children', { token }),

  resetStudentPassword: (token: string, studentId: string) =>
    apiRequest<OneTimeStudentCredential>(
      `/api/parent/students/${encodeURIComponent(studentId)}/reset-password`,
      { method: 'POST', token }
    ),

  // Phase 2C: School profile & settings
  getSchoolProfile: (token: string, schoolId?: string) =>
    apiRequest<{ school: SchoolProfileDTO }>(`/api/admin/school${buildQuery({ schoolId })}`, {
      token,
    }),

  updateSchoolProfile: (
    token: string,
    body: {
      schoolId?: string;
      name?: string;
      shortName?: string;
      motto?: string;
      location?: string;
      timezone?: string;
      contactEmail?: string;
      contactPhone?: string;
      address?: string;
      logoUrl?: string;
      academicSettings?: {
        schoolCode?: string;
        gradingScale?: string;
        workingDaysPerWeek?: number;
        defaultClassCapacity?: number;
      };
    }
  ) =>
    apiRequest<{ school: SchoolProfileDTO }>('/api/admin/school', {
      method: 'PATCH',
      token,
      body,
    }),

  // Phase 2C: Academic years
  listAcademicYears: (token: string, schoolId?: string) =>
    apiRequest<{ academicYears: AcademicYearDTO[] }>(
      `/api/admin/academic-years${buildQuery({ schoolId })}`,
      { token }
    ),

  createAcademicYear: (
    token: string,
    body: { schoolId?: string; label: string; startDateIso: string; endDateIso: string }
  ) =>
    apiRequest<{ academicYear: AcademicYearDTO }>('/api/admin/academic-years', {
      token,
      body,
    }),

  updateAcademicYear: (
    token: string,
    yearId: string,
    body: {
      schoolId?: string;
      status?: AcademicYearStatus;
      isDefault?: boolean;
      startDateIso?: string;
      endDateIso?: string;
    }
  ) =>
    apiRequest<{ academicYear: AcademicYearDTO }>(
      `/api/admin/academic-years/${encodeURIComponent(yearId)}`,
      { method: 'PATCH', token, body }
    ),

  // Phase 2C: Classes & sections (hotspot-free active counts)
  listClasses: (token: string, params: { schoolId?: string; academicYearId?: string } = {}) =>
    apiRequest<{ classes: ClassSectionDTO[] }>(
      `/api/admin/classes${buildQuery(params)}`,
      { token }
    ),

  createClass: (
    token: string,
    body: {
      schoolId?: string;
      academicYearId: string;
      gradeName: string;
      sectionName: string;
      classTeacherUid?: string;
      capacity?: number;
    }
  ) =>
    apiRequest<{ classSection: ClassSectionDTO }>('/api/admin/classes', {
      token,
      body,
    }),

  updateClass: (
    token: string,
    classId: string,
    body: {
      schoolId?: string;
      gradeName?: string;
      sectionName?: string;
      classTeacherUid?: string | null;
      capacity?: number | null;
      isActive?: boolean;
    }
  ) =>
    apiRequest<{ classSection: ClassSectionDTO }>(
      `/api/admin/classes/${encodeURIComponent(classId)}`,
      { method: 'PATCH', token, body }
    ),

  // Phase 2C: Subjects catalog
  listSubjects: (token: string, schoolId?: string) =>
    apiRequest<{ subjects: SubjectDTO[] }>(`/api/admin/subjects${buildQuery({ schoolId })}`, {
      token,
    }),

  createSubject: (
    token: string,
    body: {
      schoolId?: string;
      name: string;
      code: string;
      department?: string;
      academicYearId?: string;
      classIds?: string[];
      isElective?: boolean;
      combinationGroup?: string;
    }
  ) =>
    apiRequest<{ subject: SubjectDTO }>('/api/admin/subjects', { token, body }),

  updateSubject: (
    token: string,
    subjectId: string,
    body: {
      schoolId?: string;
      name?: string;
      code?: string;
      department?: string;
      academicYearId?: string | null;
      classIds?: string[];
      isElective?: boolean;
      combinationGroup?: string | null;
      isActive?: boolean;
    }
  ) =>
    apiRequest<{ subject: SubjectDTO }>(
      `/api/admin/subjects/${encodeURIComponent(subjectId)}`,
      { method: 'PATCH', token, body }
    ),

  getRolePermissions: (token: string) =>
    apiRequest<RolePermissionsMatrixResponse>('/api/admin/roles/permissions', { token }),

  // Staff accounts & lifecycle
  listStaff: (
    token: string,
    schoolId: string,
    params: {
      role?: UserRole;
      accountStatus?: StaffAccountStatus;
      limit?: number;
      cursor?: string;
    } = {}
  ) =>
    apiRequest<{ staff: StaffAccountSummary[] } & PaginatedResponse>(
      `/api/admin/staff${buildQuery({ schoolId, ...params })}`,
      { token }
    ),

  createStaff: (
    token: string,
    body: {
      schoolId?: string;
      displayName: string;
      email: string;
      role: UserRole;
      employeeCode?: string;
      department?: string;
      qualification?: string;
      contactMobile?: string;
      initialPassword: string;
    }
  ) => apiRequest<{ staff: StaffAccountSummary }>('/api/admin/staff', { token, body }),

  updateStaff: (
    token: string,
    uid: string,
    body: {
      role?: UserRole;
      isActive?: boolean;
      accountStatus?: StaffAccountStatus;
      statusReason?: string;
      displayName?: string;
      department?: string;
      employeeCode?: string;
      qualification?: string;
      contactMobile?: string;
    }
  ) =>
    apiRequest<{ staff: StaffAccountSummary }>(`/api/admin/staff/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      token,
      body,
    }),

  revokeStaffSessions: (token: string, uid: string, schoolId?: string) =>
    apiRequest<{ revoked: true }>(
      `/api/admin/staff/${encodeURIComponent(uid)}/revoke-sessions`,
      { method: 'POST', token, body: { schoolId } }
    ),

  // Teacher assignments
  listTeacherAssignments: (token: string, teacherUid: string, schoolId?: string) =>
    apiRequest<{ assignments: TeacherAssignmentDTO[] }>(
      `/api/admin/teachers/${encodeURIComponent(teacherUid)}/assignments${buildQuery({ schoolId })}`,
      { token }
    ),

  replaceTeacherAssignments: (
    token: string,
    teacherUid: string,
    body: {
      schoolId?: string;
      assignments: Array<{
        classId: string;
        academicYearId: string;
        sectionName: string;
        subjectIds: string[];
        isClassTeacher: boolean;
        isActive: boolean;
      }>;
    }
  ) =>
    apiRequest<{ assignments: TeacherAssignmentDTO[] }>(
      `/api/admin/teachers/${encodeURIComponent(teacherUid)}/assignments`,
      { method: 'PUT', token, body }
    ),

  // Official Student Directory, Profile, Corrections, Lifecycle, History & Reassign
  listStudents: (
    token: string,
    params: {
      schoolId?: string;
      academicYear?: string;
      classId?: string;
      sectionName?: string;
      enrollmentStatus?: StudentEnrollmentStatus;
      search?: string;
      searchField?: 'name' | 'admissionCode';
      limit?: number;
      cursor?: string;
    }
  ) =>
    apiRequest<{ students: StudentSummaryDTO[] } & PaginatedResponse>(
      `/api/admin/students${buildQuery(params)}`,
      { token }
    ),

  createStudent: (
    token: string,
    body: {
      schoolId?: string;
      admissionCode: string;
      displayName: string;
      classId?: string;
      className: string;
      sectionName: string;
      rollNumber: number;
      academicYear: string;
      parentMobile: string;
      parentName?: string;
      relationship?: 'mother' | 'father' | 'guardian';
      admissionDateIso?: string;
    }
  ) => apiRequest<{ student: StudentSummaryDTO }>('/api/admin/students', { token, body }),

  getStudentDetail: (token: string, studentId: string, schoolId?: string) =>
    apiRequest<{ student: StudentSummaryDTO }>(
      `/api/admin/students/${encodeURIComponent(studentId)}${buildQuery({ schoolId })}`,
      { token }
    ),

  updateStudentOfficial: (
    token: string,
    studentId: string,
    body: {
      schoolId?: string;
      admissionCode?: string;
      displayName?: string;
      classId?: string;
      className?: string;
      sectionName?: string;
      rollNumber?: number;
      academicYear?: string;
      parentMobile?: string;
      parentName?: string;
      relationship?: 'mother' | 'father' | 'guardian';
      admissionDateIso?: string;
      correctionReason: string;
      idempotencyKey?: string;
    }
  ) =>
    apiRequest<{ student: StudentSummaryDTO; historyEvent: StudentHistoryEventDTO }>(
      `/api/admin/students/${encodeURIComponent(studentId)}`,
      { method: 'PATCH', token, body }
    ),

  transitionStudentLifecycle: (
    token: string,
    studentId: string,
    body: {
      schoolId?: string;
      action: 'transfer' | 'withdraw' | 'graduate' | 'reactivate';
      effectiveDateIso: string;
      reason: string;
      transferDestinationSchool?: string;
      idempotencyKey?: string;
    }
  ) =>
    apiRequest<{ student: StudentSummaryDTO; historyEvent: StudentHistoryEventDTO }>(
      `/api/admin/students/${encodeURIComponent(studentId)}/lifecycle`,
      { method: 'POST', token, body }
    ),

  reassignStudentsClass: (
    token: string,
    body: {
      schoolId?: string;
      studentIds: string[];
      targetClassId: string;
      targetClassName: string;
      targetSectionName: string;
      targetAcademicYear: string;
      reason: string;
      idempotencyKey?: string;
    }
  ) =>
    apiRequest<{ updatedCount: number; skippedAlreadyApplied: number }>(
      '/api/admin/students/reassign-class',
      { method: 'POST', token, body }
    ),

  listStudentHistory: (
    token: string,
    studentId: string,
    params: { schoolId?: string; limit?: number; cursor?: string } = {}
  ) =>
    apiRequest<{ events: StudentHistoryEventDTO[] } & PaginatedResponse>(
      `/api/admin/students/${encodeURIComponent(studentId)}/history${buildQuery(params)}`,
      { token }
    ),

  // Multi-parent link management (with live revocation)
  listStudentParents: (token: string, studentId: string, schoolId?: string) =>
    apiRequest<{ parents: StudentParentLinkDTO[] }>(
      `/api/admin/students/${encodeURIComponent(studentId)}/parents${buildQuery({ schoolId })}`,
      { token }
    ),

  linkParentToStudent: (
    token: string,
    body: {
      schoolId?: string;
      parentUid: string;
      studentId: string;
      relationship?: 'mother' | 'father' | 'guardian';
    }
  ) => apiRequest<{ link: ParentChildLink }>('/api/admin/parent-links', { token, body }),

  revokeParentLink: (
    token: string,
    linkId: string,
    body: { schoolId?: string; reason: string }
  ) =>
    apiRequest<{ link: ParentChildLink }>(
      `/api/admin/parent-links/${encodeURIComponent(linkId)}/revoke`,
      { method: 'PATCH', token, body }
    ),

  approveParentLink: (
    token: string,
    linkId: string,
    body: { schoolId?: string; note?: string } = {}
  ) =>
    apiRequest<{ link: ParentChildLink }>(
      `/api/admin/parent-links/${encodeURIComponent(linkId)}/approve`,
      { method: 'PATCH', token, body }
    ),

  // Phase 2C-2: Parent Directory & Status Lifecycle
  listParents: (
    token: string,
    schoolId: string,
    params: {
      accountStatus?: StaffAccountStatus;
      isActive?: boolean;
      search?: string;
      limit?: number;
      cursor?: string;
    } = {}
  ) =>
    apiRequest<{ parents: ParentDirectoryItemDTO[] } & PaginatedResponse>(
      `/api/admin/parents${buildQuery({ schoolId, ...params })}`,
      { token }
    ),

  getParentDetail: (token: string, parentUid: string, schoolId?: string) =>
    apiRequest<ParentDetailDTO>(
      `/api/admin/parents/${encodeURIComponent(parentUid)}${buildQuery({ schoolId })}`,
      { token }
    ),

  updateParentStatus: (
    token: string,
    parentUid: string,
    body: { schoolId?: string; accountStatus: StaffAccountStatus; statusReason: string }
  ) =>
    apiRequest<{ parent: ParentDirectoryItemDTO }>(
      `/api/admin/parents/${encodeURIComponent(parentUid)}`,
      { method: 'PATCH', token, body }
    ),

  // Resumable CSV/XLSX roster imports
  listImportJobs: (token: string, schoolId?: string, limit = 25) =>
    apiRequest<{ imports: StudentImportJobSummary[] }>(
      `/api/admin/students/imports${buildQuery({ schoolId, limit })}`,
      { token }
    ),

  getImportJob: (token: string, importId: string, schoolId?: string) =>
    apiRequest<{ importJob: StudentImportJobSummary }>(
      `/api/admin/students/imports/${encodeURIComponent(importId)}${buildQuery({ schoolId })}`,
      { token }
    ),

  validateStudentImport: (
    token: string,
    body: { schoolId: string; academicYear: string; fileName: string; fileBase64: string }
  ) =>
    apiRequest<StudentImportValidationReport>('/api/admin/students/import/validate', {
      token,
      body,
    }),

  commitStudentImport: (
    token: string,
    body: {
      schoolId: string;
      academicYear: string;
      fileName: string;
      fileBase64: string;
      importId?: string;
    }
  ) =>
    apiRequest<StudentImportCommitResult>('/api/admin/students/import/commit', {
      token,
      body,
    }),

  resumeStudentImport: (
    token: string,
    importId: string,
    body: { schoolId: string; academicYear: string; fileName: string; fileBase64: string }
  ) =>
    apiRequest<StudentImportCommitResult>(
      `/api/admin/students/import/${encodeURIComponent(importId)}/resume`,
      { token, body }
    ),

  // Phase 2C-2 Stage 4: Read-only teacher workspace
  getTeacherProfile: (token: string) =>
    apiRequest<{ profile: TeacherWorkspaceProfileDTO }>('/api/teacher/me/profile', { token }),

  listTeacherWorkspaceAssignments: (token: string) =>
    apiRequest<{ assignments: TeacherWorkspaceAssignmentDTO[] }>('/api/teacher/me/assignments', {
      token,
    }),

  getTeacherClassDetail: (token: string, classId: string) =>
    apiRequest<{ classDetail: TeacherClassDetailDTO }>(
      `/api/teacher/classes/${encodeURIComponent(classId)}`,
      { token }
    ),

  listTeacherClassStudents: (
    token: string,
    classId: string,
    params: { limit?: number; cursor?: string } = {}
  ) =>
    apiRequest<{ students: TeacherClassStudentRowDTO[] } & PaginatedResponse>(
      `/api/teacher/classes/${encodeURIComponent(classId)}/students${buildQuery(params)}`,
      { token }
    ),

  // Audit logs (paginated + filterable)
  listAuditLogs: (
    token: string,
    schoolId: string,
    params: { entityType?: AuditLogEntry['entityType']; limit?: number; cursor?: string } = {}
  ) =>
    apiRequest<{ logs: AuditLogEntry[] } & PaginatedResponse>(
      `/api/admin/audit-logs${buildQuery({ schoolId, ...params })}`,
      { token }
    ),

  // Phase 3A: Admin schedule config, timetables & revision history
  getScheduleConfig: (token: string, params: { schoolId?: string; academicYearId?: string } = {}) =>
    apiRequest<{ scheduleConfig: ScheduleConfigDTO | null }>(
      `/api/admin/schedule-config${buildQuery(params)}`,
      { token }
    ),

  upsertScheduleConfig: (
    token: string,
    schoolId: string,
    body: { academicYearId: string; schoolDays: DayOfWeek[]; periods: PeriodSlotDTO[] }
  ) =>
    apiRequest<{ scheduleConfig: ScheduleConfigDTO }>(
      `/api/admin/schedule-config${buildQuery({ schoolId })}`,
      { method: 'PUT', token, body }
    ),

  listAdminTimetables: (
    token: string,
    params: { schoolId?: string; academicYearId?: string } = {}
  ) =>
    apiRequest<{ timetables: TimetableDTO[] }>(
      `/api/admin/timetables${buildQuery(params)}`,
      { token }
    ),

  getAdminTimetable: (token: string, classId: string, schoolId?: string) =>
    apiRequest<{
      timetable: TimetableDTO | null;
      scheduleConfig: ScheduleConfigDTO | null;
      conflicts: TimetableConflictDTO[];
    }>(`/api/admin/timetables/${encodeURIComponent(classId)}${buildQuery({ schoolId })}`, {
      token,
    }),

  saveTimetableDraft: (
    token: string,
    classId: string,
    schoolId: string,
    body: { entries: TimetableEntryDTO[] }
  ) =>
    apiRequest<{ timetable: TimetableDTO }>(
      `/api/admin/timetables/${encodeURIComponent(classId)}${buildQuery({ schoolId })}`,
      { method: 'PUT', token, body }
    ),

  publishTimetable: (
    token: string,
    classId: string,
    schoolId: string,
    body: { summary?: string; notifyParents?: boolean } = {}
  ) =>
    apiRequest<{
      timetable: TimetableDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>(`/api/admin/timetables/${encodeURIComponent(classId)}/publish${buildQuery({ schoolId })}`, {
      method: 'POST',
      token,
      body,
    }),

  listTimetableHistory: (
    token: string,
    classId: string,
    params: { schoolId?: string; limit?: number } = {}
  ) =>
    apiRequest<{ history: TimetableHistoryEntryDTO[] }>(
      `/api/admin/timetables/${encodeURIComponent(classId)}/history${buildQuery(params)}`,
      { token }
    ),

  // Phase 3A: Admin academic calendar events
  listAdminCalendarEvents: (
    token: string,
    params: {
      schoolId?: string;
      academicYearId?: string;
      status?: CalendarEventStatus;
      eventType?: CalendarEventType;
    } = {}
  ) =>
    apiRequest<{ events: CalendarEventDTO[] }>(
      `/api/admin/calendar-events${buildQuery(params)}`,
      { token }
    ),

  createCalendarEvent: (
    token: string,
    schoolId: string,
    body: {
      academicYearId: string;
      title: string;
      description?: string;
      eventType: CalendarEventType;
      startDateIso: string;
      endDateIso: string;
      startTime?: string;
      endTime?: string;
      location?: string;
      isAllClasses: boolean;
      targetClassIds?: string[];
      isAdminVerified?: boolean;
      publishImmediately?: boolean;
      notifyParents?: boolean;
    }
  ) =>
    apiRequest<{
      event: CalendarEventDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>(`/api/admin/calendar-events${buildQuery({ schoolId })}`, {
      method: 'POST',
      token,
      body,
    }),

  updateCalendarEvent: (
    token: string,
    eventId: string,
    schoolId: string,
    body: Partial<{
      title: string;
      description: string;
      eventType: CalendarEventType;
      startDateIso: string;
      endDateIso: string;
      startTime: string | null;
      endTime: string | null;
      location: string | null;
      isAllClasses: boolean;
      targetClassIds: string[];
      isAdminVerified: boolean;
    }>
  ) =>
    apiRequest<{ event: CalendarEventDTO }>(
      `/api/admin/calendar-events/${encodeURIComponent(eventId)}${buildQuery({ schoolId })}`,
      { method: 'PATCH', token, body }
    ),

  publishCalendarEvent: (
    token: string,
    eventId: string,
    schoolId: string,
    body: { notifyParents?: boolean } = {}
  ) =>
    apiRequest<{
      event: CalendarEventDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>(
      `/api/admin/calendar-events/${encodeURIComponent(eventId)}/publish${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  deleteCalendarEvent: (token: string, eventId: string, schoolId: string) =>
    apiRequest<{ deleted: true }>(
      `/api/admin/calendar-events/${encodeURIComponent(eventId)}${buildQuery({ schoolId })}`,
      { method: 'DELETE', token }
    ),

  // Phase 3A: Parent read-only timetable & calendar
  getParentChildTimetable: (token: string, studentId: string, day?: DayOfWeek) =>
    apiRequest<ParentChildTimetableResponse>(
      `/api/parent/children/${encodeURIComponent(studentId)}/timetable${buildQuery({ day })}`,
      { token }
    ),

  listParentCalendarEvents: (
    token: string,
    params: { studentId?: string; eventType?: CalendarEventType } = {}
  ) =>
    apiRequest<{ events: CalendarEventDTO[] }>(
      `/api/parent/calendar-events${buildQuery(params)}`,
      { token }
    ),

  // Phase 3A: Teacher read-only assigned-class timetable & calendar
  getTeacherClassTimetable: (token: string, classId: string) =>
    apiRequest<{ scheduleConfig: ScheduleConfigDTO | null; timetable: TimetableDTO | null }>(
      `/api/teacher/classes/${encodeURIComponent(classId)}/timetable`,
      { token }
    ),

  listTeacherCalendarEvents: (token: string, eventType?: CalendarEventType) =>
    apiRequest<{ events: CalendarEventDTO[] }>(
      `/api/teacher/calendar-events${buildQuery({ eventType })}`,
      { token }
    ),

  // Phase 3A: Persisted notifications & user preferences
  listMyNotifications: (token: string, limit = 50) =>
    apiRequest<{ notifications: PersistedNotificationDTO[] }>(
      `/api/notifications${buildQuery({ limit })}`,
      { token }
    ),

  markMyNotificationRead: (token: string, notificationId: string) =>
    apiRequest<{ notification: PersistedNotificationDTO }>(
      `/api/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: 'PATCH', token }
    ),

  getMyNotificationPreferences: (token: string) =>
    apiRequest<{ preferences: NotificationPreferences }>('/api/notifications/preferences', {
      token,
    }),

  updateMyNotificationPreferences: (
    token: string,
    body: Partial<NotificationPreferences>
  ) =>
    apiRequest<{ preferences: NotificationPreferences }>('/api/notifications/preferences', {
      method: 'PUT',
      token,
      body,
    }),

  // Phase 3B: Teacher homework & assignments (assigned class & subject scoped)
  listTeacherHomework: (
    token: string,
    params: { classId?: string; status?: HomeworkStatus; limit?: number } = {}
  ) =>
    apiRequest<{ homework: HomeworkDTO[] }>(
      `/api/teacher/homework${buildQuery(params)}`,
      { token }
    ),

  createTeacherHomework: (
    token: string,
    body: {
      classId: string;
      subjectId: string;
      title: string;
      instructions: string;
      dueDateIso: string;
      dueTime?: string;
      publishImmediately?: boolean;
      notifyParents?: boolean;
    }
  ) =>
    apiRequest<{
      homework: HomeworkDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>('/api/teacher/homework', { method: 'POST', token, body }),

  updateTeacherHomework: (
    token: string,
    homeworkId: string,
    body: {
      subjectId?: string;
      title?: string;
      instructions?: string;
      dueDateIso?: string;
      dueTime?: string | null;
    }
  ) =>
    apiRequest<{ homework: HomeworkDTO }>(
      `/api/teacher/homework/${encodeURIComponent(homeworkId)}`,
      { method: 'PATCH', token, body }
    ),

  publishTeacherHomework: (
    token: string,
    homeworkId: string,
    body: { notifyParents?: boolean; summary?: string } = {}
  ) =>
    apiRequest<{
      homework: HomeworkDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>(`/api/teacher/homework/${encodeURIComponent(homeworkId)}/publish`, {
      method: 'POST',
      token,
      body,
    }),

  closeTeacherHomework: (token: string, homeworkId: string) =>
    apiRequest<{ homework: HomeworkDTO }>(
      `/api/teacher/homework/${encodeURIComponent(homeworkId)}/close`,
      { method: 'POST', token }
    ),

  listTeacherHomeworkHistory: (token: string, homeworkId: string, limit = 50) =>
    apiRequest<{ history: HomeworkHistoryEntryDTO[] }>(
      `/api/teacher/homework/${encodeURIComponent(homeworkId)}/history${buildQuery({ limit })}`,
      { token }
    ),

  // Phase 3B: Admin homework oversight, history, archiving & reminders
  listAdminHomework: (
    token: string,
    params: {
      schoolId?: string;
      classId?: string;
      subjectId?: string;
      teacherUid?: string;
      status?: HomeworkStatus;
      limit?: number;
    } = {}
  ) =>
    apiRequest<{ homework: HomeworkDTO[] }>(
      `/api/admin/homework${buildQuery(params)}`,
      { token }
    ),

  publishAdminHomework: (
    token: string,
    homeworkId: string,
    schoolId: string,
    body: { notifyParents?: boolean; summary?: string } = {}
  ) =>
    apiRequest<{
      homework: HomeworkDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>(
      `/api/admin/homework/${encodeURIComponent(homeworkId)}/publish${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  archiveAdminHomework: (token: string, homeworkId: string, schoolId: string) =>
    apiRequest<{ homework: HomeworkDTO }>(
      `/api/admin/homework/${encodeURIComponent(homeworkId)}/archive${buildQuery({ schoolId })}`,
      { method: 'POST', token }
    ),

  listAdminHomeworkHistory: (
    token: string,
    homeworkId: string,
    params: { schoolId?: string; limit?: number } = {}
  ) =>
    apiRequest<{ history: HomeworkHistoryEntryDTO[] }>(
      `/api/admin/homework/${encodeURIComponent(homeworkId)}/history${buildQuery(params)}`,
      { token }
    ),

  sendHomeworkReminders: (
    token: string,
    schoolId: string,
    body: { daysAhead?: number } = {}
  ) =>
    apiRequest<HomeworkReminderRunResult>(
      `/api/admin/homework/send-reminders${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  // Phase 3B: Secure server-mediated homework attachments
  uploadHomeworkAttachment: (
    token: string,
    homeworkId: string,
    body: { fileName: string; mimeType: string; contentBase64: string },
    schoolId?: string
  ) =>
    apiRequest<{ attachment: HomeworkAttachmentDTO; homework: HomeworkDTO }>(
      `/api/homework/${encodeURIComponent(homeworkId)}/attachments${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  deleteHomeworkAttachment: (
    token: string,
    homeworkId: string,
    attachmentId: string,
    schoolId?: string
  ) =>
    apiRequest<{ homework: HomeworkDTO }>(
      `/api/homework/${encodeURIComponent(homeworkId)}/attachments/${encodeURIComponent(attachmentId)}${buildQuery({ schoolId })}`,
      { method: 'DELETE', token }
    ),

  /** Fetches attachment via Authorization Bearer header (never query string token) and triggers download. */
  downloadHomeworkAttachment: async (
    token: string,
    attachment: Pick<HomeworkAttachmentDTO, 'downloadPath' | 'fileName'>
  ): Promise<void> => {
    const res = await fetch(attachment.downloadPath, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Requested-With': 'VDA-Connect',
      },
      credentials: 'same-origin',
    });
    if (!res.ok) {
      let message = 'Unable to download attachment right now.';
      let code = 'DOWNLOAD_FAILED';
      try {
        const errObj = (await res.json()) as Record<string, unknown>;
        if (typeof errObj.error === 'string') message = errObj.error;
        if (typeof errObj.code === 'string') code = errObj.code;
      } catch {
        // non-JSON error body
      }
      throw new ApiClientError(res.status, code, message);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = attachment.fileName;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  },

  // Phase 3B: Parent multi-child homework feed & tracking
  listParentHomework: (
    token: string,
    params: { studentId?: string; status?: HomeworkTrackingStatus; limit?: number } = {}
  ) =>
    apiRequest<{ feed: HomeworkFeedItemDTO[] }>(
      `/api/parent/homework${buildQuery(params)}`,
      { token }
    ),

  updateParentHomeworkTracking: (
    token: string,
    homeworkId: string,
    body: { studentId: string; status: HomeworkTrackingStatus; parentNote?: string }
  ) =>
    apiRequest<{ tracking: ParentHomeworkTrackingDTO }>(
      `/api/parent/homework/${encodeURIComponent(homeworkId)}/tracking`,
      { method: 'PUT', token, body }
    ),

  // ===========================================================================
  // Phase 3C: Academic Progress, Assessments, Corrections & Report Cards
  // ===========================================================================

  getGradingConfig: (token: string, params: { schoolId?: string; academicYearId?: string } = {}) =>
    apiRequest<{ gradingConfig: GradingConfigDTO }>(
      `/api/admin/grading-config${buildQuery(params)}`,
      { token }
    ),

  upsertGradingConfig: (
    token: string,
    schoolId: string,
    body: { academicYearId: string; passPercentage: number; bands: GradeBandDTO[] }
  ) =>
    apiRequest<{ gradingConfig: GradingConfigDTO }>(
      `/api/admin/grading-config${buildQuery({ schoolId })}`,
      { method: 'PUT', token, body }
    ),

  // Teacher assessments & marks entry
  listTeacherAssessments: (
    token: string,
    params: {
      classId?: string;
      termId?: AssessmentTermId;
      status?: AssessmentStatus;
      limit?: number;
    } = {}
  ) =>
    apiRequest<{ assessments: AssessmentDTO[] }>(
      `/api/teacher/assessments${buildQuery(params)}`,
      { token }
    ),

  createAssessment: (
    token: string,
    body: {
      academicYearId: string;
      termId: AssessmentTermId;
      classId: string;
      subjectId: string;
      title: string;
      assessmentDateIso: string;
      maxMarks: number;
      passingMarks: number;
    }
  ) =>
    apiRequest<{ assessment: AssessmentDTO }>('/api/teacher/assessments', {
      method: 'POST',
      token,
      body,
    }),

  getTeacherAssessmentDetail: (token: string, assessmentId: string) =>
    apiRequest<{
      assessment: AssessmentDTO;
      students: Array<{
        studentId: string;
        displayName: string;
        admissionCode: string;
        rollNumber: number;
        entry: AssessmentMarkEntryDTO | null;
      }>;
    }>(`/api/teacher/assessments/${encodeURIComponent(assessmentId)}`, { token }),

  updateAssessment: (
    token: string,
    assessmentId: string,
    body: {
      termId?: AssessmentTermId;
      title?: string;
      assessmentDateIso?: string;
      maxMarks?: number;
      passingMarks?: number;
    }
  ) =>
    apiRequest<{ assessment: AssessmentDTO }>(
      `/api/teacher/assessments/${encodeURIComponent(assessmentId)}`,
      { method: 'PATCH', token, body }
    ),

  saveAssessmentMarks: (
    token: string,
    assessmentId: string,
    body: {
      entries: Array<{
        studentId: string;
        status: MarkEntryStatus;
        marksObtained: number | null;
        remarks?: string;
      }>;
    }
  ) =>
    apiRequest<{ assessment: AssessmentDTO }>(
      `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/marks`,
      { method: 'PUT', token, body }
    ),

  submitAssessment: (token: string, assessmentId: string) =>
    apiRequest<{ assessment: AssessmentDTO }>(
      `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/submit`,
      { method: 'POST', token }
    ),

  listTeacherAssessmentHistory: (token: string, assessmentId: string) =>
    apiRequest<{ history: AssessmentHistoryEntryDTO[] }>(
      `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/history`,
      { token }
    ),

  createCorrectionRequest: (
    token: string,
    assessmentId: string,
    body: {
      studentId: string;
      requestedStatus: MarkEntryStatus;
      requestedMarks: number | null;
      requestedRemarks?: string;
      reason: string;
    }
  ) =>
    apiRequest<{ correction: ResultCorrectionRequestDTO }>(
      `/api/teacher/assessments/${encodeURIComponent(assessmentId)}/correction-requests`,
      { method: 'POST', token, body }
    ),

  listTeacherCorrectionRequests: (token: string, status?: CorrectionRequestStatus) =>
    apiRequest<{ corrections: ResultCorrectionRequestDTO[] }>(
      `/api/teacher/correction-requests${buildQuery({ status })}`,
      { token }
    ),

  // Admin oversight, review, publication & correction approvals
  listAdminAssessments: (
    token: string,
    params: {
      schoolId?: string;
      academicYearId?: string;
      termId?: AssessmentTermId;
      classId?: string;
      subjectId?: string;
      status?: AssessmentStatus;
    } = {}
  ) =>
    apiRequest<{ assessments: AssessmentDTO[] }>(
      `/api/admin/assessments${buildQuery(params)}`,
      { token }
    ),

  getAdminAssessmentDetail: (token: string, assessmentId: string, schoolId?: string) =>
    apiRequest<{
      assessment: AssessmentDTO;
      students: Array<{
        studentId: string;
        displayName: string;
        admissionCode: string;
        rollNumber: number;
        entry: AssessmentMarkEntryDTO | null;
      }>;
    }>(
      `/api/admin/assessments/${encodeURIComponent(assessmentId)}${buildQuery({ schoolId })}`,
      { token }
    ),

  reviewAssessment: (
    token: string,
    assessmentId: string,
    schoolId: string,
    body: { decision: 'approve' | 'reject'; note?: string }
  ) =>
    apiRequest<{ assessment: AssessmentDTO }>(
      `/api/admin/assessments/${encodeURIComponent(assessmentId)}/review${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  publishAssessment: (
    token: string,
    assessmentId: string,
    schoolId: string,
    body: { notifyParents?: boolean } = {}
  ) =>
    apiRequest<{
      assessment: AssessmentDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>(
      `/api/admin/assessments/${encodeURIComponent(assessmentId)}/publish${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  listAdminAssessmentHistory: (token: string, assessmentId: string, schoolId?: string) =>
    apiRequest<{ history: AssessmentHistoryEntryDTO[] }>(
      `/api/admin/assessments/${encodeURIComponent(assessmentId)}/history${buildQuery({ schoolId })}`,
      { token }
    ),

  listAdminCorrectionRequests: (
    token: string,
    params: { schoolId?: string; status?: CorrectionRequestStatus } = {}
  ) =>
    apiRequest<{ corrections: ResultCorrectionRequestDTO[] }>(
      `/api/admin/correction-requests${buildQuery(params)}`,
      { token }
    ),

  reviewCorrectionRequest: (
    token: string,
    requestId: string,
    schoolId: string,
    body: { decision: 'approve' | 'reject'; note?: string; notifyParents?: boolean }
  ) =>
    apiRequest<{ correction: ResultCorrectionRequestDTO }>(
      `/api/admin/correction-requests/${encodeURIComponent(requestId)}/review${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  // Report cards (generation, publishing & Bearer-authenticated PDF download)
  listAdminReportCards: (
    token: string,
    params: {
      schoolId?: string;
      classId?: string;
      termId?: AssessmentTermId;
      status?: ReportCardStatus;
    } = {}
  ) =>
    apiRequest<{ reportCards: ReportCardDTO[] }>(
      `/api/admin/report-cards${buildQuery(params)}`,
      { token }
    ),

  generateReportCards: (
    token: string,
    schoolId: string,
    body: {
      academicYearId: string;
      termId: AssessmentTermId;
      classId: string;
      studentIds?: string[];
      teacherRemarks?: string;
      adminRemarks?: string;
      publishImmediately?: boolean;
      notifyParents?: boolean;
    }
  ) =>
    apiRequest<{ generated: ReportCardDTO[]; notificationsCreated: number }>(
      `/api/admin/report-cards/generate${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  publishReportCard: (
    token: string,
    reportCardId: string,
    schoolId: string,
    body: { notifyParents?: boolean; adminRemarks?: string } = {}
  ) =>
    apiRequest<{
      reportCard: ReportCardDTO;
      notifications: { createdCount: number; skippedDuplicates: number; skippedByPreference: number };
    }>(
      `/api/admin/report-cards/${encodeURIComponent(reportCardId)}/publish${buildQuery({ schoolId })}`,
      { method: 'POST', token, body }
    ),

  /** Fetches report card PDF via Authorization Bearer header (never query string token). */
  downloadReportCardPdf: async (
    token: string,
    reportCard: Pick<ReportCardDTO, 'downloadPath' | 'studentName' | 'termLabel' | 'version'>
  ): Promise<void> => {
    const res = await fetch(reportCard.downloadPath, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Requested-With': 'VDA-Connect',
      },
      credentials: 'same-origin',
    });
    if (!res.ok) {
      let message = 'Unable to download report card PDF right now.';
      let code = 'DOWNLOAD_FAILED';
      try {
        const errObj = (await res.json()) as Record<string, unknown>;
        if (typeof errObj.error === 'string') message = errObj.error;
        if (typeof errObj.code === 'string') code = errObj.code;
      } catch {
        // non-JSON error body
      }
      throw new ApiClientError(res.status, code, message);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const safeName = `${reportCard.studentName}-${reportCard.termLabel}-v${reportCard.version}.pdf`
      .replace(/[^a-zA-Z0-9._-]+/g, '-');
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  },

  // Parent academic progress & published report cards
  getParentChildProgress: (token: string, studentId: string) =>
    apiRequest<{ progress: StudentAcademicProgressDTO }>(
      `/api/parent/children/${encodeURIComponent(studentId)}/progress`,
      { token }
    ),

  listParentReportCards: (token: string, studentId?: string) =>
    apiRequest<{ reportCards: ReportCardDTO[] }>(
      `/api/parent/report-cards${buildQuery({ studentId })}`,
      { token }
    ),
};
