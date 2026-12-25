import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ShieldCheck,
  Smartphone,
  KeyRound,
  LogIn,
  LogOut,
  CheckCircle2,
  AlertTriangle,
  Eye,
  EyeOff,
  Copy,
  RefreshCw,
  Lock,
  Users,
  GraduationCap,
  ArrowRight,
  Info,
} from 'lucide-react';
import { AnimatedModal, Avatar, Button, Card, Input, SchoolEmblem } from '@packages/ui';
import { SCHOOL_IDENTITY } from '@packages/design-tokens';
import type {
  AuthSessionUser,
  OneTimeStudentCredential,
  ParentRegistrationCompleteResponse,
  StudentSelfProfileDTO,
} from '@packages/types';
import {
  authApi,
  type AuthPublicStatus,
  type LinkedChildSummary,
} from './authApi';
import { AdminAccountsPanel } from './AdminAccountsPanel';

type AuthTab = 'login' | 'register' | 'forgot' | 'admin';
type LoginMode = 'parent' | 'student' | 'staff';
type RegisterStep = 'mobile' | 'otp' | 'password' | 'done';
type ForgotStep = 'mobile' | 'otp' | 'password' | 'done';

function PasswordPolicyChecklist({ password }: { password: string }) {
  const checks = [
    { ok: password.length >= 10, label: 'At least 10 characters' },
    { ok: /[A-Z]/.test(password), label: 'One uppercase letter (A–Z)' },
    { ok: /[a-z]/.test(password), label: 'One lowercase letter (a–z)' },
    { ok: /\d/.test(password), label: 'One number (0–9)' },
  ];
  return (
    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1" aria-label="Password requirements">
      {checks.map((c) => (
        <li
          key={c.label}
          className={`flex items-center gap-1.5 text-xs ${
            c.ok ? 'text-success' : 'text-ink-muted'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{c.label}</span>
        </li>
      ))}
    </ul>
  );
}

function PasswordInputField({
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  id,
  hint,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  autoComplete?: string;
  id: string;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-ink-secondary">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          required
          className="h-10 w-full rounded-[10px] border border-line bg-surface pl-3.5 pr-10 text-sm text-ink placeholder:text-ink-muted hover:border-line-strong focus:border-primary transition-colors"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer p-1"
        >
          {visible ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
      {hint && <span className="text-xs text-ink-muted">{hint}</span>}
    </div>
  );
}

export function AuthPortalView() {
  const [activeTab, setActiveTab] = useState<AuthTab>('login');
  const [schoolId, setSchoolId] = useState<string>(SCHOOL_IDENTITY.demoSchoolId);
  const [status, setStatus] = useState<AuthPublicStatus | null>(null);

  // Session held STRICTLY in React state memory (never localStorage / sessionStorage)
  const [sessionUser, setSessionUser] = useState<AuthSessionUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  // Login state
  const [loginMode, setLoginMode] = useState<LoginMode>('parent');
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');

  // Parent linked children & one-time reset modal
  const [linkedChildren, setLinkedChildren] = useState<LinkedChildSummary[]>([]);
  const [childrenBusy, setChildrenBusy] = useState(false);
  const [studentProfile, setStudentProfile] = useState<StudentSelfProfileDTO | null>(null);
  const [studentProfileBusy, setStudentProfileBusy] = useState(false);
  const [resetTarget, setResetTarget] = useState<LinkedChildSummary | null>(null);
  const [issuedCredential, setIssuedCredential] = useState<OneTimeStudentCredential | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState('');
  const [copiedFlag, setCopiedFlag] = useState(false);

  // Parent registration wizard state
  const [regStep, setRegStep] = useState<RegisterStep>('mobile');
  const [regMobile, setRegMobile] = useState('');
  const [regName, setRegName] = useState('');
  const [regChallengeId, setRegChallengeId] = useState('');
  const [regOtp, setRegOtp] = useState('');
  const [regToken, setRegToken] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [regInfoMessage, setRegInfoMessage] = useState('');
  const [regSmsConfigured, setRegSmsConfigured] = useState(false);
  const [regCooldown, setRegCooldown] = useState(0);
  const [regError, setRegError] = useState('');
  const [regBusy, setRegBusy] = useState(false);
  const [regResult, setRegResult] = useState<ParentRegistrationCompleteResponse | null>(null);

  // Forgot password state
  const [fpStep, setFpStep] = useState<ForgotStep>('mobile');
  const [fpMobile, setFpMobile] = useState('');
  const [fpChallengeId, setFpChallengeId] = useState('');
  const [fpOtp, setFpOtp] = useState('');
  const [fpToken, setFpToken] = useState('');
  const [fpNewPassword, setFpNewPassword] = useState('');
  const [fpConfirm, setFpConfirm] = useState('');
  const [fpMessage, setFpMessage] = useState('');
  const [fpError, setFpError] = useState('');
  const [fpBusy, setFpBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const next = await authApi.getStatus(schoolId);
      setStatus(next);
    } catch {
      setStatus(null);
    }
  }, [schoolId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Countdown timer for OTP resend cooldown
  useEffect(() => {
    if (regCooldown <= 0) return;
    const t = window.setInterval(() => {
      setRegCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [regCooldown]);

  // Fetch linked children whenever a parent signs in
  const loadLinkedChildren = useCallback(async () => {
    if (!accessToken || sessionUser?.role !== 'parent') {
      setLinkedChildren([]);
      return;
    }
    setChildrenBusy(true);
    try {
      const res = await authApi.listLinkedChildren(accessToken);
      setLinkedChildren(res.children);
    } catch {
      setLinkedChildren([]);
    } finally {
      setChildrenBusy(false);
    }
  }, [accessToken, sessionUser?.role]);

  useEffect(() => {
    void loadLinkedChildren();
  }, [loadLinkedChildren]);

  useEffect(() => {
    if (!accessToken || sessionUser?.role !== 'student') {
      setStudentProfile(null);
      return;
    }
    setStudentProfileBusy(true);
    void authApi
      .getStudentProfile(accessToken)
      .then((res) => setStudentProfile(res.profile))
      .catch(() => setStudentProfile(null))
      .finally(() => setStudentProfileBusy(false));
  }, [accessToken, sessionUser?.role]);

  const handleAuthenticated = (user: AuthSessionUser, token: string) => {
    setSessionUser(user);
    setAccessToken(token);
    setLoginPassword('');
  };

  const handleSignOut = async () => {
    await authApi.logout(accessToken).catch(() => undefined);
    setSessionUser(null);
    setAccessToken(null);
    setLinkedChildren([]);
    setStudentProfile(null);
    setIssuedCredential(null);
    setResetTarget(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginBusy(true);
    try {
      const res =
        loginMode === 'parent'
          ? await authApi.loginParent({
              schoolId,
              mobileNumber: loginIdentifier,
              password: loginPassword,
            })
          : loginMode === 'student'
          ? await authApi.loginStudent({
              schoolId,
              username: loginIdentifier,
              password: loginPassword,
            })
          : await authApi.loginStaff({
              schoolId,
              email: loginIdentifier,
              password: loginPassword,
            });
      handleAuthenticated(res.user, res.accessToken);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleRegInit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError('');
    setRegInfoMessage('');
    setRegBusy(true);
    try {
      const res = await authApi.initiateParentRegister({
        schoolId,
        mobileNumber: regMobile,
      });
      setRegChallengeId(res.challengeId);
      setRegSmsConfigured(res.smsConfigured);
      setRegInfoMessage(res.message);
      setRegCooldown(res.resendCooldownSeconds);
      setRegStep('otp');
    } catch (err) {
      setRegError(err instanceof Error ? err.message : 'Unable to start verification.');
    } finally {
      setRegBusy(false);
    }
  };

  const handleRegResend = async () => {
    if (!regChallengeId || regCooldown > 0) return;
    setRegError('');
    setRegBusy(true);
    try {
      const res = await authApi.resendParentRegisterOtp(regChallengeId);
      setRegInfoMessage(res.message);
      setRegSmsConfigured(res.smsConfigured);
      setRegCooldown(res.resendCooldownSeconds);
    } catch (err) {
      setRegError(err instanceof Error ? err.message : 'Could not resend code.');
    } finally {
      setRegBusy(false);
    }
  };

  const handleRegVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError('');
    setRegBusy(true);
    try {
      const res = await authApi.verifyOtp({
        challengeId: regChallengeId,
        otpCode: regOtp,
      });
      setRegToken(res.registrationToken);
      setRegInfoMessage(res.message);
      setRegStep('password');
    } catch (err) {
      setRegError(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setRegBusy(false);
    }
  };

  const handleRegComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError('');
    setRegBusy(true);
    try {
      const res = await authApi.completeParentRegister({
        registrationToken: regToken,
        displayName: regName.trim() || undefined,
        password: regPassword,
        confirmPassword: regConfirm,
      });
      setRegPassword('');
      setRegConfirm('');
      setRegResult(res);
      handleAuthenticated(res.user, res.accessToken);
      setRegStep('done');
    } catch (err) {
      setRegError(err instanceof Error ? err.message : 'Could not complete registration.');
    } finally {
      setRegBusy(false);
    }
  };

  const handleForgotInit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFpError('');
    setFpMessage('');
    setFpBusy(true);
    try {
      const res = await authApi.initiateForgotPassword({
        schoolId,
        mobileNumber: fpMobile,
      });
      setFpChallengeId(res.challengeId);
      setFpMessage(res.message);
      setFpStep('otp');
    } catch (err) {
      setFpError(err instanceof Error ? err.message : 'Unable to start recovery.');
    } finally {
      setFpBusy(false);
    }
  };

  const handleForgotVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setFpError('');
    setFpBusy(true);
    try {
      const res = await authApi.verifyOtp({
        challengeId: fpChallengeId,
        otpCode: fpOtp,
      });
      setFpToken(res.registrationToken);
      setFpStep('password');
    } catch (err) {
      setFpError(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setFpBusy(false);
    }
  };

  const handleForgotComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    setFpError('');
    setFpBusy(true);
    try {
      const res = await authApi.completeForgotPassword({
        registrationToken: fpToken,
        newPassword: fpNewPassword,
        confirmPassword: fpConfirm,
      });
      setFpNewPassword('');
      setFpConfirm('');
      setFpMessage(res.message);
      setFpStep('done');
    } catch (err) {
      setFpError(err instanceof Error ? err.message : 'Could not update password.');
    } finally {
      setFpBusy(false);
    }
  };

  const handleConfirmStudentReset = async () => {
    if (!accessToken || !resetTarget) return;
    setResetError('');
    setResetBusy(true);
    setCopiedFlag(false);
    try {
      const cred = await authApi.resetStudentPassword(accessToken, resetTarget.studentId);
      setIssuedCredential(cred);
      await loadLinkedChildren();
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Could not reset password.');
    } finally {
      setResetBusy(false);
    }
  };

  const handleCopyOneTimePassword = async (password: string) => {
    try {
      await navigator.clipboard.writeText(password);
      setCopiedFlag(true);
      window.setTimeout(() => setCopiedFlag(false), 2500);
    } catch {
      // Clipboard may be restricted in iframe sandboxes
    }
  };

  const activeSchool = status?.schools.find((s) => s.id === schoolId);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-ink-muted">
            Phase 2C-1 · School administration, student records & dual account portal
          </p>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-ink">
            Accounts & School Admin
          </h1>
          <p className="text-sm text-ink-secondary max-w-2xl">
            Verified parent registration, independent student sign-in with parent-only password issuance/reset, staff role & assignment controls, official student records, and resumable roster imports.
          </p>
        </div>

        {/* School tenant switcher */}
        <div className="flex flex-col gap-1 shrink-0 min-w-[240px]">
          <label htmlFor="school-tenant-select" className="text-[11px] font-medium text-ink-muted">
            School tenant scope
          </label>
          <select
            id="school-tenant-select"
            value={schoolId}
            onChange={(e) => {
              setSchoolId(e.target.value);
              setRegStep('mobile');
              setFpStep('mobile');
              setLoginError('');
            }}
            className="h-9 rounded-[10px] border border-line bg-surface px-3 text-xs font-medium text-ink focus:border-primary"
          >
            {(status?.schools || [{ id: SCHOOL_IDENTITY.demoSchoolId, name: `${SCHOOL_IDENTITY.shortSchoolName} (Demo)` }]).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Honest external integration notice (SMS & Auth Persistence Backend) */}
      <div
        role="note"
        className="rounded-2xl border border-line bg-warning-soft/80 px-4 py-3 text-xs text-warning flex items-start gap-2.5"
      >
        <Info className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong className="font-semibold">Integration status:</strong>{' '}
          {status?.smsProviderConfigured
            ? `SMS gateway (${status.smsProviderName}) is configured.`
            : 'Live SMS OTP delivery is not configured yet—OTP codes are never simulated as delivered in production. Connect a DLT-registered SMS provider (e.g., MSG91, Twilio, or AWS SNS) via server secrets before live parent verification.'}
          {status?.storageBackend === 'firestore'
            ? ' Persistent Firestore storage is active via Firebase Admin SDK.'
            : status?.storageBackend === 'firestore_emulator'
            ? ' Connected to local Firebase Firestore Emulator for persistent development testing (not production).'
            : ' Live Firebase Admin credentials are not configured in this preview; APIs currently run on the non-persistent in-memory preview store using salted scrypt hashes and synthetic demo records (blocked in production).'}
        </p>
      </div>

      {/* Primary Section Tabs */}
      <div
        role="tablist"
        aria-label="Account sections"
        className="inline-flex flex-wrap items-center p-1 rounded-xl bg-surface-subtle gap-1"
      >
        {(
          [
            { id: 'login', label: 'Sign In', icon: LogIn },
            { id: 'register', label: 'Parent Registration', icon: Smartphone },
            { id: 'forgot', label: 'Forgot Password', icon: KeyRound },
            { id: 'admin', label: 'Admin Console', icon: ShieldCheck },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`relative inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors min-h-[38px] whitespace-nowrap ${
                active ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Active Signed-In Session Banner (if authenticated in memory) */}
      {sessionUser && (
        <Card elevated className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-primary/25">
          <div className="flex items-center gap-3 min-w-0">
            <Avatar initials={sessionUser.displayName.slice(0, 2)} size={40} tone="blue" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink truncate">
                Signed in as {sessionUser.displayName}
              </p>
              <p className="text-xs text-ink-secondary truncate">
                Role: <span className="font-medium text-ink">{sessionUser.role.replace('_', ' ')}</span> · School:{' '}
                <span className="font-mono">{sessionUser.schoolId}</span>
                {sessionUser.mobileMasked ? ` · ${sessionUser.mobileMasked}` : ''}
                {sessionUser.username ? ` · ${sessionUser.username}` : ''}
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<LogOut className="h-3.5 w-3.5" />}
            onClick={() => void handleSignOut()}
          >
            Sign out
          </Button>
        </Card>
      )}

      <AnimatePresence mode="wait">
        {/* TAB 1: SIGN IN & SESSION DASHBOARD */}
        {activeTab === 'login' && (
          <motion.div
            key="auth-tab-login"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22 }}
            className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
          >
            <Card elevated className="lg:col-span-7 p-6 space-y-5">
              {!sessionUser ? (
                <>
                  <div className="flex items-center gap-3">
                    <SchoolEmblem size={40} variant="128" />
                    <div>
                      <h2 className="font-display text-lg font-semibold text-ink">
                        Sign in to VDA Connect
                      </h2>
                      <p className="text-xs text-ink-secondary">
                        Choose your account type to continue securely.
                      </p>
                    </div>
                  </div>

                  {/* Role mode switcher */}
                  <div
                    role="tablist"
                    aria-label="Sign-in account type"
                    className="grid grid-cols-3 p-1 rounded-xl bg-surface-subtle gap-1"
                  >
                    {(
                      [
                        { id: 'parent', label: 'Parent' },
                        { id: 'student', label: 'Student' },
                        { id: 'staff', label: 'School Staff' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="tab"
                        aria-selected={loginMode === m.id}
                        onClick={() => {
                          setLoginMode(m.id);
                          setLoginIdentifier('');
                          setLoginPassword('');
                          setLoginError('');
                        }}
                        className={`h-9 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                          loginMode === m.id
                            ? 'bg-surface text-ink shadow-sm'
                            : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <form onSubmit={handleLoginSubmit} className="space-y-4">
                    {loginMode === 'parent' && (
                      <Input
                        id="login-parent-mobile"
                        label="Registered mobile number"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        placeholder="10-digit Indian mobile number"
                        value={loginIdentifier}
                        onChange={(e) => setLoginIdentifier(e.target.value)}
                        required
                      />
                    )}
                    {loginMode === 'student' && (
                      <Input
                        id="login-student-username"
                        label="Student username"
                        autoComplete="username"
                        placeholder="e.g. VDA-R7K293"
                        value={loginIdentifier}
                        onChange={(e) => setLoginIdentifier(e.target.value)}
                        hint="Permanent VDA-XXXXXX ID issued by school (case-insensitive). Ask your parent if you need a password reset."
                        required
                      />
                    )}
                    {loginMode === 'staff' && (
                      <Input
                        id="login-staff-email"
                        label="Official staff email"
                        type="email"
                        autoComplete="username"
                        placeholder="name@school.invalid"
                        value={loginIdentifier}
                        onChange={(e) => setLoginIdentifier(e.target.value)}
                        required
                      />
                    )}

                    <PasswordInputField
                      id="login-password"
                      label="Password"
                      autoComplete="current-password"
                      value={loginPassword}
                      onChange={setLoginPassword}
                      placeholder="Enter your password"
                    />

                    {loginError && (
                      <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5 flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{loginError}</span>
                      </div>
                    )}

                    <Button type="submit" disabled={loginBusy} className="w-full" size="lg">
                      {loginBusy ? 'Signing in…' : 'Sign in'}
                    </Button>
                  </form>

                  <div className="pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setActiveTab('forgot')}
                      className="text-primary hover:underline cursor-pointer font-medium"
                    >
                      Forgot parent password?
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('register')}
                      className="text-ink-secondary hover:text-ink cursor-pointer inline-flex items-center gap-1"
                    >
                      New parent? Register with mobile <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </>
              ) : sessionUser.role === 'parent' ? (
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="font-display text-lg font-semibold text-ink">
                        My Linked Children
                      </h2>
                      <p className="text-xs text-ink-secondary mt-0.5">
                        Only currently verified children appear here. You are the sole authority to generate initial passwords or reset credentials for your linked active children.
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                      disabled={childrenBusy}
                      onClick={() => void loadLinkedChildren()}
                    >
                      Refresh
                    </Button>
                  </div>
                  {childrenBusy ? (
                    <p className="text-xs text-ink-muted">Loading linked children…</p>
                  ) : linkedChildren.length === 0 ? (
                    <p className="text-xs text-ink-muted">No currently approved students are linked to this account.</p>
                  ) : (
                    <div className="divide-y divide-line">
                      {linkedChildren.map((child) => {
                        const status = child.enrollmentStatus ?? 'active';
                        const isInactive = status === 'transferred' || status === 'withdrawn';
                        const isFirstIssue = !child.initialCredentialIssued && child.resetCount === 0;
                        return (
                          <div key={child.studentId} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="text-sm font-semibold text-ink">{child.displayName}</p>
                                <span
                                  className={`text-[10px] font-medium px-2 py-0.5 rounded-md capitalize ${
                                    isInactive
                                      ? 'bg-danger-soft text-danger'
                                      : status === 'graduated'
                                      ? 'bg-primary-soft text-primary-soft-ink'
                                      : 'bg-success-soft text-success'
                                  }`}
                                >
                                  {status}
                                </span>
                              </div>
                              <p className="text-xs text-ink-secondary">
                                {child.className}, {child.sectionName}
                                {child.rollNumber ? ` · Roll ${child.rollNumber}` : ''}
                                {child.academicYear ? ` · ${child.academicYear}` : ''} · ID{' '}
                                <span className="font-mono">{child.admissionCode}</span>
                              </p>
                              <p className="text-xs text-ink-muted">
                                Username: <span className="font-mono text-ink">{child.username}</span> ·{' '}
                                {isFirstIssue ? (
                                  <span className="text-warning font-medium">Awaiting initial password issuance</span>
                                ) : (
                                  <span>Active — managed by parent{child.resetCount > 0 ? ` (${child.resetCount}×)` : ''}</span>
                                )}
                              </p>
                              {isInactive && (
                                <p className="text-[11px] text-danger">
                                  Credential issuance disabled while student is {status}. Contact school administration.
                                </p>
                              )}
                            </div>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isInactive}
                              leftIcon={<KeyRound className="h-3.5 w-3.5" />}
                              onClick={() => {
                                setIssuedCredential(null);
                                setResetError('');
                                setResetTarget(child);
                              }}
                            >
                              {isFirstIssue ? 'Generate Initial Password' : 'Reset Student Password'}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : sessionUser.role === 'student' ? (
                <div className="space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-xl bg-primary-soft text-primary flex items-center justify-center shrink-0">
                      <GraduationCap className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div>
                      <h2 className="font-display text-lg font-semibold text-ink">
                        {studentProfile?.displayName || sessionUser.displayName}
                      </h2>
                      <p className="text-xs text-ink-secondary mt-0.5">
                        {studentProfile
                          ? `${studentProfile.schoolName} · ${studentProfile.className}, ${studentProfile.sectionName} · Roll ${studentProfile.rollNumber}`
                          : `Username: ${sessionUser.username}`}
                      </p>
                    </div>
                  </div>
                  {studentProfileBusy ? (
                    <p className="text-xs text-ink-muted">Loading official student profile…</p>
                  ) : studentProfile ? (
                    <div className="grid grid-cols-2 gap-3 rounded-xl border border-line bg-surface-subtle/60 p-4 text-xs">
                      <div>
                        <p className="text-ink-muted">Admission ID</p>
                        <p className="font-mono font-medium text-ink mt-0.5">{studentProfile.admissionCode}</p>
                      </div>
                      <div>
                        <p className="text-ink-muted">Student Username</p>
                        <p className="font-mono font-medium text-ink mt-0.5">{studentProfile.username}</p>
                      </div>
                      <div>
                        <p className="text-ink-muted">Academic Session</p>
                        <p className="font-mono font-medium text-ink mt-0.5">{studentProfile.academicYear}</p>
                      </div>
                      <div>
                        <p className="text-ink-muted">Enrollment Status</p>
                        <p className="font-medium text-success capitalize mt-0.5">{studentProfile.enrollmentStatus}</p>
                      </div>
                    </div>
                  ) : null}
                  <div className="rounded-xl bg-surface-subtle p-4 text-xs text-ink-secondary flex items-start gap-2.5">
                    <Lock className="h-4 w-4 text-ink-muted shrink-0 mt-0.5" aria-hidden="true" />
                    <p className="leading-relaxed">
                      {studentProfile?.passwordPolicyNotice ||
                        'Password changes and resets can only be performed by your verified parent or guardian from their signed-in VDA Connect account.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <h2 className="font-display text-lg font-semibold text-ink">Staff session active</h2>
                  <p className="text-sm text-ink-secondary">
                    You are authenticated with role <strong className="text-ink">{sessionUser.role.replace('_', ' ')}</strong> scoped to{' '}
                    <span className="font-mono">{sessionUser.schoolId}</span>.
                  </p>
                  {(sessionUser.role === 'school_admin' || sessionUser.role === 'super_admin') && (
                    <Button onClick={() => setActiveTab('admin')} leftIcon={<Users className="h-4 w-4" />}>
                      Open Admin Account Console
                    </Button>
                  )}
                </div>
              )}
            </Card>

            {/* Security Architecture Highlights Side Card */}
            <Card className="lg:col-span-5 p-6 bg-midnight text-white border-midnight space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck className="h-4 w-4 text-[#76A9FF]" aria-hidden="true" />
                How VDA Connect protects accounts
              </div>
              <ul className="space-y-3 text-xs text-white/80 leading-relaxed">
                <li className="flex items-start gap-2.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#76A9FF] mt-1.5 shrink-0" />
                  <span><strong className="text-white">No unrestricted signup:</strong> Parents register only after matching official school admission records and verifying a one-time code.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#76A9FF] mt-1.5 shrink-0" />
                  <span><strong className="text-white">No plaintext storage:</strong> Passwords and OTPs are stored strictly as salted <span className="font-mono">scrypt</span> hashes; mobile lookups use keyed HMAC blind indexes.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#76A9FF] mt-1.5 shrink-0" />
                  <span><strong className="text-white">Parent-managed students:</strong> Student credentials are generated randomly and reset exclusively by the linked verified parent.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#76A9FF] mt-1.5 shrink-0" />
                  <span><strong className="text-white">Session safety:</strong> Sessions persist server-side as hashed tokens via <span className="font-mono">HttpOnly; Secure; SameSite=None; Partitioned</span> cookies (with CSRF protection) and in-memory bearer headers—never <span className="font-mono">localStorage</span>—and revoke immediately on logout, role change, reset, or deactivation.</span>
                </li>
              </ul>
            </Card>
          </motion.div>
        )}

        {/* TAB 2: PARENT REGISTRATION WIZARD */}
        {activeTab === 'register' && (
          <motion.div
            key="auth-tab-register"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22 }}
            className="max-w-xl"
          >
            <Card elevated className="p-6 space-y-5">
              {/* Step Indicator */}
              <div className="space-y-2">
                <h2 className="font-display text-lg font-semibold text-ink">
                  Parent Account Registration
                </h2>
                <ol className="flex items-center gap-2 text-xs">
                  {(
                    [
                      { id: 'mobile', label: '1. Mobile' },
                      { id: 'otp', label: '2. Verify OTP' },
                      { id: 'password', label: '3. Password' },
                      { id: 'done', label: '4. Complete' },
                    ] as const
                  ).map((step) => {
                    const order = ['mobile', 'otp', 'password', 'done'];
                    const isCurrent = regStep === step.id;
                    const isDone = order.indexOf(regStep) > order.indexOf(step.id);
                    return (
                      <li
                        key={step.id}
                        className={`flex-1 py-1.5 text-center rounded-lg font-medium border ${
                          isCurrent
                            ? 'bg-primary-soft text-primary-soft-ink border-primary/25'
                            : isDone
                            ? 'bg-success-soft text-success border-transparent'
                            : 'bg-surface-subtle text-ink-muted border-transparent'
                        }`}
                      >
                        {step.label}
                      </li>
                    );
                  })}
                </ol>
              </div>

              {regStep === 'mobile' && (
                <form onSubmit={handleRegInit} className="space-y-4">
                  <p className="text-sm text-ink-secondary">
                    Enter the 10-digit Indian mobile number registered in{' '}
                    <strong className="text-ink">{activeSchool?.shortName || 'the school'}</strong>’s official admission records.
                  </p>
                  <Input
                    id="reg-mobile"
                    label="Registered mobile number (+91)"
                    type="tel"
                    inputMode="numeric"
                    placeholder="e.g. 9000004321 (synthetic demo)"
                    value={regMobile}
                    onChange={(e) => setRegMobile(e.target.value)}
                    hint="For privacy, the response never reveals whether an arbitrary number exists in school records."
                    required
                  />
                  {regError && (
                    <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{regError}</span>
                    </div>
                  )}
                  <Button type="submit" disabled={regBusy} className="w-full" size="lg">
                    {regBusy ? 'Checking eligibility…' : 'Continue to OTP verification'}
                  </Button>
                </form>
              )}

              {regStep === 'otp' && (
                <form onSubmit={handleRegVerifyOtp} className="space-y-4">
                  <div
                    role="status"
                    className={`rounded-xl px-3.5 py-3 text-xs leading-relaxed ${
                      regSmsConfigured
                        ? 'bg-primary-soft text-primary-soft-ink'
                        : 'bg-warning-soft text-warning'
                    }`}
                  >
                    {regInfoMessage}
                  </div>
                  <Input
                    id="reg-otp-code"
                    label="6-digit verification code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="Enter 6-digit OTP"
                    value={regOtp}
                    onChange={(e) => setRegOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    hint="Expires in 5 minutes. Maximum 5 attempts per challenge."
                    required
                  />
                  {regError && (
                    <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{regError}</span>
                    </div>
                  )}
                  <Button type="submit" disabled={regBusy || regOtp.length !== 6} className="w-full" size="lg">
                    {regBusy ? 'Verifying code…' : 'Verify OTP'}
                  </Button>
                  <div className="flex items-center justify-between text-xs pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setRegStep('mobile');
                        setRegOtp('');
                        setRegError('');
                      }}
                      className="text-ink-secondary hover:text-ink cursor-pointer"
                    >
                      Change mobile number
                    </button>
                    <button
                      type="button"
                      disabled={regCooldown > 0 || regBusy}
                      onClick={() => void handleRegResend()}
                      className="inline-flex items-center gap-1 text-primary font-medium disabled:text-ink-muted cursor-pointer disabled:cursor-not-allowed"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      {regCooldown > 0 ? `Resend in ${regCooldown}s` : 'Resend OTP'}
                    </button>
                  </div>
                </form>
              )}

              {regStep === 'password' && (
                <form onSubmit={handleRegComplete} className="space-y-4">
                  <div className="rounded-xl bg-success-soft text-success px-3.5 py-2.5 text-xs flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Mobile number verified. Create your password to finish linking your account.</span>
                  </div>
                  <Input
                    id="reg-display-name"
                    label="Parent full name (optional)"
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="Defaults to school admission record"
                  />
                  <PasswordInputField
                    id="reg-password"
                    label="Create password"
                    autoComplete="new-password"
                    value={regPassword}
                    onChange={setRegPassword}
                    placeholder="At least 10 characters"
                  />
                  <PasswordPolicyChecklist password={regPassword} />
                  <PasswordInputField
                    id="reg-confirm-password"
                    label="Confirm password"
                    autoComplete="new-password"
                    value={regConfirm}
                    onChange={setRegConfirm}
                    placeholder="Re-enter your password"
                  />
                  {regError && (
                    <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{regError}</span>
                    </div>
                  )}
                  <Button type="submit" disabled={regBusy} className="w-full" size="lg">
                    {regBusy ? 'Creating account…' : 'Create parent account'}
                  </Button>
                </form>
              )}

              {regStep === 'done' && regResult && (
                <div className="space-y-4 text-center py-2">
                  <div className="h-12 w-12 rounded-2xl bg-success-soft text-success flex items-center justify-center mx-auto">
                    <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <h3 className="font-display text-lg font-semibold text-ink">
                    Parent account verified & linked
                  </h3>
                  <p className="text-sm text-ink-secondary">
                    Successfully linked {regResult.linkedStudentCount} eligible student record(s). You can generate one-time student passwords safely from your signed-in account.
                  </p>
                  <div className="text-left rounded-xl border border-line divide-y divide-line">
                    {regResult.linkedStudents.map((s) => (
                      <div key={s.studentId} className="p-3 text-xs flex items-center justify-between gap-2">
                        <span className="font-medium text-ink">{s.displayName}</span>
                        <span className="font-mono text-ink-secondary">{s.username}</span>
                      </div>
                    ))}
                  </div>
                  <Button className="w-full" onClick={() => setActiveTab('login')}>
                    Go to Linked Student Accounts
                  </Button>
                </div>
              )}
            </Card>
          </motion.div>
        )}

        {/* TAB 3: FORGOT PASSWORD */}
        {activeTab === 'forgot' && (
          <motion.div
            key="auth-tab-forgot"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22 }}
            className="max-w-xl"
          >
            <Card elevated className="p-6 space-y-5">
              <div>
                <h2 className="font-display text-lg font-semibold text-ink">
                  Recover Parent Password
                </h2>
                <p className="text-xs text-ink-secondary mt-1">
                  Students cannot reset their own password directly—ask your verified parent to reset it after signing in.
                </p>
              </div>

              {fpStep === 'mobile' && (
                <form onSubmit={handleForgotInit} className="space-y-4">
                  <Input
                    id="fp-mobile"
                    label="Registered parent mobile number"
                    type="tel"
                    inputMode="numeric"
                    value={fpMobile}
                    onChange={(e) => setFpMobile(e.target.value)}
                    placeholder="10-digit Indian mobile number"
                    required
                  />
                  {fpError && (
                    <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{fpError}</span>
                    </div>
                  )}
                  <Button type="submit" disabled={fpBusy} className="w-full">
                    {fpBusy ? 'Requesting verification…' : 'Send recovery OTP'}
                  </Button>
                </form>
              )}

              {fpStep === 'otp' && (
                <form onSubmit={handleForgotVerify} className="space-y-4">
                  <div role="status" className="rounded-xl bg-warning-soft text-warning px-3.5 py-3 text-xs leading-relaxed">
                    {fpMessage}
                  </div>
                  <Input
                    id="fp-otp"
                    label="6-digit verification code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={fpOtp}
                    onChange={(e) => setFpOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    required
                  />
                  {fpError && (
                    <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5">
                      {fpError}
                    </div>
                  )}
                  <Button type="submit" disabled={fpBusy || fpOtp.length !== 6} className="w-full">
                    {fpBusy ? 'Verifying…' : 'Verify code'}
                  </Button>
                </form>
              )}

              {fpStep === 'password' && (
                <form onSubmit={handleForgotComplete} className="space-y-4">
                  <PasswordInputField
                    id="fp-new-password"
                    label="New password"
                    autoComplete="new-password"
                    value={fpNewPassword}
                    onChange={setFpNewPassword}
                  />
                  <PasswordPolicyChecklist password={fpNewPassword} />
                  <PasswordInputField
                    id="fp-confirm-password"
                    label="Confirm new password"
                    autoComplete="new-password"
                    value={fpConfirm}
                    onChange={setFpConfirm}
                  />
                  {fpError && (
                    <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5">
                      {fpError}
                    </div>
                  )}
                  <Button type="submit" disabled={fpBusy} className="w-full">
                    {fpBusy ? 'Updating password…' : 'Update password'}
                  </Button>
                </form>
              )}

              {fpStep === 'done' && (
                <div className="space-y-3 text-center py-2">
                  <CheckCircle2 className="h-10 w-10 text-success mx-auto" aria-hidden="true" />
                  <h3 className="font-display text-base font-semibold text-ink">Password updated</h3>
                  <p className="text-xs text-ink-secondary">{fpMessage}</p>
                  <Button onClick={() => setActiveTab('login')}>Return to Sign In</Button>
                </div>
              )}
            </Card>
          </motion.div>
        )}

        {/* TAB 4: ADMIN ACCOUNT CONSOLE */}
        {activeTab === 'admin' && (
          <motion.div
            key="auth-tab-admin"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22 }}
          >
            <AdminAccountsPanel
              schoolId={schoolId}
              academicYear={activeSchool?.academicYear || '2026-27'}
              status={status}
              sessionUser={sessionUser}
              accessToken={accessToken}
              onAuthenticated={handleAuthenticated}
              onRefreshStatus={() => void loadStatus()}
              onNavigateSignIn={() => {
                setLoginMode('staff');
                setActiveTab('login');
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Parent-Only One-Time Student Password Reset Modal */}
      <AnimatedModal
        isOpen={Boolean(resetTarget)}
        onClose={() => {
          setResetTarget(null);
          setIssuedCredential(null);
          setResetError('');
        }}
        title={
          issuedCredential
            ? 'One-Time Student Credentials'
            : resetTarget && !resetTarget.initialCredentialIssued && resetTarget.resetCount === 0
            ? 'Generate Initial Student Password'
            : 'Reset Student Password'
        }
      >
        {!issuedCredential && resetTarget && (
          <div className="space-y-4">
            <p className="text-sm text-ink-secondary">
              {!resetTarget.initialCredentialIssued && resetTarget.resetCount === 0
                ? 'Generate the first one-time password for '
                : 'Generate a brand-new random password for '}
              <strong className="text-ink">{resetTarget.displayName}</strong> (
              <span className="font-mono">{resetTarget.username}</span>)? Any previously issued password and active student sessions will be invalidated immediately.
            </p>
            {resetError && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5">
                {resetError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setResetTarget(null)}>
                Cancel
              </Button>
              <Button onClick={() => void handleConfirmStudentReset()} disabled={resetBusy}>
                {resetBusy
                  ? 'Generating…'
                  : !resetTarget.initialCredentialIssued && resetTarget.resetCount === 0
                  ? 'Issue initial password'
                  : 'Generate new password'}
              </Button>
            </div>
          </div>
        )}

        {issuedCredential && (
          <div className="space-y-4">
            <div className="rounded-xl bg-warning-soft text-warning text-xs px-3.5 py-2.5 leading-relaxed">
              {issuedCredential.notice}
            </div>
            <div className="rounded-xl border border-line bg-surface-subtle p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-ink-muted">Student username</span>
                <span className="font-mono font-semibold text-ink">{issuedCredential.username}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-ink-muted">One-time password</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-ink select-all">
                    {issuedCredential.oneTimePassword}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyOneTimePassword(issuedCredential.oneTimePassword)}
                    aria-label="Copy one-time password"
                    className="p-1.5 rounded-lg hover:bg-surface cursor-pointer text-ink-secondary hover:text-ink"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
              {copiedFlag && <p className="text-[11px] text-success text-right">Copied to clipboard</p>}
            </div>
            <div className="flex justify-end">
              <Button
                onClick={() => {
                  setResetTarget(null);
                  setIssuedCredential(null);
                }}
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}
