import {
  cert,
  getApps,
  initializeApp,
  type App,
  type AppOptions,
} from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { validateProductionCryptoSecrets } from './crypto';

/**
 * VDA Connect — Phase 2B Centralized Firebase Admin SDK Initialization (Server Only)
 *
 * Security guarantees:
 * - Reads service-account credentials strictly from server-only environment variables.
 * - Never exposes private keys or raw credentials to the frontend or logs.
 * - Supports Firebase Emulator strictly outside production (`NODE_ENV !== 'production'`).
 * - Fails closed in production if credentials, encryption keys, or config are missing/insecure.
 * - Never silently falls back to in-memory authentication storage in production.
 */

export type AuthStorageBackend = 'firestore' | 'firestore_emulator' | 'memory_preview';

export class FirebaseConfigError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(message);
    this.name = 'FirebaseConfigError';
    this.issues = issues;
  }
}

export interface RuntimeAuthConfig {
  mode: AuthStorageBackend;
  isProduction: boolean;
  projectId: string | null;
  emulatorHost: string | null;
  useAdc: boolean;
  issues: string[];
}

const PLACEHOLDER_PATTERNS = [
  /^MY_/i,
  /CHANGE_ME/i,
  /YOUR_/i,
  /REPLACE_ME/i,
  /PLACEHOLDER/i,
  /EXAMPLE/i,
  /SECRET_HERE/i,
  /^TODO/i,
  /DUMMY/i,
];

export function isProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production';
}

export function isInsecurePlaceholder(value: string | undefined | null): boolean {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return true;
  return PLACEHOLDER_PATTERNS.some((re) => re.test(trimmed));
}

function hasServiceAccountCredentials(env: NodeJS.ProcessEnv): {
  complete: boolean;
  projectId: string;
  clientEmail: string;
  privateKey: string;
  issues: string[];
} {
  const projectId = env.FIREBASE_PROJECT_ID?.trim() ?? '';
  const clientEmail = env.FIREBASE_CLIENT_EMAIL?.trim() ?? '';
  const rawPrivateKey = env.FIREBASE_PRIVATE_KEY?.trim() ?? '';
  const privateKey = rawPrivateKey.replace(/\\n/g, '\n');

  const issues: string[] = [];
  if (!projectId || isInsecurePlaceholder(projectId)) {
    issues.push('FIREBASE_PROJECT_ID is missing or uses a placeholder value.');
  }
  if (!clientEmail || isInsecurePlaceholder(clientEmail) || !clientEmail.includes('@')) {
    issues.push('FIREBASE_CLIENT_EMAIL is missing or invalid.');
  }
  if (
    !privateKey ||
    isInsecurePlaceholder(rawPrivateKey) ||
    !privateKey.includes('BEGIN PRIVATE KEY')
  ) {
    issues.push('FIREBASE_PRIVATE_KEY is missing or is not a valid PEM private key.');
  }

  return {
    complete: issues.length === 0,
    projectId,
    clientEmail,
    privateKey,
    issues,
  };
}

/**
 * Validates runtime Firebase & cryptographic auth configuration.
 * Throws `FirebaseConfigError` in production (or when `AUTH_STORAGE_MODE=firestore` explicitly)
 * whenever required settings are missing, insecure, or incompatible with the environment.
 */
export function validateRuntimeAuthConfig(
  env: NodeJS.ProcessEnv = process.env
): RuntimeAuthConfig {
  const isProduction = isProductionEnv(env);
  const requestedMode = (env.AUTH_STORAGE_MODE ?? '').trim().toLowerCase();
  const emulatorHost = env.FIRESTORE_EMULATOR_HOST?.trim() || null;
  const useAdc = (env.FIREBASE_USE_ADC ?? '').trim().toLowerCase() === 'true';
  const sa = hasServiceAccountCredentials(env);
  const issues: string[] = [];

  if (requestedMode && !['firestore', 'memory', 'emulator'].includes(requestedMode)) {
    issues.push(
      `Invalid AUTH_STORAGE_MODE "${requestedMode}". Allowed values: firestore, emulator, memory.`
    );
  }

  if (isProduction) {
    if (requestedMode === 'memory') {
      issues.push('AUTH_STORAGE_MODE=memory is strictly forbidden when NODE_ENV=production.');
    }
    if (requestedMode === 'emulator' || emulatorHost) {
      issues.push('FIRESTORE_EMULATOR_HOST / emulator mode is strictly forbidden in production.');
    }
    if (useAdc) {
      if (!sa.projectId || isInsecurePlaceholder(sa.projectId)) {
        issues.push('FIREBASE_PROJECT_ID is required when FIREBASE_USE_ADC=true in production.');
      }
    } else if (!sa.complete) {
      issues.push(...sa.issues);
    }

    const cryptoIssues = validateProductionCryptoSecrets(env);
    issues.push(...cryptoIssues);

    if (issues.length > 0) {
      throw new FirebaseConfigError(
        `Refusing to start in production with invalid authentication configuration (${issues.length} issue(s)).`,
        issues
      );
    }

    return {
      mode: 'firestore',
      isProduction: true,
      projectId: sa.projectId,
      emulatorHost: null,
      useAdc,
      issues: [],
    };
  }

  // Non-production modes (development, preview, automated tests)
  if (requestedMode === 'memory') {
    return {
      mode: 'memory_preview',
      isProduction: false,
      projectId: null,
      emulatorHost: null,
      useAdc: false,
      issues,
    };
  }

  if (requestedMode === 'emulator' || emulatorHost) {
    if (!emulatorHost) {
      throw new FirebaseConfigError(
        'AUTH_STORAGE_MODE=emulator requires FIRESTORE_EMULATOR_HOST to be set.',
        ['FIRESTORE_EMULATOR_HOST is not set.']
      );
    }
    return {
      mode: 'firestore_emulator',
      isProduction: false,
      projectId: sa.projectId && !isInsecurePlaceholder(sa.projectId)
        ? sa.projectId
        : 'demo-vda-connect',
      emulatorHost,
      useAdc: false,
      issues,
    };
  }

  if (requestedMode === 'firestore') {
    if (useAdc) {
      if (!sa.projectId || isInsecurePlaceholder(sa.projectId)) {
        throw new FirebaseConfigError(
          'AUTH_STORAGE_MODE=firestore with FIREBASE_USE_ADC=true requires FIREBASE_PROJECT_ID.',
          ['FIREBASE_PROJECT_ID is missing or invalid.']
        );
      }
      return {
        mode: 'firestore',
        isProduction: false,
        projectId: sa.projectId,
        emulatorHost: null,
        useAdc: true,
        issues,
      };
    }
    if (!sa.complete) {
      throw new FirebaseConfigError(
        'AUTH_STORAGE_MODE=firestore requires valid Firebase service-account credentials.',
        sa.issues
      );
    }
    return {
      mode: 'firestore',
      isProduction: false,
      projectId: sa.projectId,
      emulatorHost: null,
      useAdc: false,
      issues,
    };
  }

  // Auto-detect in non-production preview/dev
  if (sa.complete) {
    return {
      mode: 'firestore',
      isProduction: false,
      projectId: sa.projectId,
      emulatorHost: null,
      useAdc: false,
      issues,
    };
  }

  return {
    mode: 'memory_preview',
    isProduction: false,
    projectId: null,
    emulatorHost: null,
    useAdc: false,
    issues: [],
  };
}

export interface InitFirestoreOptions {
  appName?: string;
  config?: RuntimeAuthConfig;
  env?: NodeJS.ProcessEnv;
}

const DEFAULT_APP_NAME = 'vda-connect-auth-admin';

/**
 * Initializes (or reuses) a named Firebase Admin app and returns its Firestore handle.
 * Pass a distinct `appName` in automated tests that simulate server restarts against the emulator.
 */
export function initFirebaseAdminFirestore(options?: InitFirestoreOptions): {
  app: App;
  db: Firestore;
  config: RuntimeAuthConfig;
} {
  const env = options?.env ?? process.env;
  const config = options?.config ?? validateRuntimeAuthConfig(env);
  if (config.mode === 'memory_preview') {
    throw new FirebaseConfigError(
      'Cannot initialize Firebase Admin Firestore while runtime mode is memory_preview.',
      ['Set FIRESTORE_EMULATOR_HOST for local emulator mode or provide Firebase Admin credentials.']
    );
  }

  const appName = options?.appName ?? DEFAULT_APP_NAME;
  const existing = getApps().find((a) => a.name === appName);
  if (existing) {
    const db = getFirestore(existing);
    return { app: existing, db, config };
  }

  let appOptions: AppOptions;
  if (config.mode === 'firestore_emulator') {
    appOptions = {
      projectId: config.projectId || 'demo-vda-connect',
    };
  } else if (config.useAdc) {
    appOptions = {
      projectId: config.projectId || undefined,
    };
  } else {
    const sa = hasServiceAccountCredentials(env);
    if (!sa.complete) {
      throw new FirebaseConfigError(
        'Firebase service-account credentials are incomplete.',
        sa.issues
      );
    }
    appOptions = {
      projectId: sa.projectId,
      credential: cert({
        projectId: sa.projectId,
        clientEmail: sa.clientEmail,
        privateKey: sa.privateKey,
      }),
    };
  }

  const app = initializeApp(appOptions, appName);
  const db = getFirestore(app);
  try {
    db.settings({ ignoreUndefinedProperties: true });
  } catch {
    // settings() may only be invoked once before first use; safe to ignore on reuse
  }

  return { app, db, config };
}
