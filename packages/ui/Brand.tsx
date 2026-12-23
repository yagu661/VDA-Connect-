import React, { useState } from 'react';
import { SCHOOL_IDENTITY } from '../design-tokens';

/**
 * Preserved original Vaishno Devi Academy High School emblem.
 * Strictly maintains original proportions (1:1), colors, and artwork.
 * Never redesigns, recolours, distorts, or substitutes an approximation.
 */
export function SchoolEmblem({
  size = 44,
  variant = '192',
  className = '',
  alt = 'Vaishno Devi Academy High School original emblem',
}: {
  size?: number;
  variant?: '64' | '128' | '192' | '512';
  className?: string;
  alt?: string;
}) {
  const [failed, setFailed] = useState(false);

  const srcMap = {
    '64': SCHOOL_IDENTITY.assets.emblem64,
    '128': SCHOOL_IDENTITY.assets.emblem128,
    '192': SCHOOL_IDENTITY.assets.emblem192,
    '512': SCHOOL_IDENTITY.assets.emblem512,
  };

  if (failed) {
    return (
      <div
        className={`flex items-center justify-center rounded-full bg-midnight text-white font-display font-bold select-none shrink-0 ${className}`}
        style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.28)) }}
        role="img"
        aria-label={alt}
      >
        VDA
      </div>
    );
  }

  return (
    <img
      src={srcMap[variant]}
      alt={alt}
      width={size}
      height={size}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-contain shrink-0 select-none ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

/**
 * Distinct VDA Connect application identity mark.
 * Pairs clean product typography alongside the preserved school crest where appropriate.
 */
export function VdaConnectLogoMark({
  showEmblem = true,
  size = 'md',
}: {
  showEmblem?: boolean;
  size?: 'sm' | 'md' | 'lg';
}) {
  const emblemPx = size === 'sm' ? 28 : size === 'md' ? 36 : 52;
  const wordmarkClass =
    size === 'sm'
      ? 'text-[15px] font-bold tracking-tight'
      : size === 'md'
      ? 'text-[17px] font-bold tracking-tight'
      : 'text-2xl font-bold tracking-tight';

  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      {showEmblem && (
        <SchoolEmblem size={emblemPx} variant={size === 'lg' ? '192' : '128'} />
      )}
      <span className={`font-display ${wordmarkClass} text-ink`}>
        VDA <span className="text-primary">Connect</span>
      </span>
    </span>
  );
}
