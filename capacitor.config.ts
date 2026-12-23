import type { CapacitorConfig } from '@capacitor/cli';

/**
 * VDA Connect — Capacitor 8 Mobile Configuration Foundation (Phase 1)
 *
 * Compatible with Node.js >= 22.0.0 (@capacitor/core & @capacitor/cli ^8.7.2).
 * NOTE: Replace `appId` with an authorized reverse-domain identifier before
 * any official App Store or Google Play distribution. Current Phase 1 builds
 * target web only; native Android/iOS platforms have not been generated or
 * compiled in this environment.
 */
const config: CapacitorConfig = {
  appId: 'org.vdaconnect.demo',
  appName: 'VDA Connect',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'https',
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: false,
      backgroundColor: '#101D35',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#101D35',
    },
  },
  android: {
    allowMixedContent: false,
  },
  ios: {
    contentInset: 'automatic',
  },
};

export default config;
