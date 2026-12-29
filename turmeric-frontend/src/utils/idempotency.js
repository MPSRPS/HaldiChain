/**
 * Frontend Idempotency-Key utilities for blockchain write operations.
 * Guarantees one UUID key per logical user operation and reuses that exact key
 * across retries (especially after network timeouts or UNKNOWN tx states).
 */

export function generateIdempotencyKey() {
  const cryptoObj =
    typeof window !== 'undefined' && window.crypto
      ? window.crypto
      : typeof crypto !== 'undefined'
      ? crypto
      : null;

  if (cryptoObj) {
    if (typeof cryptoObj.randomUUID === 'function') {
      return cryptoObj.randomUUID();
    }
    if (typeof cryptoObj.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      cryptoObj.getRandomValues(bytes);
      // RFC 4122 version 4
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  throw new Error('Secure random generator is unavailable to create an Idempotency-Key.');
}

export function canonicalizePayload(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizePayload(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalizePayload(value[k])}`);
  return `{${pairs.join(',')}}`;
}

/**
 * Tracks active Idempotency-Key UUIDs per logical operation name.
 * - Reuses the SAME key if the user retries the exact same payload.
 * - Never auto-rotates a key after a network timeout or UNKNOWN tx outcome.
 * - Call markResolved(opName) ONLY after confirmed success or proven NOT_SUBMITTED rejection.
 */
export function createOperationKeyManager() {
  const active = new Map();

  return {
    getKey(operationName, payload) {
      const fingerprint = canonicalizePayload(payload);
      const existing = active.get(operationName);
      if (existing && existing.fingerprint === fingerprint) {
        return existing.key;
      }
      const key = generateIdempotencyKey();
      active.set(operationName, { key, fingerprint, lockedUnknown: false });
      return key;
    },

    markUnknown(operationName) {
      const existing = active.get(operationName);
      if (existing) {
        existing.lockedUnknown = true;
      }
    },

    isLockedUnknown(operationName) {
      return Boolean(active.get(operationName)?.lockedUnknown);
    },

    markResolved(operationName) {
      active.delete(operationName);
    },

    peekKey(operationName) {
      return active.get(operationName)?.key || null;
    },

    resetAll() {
      active.clear();
    },
  };
}

/**
 * Determine whether a failed write request has an uncertain blockchain outcome.
 * Never assume a timeout or lost network response means the transaction reverted!
 */
export function isUnknownTxError(err) {
  if (!err) return false;
  return Boolean(
    err.isUnknownOutcome ||
      err.txState === 'UNKNOWN' ||
      err.code === 'TX_STATUS_UNKNOWN' ||
      err.code === 'IDEMPOTENCY_TX_UNKNOWN' ||
      err.code === 'IDEMPOTENCY_IN_PROGRESS' ||
      err.code === 'IDEMPOTENCY_IN_PROGRESS_STALE' ||
      err.isTimeout
  );
}

/**
 * Build a block-explorer URL for a confirmed or pending transaction hash.
 * Returns null when REACT_APP_EXPLORER_BASE_URL is not configured (e.g., local Hardhat).
 */
export function getExplorerTxUrl(txHash) {
  if (!txHash) return null;
  const base = (process.env.REACT_APP_EXPLORER_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  return `${base}/tx/${encodeURIComponent(txHash)}`;
}
