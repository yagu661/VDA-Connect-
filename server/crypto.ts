import crypto from 'crypto';

/**
 * VDA Connect — Phase 2A Cryptographic Primitives (Server Only)
 * Uses Node.js built-in crypto: scrypt for password/OTP hashes,
 * HMAC-SHA256 for blind mobile-number indexes, CSPRNG for tokens and passwords.
 */

const SCRYPT_KEY_LEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

export interface PasswordHashRecord {
  algorithm: 'scrypt';
  saltHex: string;
  hashHex: string;
}

const INSECURE_PLACEHOLDER_PATTERNS = [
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

function isProductionRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production';
}

function isPlaceholderSecret(val: string | undefined): boolean {
  const trimmed = val?.trim() ?? '';
  if (!trimmed) return true;
  return INSECURE_PLACEHOLDER_PATTERNS.some((re) => re.test(trimmed));
}

export function validateProductionCryptoSecrets(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const issues: string[] = [];

  const phoneSecret = env.AUTH_PHONE_INDEX_SECRET?.trim() ?? '';
  if (!phoneSecret || isPlaceholderSecret(phoneSecret) || phoneSecret.length < 32) {
    issues.push(
      'AUTH_PHONE_INDEX_SECRET must be set to a non-placeholder secret of at least 32 characters in production.'
    );
  }

  const sessionSecret = env.AUTH_SESSION_SECRET?.trim() ?? '';
  if (!sessionSecret || isPlaceholderSecret(sessionSecret) || sessionSecret.length < 32) {
    issues.push(
      'AUTH_SESSION_SECRET must be set to a non-placeholder secret of at least 32 characters in production.'
    );
  }

  const otpKey = env.AUTH_OTP_ENCRYPTION_KEY?.trim() ?? '';
  const isValidHex64 = /^[0-9a-fA-F]{64}$/.test(otpKey);
  if (!otpKey || isPlaceholderSecret(otpKey) || (!isValidHex64 && otpKey.length < 32)) {
    issues.push(
      'AUTH_OTP_ENCRYPTION_KEY must be a non-placeholder 64-char hex key (or 32+ char secret) in production.'
    );
  }

  return issues;
}

export function assertProductionCryptoSecrets(env: NodeJS.ProcessEnv = process.env): void {
  const issues = validateProductionCryptoSecrets(env);
  if (issues.length > 0) {
    throw new Error(`Invalid production cryptographic configuration: ${issues.join(' ')}`);
  }
}

const EPHEMERAL_PHONE_SECRET = crypto.randomBytes(32);
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32);

function getPhoneIndexSecret(): Buffer {
  const fromEnv = process.env.AUTH_PHONE_INDEX_SECRET?.trim();
  if (fromEnv && !isPlaceholderSecret(fromEnv) && fromEnv.length >= 16) {
    if (isProductionRuntime() && fromEnv.length < 32) {
      throw new Error('AUTH_PHONE_INDEX_SECRET must be at least 32 characters in production.');
    }
    return Buffer.from(fromEnv, 'utf8');
  }
  if (isProductionRuntime()) {
    throw new Error('AUTH_PHONE_INDEX_SECRET is required in production; ephemeral fallback is forbidden.');
  }
  return EPHEMERAL_PHONE_SECRET;
}

function getSessionSecret(): Buffer {
  const fromEnv = process.env.AUTH_SESSION_SECRET?.trim();
  if (fromEnv && !isPlaceholderSecret(fromEnv) && fromEnv.length >= 16) {
    if (isProductionRuntime() && fromEnv.length < 32) {
      throw new Error('AUTH_SESSION_SECRET must be at least 32 characters in production.');
    }
    return Buffer.from(fromEnv, 'utf8');
  }
  if (isProductionRuntime()) {
    throw new Error('AUTH_SESSION_SECRET is required in production; ephemeral fallback is forbidden.');
  }
  return EPHEMERAL_SESSION_SECRET;
}

/**
 * Hashes a secret (password or OTP code) using salted scrypt.
 * Never stores plaintext passwords or plaintext OTPs.
 */
export function hashSecret(secret: string): PasswordHashRecord {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, SCRYPT_KEY_LEN, SCRYPT_PARAMS);
  return {
    algorithm: 'scrypt',
    saltHex: salt.toString('hex'),
    hashHex: derived.toString('hex'),
  };
}

/** Verifies a secret against a stored scrypt hash using constant-time comparison. */
export function verifySecret(secret: string, stored: PasswordHashRecord): boolean {
  if (!secret || !stored?.saltHex || !stored?.hashHex) return false;
  try {
    const salt = Buffer.from(stored.saltHex, 'hex');
    const expected = Buffer.from(stored.hashHex, 'hex');
    const derived = crypto.scryptSync(secret, salt, expected.length, SCRYPT_PARAMS);
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Computes a school-scoped keyed HMAC-SHA256 blind index for an Indian E.164 mobile number.
 * Prevents raw phone-number enumeration indexes in the database.
 */
export function computeMobileBlindIndex(schoolId: string, mobileE164: string): string {
  return crypto
    .createHmac('sha256', getPhoneIndexSecret())
    .update(`${schoolId}::${mobileE164}`)
    .digest('hex');
}

/** Hashes an opaque bearer session or registration token before storing it server-side. */
export function hashOpaqueToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
}

export function generateOpaqueToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function generateRandomId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(8).toString('hex')}`;
}

/** Generates a 6-digit numeric OTP using a cryptographically secure PRNG. */
export function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

const UPPER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes I, O
const LOWER_CHARS = 'abcdefghijkmnopqrstuvwxyz'; // Excludes l
const DIGIT_CHARS = '23456789'; // Excludes 0, 1
const SYMBOL_CHARS = '@#$%&*';
const ALL_SAFE_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS + SYMBOL_CHARS;
const VDA_USERNAME_ALPHABET = UPPER_CHARS + DIGIT_CHARS; // 32 safe uppercase alphanumeric chars

function pickChar(alphabet: string): string {
  return alphabet[crypto.randomInt(0, alphabet.length)];
}

/**
 * Generates a non-sequential, non-predictable permanent VDA student username
 * in the format `VDA-XXXXXX` using CSPRNG (32^6 > 1.07 billion combinations).
 * Excludes visually ambiguous characters (I, O, 0, 1).
 */
export function generateVdaStudentUsername(): string {
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += pickChar(VDA_USERNAME_ALPHABET);
  }
  return `VDA-${suffix}`;
}

/**
 * Generates a high-entropy random student password satisfying all policy checks
 * and omitting visually ambiguous characters for easier one-time handoff to parents.
 */
export function generateSecureStudentPassword(length = 14): string {
  const safeLength = Math.max(12, length);
  const chars: string[] = [
    pickChar(UPPER_CHARS),
    pickChar(LOWER_CHARS),
    pickChar(DIGIT_CHARS),
    pickChar(SYMBOL_CHARS),
  ];

  while (chars.length < safeLength) {
    chars.push(pickChar(ALL_SAFE_CHARS));
  }

  // Fisher-Yates shuffle with CSPRNG
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export interface EncryptedPayload {
  algorithm: 'aes-256-gcm';
  ivHex: string;
  tagHex: string;
  ciphertextHex: string;
}

const EPHEMERAL_OTP_DEST_KEY = crypto.randomBytes(32);

function getOtpDestinationKey(): Buffer {
  const fromEnv = process.env.AUTH_OTP_ENCRYPTION_KEY?.trim();
  if (fromEnv && !isPlaceholderSecret(fromEnv) && /^[0-9a-fA-F]{64}$/.test(fromEnv)) {
    return Buffer.from(fromEnv, 'hex');
  }
  if (fromEnv && !isPlaceholderSecret(fromEnv) && fromEnv.length >= 32) {
    return crypto.createHash('sha256').update(fromEnv, 'utf8').digest();
  }
  if (isProductionRuntime()) {
    throw new Error(
      'AUTH_OTP_ENCRYPTION_KEY is required in production (64 hex chars or 32+ char secret); ephemeral fallback is forbidden.'
    );
  }
  return EPHEMERAL_OTP_DEST_KEY;
}

function buildOtpDestinationAad(schoolId: string, challengeId: string, purpose: string): Buffer {
  return Buffer.from(`${schoolId}::${challengeId}::${purpose}`, 'utf8');
}

/**
 * Encrypts a verified E.164 destination strictly for temporary server-side OTP resend.
 * Bound via AAD to (schoolId, challengeId, purpose) so ciphertext cannot be transplanted.
 */
export function encryptOtpDestination(params: {
  mobileE164: string;
  schoolId: string;
  challengeId: string;
  purpose: string;
}): EncryptedPayload {
  const key = getOtpDestinationKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildOtpDestinationAad(params.schoolId, params.challengeId, params.purpose));
  const ciphertext = Buffer.concat([
    cipher.update(params.mobileE164, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    algorithm: 'aes-256-gcm',
    ivHex: iv.toString('hex'),
    tagHex: tag.toString('hex'),
    ciphertextHex: ciphertext.toString('hex'),
  };
}

/** Decrypts and authenticates an OTP resend destination; returns null on any tampering or mismatch. */
export function decryptOtpDestination(params: {
  payload: EncryptedPayload | null | undefined;
  schoolId: string;
  challengeId: string;
  purpose: string;
}): string | null {
  const { payload } = params;
  if (!payload || payload.algorithm !== 'aes-256-gcm') return null;
  try {
    const key = getOtpDestinationKey();
    const iv = Buffer.from(payload.ivHex, 'hex');
    const tag = Buffer.from(payload.tagHex, 'hex');
    const ciphertext = Buffer.from(payload.ciphertextHex, 'hex');
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(buildOtpDestinationAad(params.schoolId, params.challengeId, params.purpose));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plaintext;
  } catch {
    return null;
  }
}

export function isUsingEphemeralAuthSecrets(): boolean {
  return (
    !process.env.AUTH_PHONE_INDEX_SECRET?.trim() ||
    !process.env.AUTH_SESSION_SECRET?.trim() ||
    !process.env.AUTH_OTP_ENCRYPTION_KEY?.trim()
  );
}
