import React, { useEffect, useState } from 'react';
import { MotionConfig, motion } from 'framer-motion';
import {
  LayoutDashboard,
  ShieldCheck,
  Bell,
  BookOpen,
  Palette,
  Layers,
  Moon,
  Sun,
  Play,
  WifiOff,
} from 'lucide-react';
import {
  OfflineBanner,
  PageTransition,
  SchoolEmblem,
  VdaConnectLogoMark,
} from '@packages/ui';
import { SCHOOL_IDENTITY } from '@packages/design-tokens';
import type { AppSectionId, PreviewRole, ThemeMode } from '@packages/types';
import { SplashScreen } from './components/SplashScreen';
import { RoleDashboards } from './components/RoleDashboards';
import { AuthPortalView } from './components/auth/AuthPortalView';
import { NotificationCenterView } from './components/NotificationCenterView';
import { MotionAndLoaderLab } from './components/MotionAndLoaderLab';
import { DesignSystemView } from './components/DesignSystemView';
import { ArchitectureView } from './components/ArchitectureView';

const NAV_ITEMS: Array<{
  id: AppSectionId;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Dashboard preview', shortLabel: 'Home', icon: LayoutDashboard },
  { id: 'auth', label: 'Accounts & Auth', shortLabel: 'Auth', icon: ShieldCheck },
  { id: 'notifications', label: 'Notifications', shortLabel: 'Alerts', icon: Bell },
  { id: 'motion_lab', label: 'Book loader & motion', shortLabel: 'Motion', icon: BookOpen },
  { id: 'design_system', label: 'Design system', shortLabel: 'Design', icon: Palette },
  { id: 'architecture', label: 'Architecture', shortLabel: 'Plan', icon: Layers },
];

const ROLE_OPTIONS: Array<{ id: PreviewRole; label: string }> = [
  { id: 'student', label: 'Student' },
  { id: 'parent', label: 'Parent' },
  { id: 'teacher', label: 'Teacher' },
  { id: 'school_admin', label: 'Admin' },
];

const THEME_STORAGE_KEY = 'vda_connect_theme';
const ROLE_STORAGE_KEY = 'vda_connect_preview_role';

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === 'undefined') return 'light';
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'dark' ? 'dark' : 'light';
  });

  const [role, setRole] = useState<PreviewRole>(() => {
    if (typeof window === 'undefined') return 'student';
    const stored = window.localStorage.getItem(ROLE_STORAGE_KEY);
    if (
      stored === 'student' ||
      stored === 'parent' ||
      stored === 'teacher' ||
      stored === 'school_admin'
    ) {
      return stored;
    }
    return 'student';
  });

  const [activeSection, setActiveSection] = useState<AppSectionId>('overview');
  const [showSplash, setShowSplash] = useState(true);
  const [showOfflinePreview, setShowOfflinePreview] = useState(false);

  // Sync `.dark` class on <html> and persist preference
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access errors in restricted iframes
    }
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ROLE_STORAGE_KEY, role);
    } catch {
      // Ignore storage access errors
    }
  }, [role]);

  const toggleTheme = () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));

  const currentNav = NAV_ITEMS.find((n) => n.id === activeSection) || NAV_ITEMS[0];

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-canvas text-ink flex">
        <SplashScreen isVisible={showSplash} onComplete={() => setShowSplash(false)} />

        {/* Desktop Sidebar (248px) */}
        <aside className="hidden lg:flex lg:flex-col lg:w-[252px] shrink-0 border-r border-line bg-surface sticky top-0 h-screen">
          <div className="px-5 h-16 flex items-center border-b border-line">
            <VdaConnectLogoMark size="md" showEmblem />
          </div>

          <div className="px-4 py-4 border-b border-line">
            <p className="text-[11px] font-medium text-ink-muted mb-2 px-1">
              School demonstration
            </p>
            <div className="px-1">
              <p className="text-xs font-semibold text-ink leading-snug">
                {SCHOOL_IDENTITY.shortSchoolName}
              </p>
              <p className="text-[11px] text-ink-muted mt-0.5">{SCHOOL_IDENTITY.motto}</p>
            </div>
          </div>

          <nav aria-label="Primary navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  className={`relative w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap min-h-[42px] ${
                    active
                      ? 'text-primary-soft-ink'
                      : 'text-ink-secondary hover:text-ink hover:bg-surface-subtle'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="vda-sidebar-active"
                      className="absolute inset-0 rounded-xl bg-primary-soft -z-0"
                      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                    />
                  )}
                  <Icon className={`h-4.5 w-4.5 relative z-10 shrink-0 ${active ? 'text-primary' : ''}`} />
                  <span className="relative z-10">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-line space-y-2">
            <button
              type="button"
              onClick={() => setShowOfflinePreview((v) => !v)}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-ink-secondary hover:bg-surface-subtle hover:text-ink transition-colors cursor-pointer"
            >
              <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{showOfflinePreview ? 'Hide offline banner' : 'Preview offline state'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSplash(true)}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-ink-secondary hover:bg-surface-subtle hover:text-ink transition-colors cursor-pointer"
            >
              <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Replay splash screen</span>
            </button>
          </div>
        </aside>

        {/* Main Workspace */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Compact Top Header */}
          <header className="sticky top-0 z-30 h-14 lg:h-16 bg-surface/92 backdrop-blur-md border-b border-line px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="lg:hidden flex items-center gap-2 shrink-0">
                <SchoolEmblem size={28} variant="64" />
                <span className="font-display text-sm font-bold text-ink whitespace-nowrap">
                  VDA <span className="text-primary">Connect</span>
                </span>
              </div>
              <div className="hidden lg:flex items-center gap-2 text-sm text-ink-secondary whitespace-nowrap">
                <span>Phase 2C-1</span>
                <span aria-hidden="true" className="text-ink-muted">/</span>
                <span className="font-medium text-ink">{currentNav.label}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Role preview segmented switcher (shown inside overview workspace) */}
              {activeSection === 'overview' && (
                <div
                  role="tablist"
                  aria-label="Preview role switcher"
                  className="hidden sm:inline-flex items-center p-1 rounded-xl bg-surface-subtle gap-0.5"
                >
                  {ROLE_OPTIONS.map((opt) => {
                    const active = role === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setRole(opt.id)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap min-h-[32px] ${
                          active
                            ? 'bg-surface text-ink shadow-sm'
                            : 'text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
                className="h-9 w-9 rounded-xl border border-line bg-surface hover:bg-surface-subtle flex items-center justify-center text-ink-secondary hover:text-ink transition-colors cursor-pointer shrink-0"
              >
                {theme === 'light' ? (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </header>

          {/* Main scrollable viewport */}
          <main className="flex-1 w-full max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10 space-y-5">
            {/* Mobile role switcher inside overview */}
            {activeSection === 'overview' && (
              <div className="sm:hidden flex items-center p-1 rounded-xl bg-surface-subtle gap-1 overflow-x-auto">
                {ROLE_OPTIONS.map((opt) => {
                  const active = role === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setRole(opt.id)}
                      className={`flex-1 px-3 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap min-h-[40px] ${
                        active
                          ? 'bg-surface text-ink shadow-sm'
                          : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}

            {showOfflinePreview && (
              <OfflineBanner
                lastSyncedLabel="Cached timetable, notices & homework preview"
                onDismiss={() => setShowOfflinePreview(false)}
              />
            )}

            <PageTransition transitionKey={`${activeSection}-${activeSection === 'overview' ? role : 'static'}`}>
              {activeSection === 'overview' && (
                <RoleDashboards
                  role={role}
                  onOpenNotifications={() => setActiveSection('notifications')}
                />
              )}
              {activeSection === 'auth' && <AuthPortalView />}
              {activeSection === 'notifications' && <NotificationCenterView />}
              {activeSection === 'motion_lab' && <MotionAndLoaderLab />}
              {activeSection === 'design_system' && (
                <DesignSystemView theme={theme} onToggleTheme={toggleTheme} />
              )}
              {activeSection === 'architecture' && <ArchitectureView />}
            </PageTransition>

            {/* Respectful, clear unofficial demonstration footer */}
            <footer className="pt-6 border-t border-line text-xs text-ink-muted flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <p className="max-w-2xl leading-relaxed">{SCHOOL_IDENTITY.disclaimer}</p>
              <span className="whitespace-nowrap shrink-0">
                VDA Connect · Phase 2C-1 School Admin & Auth
              </span>
            </footer>
          </main>
        </div>

        {/* Mobile Fixed Bottom Navigation Bar (6 tabs, >=44px targets, animated active indicator) */}
        <nav
          aria-label="Mobile navigation"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-surface/94 backdrop-blur-md border-t border-line pb-safe"
        >
          <div className="grid grid-cols-6 h-15">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] cursor-pointer transition-colors ${
                    active ? 'text-primary' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="vda-mobile-tab-bar"
                      className="absolute top-0 h-[2px] w-8 rounded-full bg-primary"
                      transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                    />
                  )}
                  <Icon className="h-5 w-5" />
                  <span className="text-[10px] font-medium whitespace-nowrap">
                    {item.shortLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </MotionConfig>
  );
}
