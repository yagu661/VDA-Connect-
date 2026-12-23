import type {
  AuditLogEntry,
  AuthSessionUser,
  OneTimeStudentCredential,
  OtpVerifyResponse,
  ParentRegistrationCompleteResponse,
  ParentRegistrationInitResponse,
  StaffAccountSummary,
  StudentImportCommitResult,
  StudentImportValidationReport,
  UserRole,
} from '@packages/types';

/**
 * VDA Connect — Client Auth API Wrapper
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
  productionReady?: boolean;
}

export interface LinkedChildSummary {
  studentId: string;
  admissionCode: string;
  displayName: string;
  className: string;
  sectionName: string;
  username: string;
  relationship: 'mother' | 'father' | 'guardian';
  resetCount: number;
  lastResetAtIso?: string;
  studentCanChangePassword: false;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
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
    const errObj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    throw new ApiClientError(
      res.status,
      typeof errObj.code === 'string' ? errObj.code : 'REQUEST_FAILED',
      typeof errObj.error === 'string'
        ? errObj.error
        : 'Unable to complete this request. Check your connection and try again.'
    );
  }

  return payload as T;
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
    apiRequest<AuthPublicStatus>(`/api/auth/status?schoolId=${encodeURIComponent(schoolId)}`),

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

  listLinkedChildren: (token: string) =>
    apiRequest<{ children: LinkedChildSummary[] }>('/api/parent/children', { token }),

  resetStudentPassword: (token: string, studentId: string) =>
    apiRequest<OneTimeStudentCredential>(
      `/api/parent/students/${encodeURIComponent(studentId)}/reset-password`,
      { method: 'POST', token }
    ),

  listStaff: (token: string, schoolId: string) =>
    apiRequest<{ staff: StaffAccountSummary[] }>(
      `/api/admin/staff?schoolId=${encodeURIComponent(schoolId)}`,
      { token }
    ),

  createStaff: (
    token: string,
    body: {
      schoolId: string;
      displayName: string;
      email: string;
      role: UserRole;
      employeeCode?: string;
      department?: string;
      initialPassword: string;
    }
  ) => apiRequest<{ staff: StaffAccountSummary }>('/api/admin/staff', { token, body }),

  updateStaff: (
    token: string,
    uid: string,
    body: { role?: UserRole; isActive?: boolean; department?: string }
  ) =>
    apiRequest<{ staff: StaffAccountSummary }>(`/api/admin/staff/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      token,
      body,
    }),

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
    body: { schoolId: string; academicYear: string; fileName: string; fileBase64: string }
  ) =>
    apiRequest<StudentImportCommitResult>('/api/admin/students/import/commit', {
      token,
      body,
    }),

  listAuditLogs: (token: string, schoolId: string) =>
    apiRequest<{ logs: AuditLogEntry[] }>(
      `/api/admin/audit-logs?schoolId=${encodeURIComponent(schoolId)}`,
      { token }
    ),
};
