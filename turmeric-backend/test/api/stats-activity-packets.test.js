const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { ethers } = require('ethers');
const { installAuditStub } = require('../helpers/auditStub');

const TEST_PORT_RPC = 18551;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT_RPC}`;
const TEST_JWT_SECRET = 'isolated-phase3a-api-test-secret-0123456789abcdef';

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

function request(baseUrl, method, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          try { resolve({ status: res.statusCode, raw: data, body: JSON.parse(data) }); }
          catch { resolve({ status: res.statusCode, raw: data, body: data }); }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function makeSimpleCollection(Model) {
  const docs = [];
  const matches = (doc, filter = {}) =>
    Object.entries(filter).every(([k, v]) => (v && typeof v === 'object' ? true : doc[k] === v));

  Model.findOne = (filter) => ({
    lean: async () => {
      const f = docs.find((d) => matches(d, filter));
      return f ? JSON.parse(JSON.stringify(f)) : null;
    },
  });
  Model.find = (filter = {}) => {
    let sortObj = null;
    let limitN = null;
    const chain = {
      select() { return chain; },
      sort(s) { sortObj = s; return chain; },
      limit(n) { limitN = n; return chain; },
      async lean() {
        let out = docs.filter((d) => matches(d, filter));
        if (sortObj) {
          out = out.slice().sort((a, b) => {
            for (const [k, dir] of Object.entries(sortObj)) {
              const av = a[k] ?? 0;
              const bv = b[k] ?? 0;
              if (av !== bv) return av < bv ? -dir : dir;
            }
            return 0;
          });
        }
        if (limitN != null) out = out.slice(0, limitN);
        return JSON.parse(JSON.stringify(out));
      },
    };
    return chain;
  };
  Model.findOneAndUpdate = (filter, update, opts = {}) => {
    const exec = async () => {
      let idx = docs.findIndex((d) => matches(d, filter));
      if (idx === -1) {
        if (!opts.upsert) return null;
        const fresh = { _id: filter._id || String(new mongoose.Types.ObjectId()), ...filter, ...(update.$set || {}) };
        docs.push(fresh);
        return JSON.parse(JSON.stringify(fresh));
      }
      if (update.$set) Object.assign(docs[idx], update.$set);
      return JSON.parse(JSON.stringify(docs[idx]));
    };
    return exec();
  };
  Model.deleteMany = async () => { docs.length = 0; return { deletedCount: 0 }; };
  return { docs };
}

async function main() {
  const backendRoot = path.resolve(__dirname, '../..');
  process.env.RPC_URL = TEST_RPC_URL;
  process.env.SIGNER_PROVIDER = 'hardhat';
  delete process.env.PRIVATE_KEY;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.INDEXER_CONFIRMATIONS = '0';

  const SyncCursor = require('../../src/models/SyncCursor');
  const IndexedEvent = require('../../src/models/IndexedEvent');
  const IndexedHarvest = require('../../src/models/IndexedHarvest');
  const IndexedPacket = require('../../src/models/IndexedPacket');
  const Admin = require('../../src/models/Admin');
  const StageUser = require('../../src/models/StageUser');
  const auditStub = installAuditStub();

  const cursorCol = makeSimpleCollection(SyncCursor);
  const eventCol = makeSimpleCollection(IndexedEvent);
  const harvestCol = makeSimpleCollection(IndexedHarvest);
  const packetCol = makeSimpleCollection(IndexedPacket);

  const stageUsersData = [
    { _id: 'proc-1', username: 'proc1', stage: 'processing', isActive: true, password: 'secret-never-exposed' },
    { _id: 'farm-1', username: 'farmer1', stage: 'farmer', isActive: true, password: 'secret-never-exposed' },
    { _id: 'shop-1', username: 'shop1', stage: 'shopkeeper', isActive: false, password: 'secret-never-exposed' },
  ];
  StageUser.find = () => ({
    select: () => ({ lean: async () => stageUsersData.map(({ stage, isActive }) => ({ stage, isActive })) }),
  });
  StageUser.findById = (id) => ({
    select: () => ({ lean: async () => stageUsersData.find((u) => u._id === String(id)) || null }),
  });
  Admin.findById = (id) => ({
    select: () => ({ lean: async () => (String(id) === 'admin-1' ? { _id: 'admin-1', username: 'rootadmin' } : null) }),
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

  let server;
  let provider;
  let resetBlockchainCache;
  try {
    await waitForRpc(TEST_RPC_URL);
    ({ resetBlockchainCache } = require('../../src/config/blockchain'));
    const { syncOnce } = require('../../src/services/indexer');

    provider = new ethers.JsonRpcProvider(TEST_RPC_URL);
    const signer = await provider.getSigner(0);
    const signerAddr = await signer.getAddress();
    const artifact = require('../../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json');
    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
    const contract = await factory.deploy(signerAddr);
    await contract.waitForDeployment();
    const deployReceipt = await contract.deploymentTransaction().wait();
    const contractAddress = await contract.getAddress();

    process.env.CONTRACT_ADDRESS = contractAddress;
    process.env.DEPLOYMENT_BLOCK = String(deployReceipt.blockNumber);
    resetBlockchainCache();

    let nonce = await provider.getTransactionCount(signerAddr, 'pending');
    for (const r of ['FARMER_ROLE', 'PROCESSOR_ROLE', 'DISTRIBUTOR_ROLE', 'SUPPLIER_ROLE', 'SHOPKEEPER_ROLE']) {
      await (await contract.grantRole(await contract[r](), signerAddr, { nonce: nonce++ })).wait();
    }

    await (await contract.addHarvest('B10', ['farmer1', 'Sangli Turmeric', 'B10', '2026-12-21', '16.852400, 74.581500', 'Compost', 'Organic', 1000], { nonce: nonce++ })).wait();
    await (await contract.setBatchProcessing('B10', ['B10', '16.855000, 74.590000', 'Sri Ram', 550, 325, 'Pass', 'Fine', '2026-12-22', '100g', '2027-12-22', 'BOX1', 'dist1'], { nonce: nonce++ })).wait();
    const mintReceipt = await (await contract.createPackets('B10', 'farmer1', 2, 100, { nonce: nonce++ })).wait();
    const pids = [];
    for (const log of mintReceipt.logs) {
      try {
        const parsed = contract.interface.parseLog({ topics: log.topics, data: log.data });
        if (parsed?.name === 'PacketRegisteredPlain') pids.push(parsed.args.unique_packet_id);
      } catch (_) {}
    }
    // Move ONLY pids[0] all the way to shopkeeper + mark sold; leave pids[1] at processing
    await (await contract.distributorReceiveBatch([pids[0]], ['dist1', '18.52, 73.85', 'BOX1', '2026-12-23', 'BOX2', 'sup1'], { nonce: nonce++ })).wait();
    await (await contract.supplierReceiveBatch([pids[0]], ['sup1', 'BOX2', '19.07, 72.87', '2026-12-24', 'shop1', ''], { nonce: nonce++ })).wait();
    await (await contract.shopkeeperReceiveBatch([pids[0]], ['shop1', '', '19.08, 72.88', '2026-12-25'], { nonce: nonce++ })).wait();
    const soldReceipt = await (await contract.markPacketSold(pids[0], 'shop1', { nonce: nonce++ })).wait();

    await syncOnce();

    const apiRouter = require('../../src/route');
    const errorHandler = require('../../src/middleware/errorHandler');
    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    app.use(errorHandler);
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const adminTok = jwt.sign({ id: 'admin-1', type: 'admin' }, TEST_JWT_SECRET, { expiresIn: '1h' });
    const procTok = jwt.sign({ id: 'proc-1', stage: 'processing', type: 'stage_user' }, TEST_JWT_SECRET, { expiresIn: '1h' });
    const farmTok = jwt.sign({ id: 'farm-1', stage: 'farmer', type: 'stage_user' }, TEST_JWT_SECRET, { expiresIn: '1h' });

    // 1. /api/stats and /api/activity reject unauthenticated and non-admin callers
    assert.strictEqual((await request(baseUrl, 'GET', '/api/stats')).status, 401);
    assert.strictEqual((await request(baseUrl, 'GET', '/api/activity')).status, 401);
    assert.strictEqual((await request(baseUrl, 'GET', '/api/stats', { Authorization: `Bearer ${procTok}` })).status, 403);
    assert.strictEqual((await request(baseUrl, 'GET', '/api/activity', { Authorization: `Bearer ${farmTok}` })).status, 403);
    console.log('PASS [1] /api/stats and /api/activity enforce admin-only auth (401/403)');

    // 2. Indexed /api/stats returns accurate counts and zero secrets
    const statsRes = await request(baseUrl, 'GET', '/api/stats', { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(statsRes.status, 200, statsRes.raw);
    assert.strictEqual(statsRes.body.source, 'indexed');
    assert.strictEqual(statsRes.body.totals.batches, 1);
    assert.strictEqual(statsRes.body.totals.processedBatches, 1);
    assert.strictEqual(statsRes.body.totals.packets, 2);
    assert.strictEqual(statsRes.body.totals.soldPackets, 1);
    assert.strictEqual(statsRes.body.totals.unsoldPackets, 1);
    assert.strictEqual(statsRes.body.totals.stageUsers, 3);
    assert.strictEqual(statsRes.body.totals.activeStageUsers, 2);
    assert.strictEqual(statsRes.body.packetsByStage.processing, 1);
    assert.strictEqual(statsRes.body.packetsByStage.shopkeeper, 1);
    assert.ok(!statsRes.raw.includes('secret-never-exposed'));
    console.log('PASS [2] GET /api/stats returns accurate indexed metrics with zero leaked secrets');

    // 3. Indexed /api/activity returns newest-first events with summaries
    const actRes = await request(baseUrl, 'GET', '/api/activity?limit=3', { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(actRes.status, 200, actRes.raw);
    assert.strictEqual(actRes.body.source, 'indexed');
    assert.strictEqual(actRes.body.items.length, 3);
    assert.strictEqual(actRes.body.items[0].eventName, 'PacketSold');
    assert.strictEqual(actRes.body.items[0].txHash, soldReceipt.hash);
    assert.ok(actRes.body.items[0].summary);
    console.log('PASS [3] GET /api/activity returns sanitized newest-first indexed feed');

    // 4. GET /api/batches/:batchId/packets allows processing & admin, blocks unauth/farmer
    assert.strictEqual((await request(baseUrl, 'GET', '/api/batches/B10/packets')).status, 401);
    assert.strictEqual((await request(baseUrl, 'GET', '/api/batches/B10/packets', { Authorization: `Bearer ${farmTok}` })).status, 403);
    const procPkts = await request(baseUrl, 'GET', '/api/batches/B10/packets', { Authorization: `Bearer ${procTok}` });
    assert.strictEqual(procPkts.status, 200, procPkts.raw);
    assert.strictEqual(procPkts.body.source, 'indexed');
    assert.strictEqual(procPkts.body.count, 2);
    const soldEntry = procPkts.body.packets.find((p) => p.packet_id === pids[0]);
    const procEntry = procPkts.body.packets.find((p) => p.packet_id === pids[1]);
    assert.strictEqual(soldEntry.current_stage, 'shopkeeper');
    assert.strictEqual(soldEntry.is_sold, true);
    assert.strictEqual(soldEntry.sold_tx_hash, soldReceipt.hash);
    assert.strictEqual(procEntry.current_stage, 'processing');
    assert.strictEqual((await request(baseUrl, 'GET', '/api/batches/B10/packets', { Authorization: `Bearer ${adminTok}` })).status, 200);
    console.log('PASS [4] GET /api/batches/:batchId/packets returns ALL stages for QR reprinting (processing + admin)');

    // 5. Chain fallback when SyncCursor is absent
    cursorCol.docs.length = 0;
    const statsFb = await request(baseUrl, 'GET', '/api/stats', { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(statsFb.status, 200);
    assert.strictEqual(statsFb.body.source, 'chain_fallback');
    assert.strictEqual(statsFb.body.totals.batches, 1);
    assert.strictEqual(statsFb.body.totals.packets, 2);

    const actFb = await request(baseUrl, 'GET', '/api/activity', { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(actFb.status, 200);
    assert.strictEqual(actFb.body.source, 'chain_fallback');
    assert.deepStrictEqual(actFb.body.items, []);

    const pktsFb = await request(baseUrl, 'GET', '/api/batches/B10/packets', { Authorization: `Bearer ${procTok}` });
    assert.strictEqual(pktsFb.status, 200);
    assert.strictEqual(pktsFb.body.source, 'chain_fallback');
    assert.strictEqual(pktsFb.body.count, 2);
    console.log('PASS [5] All 3 endpoints fall back safely when indexer cursor is missing');

    // Keep linter happy about refs
    assert.ok(eventCol.docs.length > 0 && harvestCol.docs.length > 0 && packetCol.docs.length > 0);

    console.log('\nPHASE 3A BACKEND API SUITE: ALL 5 CHECKS PASSED');
  } finally {
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
    auditStub.restore();
    if (resetBlockchainCache) resetBlockchainCache();
    if (provider) provider.destroy();
    hhNode.kill();
  }
}

main().catch((err) => {
  console.error('PHASE 3A API TEST FAILED:', err);
  process.exit(1);
});
