const express = require('express');
const mongoose = require('mongoose');
const { ethers } = require('ethers');
const { getProvider } = require('../config/blockchain');
const { getIndexerHealth } = require('../services/indexer');
const { withTimeout } = require('../utils/rpc');

const router = express.Router();

let _shuttingDown = false;
function setShuttingDown(flag) {
  _shuttingDown = Boolean(flag);
}

/**
 * Liveness probe — strictly checks whether the Node/Express process is responsive.
 * Independent of MongoDB, RPC, and indexer so orchestrators never restart healthy
 * processes during transient external outages.
 */
router.get('/live', (req, res) => {
  return res.status(200).json({
    status: 'alive',
    uptimeSec: Math.floor(process.uptime()),
  });
});

/**
 * Readiness probe — verifies critical dependencies without exposing ANY secrets,
 * credentials, connection strings, RPC URLs, private keys, or raw error stacks.
 */
router.get('/ready', async (req, res) => {
  const probeTimeoutMs = Number(process.env.HEALTH_TIMEOUT_MS || 5000);
  const maxLagBlocks = Number(process.env.INDEXER_MAX_LAG_BLOCKS || 50);

  const checks = {
    initialized: { ok: !_shuttingDown, status: _shuttingDown ? 'shutting_down' : 'ok' },
    database: { ok: false, status: 'unavailable' },
    rpc: { ok: false, status: 'unavailable' },
    chainId: { ok: false, status: 'unavailable' },
    contract: { ok: false, status: 'unavailable' },
    indexer: { ok: true, status: 'disabled' },
  };

  // 1) MongoDB connectivity check (no URI / error text leaked)
  const dbState = mongoose.connection.readyState;
  if (dbState === 1) {
    checks.database = { ok: true, status: 'connected' };
  } else if (dbState === 2) {
    checks.database = { ok: false, status: 'connecting' };
  } else {
    checks.database = { ok: false, status: 'unavailable' };
  }

  // 2) Blockchain RPC + Chain ID + Contract bytecode checks
  let provider = null;
  try {
    provider = getProvider();
    await withTimeout(provider.send('eth_blockNumber', []), probeTimeoutMs, 'health:rpc');
    checks.rpc = { ok: true, status: 'ok' };
  } catch {
    checks.rpc = { ok: false, status: 'unavailable' };
  }

  if (checks.rpc.ok && provider) {
    try {
      const chainHex = await withTimeout(provider.send('eth_chainId', []), probeTimeoutMs, 'health:chainId');
      const actualChainId = typeof chainHex === 'string' ? BigInt(chainHex) : BigInt(chainHex);
      const expectedRaw = process.env.EXPECTED_CHAIN_ID;
      if (expectedRaw !== undefined && expectedRaw !== '') {
        if (actualChainId === BigInt(expectedRaw)) {
          checks.chainId = { ok: true, status: 'ok', chainId: actualChainId.toString() };
        } else {
          checks.chainId = { ok: false, status: 'mismatch', chainId: actualChainId.toString() };
        }
      } else {
        checks.chainId = { ok: true, status: 'ok', chainId: actualChainId.toString() };
      }
    } catch {
      checks.chainId = { ok: false, status: 'unavailable' };
    }

    const contractAddress = process.env.CONTRACT_ADDRESS;
    if (!contractAddress || !ethers.isAddress(contractAddress)) {
      checks.contract = { ok: false, status: 'not_configured' };
    } else {
      try {
        const code = await withTimeout(
          provider.getCode(contractAddress),
          probeTimeoutMs,
          'health:contract'
        );
        if (code && code !== '0x') {
          checks.contract = { ok: true, status: 'deployed' };
        } else {
          checks.contract = { ok: false, status: 'missing_bytecode' };
        }
      } catch {
        checks.contract = { ok: false, status: 'unavailable' };
      }
    }
  }

  // 3) Indexer health & synchronization lag (no raw error details leaked)
  const indexerDisabled = process.env.DISABLE_INDEXER === 'true';
  if (!indexerDisabled) {
    const ih = getIndexerHealth();
    const lag = ih.lagBlocks;
    if (ih.status === 'RESET_REQUIRED') {
      checks.indexer = { ok: false, status: 'reset_required', lagBlocks: lag };
    } else if (ih.status === 'ERROR') {
      checks.indexer = { ok: false, status: 'error', lagBlocks: lag };
    } else if (lag != null && lag > maxLagBlocks) {
      checks.indexer = { ok: false, status: 'lagging', lagBlocks: lag };
    } else {
      checks.indexer = {
        ok: true,
        status: ih.synced ? 'synced' : (ih.running ? 'syncing' : 'idle'),
        lagBlocks: lag,
      };
    }
  }

  const ready = Object.values(checks).every((c) => c.ok === true);

  return res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    checks,
  });
});

module.exports = router;
module.exports.setShuttingDown = setShuttingDown;
