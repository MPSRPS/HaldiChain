const crypto = require('crypto');
const mongoose = require('mongoose');
const { AuditLog, AuditChainState, GENESIS_HASH } = require('../models/AuditLog');
const { canonicalStringify } = require('../middleware/idempotency');
const { AsyncMutex } = require('../utils/txManager');

const CHAIN_ID = 'global';
const _localAppendMutex = new AsyncMutex();

const SENSITIVE_KEY_PATTERN =
  /pass(word|phrase)?|secret|token|jwt|auth(orization)?|private[_-]?key|mnemonic|seed|rpc[_-]?url|mongo(db)?[_-]?uri|connection[_-]?string|api[_-]?key|cookie|credential|signer[_-]?key/i;

const VALUE_SECRET_PATTERNS = [
  /mongodb\+srv:\/\/[^\s]+/i,
  /mongodb:\/\/[^\s]+/i,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/i,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT shape
];

function sanitizeValue(value, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    let out = value.slice(0, 500);
    for (const pat of VALUE_SECRET_PATTERNS) {
      if (pat.test(out)) return '[REDACTED]';
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value).slice(0, 30)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = sanitizeValue(v, depth + 1);
      }
    }
    return clean;
  }
  return String(value).slice(0, 200);
}

function sanitizeMetadata(meta) {
  if (!meta || typeof meta !== 'object') return {};
  return sanitizeValue(meta, 0);
}

/**
 * Compute deterministic SHA-256 hash binding this entry to the previous hash and sequence.
 */
function computeEntryHash(entry) {
  const payload = {
    sequence: entry.sequence,
    prevHash: entry.prevHash,
    timestamp: entry.timestamp instanceof Date ? entry.timestamp.toISOString() : String(entry.timestamp),
    actorId: entry.actorId,
    actorRole: entry.actorRole,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    outcome: entry.outcome,
    txHash: entry.txHash ?? null,
    requestId: entry.requestId ?? null,
    metadata: entry.metadata ?? {},
  };
  return crypto.createHash('sha256').update(canonicalStringify(payload)).digest('hex');
}

function supportsTransactions() {
  try {
    const topology = mongoose.connection?.client?.topology;
    const type = topology?.description?.type || '';
    return type === 'ReplicaSetWithPrimary' || type === 'Sharded';
  } catch {
    return false;
  }
}

async function appendWithTransaction(entryInput) {
  const session = await mongoose.startSession();
  try {
    let createdDoc;
    await session.withTransaction(async () => {
      let state = await AuditChainState.findOne({ _id: CHAIN_ID }).session(session);
      if (!state) {
        state = await AuditChainState.create(
          [{ _id: CHAIN_ID, sequence: 0, lastHash: GENESIS_HASH }],
          { session }
        ).then((arr) => arr[0]);
      }

      const nextSeq = state.sequence + 1;
      const prevHash = state.lastHash;
      const timestamp = new Date();
      const base = { ...entryInput, sequence: nextSeq, prevHash, timestamp };
      const entryHash = computeEntryHash(base);

      const [doc] = await AuditLog.create([{ ...base, entryHash }], { session });
      state.sequence = nextSeq;
      state.lastHash = entryHash;
      await state.save({ session });
      createdDoc = doc;
    });
    return createdDoc;
  } finally {
    await session.endSession();
  }
}

async function appendWithOptimisticCas(entryInput, maxRetries = 5) {
  return _localAppendMutex.runExclusive(async () => {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      let state = await AuditChainState.findOne({ _id: CHAIN_ID }).lean();
      if (!state) {
        try {
          state = await AuditChainState.create({
            _id: CHAIN_ID,
            sequence: 0,
            lastHash: GENESIS_HASH,
          });
        } catch (err) {
          if (err?.code === 11000) {
            state = await AuditChainState.findOne({ _id: CHAIN_ID }).lean();
          } else {
            throw err;
          }
        }
      }

      const expectedSeq = state.sequence;
      const nextSeq = expectedSeq + 1;
      const prevHash = state.lastHash;
      const timestamp = new Date();
      const base = { ...entryInput, sequence: nextSeq, prevHash, timestamp };
      const entryHash = computeEntryHash(base);

      // Atomic compare-and-swap on chain head prevents forks across concurrent writers
      const updatedHead = await AuditChainState.findOneAndUpdate(
        { _id: CHAIN_ID, sequence: expectedSeq },
        { $set: { sequence: nextSeq, lastHash: entryHash } },
        { new: true }
      );
      if (!updatedHead) {
        continue; // Another writer advanced head first — retry with new head
      }

      try {
        return await AuditLog.create({ ...base, entryHash });
      } catch (insertErr) {
        // Restore head only if we are still at nextSeq
        await AuditChainState.findOneAndUpdate(
          { _id: CHAIN_ID, sequence: nextSeq, lastHash: entryHash },
          { $set: { sequence: expectedSeq, lastHash: prevHash } }
        ).catch(() => {});
        if (insertErr?.code === 11000 && attempt < maxRetries - 1) continue;
        throw insertErr;
      }
    }

    const err = new Error('Could not append audit log due to concurrent chain contention.');
    err.code = 'AUDIT_CHAIN_CONTENTION';
    throw err;
  });
}

async function appendAuditLog({
  actorId = 'anonymous',
  actorRole = 'anonymous',
  action,
  resourceType,
  resourceId = null,
  outcome = 'SUCCESS',
  txHash = null,
  requestId = null,
  metadata = {},
}) {
  const sanitized = {
    actorId: String(actorId || 'anonymous').slice(0, 120),
    actorRole,
    action: String(action || 'UNKNOWN_ACTION').slice(0, 100),
    resourceType: String(resourceType || 'unknown').slice(0, 64),
    resourceId: resourceId != null ? String(resourceId).slice(0, 200) : null,
    outcome,
    txHash: txHash ? String(txHash).slice(0, 100) : null,
    requestId: requestId ? String(requestId).slice(0, 128) : null,
    metadata: sanitizeMetadata(metadata),
  };

  if (supportsTransactions()) {
    return appendWithTransaction(sanitized);
  }
  return appendWithOptimisticCas(sanitized);
}

/**
 * Non-throwing audit wrapper for use after confirmed blockchain transactions
 * and ordinary operations. NEVER marks a confirmed chain tx as failed if audit write fails;
 * emits a structured high-severity alert log with txHash for reconciliation/alerting.
 */
async function recordAuditSafe(input) {
  try {
    const doc = await appendAuditLog(input);
    return { auditLogged: true, sequence: doc?.sequence ?? null, entryHash: doc?.entryHash ?? null };
  } catch (err) {
    console.error('[AUDIT_WRITE_FAILED]', {
      action: input?.action,
      actorId: input?.actorId,
      resourceType: input?.resourceType,
      resourceId: input?.resourceId,
      outcome: input?.outcome,
      txHash: input?.txHash || null,
      requestId: input?.requestId || null,
      error: err?.message,
    });
    return { auditLogged: false, sequence: null, entryHash: null };
  }
}

/**
 * Verify complete tamper-evident SHA-256 hash chain ordering, continuity, and payload integrity.
 * Detects: modified fields, deleted/missing entries, inserted/reordered entries, broken prevHash links.
 */
async function verifyAuditChain() {
  const entries = await AuditLog.find({}).sort({ sequence: 1 }).lean();
  const state = await AuditChainState.findOne({ _id: CHAIN_ID }).lean();

  let expectedSeq = 1;
  let expectedPrevHash = GENESIS_HASH;

  for (const entry of entries) {
    if (entry.sequence !== expectedSeq) {
      return {
        valid: false,
        totalChecked: expectedSeq - 1,
        brokenAtSequence: entry.sequence,
        expectedSequence: expectedSeq,
        reason: `Missing or out-of-order audit entry (expected sequence ${expectedSeq}, found ${entry.sequence}).`,
      };
    }

    if (entry.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        totalChecked: expectedSeq - 1,
        brokenAtSequence: entry.sequence,
        reason: `Broken prevHash link at sequence ${entry.sequence}.`,
      };
    }

    const recomputed = computeEntryHash(entry);
    if (entry.entryHash !== recomputed) {
      return {
        valid: false,
        totalChecked: expectedSeq - 1,
        brokenAtSequence: entry.sequence,
        reason: `Tampered payload detected: entryHash mismatch at sequence ${entry.sequence}.`,
      };
    }

    expectedPrevHash = entry.entryHash;
    expectedSeq += 1;
  }

  const totalChecked = entries.length;
  if (state && (state.sequence !== totalChecked || (totalChecked > 0 && state.lastHash !== expectedPrevHash))) {
    return {
      valid: false,
      totalChecked,
      brokenAtSequence: state.sequence,
      reason: `Chain head mismatch (state sequence ${state.sequence} vs ${totalChecked} entries).`,
    };
  }

  return {
    valid: true,
    totalChecked,
    headSequence: totalChecked,
    headHash: totalChecked > 0 ? expectedPrevHash : GENESIS_HASH,
    note: 'Hash chain provides tamper-evidence at the application layer; it is not absolute immutability against privileged DB admins.',
  };
}

async function queryAuditLogs({
  page = 1,
  limit = 25,
  actorId,
  actorRole,
  action,
  resourceType,
  resourceId,
  outcome,
  from,
  to,
} = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
  const filter = {};

  if (actorId) filter.actorId = String(actorId).trim();
  if (actorRole) filter.actorRole = String(actorRole).trim();
  if (action) filter.action = String(action).trim();
  if (resourceType) filter.resourceType = String(resourceType).trim();
  if (resourceId) filter.resourceId = String(resourceId).trim();
  if (outcome) filter.outcome = String(outcome).trim();
  if (from || to) {
    filter.timestamp = {};
    if (from) filter.timestamp.$gte = new Date(from);
    if (to) filter.timestamp.$lte = new Date(to);
  }

  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ sequence: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit) || 1,
    },
  };
}

module.exports = {
  CHAIN_ID,
  sanitizeMetadata,
  computeEntryHash,
  appendAuditLog,
  recordAuditSafe,
  verifyAuditChain,
  queryAuditLogs,
};
