import React, { useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { MOTION_TIMINGS } from '../design-tokens';

/**
 * VDA Connect — Reusable Motion Primitives
 * Compositor-only (transform & opacity) transitions aligned with the 60 FPS motion budget.
 */

export function PageTransition({
  transitionKey,
  children,
  className = '',
}: {
  transitionKey: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={transitionKey}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6 }}
        transition={{
          duration: MOTION_TIMINGS.pageTransitionMs / 1000,
          ease: MOTION_TIMINGS.easeOutExpo,
        }}
        className={className}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

export function CardEntrance({
  delay = 0,
  children,
  className = '',
}: {
  delay?: number;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: MOTION_TIMINGS.cardTransitionMs / 1000,
        delay,
        ease: MOTION_TIMINGS.easeOutExpo,
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function NotificationItemMotion({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{
        duration: MOTION_TIMINGS.notificationMs / 1000,
        ease: MOTION_TIMINGS.easeOutExpo,
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function AnimatedModal({
  isOpen,
  onClose,
  title,
  description,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vda-modal-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="absolute inset-0 bg-[#0A111F]/55 backdrop-blur-[2px]"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={{
              duration: MOTION_TIMINGS.modalTransitionMs / 1000,
              ease: MOTION_TIMINGS.easeOutExpo,
            }}
            className="relative z-10 w-full max-w-lg rounded-[18px] bg-surface border border-line p-6 shadow-2xl"
            style={{ boxShadow: 'var(--vda-shadow-modal)' }}
          >
            <div className="mb-4">
              <h2 id="vda-modal-title" className="font-display text-lg font-semibold text-ink">
                {title}
              </h2>
              {description && (
                <p className="mt-1 text-sm text-ink-secondary">{description}</p>
              )}
            </div>
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
