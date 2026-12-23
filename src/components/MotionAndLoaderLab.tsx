import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Play, CheckCircle2, AlertTriangle, Maximize2, RotateCcw, ArrowDown } from 'lucide-react';
import { otpVerificationSchema } from '@packages/validation';
import {
  AnimatedModal,
  BookLoader,
  Button,
  Card,
  Input,
  SkeletonRow,
  SwitchToggle,
} from '@packages/ui';
import type { BookLoaderPhase, BookLoaderSize } from '@packages/types';
import { MOTION_TIMINGS } from '@packages/design-tokens';

const PHASE_DESCRIPTION: Record<BookLoaderPhase, string> = {
  idle: 'Ready — click Start Loading to open the book.',
  opening: 'Cover gently opening from closed state.',
  looping: 'Pages turning smoothly with subtle blue light sweep.',
  finishing_cycle: 'Data arrived mid-turn — waiting for current cycle to finish cleanly.',
  closing: 'Cycle complete — book smoothly closing before revealing results.',
  done: 'Book closed — results revealed cleanly.',
  error: 'Loading stopped safely with error state and retry action.',
};

export function MotionAndLoaderLab() {
  const [labLoading, setLabLoading] = useState(true);
  const [labError, setLabError] = useState<string | null>(null);
  const [labSize, setLabSize] = useState<BookLoaderSize>('md');
  const [reducedMotion, setReducedMotion] = useState(false);
  const [currentPhase, setCurrentPhase] = useState<BookLoaderPhase>('opening');
  const [fullscreenActive, setFullscreenActive] = useState(false);

  // Micro-interaction demos
  const [otpInput, setOtpInput] = useState('');
  const [otpFeedback, setOtpFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [pullCount, setPullCount] = useState(0);
  const [pulling, setPulling] = useState(false);

  const handleStartLoading = () => {
    setLabError(null);
    setLabLoading(true);
  };

  const handleCompleteMidCycle = () => {
    setLabError(null);
    setLabLoading(false);
  };

  const handleTriggerError = () => {
    setLabLoading(false);
    setLabError('Sample network timeout while loading attendance records.');
  };

  const handleOpenFullscreenDemo = () => {
    setFullscreenActive(true);
    window.setTimeout(() => {
      // Stop loading so the fullscreen book finishes its cycle, closes, and dismisses
      setFullscreenActive(false);
    }, 2400);
  };

  const handleVerifyOtp = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = otpVerificationSchema.safeParse({ otpCode: otpInput });
    if (!parsed.success) {
      setOtpFeedback({
        type: 'error',
        text: parsed.error.issues[0]?.message || 'Enter a valid 6-digit OTP.',
      });
      return;
    }
    setOtpFeedback({
      type: 'success',
      text: 'Format validated (synthetic demo — no real SMS OTP is sent in Phase 1).',
    });
  };

  const handlePullRefresh = () => {
    setPulling(true);
    window.setTimeout(() => {
      setPulling(false);
      setPullCount((c) => c + 1);
    }, 520);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-medium text-ink-muted">
          Signature branding animation & 60 FPS GPU-composited motion primitives
        </p>
        <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-ink">
          Opening-Book Loader & Motion Lab
        </h1>
        <p className="text-sm text-ink-secondary max-w-2xl">
          Test the deterministic book-loader lifecycle: start a loop, complete mid-turn to watch it finish its current cycle, close smoothly, and reveal results.
        </p>
      </div>

      {/* Main Opening-Book Loader Interactive Lab */}
      <Card className="p-5 sm:p-6 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-line pb-4">
          <div className="space-y-1">
            <h2 className="font-display text-base font-semibold text-ink">
              Live lifecycle controller
            </h2>
            <p className="text-xs text-ink-secondary">
              Current phase:{' '}
              <span className="font-mono font-semibold text-primary">{currentPhase}</span>
              {' · '}
              {PHASE_DESCRIPTION[currentPhase]}
            </p>
          </div>

          <div className="inline-flex items-center p-1 rounded-xl bg-surface-subtle gap-1 self-start lg:self-auto">
            {(['sm', 'md'] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => setLabSize(sz)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap min-h-[34px] ${
                  labSize === sz
                    ? 'bg-surface text-ink shadow-sm'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {sz === 'sm' ? 'Small inline' : 'Medium component'}
              </button>
            ))}
          </div>
        </div>

        {/* Stage */}
        <div className="min-h-[220px] rounded-2xl bg-canvas border border-line flex items-center justify-center p-6">
          <BookLoader
            isLoading={labLoading}
            error={labError}
            onRetry={handleStartLoading}
            size={labSize}
            label={labSize === 'sm' ? 'Syncing' : 'Fetching academic schedule'}
            sublabel={labSize === 'md' ? 'Seamless GPU page-turn loop' : undefined}
            reducedMotion={reducedMotion}
            onPhaseChange={setCurrentPhase}
          >
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: MOTION_TIMINGS.easeOutExpo }}
              className="text-center space-y-2 max-w-md"
            >
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-success-soft text-success mx-auto">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="font-display text-base font-semibold text-ink">
                Results revealed cleanly
              </h3>
              <p className="text-xs text-ink-secondary leading-relaxed">
                The loader completed its active page-turn cycle and smoothly closed the cover before displaying this content.
              </p>
            </motion.div>
          </BookLoader>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={handleStartLoading}
          >
            Start loading
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={handleCompleteMidCycle}
            disabled={!labLoading && !labError}
          >
            Complete mid-cycle
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={handleTriggerError}
          >
            Simulate error
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={handleOpenFullscreenDemo}
          >
            Preview fullscreen
          </Button>
        </div>

        <div className="border-t border-line pt-2">
          <SwitchToggle
            checked={reducedMotion}
            onChange={setReducedMotion}
            label="Simulate reduced-motion accessibility mode"
            description="Replaces 3D page turns with a calm static book icon while keeping error and retry states intact"
          />
        </div>
      </Card>

      {/* Fullscreen BookLoader preview */}
      {fullscreenActive && (
        <BookLoader
          isLoading={fullscreenActive}
          size="fullscreen"
          label="Loading school dashboard"
          sublabel="Synthetic fullscreen preview · Closes automatically after cycle completes"
          reducedMotion={reducedMotion}
        />
      )}

      {/* Motion Micro-Interactions Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card className="p-5 sm:p-6 space-y-4">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">
              OTP verification feedback
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Powered by Zod schema (`otpVerificationSchema`) — try 4 digits vs 6 digits
            </p>
          </div>
          <form onSubmit={handleVerifyOtp} className="space-y-3">
            <Input
              label="6-digit OTP code (demo format check)"
              placeholder="e.g. 482910"
              inputMode="numeric"
              maxLength={6}
              value={otpInput}
              onChange={(e) => {
                setOtpInput(e.target.value.replace(/\D/g, ''));
                setOtpFeedback(null);
              }}
            />
            <Button type="submit" size="sm" variant="primary">
              Validate OTP format
            </Button>
          </form>

          <AnimatePresence mode="wait">
            {otpFeedback && (
              <motion.div
                key={otpFeedback.type + otpFeedback.text}
                initial={{ opacity: 0, y: 6, scale: 0.99 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  x: otpFeedback.type === 'error' ? [0, -5, 5, -3, 0] : 0,
                }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
                className={`rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                  otpFeedback.type === 'success'
                    ? 'bg-success-soft text-success'
                    : 'bg-danger-soft text-danger'
                }`}
              >
                {otpFeedback.text}
              </motion.div>
            )}
          </AnimatePresence>
        </Card>

        <Card className="p-5 sm:p-6 space-y-4">
          <div>
            <h3 className="font-display text-base font-semibold text-ink">
              Skeleton, modal & pull-to-refresh
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Timing budget: buttons 120–180ms · cards 200–300ms · modals 200–250ms
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowSkeleton((s) => !s)}
            >
              {showSkeleton ? 'Show content' : 'Show skeleton'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setModalOpen(true)}
            >
              Open modal
            </Button>
            <Button
              size="sm"
              variant="secondary"
              leftIcon={
                pulling ? (
                  <RotateCcw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                )
              }
              onClick={handlePullRefresh}
              disabled={pulling}
            >
              Pull to refresh ({pullCount})
            </Button>
          </div>

          <div className="pt-2 border-t border-line">
            {showSkeleton ? (
              <SkeletonRow count={2} />
            ) : (
              <div className="space-y-2.5 text-xs text-ink-secondary">
                <p className="text-ink font-medium">Sample timetable rows loaded</p>
                <p className="tabular-nums">08:15 · Mathematics · Room 204</p>
                <p className="tabular-nums">08:55 · English Literature · Room 204</p>
              </div>
            )}
          </div>
        </Card>
      </div>

      <AnimatedModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Smooth modal transition"
        description="Uses GPU-composited transform and opacity curves settling in 220ms with accessible focus ring and Escape-ready button action."
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" size="sm" onClick={() => setModalOpen(false)}>
            Close
          </Button>
        </div>
      </AnimatedModal>
    </div>
  );
}
