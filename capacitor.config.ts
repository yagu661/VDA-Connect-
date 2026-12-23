/**
 * VDA Connect — Capacitor 8 Mobile Configuration Foundation (Phase 1)
 *
 * NOTE: Replace `appId` with an authorized reverse-domain identifier before
 * any official App Store or Google Play distribution. Current Phase 1 builds
 * target web only; native Android/iOS platforms have not been generated or
 * compiled in this environment.
 */
interface VdaCapacitorConfig {
  appId: string;
  appName: string;
  webDir: string;
  server: {
    androidScheme: 'https';
    iosScheme: 'https';
  };
  plugins: {
    SplashScreen: {
      launchAutoHide: boolean;
      backgroundColor: string;
      showSpinner: boolean;
    };
    StatusBar: {
      style: 'DARK' | 'LIGHT';
      backgroundColor: string;
    };
  };
  android: {
    allowMixedContent: boolean;
  };
  ios: {
    contentInset: 'automatic';
  };
}

const config: VdaCapacitorConfig = {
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
