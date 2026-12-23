import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, AlertCircle, BookOpen } from 'lucide-react';
import { MOTION_TIMINGS, SCHOOL_IDENTITY } from '../design-tokens';
import type { BookLoaderPhase, BookLoaderSize } from '../types';

export interface BookLoaderProps {
  /** Whether the underlying operation is currently loading. */
  isLoading: boolean;
  /** Error message to show when the operation fails. */
  error?: string | null;
  /** Callback invoked when the user clicks Retry in the error state. */
  onRetry?: () => void;
  /** Visual size variant. Only `fullscreen` renders the school motto. */
  size?: BookLoaderSize;
  /** Optional concise status label (e.g. "Loading timetable"). */
  label?: string;
  /** Optional secondary hint for fullscreen variant. */
  sublabel?: string;
  /** Optional content revealed only after the book finishes its cycle and closes. */
  children?: React.ReactNode;
  /** Optional phase observer callback (useful for diagnostics & automated tests). */
  onPhaseChange?: (phase: BookLoaderPhase) => void;
  /** Optional explicit override for reduced motion accessibility preference. */
  reducedMotion?: boolean;
  /** Optional custom timing overrides (defaults follow MOTION_TIMINGS). */
  openDurationMs?: number;
  cycleDurationMs?: number;
  closeDurationMs?: number;
  className?: string;
}

function usePrefersReducedMotion(override?: boolean): boolean {
  const [prefers, setPrefers] = useState(false);

  useEffect(() => {
    if (typeof override === 'boolean') return;
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefers(mq.matches);
    const listener = (event: MediaQueryListEvent) => setPrefers(event.matches);
    mq.addEventListener?.('change', listener);
    return () => mq.removeEventListener?.('change', listener);
  }, [override]);

  return typeof override === 'boolean' ? override : prefers;
}

const BOOK_DIMENSIONS: Record<
  BookLoaderSize,
  { width: number; height: number; spine: number; borderRadius: number }
> = {
  sm: { width: 26, height: 18, spine: 2, borderRadius: 2 },
  md: { width: 72, height: 50, spine: 4, borderRadius: 4 },
  fullscreen: { width: 112, height: 78, spine: 6, borderRadius: 6 },
};

/**
 * Signature Opening-Book Loading Animation for VDA Connect.
 *
 * Lifecycle:
 * idle -> opening -> looping -> finishing_cycle (if stopped mid-turn) -> closing -> done
 *
 * Critical guarantees:
 * - Never interrupts a page-turn cycle midway when data arrives.
 * - Always closes smoothly BEFORE revealing children/results.
 * - Immediately stops normal loading timers on error and offers Retry.
 * - Cleans up all timers safely on unmount.
 * - Honors `prefers-reduced-motion`.
 */
export function BookLoader({
  isLoading,
  error = null,
  onRetry,
  size = 'md',
  label,
  sublabel,
  children,
  onPhaseChange,
  reducedMotion: reducedMotionOverride,
  openDurationMs = MOTION_TIMINGS.bookOpenMs,
  cycleDurationMs = MOTION_TIMINGS.bookCycleMs,
  closeDurationMs = MOTION_TIMINGS.bookCloseMs,
  className = '',
}: BookLoaderProps) {
  const reducedMotion = usePrefersReducedMotion(reducedMotionOverride);
  const [phase, setPhase] = useState<BookLoaderPhase>(() => {
    if (error) return 'error';
    return isLoading ? 'opening' : 'idle';
  });
  const [cycleCount, setCycleCount] = useState(0);

  const isLoadingRef = useRef(isLoading);
  const mountedRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const phaseRef = useRef<BookLoaderPhase>(phase);
  const cycleStartedAtRef = useRef<number | null>(null);

  isLoadingRef.current = isLoading;

  const setPhaseSafe = (next: BookLoaderPhase) => {
    if (!mountedRef.current) return;
    phaseRef.current = next;
    setPhase(next);
    onPhaseChange?.(next);
  };

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, []);

  // React to error state immediately (cancels normal loading lifecycle)
  useEffect(() => {
    if (error) {
      clearTimer();
      setPhaseSafe('error');
    } else if (phaseRef.current === 'error') {
      setPhaseSafe(isLoading ? 'opening' : 'idle');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  // React to isLoading transitions without cutting off an active page-turn cycle
  useEffect(() => {
    if (error) return;

    if (isLoading) {
      if (
        phaseRef.current === 'idle' ||
        phaseRef.current === 'done' ||
        phaseRef.current === 'closing'
      ) {
        clearTimer();
        setCycleCount(0);
        setPhaseSafe('opening');
      } else if (phaseRef.current === 'finishing_cycle') {
        // Data started loading again before current cycle ended; resume looping seamlessly
        setPhaseSafe('looping');
      }
    } else {
      if (phaseRef.current === 'looping') {
        // Do NOT cut the animation short; let the active cycle finish first
        setPhaseSafe('finishing_cycle');
      }
      // If still in 'opening', the opening timer below checks isLoadingRef.current
      // and transitions directly to 'closing' once opening finishes.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, error]);

  // Drive deterministic phase transitions
  useEffect(() => {
    if (error) return;
    clearTimer();

    if (reducedMotion) {
      if (phase === 'opening' || phase === 'looping') {
        if (!isLoadingRef.current) {
          setPhaseSafe('closing');
        }
      } else if (phase === 'finishing_cycle') {
        setPhaseSafe('closing');
      } else if (phase === 'closing') {
        timerRef.current = window.setTimeout(() => {
          setPhaseSafe('done');
        }, 80);
      }
      return;
    }

    if (phase === 'opening') {
      cycleStartedAtRef.current = null;
      timerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        setPhaseSafe(isLoadingRef.current ? 'looping' : 'closing');
      }, openDurationMs);
    } else if (phase === 'looping') {
      cycleStartedAtRef.current = Date.now();
      timerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        if (isLoadingRef.current) {
          setCycleCount((c) => c + 1);
        } else {
          setPhaseSafe('closing');
        }
      }, cycleDurationMs);
    } else if (phase === 'finishing_cycle') {
      const elapsed =
        cycleStartedAtRef.current !== null ? Date.now() - cycleStartedAtRef.current : 0;
      const remainingMs = Math.max(0, cycleDurationMs - elapsed);
      timerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        if (isLoadingRef.current) {
          setCycleCount((c) => c + 1);
          setPhaseSafe('looping');
        } else {
          setPhaseSafe('closing');
        }
      }, remainingMs);
    } else if (phase === 'closing') {
      cycleStartedAtRef.current = null;
      timerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        setPhaseSafe('done');
      }, closeDurationMs);
    }

    return clearTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, cycleCount, reducedMotion, error, openDurationMs, cycleDurationMs, closeDurationMs]);

  const showLoader =
    phase === 'opening' ||
    phase === 'looping' ||
    phase === 'finishing_cycle' ||
    phase === 'closing';

  const isOpen = phase === 'looping' || phase === 'finishing_cycle';
  const isTurning = phase === 'looping' || phase === 'finishing_cycle';
  const dims = BOOK_DIMENSIONS[size];
  const halfW = dims.width / 2;

  // Error view
  if (phase === 'error' && error) {
    if (size === 'sm') {
      return (
        <span
          role="alert"
          data-book-phase="error"
          className={`inline-flex items-center gap-1.5 text-xs font-medium text-danger ${className}`}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="underline underline-offset-2 hover:opacity-80 cursor-pointer whitespace-nowrap"
            >
              Retry
            </button>
          )}
        </span>
      );
    }

    const wrapperClass =
      size === 'fullscreen'
        ? 'fixed inset-0 z-50 flex items-center justify-center bg-canvas/95 backdrop-blur-sm p-6'
        : 'flex flex-col items-center justify-center text-center py-10 px-6 rounded-2xl border border-line bg-surface';

    return (
      <div role="alert" data-book-phase="error" className={`${wrapperClass} ${className}`}>
        <div className="max-w-sm flex flex-col items-center text-center gap-3">
          <div className="h-12 w-12 rounded-2xl bg-danger-soft text-danger flex items-center justify-center">
            <AlertCircle className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-ink">Unable to load right now</h3>
            <p className="text-sm text-ink-secondary">{error}</p>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-1 inline-flex items-center gap-2 px-4 py-2.5 rounded-[11px] bg-primary text-white text-sm font-medium hover:bg-primary-hover active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  // Book graphic (inline SVG + GPU-accelerated 3D CSS leaves)
  const renderBookGraphic = () => {
    if (reducedMotion) {
      return (
        <div
          className="flex items-center justify-center rounded-xl bg-primary-soft text-primary"
          style={{ width: dims.width * 0.72, height: dims.height * 0.85 }}
          aria-hidden="true"
        >
          <BookOpen
            className={
              size === 'sm' ? 'h-4 w-4' : size === 'md' ? 'h-8 w-8' : 'h-12 w-12'
            }
            strokeWidth={1.75}
          />
        </div>
      );
    }

    const cycleSec = cycleDurationMs / 1000;

    return (
      <div
        className="vda-book-stage relative select-none"
        style={{ width: dims.width, height: dims.height }}
        aria-hidden="true"
      >
        <div
          className="vda-book-inner w-full h-full"
          style={{
            transform: isOpen ? 'translateX(0) scale(1)' : 'translateX(-25%) scale(0.95)',
            transition: `transform ${isOpen ? openDurationMs : closeDurationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          }}
        >
          {/* Back cover / right board */}
          <div
            className="absolute top-0 right-0 h-full bg-[#101D35] dark:bg-[#1B3156] shadow-md"
            style={{
              width: halfW,
              borderTopRightRadius: dims.borderRadius,
              borderBottomRightRadius: dims.borderRadius,
              border: '1px solid rgba(52, 120, 246, 0.32)',
            }}
          />

          {/* Right static page stack */}
          <div
            className="absolute top-[2px] bottom-[2px] bg-[#F8FAFE] dark:bg-[#E7EEF9]"
            style={{
              left: halfW,
              width: halfW - 2,
              borderTopRightRadius: Math.max(1, dims.borderRadius - 1),
              borderBottomRightRadius: Math.max(1, dims.borderRadius - 1),
              boxShadow: 'inset 2px 0 6px rgba(16, 29, 53, 0.14)',
            }}
          >
            {size !== 'sm' && (
              <div className="flex flex-col justify-center h-full px-2 gap-[4px] opacity-35">
                <div className="h-[2px] rounded bg-[#18345C] w-3/4" />
                <div className="h-[2px] rounded bg-[#18345C] w-full" />
                <div className="h-[2px] rounded bg-[#18345C] w-5/6" />
                <div className="h-[2px] rounded bg-[#18345C] w-2/3" />
              </div>
            )}
          </div>

          {/* Left static page bed (revealed once front cover opens) */}
          <div
            className="absolute top-[2px] bottom-[2px] bg-[#F2F6FC] dark:bg-[#DDE7F6]"
            style={{
              left: 2,
              width: halfW - 2,
              borderTopLeftRadius: Math.max(1, dims.borderRadius - 1),
              borderBottomLeftRadius: Math.max(1, dims.borderRadius - 1),
              opacity: isOpen ? 1 : 0,
              transition: `opacity ${isOpen ? 240 : 180}ms ease`,
              boxShadow: 'inset -2px 0 6px rgba(16, 29, 53, 0.12)',
            }}
          >
            {size !== 'sm' && (
              <div className="flex flex-col justify-center h-full px-2 gap-[4px] opacity-30">
                <div className="h-[2px] rounded bg-[#18345C] w-4/5" />
                <div className="h-[2px] rounded bg-[#18345C] w-2/3" />
                <div className="h-[2px] rounded bg-[#18345C] w-full" />
                <div className="h-[2px] rounded bg-[#18345C] w-3/4" />
              </div>
            )}
          </div>

          {/* Turning pages (keyed by cycleCount for seamless loop restart) */}
          {isTurning && (
            <div key={cycleCount} className="absolute inset-0 pointer-events-none">
              {[
                { anim: 'vda-page-flip-1', bg: '#FFFFFF' },
                { anim: 'vda-page-flip-2', bg: '#F4F8FF' },
                { anim: 'vda-page-flip-3', bg: '#EDF3FF' },
              ].map((leaf, idx) => (
                <div
                  key={idx}
                  className="vda-book-leaf absolute top-[2px] bottom-[2px] overflow-hidden"
                  style={{
                    left: halfW,
                    width: halfW - 2,
                    backgroundColor: leaf.bg,
                    borderTopRightRadius: Math.max(1, dims.borderRadius - 1),
                    borderBottomRightRadius: Math.max(1, dims.borderRadius - 1),
                    boxShadow: 'inset 3px 0 8px rgba(16, 29, 53, 0.08), 0 0 1px rgba(16, 29, 53, 0.18)',
                    animation: `${leaf.anim} ${cycleSec}s cubic-bezier(0.45, 0.05, 0.25, 1) 1 forwards`,
                  }}
                >
                  {/* Subtle primary blue light gliding across turning pages */}
                  <div
                    className="absolute inset-y-0 w-1/2 pointer-events-none"
                    style={{
                      background:
                        'linear-gradient(90deg, rgba(52,120,246,0) 0%, rgba(52,120,246,0.42) 50%, rgba(52,120,246,0) 100%)',
                      animation: `vda-blue-light-sweep ${cycleSec}s ease-in-out 1 forwards`,
                      animationDelay: `${idx * 0.11}s`,
                    }}
                  />
                  {size !== 'sm' && (
                    <div className="flex flex-col justify-center h-full px-2 gap-[4px] opacity-25">
                      <div className="h-[2px] rounded bg-[#3478F6] w-3/4" />
                      <div className="h-[2px] rounded bg-[#18345C] w-full" />
                      <div className="h-[2px] rounded bg-[#18345C] w-4/5" />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Front cover (opens smoothly to the left, closes smoothly back right) */}
          <div
            className="vda-book-cover-left absolute top-0 h-full bg-gradient-to-br from-[#18345C] to-[#101D35] dark:from-[#264B84] dark:to-[#132544] shadow-md flex items-center justify-center"
            style={{
              left: 0,
              width: halfW,
              transform: isOpen ? 'rotateY(0deg)' : 'rotateY(180deg)',
              borderTopLeftRadius: dims.borderRadius,
              borderBottomLeftRadius: dims.borderRadius,
              border: '1px solid rgba(212, 160, 23, 0.38)',
              transformOrigin: 'right center',
            }}
          >
            {/* Subtle cover emblem rule when closed */}
            {!isOpen && size !== 'sm' && (
              <div
                className="flex flex-col items-center justify-center gap-1"
                style={{ transform: 'rotateY(180deg)' }}
              >
                <div className="w-5 h-[2px] rounded bg-[#D4A017]/80" />
                <div className="w-3 h-[1.5px] rounded bg-[#EAF1FF]/60" />
              </div>
            )}
          </div>

          {/* Center binding spine */}
          <div
            className="absolute top-0 bottom-0 bg-[#101D35] dark:bg-[#0D182C]"
            style={{
              left: halfW - dims.spine / 2,
              width: dims.spine,
              borderRadius: 2,
              boxShadow: '0 0 8px rgba(52, 120, 246, 0.25)',
            }}
          />
        </div>
      </div>
    );
  };

  // Inline small loader (never shows motto)
  if (size === 'sm') {
    if (!showLoader) return <>{children}</>;
    return (
      <span
        role="status"
        aria-live="polite"
        data-book-phase={phase}
        className={`inline-flex items-center gap-2 ${className}`}
      >
        {renderBookGraphic()}
        {label && <span className="text-xs font-medium text-ink-secondary">{label}</span>}
      </span>
    );
  }

  // Full-screen loader (displays "Learn • Grow • Shine")
  if (size === 'fullscreen') {
    if (!showLoader) return <>{children}</>;
    return (
      <div
        role="status"
        aria-live="polite"
        data-book-phase={phase}
        className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-canvas/95 backdrop-blur-sm p-6 transition-opacity duration-300 ${
          phase === 'closing' ? 'opacity-90' : 'opacity-100'
        } ${className}`}
      >
        <div className="flex flex-col items-center text-center gap-6">
          {renderBookGraphic()}
          <div className="space-y-1.5">
            <p className="font-display text-lg font-semibold tracking-tight text-ink">
              {SCHOOL_IDENTITY.motto}
            </p>
            {label && <p className="text-sm text-ink-secondary">{label}</p>}
            {sublabel && <p className="text-xs text-ink-muted">{sublabel}</p>}
          </div>
        </div>
      </div>
    );
  }

  // Medium component loader (never repeats motto)
  if (showLoader) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-book-phase={phase}
        className={`flex flex-col items-center justify-center text-center py-10 px-6 gap-4 min-h-[180px] ${className}`}
      >
        {renderBookGraphic()}
        <div className="space-y-1">
          {label && <p className="text-sm font-medium text-ink">{label}</p>}
          {sublabel && <p className="text-xs text-ink-muted">{sublabel}</p>}
        </div>
      </div>
    );
  }

  // Revealed results after cycle finishes and cover closes
  return (
    <div
      data-book-phase={phase}
      className={className}
    >
      {children}
    </div>
  );
}
