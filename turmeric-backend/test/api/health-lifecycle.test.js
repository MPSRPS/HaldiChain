const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const { ethers } = require('ethers');

const TEST_PORT_RPC = 18550;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT_RPC}`;

function waitForRpc(url, timeoutMs = 60000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.request(
        url,
        { method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res) => { res.resume(); res.on('end', () => resolve()); }
      );
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for Hardhat RPC'));
        setTimeout(check, 250);
      });
      req.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }));
      req.end();
    };
    check();
  });
}

function get(baseUrl, urlPath) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    http.get({ hostname: u.hostname, port: u.port, path: u.pathname }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, raw: data, body: JSON.parse(data) }));
    }).on('error', reject);
  });
}

function assertNoSecrets(raw) {
  assert.ok(!raw.includes('mongodb+srv://'), 'Must not leak Mongo URI');
  assert.ok(!raw.includes('18550'), 'Must not leak RPC URL/port');
  assert.ok(!raw.includes('PRIVATE_KEY'), 'Must not leak key env name/value');
  assert.ok(!raw.includes('JWT_SECRET'), 'Must not leak JWT secret');
  assert.ok(!raw.includes('at '), 'Must not leak stack trace');
}

async function main() {
  const backendRoot = path.resolve(__dirname, '../..');
  const healthRoutes = require('../../src/routes/health');
  const { setShuttingDown } = healthRoutes;
  const { resetBlockchainCache, getSigner, getContractAsync } = require('../../src/config/blockchain');
  const { startIndexer, stopIndexer, getIndexerHealth, syncOnce } = require('../../src/services/indexer');
  const SyncCursor = require('../../src/models/SyncCursor');
  const IndexedEvent = require('../../src/models/IndexedEvent');
  const IndexedHarvest = require('../../src/models/IndexedHarvest');
  const IndexedPacket = require('../../src/models/IndexedPacket');

  // Lightweight in-memory cursor/projection stubs
  let cursorDoc = null;
  SyncCursor.findOne = () => ({ lean: async () => (cursorDoc ? { ...cursorDoc } : null) });
  SyncCursor.findOneAndUpdate = async (f, u) => { cursorDoc = { _id: f._id, ...(cursorDoc || {}), ...u.$set }; return { ...cursorDoc }; };
  IndexedEvent.deleteMany = async () => ({ deletedCount: 0 });
  IndexedHarvest.deleteMany = async () => ({ deletedCount: 0 });
  IndexedPacket.deleteMany = async () => ({ deletedCount: 0 });

  const app = express();
  app.use('/api/health', healthRoutes);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Override readyState cleanly for isolated probe testing
  let simulatedDbState = 0;
  Object.defineProperty(mongoose.connection, 'readyState', {
    configurable: true,
    get: () => simulatedDbState,
  });

  const hhNode = spawn(
    process.execPath,
    [
      path.join(backendRoot, 'node_modules', 'hardhat', 'internal', 'cli', 'cli.js'),
      'node', '--hostname', '127.0.0.1', '--port', String(TEST_PORT_RPC),
    ],
    {
      cwd: backendRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HARDHAT_DISABLE_TELEMETRY_PROMPT: 'true' },
    }
  );

  try {
    // 1. Liveness stays 200 even while DB is disconnected & RPC is unreachable
    process.env.RPC_URL = 'http://127.0.0.1:19999'; // dead port
    process.env.HEALTH_TIMEOUT_MS = '400';
    process.env.DISABLE_INDEXER = 'true';
    resetBlockchainCache();

    const liveDown = await get(baseUrl, '/api/health/live');
    assert.strictEqual(liveDown.status, 200);
    assert.strictEqual(liveDown.body.status, 'alive');
    assertNoSecrets(liveDown.raw);
    console.log('PASS [1] GET /api/health/live returns 200 independent of DB & RPC');

    // 2. Readiness returns 503 when both DB and RPC are down (zero secret leakage)
    const rDown = await get(baseUrl, '/api/health/ready');
    assert.strictEqual(rDown.status, 503);
    assert.strictEqual(rDown.body.status, 'not_ready');
    assert.strictEqual(rDown.body.checks.database.status, 'unavailable');
    assert.strictEqual(rDown.body.checks.rpc.status, 'unavailable');
    assertNoSecrets(rDown.raw);
    console.log('PASS [2] GET /api/health/ready reports 503 on DB + RPC outage without leaking secrets');

    // Wait for real ephemeral Hardhat RPC
    await waitForRpc(TEST_RPC_URL);
    process.env.RPC_URL = TEST_RPC_URL;
    process.env.SIGNER_PROVIDER = 'hardhat';
    delete process.env.PRIVATE_KEY;
    process.env.EXPECTED_CHAIN_ID = '31337';
    resetBlockchainCache();

    const signer = await getSigner();
    const signerAddr = await signer.getAddress();
    const artifact = require('../../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json');
    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
    const deployed = await factory.deploy(signerAddr);
    await deployed.waitForDeployment();
    const contractAddress = await deployed.getAddress();
    process.env.CONTRACT_ADDRESS = contractAddress;
    resetBlockchainCache();

    // 3. DB unavailable alone still returns 503 even when RPC & contract are healthy
    simulatedDbState = 0;
    const rNoDb = await get(baseUrl, '/api/health/ready');
    assert.strictEqual(rNoDb.status, 503);
    assert.strictEqual(rNoDb.body.checks.database.ok, false);
    assert.strictEqual(rNoDb.body.checks.rpc.ok, true);
    assert.strictEqual(rNoDb.body.checks.contract.status, 'deployed');
    console.log('PASS [3] Readiness returns 503 when MongoDB is unavailable');

    // 4. All dependencies healthy -> HTTP 200 ready!
    simulatedDbState = 1;
    process.env.DISABLE_INDEXER = 'false';
    const syncOk = await syncOnce();
    assert.strictEqual(syncOk.ok, true);
    const rReady = await get(baseUrl, '/api/health/ready');
    assert.strictEqual(rReady.status, 200, rReady.raw);
    assert.strictEqual(rReady.body.status, 'ready');
    assert.strictEqual(rReady.body.checks.database.status, 'connected');
    assert.strictEqual(rReady.body.checks.chainId.chainId, '31337');
    assert.strictEqual(rReady.body.checks.contract.status, 'deployed');
    assert.strictEqual(rReady.body.checks.indexer.status, 'synced');
    assertNoSecrets(rReady.raw);
    console.log('PASS [4] Readiness returns 200 when DB, RPC, chainId, bytecode & indexer are healthy');

    // 5. Wrong EXPECTED_CHAIN_ID -> 503 mismatch
    process.env.EXPECTED_CHAIN_ID = '11155111';
    const rBadChain = await get(baseUrl, '/api/health/ready');
    assert.strictEqual(rBadChain.status, 503);
    assert.strictEqual(rBadChain.body.checks.chainId.status, 'mismatch');
    process.env.EXPECTED_CHAIN_ID = '31337';
    console.log('PASS [5] Readiness returns 503 on EXPECTED_CHAIN_ID mismatch');

    // 6. Missing contract bytecode -> 503 missing_bytecode + indexer RESET_REQUIRED
    process.env.CONTRACT_ADDRESS = '0x000000000000000000000000000000000000dEaD';
    resetBlockchainCache();
    await syncOnce();
    const rMissing = await get(baseUrl, '/api/health/ready');
    assert.strictEqual(rMissing.status, 503);
    assert.strictEqual(rMissing.body.checks.contract.status, 'missing_bytecode');
    assert.strictEqual(rMissing.body.checks.indexer.status, 'reset_required');
    process.env.CONTRACT_ADDRESS = contractAddress;
    resetBlockchainCache();
    await syncOnce();
    console.log('PASS [6] Missing contract bytecode returns 503 (missing_bytecode + reset_required)');

    // 7. Indexer lifecycle: no duplicate workers + clean stopIndexer
    process.env.INDEXER_POLL_MS = '60000';
    assert.strictEqual(startIndexer(), true, 'First startIndexer() should start worker');
    assert.strictEqual(startIndexer(), false, 'Second startIndexer() must NOT create duplicate worker');
    assert.strictEqual(getIndexerHealth().running, true);
    await stopIndexer(3000);
    assert.strictEqual(getIndexerHealth().running, false);
    console.log('PASS [7] Indexer prevents duplicate workers and shuts down cleanly');

    // 8. Graceful shutdown marks readiness 503 while process stays live
    setShuttingDown(true);
    const rShut = await get(baseUrl, '/api/health/ready');
    assert.strictEqual(rShut.status, 503);
    assert.strictEqual(rShut.body.checks.initialized.status, 'shutting_down');
    assert.strictEqual((await get(baseUrl, '/api/health/live')).status, 200);
    setShuttingDown(false);
    console.log('PASS [8] Graceful shutdown sets readiness 503 while liveness remains 200');

    console.log('\nBATCH 2D-4 HEALTH & LIFECYCLE SUITE: ALL 8 CHECKS PASSED');
  } finally {
    await stopIndexer(1000);
    server.closeAllConnections?.();
    server.close();
    resetBlockchainCache();
    hhNode.kill();
  }
}

main().catch((err) => {
  console.error('BATCH 2D-4 TEST FAILED:', err);
  process.exit(1);
});
