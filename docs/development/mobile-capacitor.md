# VDA Connect — Capacitor Mobile Foundation Status

## Current Status (Phase 1)
- `capacitor.config.ts` is created with `webDir: "dist"`, HTTPS schemes, dark splash background matching Midnight Navy (`#101D35`), and `allowMixedContent: false`.
- `@capacitor/core` is installed as a shared dependency.
- **Native Android (`android/`) and iOS (`ios/`) projects have NOT been generated or compiled in this web-only environment.**

## Future Setup Steps (When Moving to Native Builds)
1. Install `@capacitor/cli`, `@capacitor/android`, `@capacitor/ios`, `@capacitor/splash-screen`, `@capacitor/status-bar`, and `@capacitor/push-notifications`.
2. Replace `org.vdaconnect.demo` in `capacitor.config.ts` with the officially authorized application ID.
3. Run `npm run build` followed by `npx cap add android` / `npx cap add ios` and `npx cap sync`.
4. Build and sign Android (Gradle / Android Studio) and iOS (Xcode / macOS) artifacts using securely stored signing keys kept outside Git.
