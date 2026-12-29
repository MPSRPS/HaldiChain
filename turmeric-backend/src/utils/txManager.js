const {
  TX_STATES,
  TransactionExecutionError,
  decodeContractError,
} = require('./txErrors');
const { withTimeout, isTransientRpcError } = require('./rpc');

/**
 * Strict FIFO async mutex so only ONE blockchain write allocates a nonce
 * and broadcasts at a time. Eliminates concurrent nonce races and stale null resets.
 */
class AsyncMutex {
  constructor() {
    this._tail = Promise.resolve();
  }

  async runExclusive(fn) {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const prev = this._tail;
    this._tail = prev.then(() => gate, () => gate);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

const _mutex = new AsyncMutex();
let _cachedNonce = null;
let _cachedSignerAddr = null;

function resetNonceState() {
  _cachedNonce = null;
  _cachedSignerAddr = null;
}

function isPreBroadcastNonceError(err) {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'NONCE_EXPIRED' ||
    msg.includes('nonce too low') ||
    msg.includes('nonce has already been used')
  );
}

async function resolveNextNonce(signer) {
  const addr = (await signer.getAddress()).toLowerCase();
  if (_cachedNonce === null || _cachedSignerAddr !== addr) {
    const chainNonce = await signer.provider.getTransactionCount(addr, 'pending');
    _cachedNonce = Number(chainNonce);
    _cachedSignerAddr = addr;
  }
  return _cachedNonce;
}

async function syncNonceFromChain(signer) {
  const addr = (await signer.getAddress()).toLowerCase();
  const chainNonce = await signer.provider.getTransactionCount(addr, 'pending');
  _cachedNonce = Number(chainNonce);
  _cachedSignerAddr = addr;
  return _cachedNonce;
}

/**
 * Safely broadcast a state-mutating contract call under the serialized AsyncMutex
 * and wait for confirmation with strict txState classification:
 * - NOT_SUBMITTED: failed pre-broadcast (revert during estimateGas, bad config, RPC down)
 * - CONFIRMED: mined with status === 1
 * - REVERTED: mined with status === 0
 * - UNKNOWN: broadcast returned txHash, but receipt wait timed out / RPC lost
 *   (NEVER blindly retried and NEVER misreported as confirmed failure or success!)
 */
async function executeContractTx({
  contract,
  methodName,
  args = [],
  overrides = {},
  confirmations = Number(process.env.TX_CONFIRMATIONS || 1),
  confirmTimeoutMs = Number(process.env.TX_CONFIRM_TIMEOUT_MS || 60000),
  maxNonceRetries = 1,
}) {
  const signer = contract.runner;
  const iface = contract.interface;

  // Phase 1: Serialized nonce allocation + broadcast (holds mutex only until broadcast finishes)
  let tx;
  await _mutex.runExclusive(async () => {
    for (let attempt = 0; attempt <= maxNonceRetries; attempt++) {
      let nonce;
      try {
        nonce = overrides.nonce !== undefined ? Number(overrides.nonce) : await resolveNextNonce(signer);
      } catch (rpcErr) {
        throw new TransactionExecutionError({
          message: 'Blockchain RPC is unavailable while reading transaction nonce.',
          status: 503,
          code: 'RPC_UNAVAILABLE',
          txState: TX_STATES.NOT_SUBMITTED,
          cause: rpcErr,
        });
      }

      try {
        tx = await contract[methodName](...args, { ...overrides, nonce });
        // Only advance cached nonce AFTER node accepted the broadcast!
        if (_cachedNonce !== null && nonce >= _cachedNonce) {
          _cachedNonce = nonce + 1;
        }
        return;
      } catch (err) {
        // Pre-broadcast revert / Solidity custom error (tx NOT mined or submitted)
        const decoded = decodeContractError(err, iface);
        if (decoded) {
          throw new TransactionExecutionError({
            ...decoded,
            txState: TX_STATES.NOT_SUBMITTED,
            cause: err,
          });
        }

        // Safe retry ONLY on pre-inclusion nonce conflict (never blind retry of unknown broadcasts)
        if (isPreBroadcastNonceError(err) && attempt < maxNonceRetries && overrides.nonce === undefined) {
          await syncNonceFromChain(signer);
          continue;
        }

        // RPC / connectivity failure before we received a txHash
        if (isTransientRpcError(err)) {
          resetNonceState();
          throw new TransactionExecutionError({
            message: 'Blockchain RPC failed before transaction submission completed.',
            status: 503,
            code: 'RPC_UNAVAILABLE',
            txState: TX_STATES.NOT_SUBMITTED,
            cause: err,
          });
        }

        resetNonceState();
        throw new TransactionExecutionError({
          message: err?.shortMessage || 'Transaction could not be submitted to the blockchain.',
          status: 502,
          code: 'TX_SUBMISSION_FAILED',
          txState: TX_STATES.NOT_SUBMITTED,
          cause: err,
        });
      }
    }
  });

  // Phase 2: Wait for confirmation outside mutex so concurrent reads/submissions aren't stalled
  // (NEVER re-broadcast once tx.hash exists!)
  const txHash = tx.hash;
  let receipt;
  try {
    receipt = await withTimeout(
      tx.wait(confirmations),
      confirmTimeoutMs,
      `Transaction confirmation (${txHash})`
    );
  } catch (waitErr) {
    if (waitErr?.code === 'CALL_EXCEPTION' && waitErr?.receipt) {
      throw new TransactionExecutionError({
        message: 'Transaction was mined but reverted on-chain.',
        status: 400,
        code: 'TX_REVERTED',
        txState: TX_STATES.REVERTED,
        txHash,
        blockNumber: waitErr.receipt.blockNumber ?? null,
        cause: waitErr,
      });
    }

    // Timeout or lost RPC connection AFTER broadcast: outcome is strictly UNKNOWN
    throw new TransactionExecutionError({
      message: `Transaction ${txHash} was submitted but confirmation status is unknown. Do not blindly resubmit; check chain status using this transaction hash.`,
      status: 504,
      code: 'TX_STATUS_UNKNOWN',
      txState: TX_STATES.UNKNOWN,
      txHash,
      cause: waitErr,
    });
  }

  if (!receipt || receipt.status !== 1) {
    throw new TransactionExecutionError({
      message: `Transaction ${txHash} reverted on-chain.`,
      status: 400,
      code: 'TX_REVERTED',
      txState: TX_STATES.REVERTED,
      txHash,
      blockNumber: receipt?.blockNumber ?? null,
    });
  }

  return {
    hash: txHash,
    txHash,
    txState: TX_STATES.CONFIRMED,
    blockNumber: receipt.blockNumber,
    receipt,
    // Backward-compatible .wait() helper returning the already-confirmed receipt
    wait: async () => receipt,
  };
}

module.exports = {
  AsyncMutex,
  TX_STATES,
  resetNonceState,
  resolveNextNonce,
  syncNonceFromChain,
  executeContractTx,
};
