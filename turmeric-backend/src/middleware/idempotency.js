const crypto = require('crypto');
const IdempotencyRecord = require('../models/IdempotencyRecord');

const KEY_FORMAT_REGEX = /^[a-zA-Z0-9._:-]{8,128}$/;

function getRetentionMs() {
  const hours = Number(process.env.IDEMPOTENCY_RETENTION_HOURS || 24);
  return Math.max(1, hours) * 60 * 60 * 1000;
}

function getPreSubmitRetentionMs() {
  const minutes = Number(process.env.IDEMPOTENCY_PRESUBMIT_RETENTION_MINUTES || 60);
  return Math.max(5, minutes) * 60 * 1000;
}

function getStaleInProgressMs() {
  const seconds = Number(process.env.IDEMPOTENCY_STALE_SECONDS || 300);
  return Math.max(30, seconds) * 1000;
}

/**
 * Deterministic JSON serialization with recursively sorted object keys
 * so key order differences do not alter the SHA-256 request fingerprint.
 */
function canonicalStringify(value) {
  if (value === null || value === undefined) return JSON.stringify(value);
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const entries = keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`);
  return `{${entries.join(',')}}`;
}

function computeFingerprint({ actorId, method, route, body }) {
  const canonical = canonicalStringify({ actorId, method, route, body: body ?? null });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function normalizeRoute(req) {
  const combined = `${req.baseUrl || ''}${req.path || ''}`.replace(/\/+$/, '');
  return combined || '/';
}

function extractTxHash(body) {
  if (!body || typeof body !== 'object') return null;
  return body.txHash || body.processingTxHash || null;
}

/**
 * Express middleware providing atomic Idempotency-Key protection on blockchain write APIs.
 * Must run AFTER authentication (stageGuard) and request validation (validateBody).
 *
 * Behavior when Idempotency-Key header is present:
 * - New key: atomically inserts IN_PROGRESS (expiresAt: null — never auto-expired).
 * - Identical COMPLETED retry: replays exact stored status/body with Idempotent-Replayed: true.
 * - Payload mismatch (different SHA-256 fingerprint): HTTP 409 IDEMPOTENCY_KEY_REUSED.
 * - Active IN_PROGRESS retry: HTTP 409 IDEMPOTENCY_IN_PROGRESS (+ Retry-After header).
 * - Stale/abandoned IN_PROGRESS retry: HTTP 409 IDEMPOTENCY_IN_PROGRESS_STALE (never blindly resubmits!).
 * - UNKNOWN outcome retry: HTTP 409 IDEMPOTENCY_TX_UNKNOWN preserving txHash (never resubmits!).
 * - FAILED_PRE_SUBMIT retry (proven NOT_SUBMITTED): atomically re-claims key to allow safe retry.
 *
 * When Idempotency-Key header is absent: passes through untouched for backward compatibility.
 */
function idempotencyMiddleware() {
  return async (req, res, next) => {
    const rawKey = req.header('Idempotency-Key');
    if (rawKey === undefined || rawKey === null || rawKey.trim() === '') {
      return next();
    }

    const key = rawKey.trim();
    if (!KEY_FORMAT_REGEX.test(key)) {
      return res.status(400).json({
        error: 'Invalid Idempotency-Key header. Use 8–128 characters (letters, numbers, ".", "_", ":", "-").',
        message: 'Invalid Idempotency-Key header. Use 8–128 characters (letters, numbers, ".", "_", ":", "-").',
        code: 'INVALID_IDEMPOTENCY_KEY',
      });
    }

    const actorId = req.stageUser?.username || req.admin?.username;
    if (!actorId) {
      return res.status(401).json({
        error: 'Authentication required before applying Idempotency-Key.',
        message: 'Authentication required before applying Idempotency-Key.',
      });
    }

    const method = req.method.toUpperCase();
    const route = normalizeRoute(req);
    const body = req.validatedBody ?? req.body;
    const fingerprint = computeFingerprint({ actorId, method, route, body });

    const scope = { actorId, method, route, key };
    let record = null;

    // Step 1: Atomic reservation attempt
    try {
      record = await IdempotencyRecord.create({
        ...scope,
        fingerprint,
        status: 'IN_PROGRESS',
        txHash: null,
        txState: null,
        responseStatus: null,
        responseBody: null,
        expiresAt: null,
      });
    } catch (err) {
      if (err?.code !== 11000) {
        return next(err);
      }

      // Existing record found — inspect atomically
      const existing = await IdempotencyRecord.findOne(scope).lean();
      if (!existing) {
        return res.status(409).json({
          error: 'Concurrent request conflict for Idempotency-Key. Please retry.',
          message: 'Concurrent request conflict for Idempotency-Key. Please retry.',
          code: 'IDEMPOTENCY_CONFLICT',
        });
      }

      // Payload mismatch check ALWAYS runs first
      if (existing.fingerprint !== fingerprint) {
        return res.status(409).json({
          error: 'Idempotency-Key was already used with a different request payload.',
          message: 'Idempotency-Key was already used with a different request payload.',
          code: 'IDEMPOTENCY_KEY_REUSED',
        });
      }

      if (existing.status === 'COMPLETED') {
        res.set('Idempotent-Replayed', 'true');
        return res.status(existing.responseStatus || 200).json(existing.responseBody);
      }

      if (existing.status === 'UNKNOWN') {
        return res.status(409).json({
          error: 'Original request for this Idempotency-Key has an UNKNOWN blockchain transaction status. Do not resubmit; reconcile using the transaction hash.',
          message: 'Original request for this Idempotency-Key has an UNKNOWN blockchain transaction status. Do not resubmit; reconcile using the transaction hash.',
          code: 'IDEMPOTENCY_TX_UNKNOWN',
          txState: 'UNKNOWN',
          ...(existing.txHash ? { txHash: existing.txHash } : {}),
        });
      }

      if (existing.status === 'IN_PROGRESS') {
        const ageMs = Date.now() - new Date(existing.updatedAt || existing.createdAt || Date.now()).getTime();
        const isStale = ageMs >= getStaleInProgressMs();
        if (!isStale) {
          res.set('Retry-After', '5');
          return res.status(409).json({
            error: 'A request with this Idempotency-Key is currently in progress.',
            message: 'A request with this Idempotency-Key is currently in progress.',
            code: 'IDEMPOTENCY_IN_PROGRESS',
            ...(existing.txHash ? { txHash: existing.txHash } : {}),
          });
        }
        return res.status(409).json({
          error: 'A previous request with this Idempotency-Key appears abandoned while IN_PROGRESS. Verify on-chain state before retrying with a new key to avoid duplicate transactions.',
          message: 'A previous request with this Idempotency-Key appears abandoned while IN_PROGRESS. Verify on-chain state before retrying with a new key to avoid duplicate transactions.',
          code: 'IDEMPOTENCY_IN_PROGRESS_STALE',
          ...(existing.txHash ? { txHash: existing.txHash } : {}),
        });
      }

      if (existing.status === 'FAILED_PRE_SUBMIT') {
        // Safe to retry: original attempt failed strictly BEFORE any tx broadcast
        const reclaimed = await IdempotencyRecord.findOneAndUpdate(
          { _id: existing._id, status: 'FAILED_PRE_SUBMIT', fingerprint },
          {
            $set: {
              status: 'IN_PROGRESS',
              txHash: null,
              txState: null,
              responseStatus: null,
              responseBody: null,
              expiresAt: null,
            },
          },
          { new: true }
        );
        if (!reclaimed) {
          return res.status(409).json({
            error: 'A concurrent retry claimed this Idempotency-Key.',
            message: 'A concurrent retry claimed this Idempotency-Key.',
            code: 'IDEMPOTENCY_IN_PROGRESS',
          });
        }
        record = reclaimed;
      }
    }

    // Step 2: Intercept final JSON response to persist outcome atomically
    let finalized = false;
    const origJson = res.json.bind(res);

    const finalizeRecord = async (statusCode, bodyObj) => {
      if (finalized || !record?._id) return;
      finalized = true;

      const txHash = extractTxHash(bodyObj);
      const txState = bodyObj?.txState || (statusCode < 400 && txHash ? 'CONFIRMED' : null);

      let nextStatus;
      let expiresAt = null;
      let nextTxState = txState;

      if (txState === 'UNKNOWN' || (statusCode === 504 && txHash)) {
        // NEVER auto-expire uncertain transaction outcomes
        nextStatus = 'UNKNOWN';
        nextTxState = 'UNKNOWN';
        expiresAt = null;
      } else if (statusCode < 400) {
        nextStatus = 'COMPLETED';
        expiresAt = new Date(Date.now() + getRetentionMs());
      } else if (txState === 'REVERTED' && txHash) {
        // Mined on-chain revert is a final outcome — retain & replay without resubmitting
        nextStatus = 'COMPLETED';
        expiresAt = new Date(Date.now() + getRetentionMs());
      } else if (!txHash) {
        // Proven NOT_SUBMITTED failure — allow safe retry with same key
        nextStatus = 'FAILED_PRE_SUBMIT';
        nextTxState = 'NOT_SUBMITTED';
        expiresAt = new Date(Date.now() + getPreSubmitRetentionMs());
      } else {
        // Defensive fallback: any unexpected error WITH a txHash stays UNKNOWN (never resubmitted)
        nextStatus = 'UNKNOWN';
        nextTxState = 'UNKNOWN';
        expiresAt = null;
      }

      try {
        await IdempotencyRecord.findOneAndUpdate(
          { _id: record._id },
          {
            $set: {
              status: nextStatus,
              txHash,
              txState: nextTxState,
              responseStatus: statusCode,
              responseBody: bodyObj,
              expiresAt,
            },
          },
          { new: true }
        );
      } catch (persistErr) {
        console.error('[idempotency] Failed to finalize record:', persistErr.message);
      }
    };

    res.json = (bodyObj) => {
      // Fire persistence before flushing response so immediate retries see the finalized record
      const statusCode = res.statusCode || 200;
      finalizeRecord(statusCode, bodyObj).finally(() => {
        origJson(bodyObj);
      });
      return res;
    };

    return next();
  };
}

module.exports = {
  KEY_FORMAT_REGEX,
  canonicalStringify,
  computeFingerprint,
  normalizeRoute,
  idempotencyMiddleware,
};
