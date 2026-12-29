function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, timeoutMs, label = 'RPC operation') {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${timeoutMs}ms.`);
      err.code = 'RPC_TIMEOUT';
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

function isTransientRpcError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'RPC_TIMEOUT' ||
    code === 'TIMEOUT' ||
    code === 'NETWORK_ERROR' ||
    code === 'SERVER_ERROR' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    code === 'EAI_AGAIN' ||
    msg.includes('socket hang up') ||
    msg.includes('429') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('too many requests')
  );
}

/**
 * Retry wrapper STRICTLY for idempotent READ calls (never for broadcasting transactions!).
 */
async function retryRead(fn, options = {}) {
  const retries = options.retries ?? Number(process.env.RPC_READ_RETRIES || 2);
  const baseDelayMs = options.baseDelayMs ?? Number(process.env.RPC_RETRY_BASE_MS || 200);
  const timeoutMs = options.timeoutMs ?? Number(process.env.RPC_TIMEOUT_MS || 15000);
  const label = options.label || 'RPC read';

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await withTimeout(fn(), timeoutMs, label);
    } catch (err) {
      lastErr = err;
      if (attempt >= retries || !isTransientRpcError(err)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 75);
      await sleep(baseDelayMs * Math.pow(2, attempt) + jitter);
    }
  }
  throw lastErr;
}

module.exports = {
  sleep,
  withTimeout,
  isTransientRpcError,
  retryRead,
};
