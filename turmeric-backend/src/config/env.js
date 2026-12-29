const { isLoopbackRpcUrl } = require('./signer');

const MIN_JWT_SECRET_LENGTH = 32;
const DISALLOWED_PLACEHOLDER_SECRETS = new Set([
  'your-secret-key',
  'your-super-secret-jwt-key-change-this-in-production',
  'replace-with-a-cryptographically-random-secret-at-least-32-chars',
  'secret',
  'changeme',
]);

/**
 * Retrieve and validate JWT_SECRET. Never falls back to a hardcoded secret.
 */
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || typeof secret !== 'string' || secret.trim().length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `Invalid security configuration: JWT_SECRET must be set and at least ${MIN_JWT_SECRET_LENGTH} characters long.`
    );
  }
  if (
    process.env.NODE_ENV === 'production' &&
    DISALLOWED_PLACEHOLDER_SECRETS.has(secret.trim())
  ) {
    throw new Error(
      'Invalid security configuration: placeholder JWT_SECRET is not allowed in production.'
    );
  }
  return secret;
}

/**
 * Parse comma-separated ALLOWED_ORIGINS into a normalized allowlist array.
 * In non-production, defaults safely to localhost dev origins if omitted.
 */
function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS;
  if (raw && raw.trim()) {
    return raw
      .split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean);
  }
  if (process.env.NODE_ENV === 'production') {
    return [];
  }
  return [
    'http://localhost:3001',
    'http://localhost:3000',
    'http://127.0.0.1:3001',
    'http://127.0.0.1:3000',
    'https://localhost',
  ];
}

/**
 * Fail fast during application startup if required security/runtime configuration is invalid.
 * Never logs any secret value.
 */
function validateRuntimeEnv() {
  const issues = [];

  try {
    getJwtSecret();
  } catch (err) {
    issues.push(err.message);
  }

  if (!process.env.MONGODB_URI && process.env.NODE_ENV === 'production') {
    issues.push('MONGODB_URI must be set in production.');
  }

  if (!process.env.CONTRACT_ADDRESS) {
    issues.push('CONTRACT_ADDRESS must be set.');
  }

  const rpcUrl = process.env.RPC_URL || 'http://127.0.0.1:8545';
  const signerMode = (process.env.SIGNER_PROVIDER || '').trim().toLowerCase();

  if (signerMode === 'hardhat') {
    if (process.env.NODE_ENV === 'production') {
      issues.push('SIGNER_PROVIDER="hardhat" is strictly forbidden in production.');
    }
    if (!isLoopbackRpcUrl(rpcUrl)) {
      issues.push('SIGNER_PROVIDER="hardhat" requires a loopback RPC_URL (localhost/127.0.0.1).');
    }
  } else if (signerMode === 'env') {
    if (!process.env.PRIVATE_KEY && !process.env.SEPOLIA_PRIVATE_KEY) {
      issues.push('PRIVATE_KEY (or SEPOLIA_PRIVATE_KEY) must be set when SIGNER_PROVIDER is "env".');
    }
  } else if (signerMode === 'kms') {
    // Allowed to be validated explicitly by KmsSignerProvider
  } else if (signerMode) {
    issues.push(`Unknown SIGNER_PROVIDER "${signerMode}". Use "hardhat", "env", or "kms".`);
  } else {
    // Auto-select: non-production loopback can use unlocked Hardhat signer without PRIVATE_KEY
    const canAutoHardhat = process.env.NODE_ENV !== 'production' && isLoopbackRpcUrl(rpcUrl);
    if (!canAutoHardhat && !process.env.PRIVATE_KEY && !process.env.SEPOLIA_PRIVATE_KEY) {
      issues.push('PRIVATE_KEY (or KMS signer) must be set for non-local/production environments.');
    }
  }

  if (process.env.NODE_ENV === 'production' && getAllowedOrigins().length === 0) {
    issues.push('ALLOWED_ORIGINS must be explicitly configured in production.');
  }

  if (issues.length > 0) {
    const err = new Error(`Startup configuration check failed:\n- ${issues.join('\n- ')}`);
    err.code = 'INVALID_ENV';
    throw err;
  }
}

const PRIVATE_LAN_ORIGIN_REGEX =
  /^https?:\/\/(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d{2,5})?$/i;

/**
 * Determine whether a browser Origin header is permitted.
 * - In production, only explicit ALLOWED_ORIGINS entries are allowed.
 * - In local dev (when ALLOWED_ORIGINS is not explicitly overridden), private RFC1918
 *   LAN IPv4 origins are also allowed so phones on the same Wi-Fi can scan QR codes
 *   and load tracking details without manually editing .env when DHCP IP changes.
 */
function isOriginAllowed(origin, allowedOrigins = getAllowedOrigins()) {
  if (!origin) return true;
  const normalized = String(origin).trim().replace(/\/+$/, '');
  if (allowedOrigins.includes(normalized)) return true;

  const hasExplicitAllowlist = Boolean(process.env.ALLOWED_ORIGINS && process.env.ALLOWED_ORIGINS.trim());
  if (process.env.NODE_ENV !== 'production' && !hasExplicitAllowlist && PRIVATE_LAN_ORIGIN_REGEX.test(normalized)) {
    return true;
  }
  return false;
}

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  DISALLOWED_PLACEHOLDER_SECRETS,
  getJwtSecret,
  getAllowedOrigins,
  isOriginAllowed,
  validateRuntimeEnv,
};
