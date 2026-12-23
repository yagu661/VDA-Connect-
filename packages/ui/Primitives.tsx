import React from 'react';
import { WifiOff, AlertTriangle, Inbox, RotateCcw } from 'lucide-react';

/**
 * VDA Connect — Core Reusable UI Primitives
 * Consistent 8px grid, 10–12px buttons, 10px inputs, 14–18px cards, single-level depth.
 */

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  leftIcon?: React.ReactNode;
}

export function Button({
  variant = 'primary',
  size = 'md',
  leftIcon,
  className = '',
  children,
  ...props
}: ButtonProps) {
  const variantStyles: Record<NonNullable<ButtonProps['variant']>, string> = {
    primary: 'bg-primary text-white hover:bg-primary-hover',
    secondary:
      'bg-surface border border-line text-ink hover:bg-surface-subtle hover:border-line-strong',
    ghost: 'bg-transparent text-ink-secondary hover:bg-surface-subtle hover:text-ink',
    danger: 'bg-danger text-white hover:opacity-90',
  };

  const sizeStyles: Record<NonNullable<ButtonProps['size']>, string> = {
    sm: 'h-9 px-3 text-xs rounded-[10px] gap-1.5',
    md: 'h-10 px-4 text-sm rounded-[11px] gap-2',
    lg: 'h-11 px-5 text-sm rounded-[12px] gap-2',
  };

  return (
    <button
      className={`inline-flex items-center justify-center font-medium whitespace-nowrap shrink-0 cursor-pointer transition-[transform,background-color,border-color,color,opacity] duration-150 active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none ${variantStyles[variant]} ${sizeStyles[size]} ${className}`}
      {...props}
    >
      {leftIcon && <span className="shrink-0">{leftIcon}</span>}
      {children}
    </button>
  );
}

export function Card({
  elevated = false,
  className = '',
  children,
}: {
  elevated?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`${elevated ? 'vda-card-elevated' : 'vda-card'} ${className}`}>
      {children}
    </div>
  );
}

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
}

export function Input({
  label,
  hint,
  error,
  id,
  className = '',
  ...props
}: InputProps) {
  const inputId = id || (label ? label.toLowerCase().replace(/\s+/g, '-') : undefined);

  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={inputId} className="text-xs font-medium text-ink-secondary">
          {label}
        </label>
      )}
      <input
        id={inputId}
        className={`h-10 w-full rounded-[10px] border bg-surface px-3.5 text-sm text-ink placeholder:text-ink-muted transition-colors duration-150 ${
          error
            ? 'border-danger focus:border-danger'
            : 'border-line hover:border-line-strong focus:border-primary'
        } ${className}`}
        {...props}
      />
      {error ? (
        <span className="text-xs text-danger">{error}</span>
      ) : (
        hint && <span className="text-xs text-ink-muted">{hint}</span>
      )}
    </div>
  );
}

export function SectionHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-5">
      <div className="space-y-1 min-w-0">
        <h2 className="font-display text-lg font-semibold tracking-tight text-ink">
          {title}
        </h2>
        {description && <p className="text-sm text-ink-secondary max-w-2xl">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Avatar({
  initials,
  size = 38,
  tone = 'navy',
}: {
  initials: string;
  size?: number;
  tone?: 'navy' | 'blue' | 'success';
}) {
  const toneClass =
    tone === 'blue'
      ? 'bg-primary-soft text-primary-soft-ink'
      : tone === 'success'
      ? 'bg-success-soft text-success'
      : 'bg-midnight text-white dark:bg-[#223B68]';

  return (
    <div
      className={`inline-flex items-center justify-center rounded-full font-display font-semibold shrink-0 select-none ${toneClass}`}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.34)) }}
      aria-hidden="true"
    >
      {initials.slice(0, 2).toUpperCase()}
    </div>
  );
}

export function SkeletonRow({ count = 3 }: { count?: number }) {
  return (
    <div className="space-y-3" role="status" aria-label="Loading items">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 py-2">
          <div className="vda-skeleton h-9 w-9 rounded-full shrink-0" />
          <div className="flex-1 space-y-2">
            <div className="vda-skeleton h-3.5 w-2/5 rounded" />
            <div className="vda-skeleton h-3 w-3/4 rounded" />
          </div>
          <div className="vda-skeleton h-3 w-12 rounded shrink-0" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-10 px-6 rounded-2xl border border-line bg-surface">
      <div className="h-11 w-11 rounded-2xl bg-surface-subtle text-ink-muted flex items-center justify-center mb-3">
        <Inbox className="h-5 w-5" aria-hidden="true" />
      </div>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-sm text-ink-secondary max-w-sm">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center text-center py-10 px-6 rounded-2xl border border-line bg-surface"
    >
      <div className="h-11 w-11 rounded-2xl bg-danger-soft text-danger flex items-center justify-center mb-3">
        <AlertTriangle className="h-5 w-5" aria-hidden="true" />
      </div>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-sm text-ink-secondary max-w-sm">{message}</p>
      {onRetry && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-4"
          leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={onRetry}
        >
          Retry
        </Button>
      )}
    </div>
  );
}

export function OfflineBanner({
  lastSyncedLabel = 'Showing cached preview',
  onDismiss,
}: {
  lastSyncedLabel?: string;
  onDismiss?: () => void;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-warning-soft px-4 py-2.5 text-xs text-warning"
    >
      <div className="flex items-center gap-2 min-w-0">
        <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="font-medium">Offline preview mode</span>
        <span aria-hidden="true">·</span>
        <span>{lastSyncedLabel}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="font-medium underline underline-offset-2 cursor-pointer whitespace-nowrap"
        >
          Dismiss
        </button>
      )}
    </div>
  );
}

export function SwitchToggle({
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">{label}</p>
        {description && <p className="text-xs text-ink-muted mt-0.5">{description}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 disabled:opacity-50 ${
          checked ? 'bg-primary' : 'bg-line-strong'
        }`}
      >
        <span
          className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
            checked ? 'translate-x-[22px]' : 'translate-x-[3px]'
          }`}
        />
      </button>
    </div>
  );
}
