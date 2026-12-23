import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { BRAND_COLORS, MOTION_TIMINGS, RADII, SCHOOL_IDENTITY } from '@packages/design-tokens';
import { Button, Card, Input, SchoolEmblem } from '@packages/ui';
import type { ThemeMode } from '@packages/types';

const CORE_SWATCHES = [
  { name: 'Midnight Navy', hex: BRAND_COLORS.midnightNavy, role: 'Brand anchor & dark depth' },
  { name: 'Deep Navy', hex: BRAND_COLORS.deepNavy, role: 'Secondary headings & book cover' },
  { name: 'Primary Blue', hex: BRAND_COLORS.primaryBlue, role: 'Primary actions & active state' },
  { name: 'Ice Blue', hex: BRAND_COLORS.iceBlue, role: 'Subtle active tint' },
  { name: 'Canvas', hex: BRAND_COLORS.canvasLight, role: 'Default light background' },
  { name: 'White', hex: BRAND_COLORS.surfaceLight, role: 'Primary elevated surface' },
  { name: 'Success', hex: BRAND_COLORS.success, role: 'Verified & positive states' },
  { name: 'Error', hex: BRAND_COLORS.error, role: 'Alerts & validation errors' },
];

const EMBLEM_ACCENTS = [
  { name: 'Emblem Maroon', hex: BRAND_COLORS.emblemMaroon, note: 'Restrained crest accent' },
  { name: 'Emblem Gold', hex: BRAND_COLORS.emblemGold, note: 'Subtle book spine rule' },
  { name: 'Emblem Flame', hex: BRAND_COLORS.emblemFlame, note: 'Preserved in original emblem' },
];

export function DesignSystemView({
  theme,
  onToggleTheme,
}: {
  theme: ThemeMode;
  onToggleTheme: () => void;
}) {
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-ink-muted">
            Centralized tokens shared across Web, Android, and iOS foundations
          </p>
          <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-ink">
            Brand & Design System
          </h1>
          <p className="text-sm text-ink-secondary max-w-2xl">
            Clean commercial UI tokens built around the preserved original Vaishno Devi Academy High School emblem.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          leftIcon={
            theme === 'light' ? (
              <Moon className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Sun className="h-4 w-4" aria-hidden="true" />
            )
          }
          onClick={onToggleTheme}
        >
          Switch to {theme === 'light' ? 'dark' : 'light'} theme
        </Button>
      </div>

      {/* Original Emblem Preservation */}
      <Card className="p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center gap-6">
          <div className="flex items-center gap-4 shrink-0">
            <div className="p-2 rounded-2xl bg-white border border-line">
              <SchoolEmblem size={88} variant="512" />
            </div>
            <div className="p-2 rounded-xl bg-white border border-line">
              <SchoolEmblem size={44} variant="128" />
            </div>
          </div>
          <div className="space-y-1.5 min-w-0">
            <h2 className="font-display text-base font-semibold text-ink">
              Original School Emblem (Preserved Verbatim)
            </h2>
            <p className="text-sm text-ink-secondary leading-relaxed max-w-2xl">
              The attached Vaishno Devi Academy High School crest is stored untouched at{' '}
              <span className="font-mono text-xs text-ink">public/assets/branding/vda-emblem-original.png</span>{' '}
              (1254×1254). Optimized aspect-preserving derivatives (64px, 128px, 192px, and 512px) are used for fast web and mobile rendering with zero redesign, distortion, or recolouring.
            </p>
            <p className="text-xs text-ink-muted">
              Motto: {SCHOOL_IDENTITY.motto} · {SCHOOL_IDENTITY.location}
            </p>
          </div>
        </div>
      </Card>

      {/* Core Color Palette */}
      <div className="space-y-3">
        <h2 className="font-display text-base font-semibold text-ink">Core colour palette</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {CORE_SWATCHES.map((swatch) => (
            <Card key={swatch.name} className="overflow-hidden">
              <div
                className="h-20 w-full border-b border-line"
                style={{ backgroundColor: swatch.hex }}
              />
              <div className="p-3.5 space-y-0.5">
                <p className="text-sm font-semibold text-ink">{swatch.name}</p>
                <p className="font-mono text-xs text-ink-muted tabular-nums">{swatch.hex}</p>
                <p className="text-xs text-ink-secondary pt-0.5">{swatch.role}</p>
              </div>
            </Card>
          ))}
        </div>
      </div>

      {/* Restrained Emblem Supporting Accents */}
      <Card className="p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-ink">
            Restrained emblem accents
          </h2>
          <p className="text-xs text-ink-muted mt-0.5">
            Sampled from the original school crest and used sparingly to honor school identity
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {EMBLEM_ACCENTS.map((acc) => (
            <div key={acc.name} className="flex items-center gap-3">
              <div
                className="h-10 w-10 rounded-xl shrink-0 border border-line"
                style={{ backgroundColor: acc.hex }}
              />
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">{acc.name}</p>
                <p className="text-xs text-ink-muted font-mono">{acc.hex} · {acc.note}</p>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Typography, Spacing & Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-6 p-5 sm:p-6 space-y-4">
          <h2 className="font-display text-base font-semibold text-ink">
            Typography & geometry tokens
          </h2>
          <div className="space-y-3 divide-y divide-line">
            <div className="pb-3">
              <p className="text-xs text-ink-muted mb-1">Display · Plus Jakarta Sans</p>
              <p className="font-display text-2xl font-bold tracking-tight text-ink">
                Learn • Grow • Shine
              </p>
            </div>
            <div className="py-3">
              <p className="text-xs text-ink-muted mb-1">Body · DM Sans</p>
              <p className="text-sm text-ink-secondary leading-relaxed">
                Clean, calm academic clarity optimized for daylight outdoor readability on mobile phones and dense data views on desktop admin consoles.
              </p>
            </div>
            <div className="pt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <p className="text-ink-muted">Spacing unit</p>
                <p className="font-mono font-semibold text-ink tabular-nums">8px grid</p>
              </div>
              <div>
                <p className="text-ink-muted">Card radius</p>
                <p className="font-mono font-semibold text-ink tabular-nums">{RADII.card}px</p>
              </div>
              <div>
                <p className="text-ink-muted">Button radius</p>
                <p className="font-mono font-semibold text-ink tabular-nums">{RADII.button}px</p>
              </div>
              <div>
                <p className="text-ink-muted">Input radius</p>
                <p className="font-mono font-semibold text-ink tabular-nums">{RADII.input}px</p>
              </div>
            </div>
          </div>
        </Card>

        <Card className="lg:col-span-6 p-5 sm:p-6 space-y-4">
          <h2 className="font-display text-base font-semibold text-ink">
            Core components & motion timing
          </h2>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button variant="primary" size="md">Primary</Button>
            <Button variant="secondary" size="md">Secondary</Button>
            <Button variant="ghost" size="md">Ghost</Button>
            <Button variant="danger" size="md">Danger</Button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <Input label="Default input" placeholder="Search records…" />
            <Input
              label="Validation error"
              defaultValue="98765"
              error="Enter a valid 10-digit mobile number"
            />
          </div>
          <div className="pt-2 border-t border-line grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
            <div>
              <p className="text-ink-muted">Button</p>
              <p className="font-mono text-ink">{MOTION_TIMINGS.buttonFeedbackMs} ms</p>
            </div>
            <div>
              <p className="text-ink-muted">Card</p>
              <p className="font-mono text-ink">{MOTION_TIMINGS.cardTransitionMs} ms</p>
            </div>
            <div>
              <p className="text-ink-muted">Page</p>
              <p className="font-mono text-ink">{MOTION_TIMINGS.pageTransitionMs} ms</p>
            </div>
            <div>
              <p className="text-ink-muted">Modal</p>
              <p className="font-mono text-ink">{MOTION_TIMINGS.modalTransitionMs} ms</p>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
