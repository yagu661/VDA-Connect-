/**
 * VDA Connect — Centralized Design Tokens
 * Single source of truth shared across web, iOS and Android foundations.
 */

export const BRAND_COLORS = {
  midnightNavy: '#101D35',
  deepNavy: '#18345C',
  primaryBlue: '#3478F6',
  iceBlue: '#EAF1FF',
  canvasLight: '#F5F7FB',
  surfaceLight: '#FFFFFF',
  success: '#16A36A',
  error: '#D94848',
  warning: '#C97A12',
  // Restrained accents sampled from the original Vaishno Devi Academy emblem
  emblemMaroon: '#7A0E1E',
  emblemGold: '#D4A017',
  emblemFlame: '#E63917',
  emblemSky: '#98D5F8',
} as const;

export const THEME_TOKENS = {
  light: {
    canvas: '#F5F7FB',
    surface: '#FFFFFF',
    surfaceSubtle: '#EEF2F8',
    surfaceRaised: '#FFFFFF',
    border: '#E2E8F2',
    borderStrong: '#CBD5E6',
    ink: '#101D35',
    inkSecondary: '#4B5B76',
    inkMuted: '#687892',
    primary: '#3478F6',
    primaryHover: '#2563EB',
    primarySoft: '#EAF1FF',
    primarySoftInk: '#18345C',
    success: '#16A36A',
    successSoft: '#E9F7F1',
    error: '#D94848',
    errorSoft: '#FDECEC',
    warning: '#B96B08',
    warningSoft: '#FEF4E6',
    navBg: 'rgba(255, 255, 255, 0.92)',
    sidebarBg: '#FFFFFF',
  },
  dark: {
    canvas: '#0A111F',
    surface: '#101B2E',
    surfaceSubtle: '#152238',
    surfaceRaised: '#16243D',
    border: '#1F304D',
    borderStrong: '#2D4266',
    ink: '#F1F5FA',
    inkSecondary: '#A8B7CF',
    inkMuted: '#7E91AF',
    primary: '#5B96FF',
    primaryHover: '#74A8FF',
    primarySoft: '#16294A',
    primarySoftInk: '#BFD6FF',
    success: '#2CC488',
    successSoft: '#102C25',
    error: '#F06A6A',
    errorSoft: '#31171D',
    warning: '#E59F40',
    warningSoft: '#2E2212',
    navBg: 'rgba(16, 27, 46, 0.92)',
    sidebarBg: '#0E1729',
  },
} as const;

export const SPACING = {
  base: 8,
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const RADII = {
  input: 10,
  button: 11,
  card: 16,
  modal: 18,
  book: 4,
} as const;

export const TYPOGRAPHY = {
  display: '"Plus Jakarta Sans", system-ui, -apple-system, sans-serif',
  body: '"DM Sans", system-ui, -apple-system, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
} as const;

/**
 * Motion timing budget (ms) — aligned with 60 FPS GPU-only transform/opacity rules
 */
export const MOTION_TIMINGS = {
  buttonFeedbackMs: 140,
  cardTransitionMs: 240,
  pageTransitionMs: 290,
  modalTransitionMs: 220,
  notificationMs: 260,
  bookOpenMs: 420,
  bookCycleMs: 1350,
  bookCloseMs: 420,
  easeOutExpo: [0.16, 1, 0.3, 1] as const,
  easeInOutCubic: [0.65, 0, 0.35, 1] as const,
  easeStandard: [0.22, 1, 0.36, 1] as const,
} as const;

export const SCHOOL_IDENTITY = {
  productName: 'VDA Connect',
  schoolName: 'Vaishno Devi Academy High School',
  shortSchoolName: 'Vaishno Devi Academy',
  location: 'Krishnapur, West Bengal, India',
  motto: 'Learn • Grow • Shine',
  demoSchoolId: 'vda-krishnapur-demo',
  disclaimer:
    'Unofficial demonstration preview using synthetic records only. Not officially endorsed, owned, or operated by Vaishno Devi Academy High School.',
  assets: {
    emblemOriginal: '/assets/branding/vda-emblem-original.png',
    emblem512: '/assets/branding/vda-emblem-512.png',
    emblem192: '/assets/branding/vda-emblem-192.png',
    emblem128: '/assets/branding/vda-emblem-128.png',
    emblem64: '/assets/branding/vda-emblem-64.png',
  },
} as const;
