const fs = require('fs');
const path = require('path');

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

function getLogChunkSize() {
  const n = parseInt(process.env.INDEXER_CHUNK_SIZE || '2000', 10);
  return Number.isInteger(n) && n > 0 ? n : 2000;
}

function resolveStartBlock(chainId, contractAddress) {
  const envBlock = process.env.DEPLOYMENT_BLOCK;
  if (envBlock !== undefined && envBlock !== '') {
    const n = parseInt(envBlock, 10);
    if (Number.isInteger(n) && n >= 0) return n;
  }

  try {
    const deployDir = path.resolve(__dirname, '../../deployments');
    if (fs.existsSync(deployDir)) {
      for (const file of fs.readdirSync(deployDir)) {
        if (!file.endsWith('.json')) continue;
        const manifest = JSON.parse(fs.readFileSync(path.join(deployDir, file), 'utf8'));
        if (
          (!chainId || String(manifest.chainId) === String(chainId)) &&
          String(manifest.address || '').toLowerCase() === String(contractAddress || '').toLowerCase() &&
          Number.isInteger(Number(manifest.blockNumber)) &&
          Number(manifest.blockNumber) >= 0
        ) {
          return Number(manifest.blockNumber);
        }
      }
    }
  } catch (_) {}

  return 0;
}

/**
 * Fetch eth_getLogs safely in inclusive chunks respecting DEPLOYMENT_BLOCK and INDEXER_CHUNK_SIZE.
 * Works on strict RPC free tiers (e.g. Alchemy Free Tier's 10-block eth_getLogs cap).
 */
async function fetchLogsChunked(provider, { address, topics, fromBlock, toBlock, chunkSize, chainId, label = 'eth_getLogs' }) {
  const size = chunkSize || getLogChunkSize();
  const start = fromBlock != null ? Number(fromBlock) : resolveStartBlock(chainId, address);
  let end;
  if (toBlock === undefined || toBlock === null || toBlock === 'latest') {
    // Use direct uncached eth_blockNumber so fast back-to-back writes never miss newly mined logs
    const headHex = await retryRead(() => provider.send('eth_blockNumber', []), { label: `${label}:eth_blockNumber` });
    end = parseInt(headHex, 16);
  } else {
    end = Number(toBlock);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
    return [];
  }

  const allLogs = [];
  for (let chunkFrom = start; chunkFrom <= end; chunkFrom += size) {
    const chunkTo = Math.min(end, chunkFrom + size - 1);
    const fromHex = '0x' + chunkFrom.toString(16);
    const toHex = '0x' + chunkTo.toString(16);
    const params = {
      address,
      fromBlock: fromHex,
      toBlock: toHex,
      ...(topics ? { topics } : {}),
    };
    const logs = await retryRead(
      () => provider.send('eth_getLogs', [params]),
      { label: `${label}(${chunkFrom}-${chunkTo})` }
    );
    if (Array.isArray(logs) && logs.length > 0) {
      allLogs.push(...logs);
    }
  }
  return allLogs;
}

module.exports = {
  sleep,
  withTimeout,
  isTransientRpcError,
  retryRead,
  getLogChunkSize,
  resolveStartBlock,
  fetchLogsChunked,
};
