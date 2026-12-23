import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { BookLoader, SchoolEmblem } from '@packages/ui';
import { MOTION_TIMINGS, SCHOOL_IDENTITY } from '@packages/design-tokens';

/**
 * Animated VDA Connect Splash Screen
 * Displays the preserved original Vaishno Devi Academy High School emblem,
 * distinct VDA Connect wordmark, and signature opening-book loader.
 */
export function SplashScreen({
  isVisible,
  onComplete,
}: {
  isVisible: boolean;
  onComplete: () => void;
}) {
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!isVisible) return;
    setIsLoading(true);
    // Signals readiness right after initial app shell boot mounts (book finishes cycle & closes cleanly)
    const timer = window.setTimeout(() => {
      setIsLoading(false);
    }, 600);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onComplete();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isVisible, onComplete]);

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.div
          key="vda-splash"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 1.01 }}
          transition={{ duration: 0.32, ease: MOTION_TIMINGS.easeOutExpo }}
          className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#101D35] text-white px-6 py-10"
          role="dialog"
          aria-label="VDA Connect splash screen"
        >
          <div className="w-full max-w-md flex justify-end">
            <button
              type="button"
              onClick={onComplete}
              className="text-xs font-medium text-[#A8B7CF] hover:text-white transition-colors px-3 py-1.5 rounded-lg cursor-pointer"
            >
              Skip intro
            </button>
          </div>

          <div className="flex flex-col items-center text-center gap-6 max-w-md">
            <motion.div
              initial={{ opacity: 0, scale: 0.88, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.45, ease: MOTION_TIMINGS.easeOutExpo }}
              className="relative p-2.5 rounded-full bg-white shadow-xl"
            >
              <SchoolEmblem size={108} variant="512" />
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.14, ease: MOTION_TIMINGS.easeOutExpo }}
              className="space-y-2"
            >
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
                VDA <span className="text-[#5B96FF]">Connect</span>
              </h1>
              <p className="text-sm font-medium text-[#DCE6F7]">
                {SCHOOL_IDENTITY.schoolName}
              </p>
              <p className="text-xs text-[#9AA9C2] tracking-wide">
                {SCHOOL_IDENTITY.motto}
              </p>
            </motion.div>

            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.3, delay: 0.24 }}
              className="pt-2"
            >
              <BookLoader
                isLoading={isLoading}
                size="md"
                label="Preparing workspace"
                cycleDurationMs={1200}
                openDurationMs={340}
                closeDurationMs={340}
                onPhaseChange={(phase) => {
                  if (phase === 'done') {
                    onComplete();
                  }
                }}
              />
            </motion.div>
          </div>

          <p className="text-[11px] text-[#7E91AF] text-center max-w-md leading-relaxed">
            Unofficial demonstration preview using synthetic records only.
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
