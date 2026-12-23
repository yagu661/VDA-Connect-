# VDA Connect — Capacitor 8 Mobile Foundation Status

## Current Status (Phase 1)
- Aligned on **Capacitor 8 (`^8.7.2`)** for full compatibility with the project's **Node.js `22.x`** runtime (`@capacitor/cli@8.7.2` requires `node >= 22.0.0`, whereas `@capacitor/cli@9.x` requires `node >= 24.0.0`).
- Installed packages:
  - `@capacitor/core`: `^8.7.2` (runtime dependency)
  - `@capacitor/cli`: `^8.7.2` (devDependency, providing official `CapacitorConfig` TypeScript types)
- `capacitor.config.ts` uses the official `CapacitorConfig` type with `webDir: "dist"`, HTTPS schemes, dark splash background matching Midnight Navy (`#101D35`), and `allowMixedContent: false`.
- **Native Android (`android/`) and iOS (`ios/`) projects have NOT been generated or compiled in this web-only environment.**

## Future Setup Steps (When Moving to Native Builds)
1. Install compatible Capacitor 8 platform and plugin packages:
   - `@capacitor/android@^8.7.2`
   - `@capacitor/ios@^8.7.2`
   - `@capacitor/splash-screen@^8.0.3`
   - `@capacitor/status-bar@^8.0.5`
   - `@capacitor/push-notifications@^8.1.4`
2. Replace `org.vdaconnect.demo` in `capacitor.config.ts` with the officially authorized application ID.
3. Run `npm run build` followed by `npx cap add android` / `npx cap add ios` and `npx cap sync`.
4. Build and sign Android (Gradle / Android Studio) and iOS (Xcode / macOS) artifacts using securely stored signing keys kept outside Git.
