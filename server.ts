import fs from 'fs';
import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { createExpressApp } from './server/createApp';
import {
  FirebaseConfigError,
  initFirebaseAdminFirestore,
  validateRuntimeAuthConfig,
} from './server/firebaseAdmin';
import { FirestoreAuthRepository } from './server/firestoreAuthRepository';
import { InMemoryAuthRepository } from './server/inMemoryAuthRepository';
import type { AuthRepository } from './server/authRepository';

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  // Fail closed in production if Firebase Admin credentials, secrets, or mode flags are invalid.
  const runtimeConfig = validateRuntimeAuthConfig(process.env);
  let repository: AuthRepository;

  if (runtimeConfig.mode === 'firestore' || runtimeConfig.mode === 'firestore_emulator') {
    const { db } = initFirebaseAdminFirestore({ config: runtimeConfig });
    const firestoreRepo = new FirestoreAuthRepository(db);

    if (
      !runtimeConfig.isProduction &&
      (runtimeConfig.mode === 'firestore_emulator' || process.env.DEV_SEED_DEMO === 'true')
    ) {
      await firestoreRepo.seedSyntheticDemo();
    }

    repository = firestoreRepo;
    console.log(
      `[VDA Connect Auth] Persistent storage active: ${runtimeConfig.mode} (project: ${runtimeConfig.projectId})`
    );
  } else {
    // Non-production preview fallback only — strictly unreachable when NODE_ENV=production.
    repository = new InMemoryAuthRepository({ seedSyntheticDemo: true });
    console.warn(
      '[VDA Connect Auth] Running with non-persistent memory_preview store (development/preview only).'
    );
  }

  const { app } = createExpressApp({
    repository,
    storageBackend: runtimeConfig.mode,
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const candidateDist = path.resolve(import.meta.dirname, 'dist');
    const distDir = fs.existsSync(candidateDist)
      ? candidateDist
      : path.resolve(import.meta.dirname, '../dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VDA Connect server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  if (err instanceof FirebaseConfigError) {
    console.error('VDA Connect startup halted — invalid authentication configuration:');
    for (const issue of err.issues) {
      console.error(`  - ${issue}`);
    }
  } else {
    console.error('Failed to start VDA Connect server:', err instanceof Error ? err.message : err);
  }
  process.exit(1);
});
