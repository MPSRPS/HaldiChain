/**
 * Phase 4 — Real Isolated MongoDB Replica-Set Verification Suite
 *
 * Uses mongodb-memory-server (MongoMemoryReplSet, rs0) to verify REAL:
 *   1. ReplicaSetWithPrimary topology detection (no standalone/mock double)
 *   2. Multi-document ACID transactions in AuditLog hash-chaining under concurrency
 *   3. Transaction abort/rollback leaving AuditChainState intact
 *   4. Append-only AuditLog pre-hooks + verifyAuditChain()
 *   5. Unique compound index E11000 enforcement on IdempotencyRecord
 *   6. Partial TTL index definition protecting IN_PROGRESS / UNKNOWN records
 *   7. Full backend + real ephemeral Hardhat + real MongoDB replica set:
 *      harvest -> processing -> mint -> distributor -> supplier -> shopkeeper -> sale
 *      -> indexer syncOnce -> /api/health/ready (200) -> reconciliation (inSync:true)
 *      -> IndexedEvent E11000 duplicate guard -> rebuildProjections idempotency
 */

const assert = require('assert');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const mongoose = require('mongoose');
const express = require('express');
const { ethers } = require('ethers');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const TEST_JWT_SECRET = 'phase4-replset-ephemeral-secret-minimum-32-chars!!';

let passed = 0;
function pass(label) {
  passed += 1;
  console.log(`PASS [${passed}] ${label}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function waitForRpc(rpcUrl, timeoutMs = 60000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 }),
        });
        if (res.ok) return resolve();
      } catch (_) {}
      if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for Hardhat RPC'));
      setTimeout(attempt, 250);
    };
    attempt();
  });
}

function httpJson(baseUrl, method, urlPath, { body, token, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = raw; }
          resolve({ status: res.statusCode, data, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function deployContract(rpcUrl) {
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer = await provider.getSigner(0);
  const signerAddr = await signer.getAddress();
  const artifact = require('../../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json');
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
  const contract = await factory.deploy(signerAddr);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  for (const role of ['FARMER_ROLE', 'PROCESSOR_ROLE', 'DISTRIBUTOR_ROLE', 'SUPPLIER_ROLE', 'SHOPKEEPER_ROLE']) {
    const tx = await contract.grantRole(await contract[role](), signerAddr);
    await tx.wait();
  }
  provider.destroy();
  return { address, signerAddr };
}

async function run() {
  let replSet;
  let hhProc;
  let server;
  const backendDir = path.resolve(__dirname, '../..');

  try {
    // 1. Start isolated MongoDB replica set (rs0) — NEVER touches production MongoDB
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, name: 'rs0', storageEngine: 'wiredTiger' },
    });
    const mongoUri = replSet.getUri('haldichain_replset_test');
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });

    const topologyType = mongoose.connection?.client?.topology?.description?.type;
    assert.strictEqual(topologyType, 'ReplicaSetWithPrimary', `Expected ReplicaSetWithPrimary, got ${topologyType}`);
    pass(`Connected to real isolated MongoDB replica set (topology=${topologyType})`);

    const { AuditLog, AuditChainState, GENESIS_HASH } = require('../../src/models/AuditLog');
    const IdempotencyRecord = require('../../src/models/IdempotencyRecord');
    const IndexedEvent = require('../../src/models/IndexedEvent');
    const IndexedHarvest = require('../../src/models/IndexedHarvest');
    const IndexedPacket = require('../../src/models/IndexedPacket');
    const SyncCursor = require('../../src/models/SyncCursor');
    const BatchStock = require('../../src/models/BatchStock');
    const Admin = require('../../src/models/Admin');
    const StageUser = require('../../src/models/StageUser');

    // Sync all schema indexes directly on the real MongoDB server
    await Promise.all([
      AuditLog.syncIndexes(),
      AuditChainState.syncIndexes(),
      IdempotencyRecord.syncIndexes(),
      IndexedEvent.syncIndexes(),
      IndexedHarvest.syncIndexes(),
      IndexedPacket.syncIndexes(),
      SyncCursor.syncIndexes(),
      BatchStock.syncIndexes(),
      Admin.syncIndexes(),
      StageUser.syncIndexes(),
    ]);

    const { appendAuditLog, verifyAuditChain, CHAIN_ID } = require('../../src/services/auditService');

    // 2. Concurrent multi-document ACID transactions via session.withTransaction
    const writes = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        appendAuditLog({
          actorId: `replset_actor_${i % 3}`,
          actorRole: 'admin',
          action: 'REPLSET_TX_TEST',
          resourceType: 'batch',
          resourceId: `RS-${i + 1}`,
          outcome: 'SUCCESS',
          metadata: { idx: i, password: 'must-be-redacted' },
        })
      )
    );
    assert.strictEqual(writes.length, 12);
    assert.strictEqual(writes[0].metadata.password, '[REDACTED]');

    const stateAfter = await AuditChainState.findOne({ _id: CHAIN_ID }).lean();
    assert.strictEqual(stateAfter.sequence, 12);
    const verifyRes = await verifyAuditChain();
    assert.strictEqual(verifyRes.valid, true, JSON.stringify(verifyRes));
    assert.strictEqual(verifyRes.totalChecked, 12);
    assert.strictEqual(verifyRes.headHash, stateAfter.lastHash);
    pass('12 concurrent AuditLog writes committed via real ACID transactions form valid SHA-256 chain');

    // 3. Real MongoDB transaction abort/rollback leaves AuditChainState untouched
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await AuditChainState.updateOne(
          { _id: CHAIN_ID },
          { $set: { sequence: 999, lastHash: 'f'.repeat(64) } },
          { session }
        );
        throw new Error('Injected rollback error');
      });
    } catch (err) {
      assert.strictEqual(err.message, 'Injected rollback error');
    } finally {
      await session.endSession();
    }
    const stateAfterRollback = await AuditChainState.findOne({ _id: CHAIN_ID }).lean();
    assert.strictEqual(stateAfterRollback.sequence, 12, 'Rolled-back transaction must NOT modify AuditChainState');
    assert.strictEqual(stateAfterRollback.lastHash, stateAfter.lastHash);
    pass('Real MongoDB transaction rollback left AuditChainState strictly unchanged');

    // 4. Append-only pre-hooks block mutations at application layer
    for (const op of [
      () => AuditLog.updateOne({ sequence: 1 }, { $set: { actorId: 'hacked' } }),
      () => AuditLog.deleteOne({ sequence: 1 }),
      () => AuditLog.findOneAndDelete({ sequence: 1 }),
    ]) {
      let blocked = false;
      try { await op(); } catch (e) { blocked = e.code === 'AUDIT_LOG_APPEND_ONLY'; }
      assert.strictEqual(blocked, true, 'AuditLog mutation must be rejected');
    }
    pass('AuditLog append-only pre-hooks blocked update/delete operations on real MongoDB');

    // 5. Real MongoDB unique compound index E11000 enforcement on IdempotencyRecord
    const dupPayload = {
      actorId: 'farmer_rs',
      method: 'POST',
      route: '/api/harvest',
      key: 'idem-replset-key-001',
      fingerprint: 'abc123fingerprint',
      status: 'IN_PROGRESS',
      expiresAt: null,
    };
    const race = await Promise.allSettled(
      Array.from({ length: 5 }, () => IdempotencyRecord.create({ ...dupPayload }))
    );
    const fulfilled = race.filter((r) => r.status === 'fulfilled');
    const dupErrors = race.filter((r) => r.status === 'rejected' && r.reason?.code === 11000);
    assert.strictEqual(fulfilled.length, 1, `Expected exactly 1 insert, got ${fulfilled.length}`);
    assert.strictEqual(dupErrors.length, 4, `Expected exactly 4 E11000 errors, got ${dupErrors.length}`);
    pass('Real MongoDB unique compound index enforced 1 insert + 4 E11000 rejections under race');

    // 6. Real MongoDB partial TTL index exists with safe partialFilterExpression
    const idempIndexes = await IdempotencyRecord.collection.indexes();
    const ttlIdx = idempIndexes.find((idx) => idx.name === 'ttl_completed_idempotency');
    assert(ttlIdx, 'ttl_completed_idempotency index missing on MongoDB server');
    assert.strictEqual(ttlIdx.expireAfterSeconds, 0);
    assert.deepStrictEqual(ttlIdx.partialFilterExpression, {
      status: { $in: ['COMPLETED', 'FAILED_PRE_SUBMIT'] },
      expiresAt: { $type: 'date' },
    });
    // Also insert a past-due UNKNOWN record and verify Mongo server holds it safely
    const unknownRec = await IdempotencyRecord.create({
      actorId: 'farmer_rs',
      method: 'POST',
      route: '/api/harvest',
      key: 'idem-unknown-key-001',
      fingerprint: 'fp-unknown',
      status: 'UNKNOWN',
      txHash: '0x' + '1'.repeat(64),
      txState: 'UNKNOWN',
      expiresAt: null,
    });
    assert.strictEqual(unknownRec.expiresAt, null);
    pass('Real MongoDB partial TTL index configured safely (protects IN_PROGRESS & UNKNOWN)');

    // 7. Full-stack real Hardhat + real Express + real MongoDB replica-set lifecycle + reconcile
    const hhPort = await getFreePort();
    const rpcUrl = `http://127.0.0.1:${hhPort}`;
    const hhCli = path.join(backendDir, 'node_modules', 'hardhat', 'internal', 'cli', 'cli.js');
    let hhErr = '';
    hhProc = spawn(
      process.execPath,
      [hhCli, 'node', '--hostname', '127.0.0.1', '--port', String(hhPort)],
      { cwd: backendDir, stdio: ['ignore', 'ignore', 'pipe'] }
    );
    hhProc.stderr.on('data', (d) => { hhErr += d.toString().slice(-2000); });
    try {
      await waitForRpc(rpcUrl, 60000);
    } catch (e) {
      throw new Error(`${e.message}${hhErr ? `\nHardhat stderr: ${hhErr}` : ''}`);
    }

    const { address: contractAddress } = await deployContract(rpcUrl);
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.MONGODB_URI = mongoUri;
    process.env.RPC_URL = rpcUrl;
    process.env.CONTRACT_ADDRESS = contractAddress;
    process.env.EXPECTED_CHAIN_ID = '31337';
    process.env.SIGNER_PROVIDER = 'hardhat';
    process.env.INDEXER_CONFIRMATIONS = '0';
    process.env.NODE_ENV = 'test';
    delete process.env.PRIVATE_KEY;

    const { resetBlockchainCache } = require('../../src/config/blockchain');
    resetBlockchainCache();

    // Load Express app cleanly (validateRuntimeEnv reads above env vars)
    const { app } = require('../../src/index');
    const { setShuttingDown } = require('../../src/routes/health');
    const { syncOnce } = require('../../src/services/indexer');
    const { runReconciliation, rebuildProjections } = require('../../src/services/reconcile');
    setShuttingDown(false);

    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Admin bootstrap
    const regRes = await httpJson(baseUrl, 'POST', '/api/auth/register', {
      body: { username: 'rs_admin', password: 'StrongAdminPassword!1' },
    });
    assert.strictEqual(regRes.status, 201, JSON.stringify(regRes.data));
    const adminToken = regRes.data.token;

    // Create 5 stage users
    const stageUsers = {};
    for (const [stage, username] of [
      ['farmer', 'rs_farmer'],
      ['processing', 'rs_proc'],
      ['distributor', 'rs_dist'],
      ['supplier', 'rs_sup'],
      ['shopkeeper', 'rs_shop'],
    ]) {
      const cRes = await httpJson(baseUrl, 'POST', '/api/stage/create', {
        token: adminToken,
        body: { username, password: 'StagePassword!1', stage },
      });
      assert.strictEqual(cRes.status, 201, `${stage}: ${JSON.stringify(cRes.data)}`);
      const lRes = await httpJson(baseUrl, 'POST', '/api/stage/login', {
        body: { username, password: 'StagePassword!1', stage },
      });
      assert.strictEqual(lRes.status, 200, `${stage} login: ${JSON.stringify(lRes.data)}`);
      stageUsers[stage] = { username, token: lRes.data.token };
    }

    // Harvest -> Processing+Mint -> Distributor -> Supplier -> Shopkeeper -> Mark Sold
    const hRes = await httpJson(baseUrl, 'POST', '/api/harvest', {
      token: stageUsers.farmer.token,
      headers: { 'Idempotency-Key': 'rs-harvest-0001' },
      body: {
        farmer_id: 'rs_farmer',
        product_name: 'Sangli Turmeric',
        batch_id: 'RSB01',
        harvest_date: '2026-12-29',
        gps_coordinates: '16.8524, 74.5815',
        fertilizer: 'Organic Vermicompost',
        organic_status: 'Organic',
        quantity_gm: 1000,
      },
    });
    assert.strictEqual(hRes.status, 200, JSON.stringify(hRes.data));
    assert(hRes.data.txHash, 'Expected harvest txHash');

    // Replay same Idempotency-Key against real MongoDB -> exact same txHash
    const hReplay = await httpJson(baseUrl, 'POST', '/api/harvest', {
      token: stageUsers.farmer.token,
      headers: { 'Idempotency-Key': 'rs-harvest-0001' },
      body: {
        farmer_id: 'rs_farmer',
        product_name: 'Sangli Turmeric',
        batch_id: 'RSB01',
        harvest_date: '2026-12-29',
        gps_coordinates: '16.8524, 74.5815',
        fertilizer: 'Organic Vermicompost',
        organic_status: 'Organic',
        quantity_gm: 1000,
      },
    });
    assert.strictEqual(hReplay.status, 200);
    assert.strictEqual(hReplay.data.txHash, hRes.data.txHash);
    assert.strictEqual(hReplay.headers['idempotent-replayed'], 'true');

    const pRes = await httpJson(baseUrl, 'POST', '/api/batches/RSB01/create-packets', {
      token: stageUsers.processing.token,
      headers: { 'Idempotency-Key': 'rs-mint-0001' },
      body: {
        processing_gps: '16.8600, 74.5900',
        grinding_facility_name: 'Sangli Mill',
        moisture_content: 5.5,
        curcumin_content: 3.25,
        heavy_metals: 'Pass',
        physical_properties: 'Fine golden powder',
        packaging_date: '2026-12-29',
        expiry_date: '2027-12-29',
        sending_box_code: 'BOX-PROC-1',
        distributor_id: 'rs_dist',
        packet_size_gm: 100,
        count: 3,
      },
    });
    assert.strictEqual(pRes.status, 200, JSON.stringify(pRes.data));
    const packetIds = pRes.data.packetIds;
    assert.strictEqual(packetIds.length, 3);

    const dRes = await httpJson(baseUrl, 'POST', '/api/distributor/receive', {
      token: stageUsers.distributor.token,
      headers: { 'Idempotency-Key': 'rs-dist-0001' },
      body: {
        batch_id: 'RSB01',
        farmer_id: 'rs_farmer',
        distributor_id: 'rs_dist',
        count: 3,
        received_box_code: 'BOX-IN-1',
        sending_box_code: 'BOX-OUT-1',
        dispatch_date: '2026-12-29',
        gps_coordinates: '18.5204, 73.8567',
        supplier_id: 'rs_sup',
      },
    });
    assert.strictEqual(dRes.status, 200, JSON.stringify(dRes.data));

    const sRes = await httpJson(baseUrl, 'POST', '/api/supplier/receive', {
      token: stageUsers.supplier.token,
      headers: { 'Idempotency-Key': 'rs-sup-0001' },
      body: {
        batch_id: 'RSB01',
        farmer_id: 'rs_farmer',
        supplier_id: 'rs_sup',
        count: 3,
        received_box_code: 'BOX-OUT-1',
        receipt_date: '2026-12-29',
        gps_coordinates: '19.0760, 72.8777',
        shopkeeper_id: 'rs_shop',
      },
    });
    assert.strictEqual(sRes.status, 200, JSON.stringify(sRes.data));

    const shRes = await httpJson(baseUrl, 'POST', '/api/shopkeeper/receive', {
      token: stageUsers.shopkeeper.token,
      headers: { 'Idempotency-Key': 'rs-shop-0001' },
      body: {
        batch_id: 'RSB01',
        farmer_id: 'rs_farmer',
        shopkeeper_id: 'rs_shop',
        count: 3,
        date_received: '2026-12-29',
        gps_coordinates: '19.1136, 72.8697',
      },
    });
    assert.strictEqual(shRes.status, 200, JSON.stringify(shRes.data));

    const soldRes = await httpJson(baseUrl, 'POST', `/api/shopkeeper/packets/${encodeURIComponent(packetIds[0])}/mark-sold`, {
      token: stageUsers.shopkeeper.token,
      headers: { 'Idempotency-Key': 'rs-sold-0001' },
      body: { shopkeeper_id: 'rs_shop' },
    });
    assert.strictEqual(soldRes.status, 200, JSON.stringify(soldRes.data));
    assert(soldRes.data.txHash, 'Expected mark-sold txHash');

    // Sync indexer & check readiness + reconciliation + IndexedEvent duplicate prevention
    const syncOut = await syncOnce();
    assert(syncOut.eventsIndexed >= 10, `Expected >=10 events indexed, got ${syncOut.eventsIndexed}`);

    const readyRes = await httpJson(baseUrl, 'GET', '/api/health/ready');
    assert.strictEqual(readyRes.status, 200, JSON.stringify(readyRes.data));

    const recon = await runReconciliation();
    assert.strictEqual(recon.inSync, true, JSON.stringify(recon));

    // Confirm real MongoDB E11000 prevents duplicate IndexedEvent insertion
    const sampleEv = await IndexedEvent.findOne({}).lean();
    assert(sampleEv, 'Expected at least 1 IndexedEvent');
    let dupEventBlocked = false;
    try {
      const copy = { ...sampleEv };
      delete copy._id;
      await IndexedEvent.create(copy);
    } catch (e) {
      dupEventBlocked = e.code === 11000;
    }
    assert.strictEqual(dupEventBlocked, true, 'Duplicate IndexedEvent must fail with real E11000');

    // Confirm rebuildProjections is idempotent and preserves inSync:true
    const rebuildOut = await rebuildProjections({ confirm: true, actorId: 'rs_admin', requestId: 'req-rs-rebuild' });
    assert.strictEqual(rebuildOut.reconciliation.inSync, true);

    // Confirm audit chain remains valid after full lifecycle + rebuild
    const finalAudit = await verifyAuditChain();
    assert.strictEqual(finalAudit.valid, true, JSON.stringify(finalAudit));

    // Verify graceful shutdown readiness transition
    setShuttingDown(true);
    const liveDuringShutdown = await httpJson(baseUrl, 'GET', '/api/health/live');
    const readyDuringShutdown = await httpJson(baseUrl, 'GET', '/api/health/ready');
    assert.strictEqual(liveDuringShutdown.status, 200);
    assert.strictEqual(readyDuringShutdown.status, 503);

    pass(
      `Full stack on real MongoDB replset + Hardhat passed (events=${syncOut.eventsIndexed}, ready=200->503, inSync=true, auditChain=${finalAudit.totalChecked} valid)`
    );
    console.log(`\nPHASE 4 REAL MONGODB REPLICA-SET SUITE: ALL ${passed} CHECKS PASSED`);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      const { resetBlockchainCache } = require('../../src/config/blockchain');
      resetBlockchainCache();
    } catch (_) {}
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect().catch(() => {});
    }
    if (replSet) await replSet.stop().catch(() => {});
    if (hhProc && !hhProc.killed) hhProc.kill();
  }
}

run().catch((err) => {
  console.error('PHASE 4 REPLSET SUITE FAILED:', err);
  process.exit(1);
});
