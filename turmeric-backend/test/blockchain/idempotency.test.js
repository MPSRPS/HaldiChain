const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { ethers } = require('ethers');

const { installAuditStub } = require('../helpers/auditStub');

const TEST_PORT_RPC = 18547;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT_RPC}`;
const TEST_JWT_SECRET = 'isolated-phase2d1-idempotency-secret-key-1234567890';
const HARDHAT_LOCAL_TEST_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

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

function request(baseUrl, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    const hdrs = { 'Content-Type': 'application/json', ...headers };
    const payload = body != null ? JSON.stringify(body) : null;
    if (payload) hdrs['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: hdrs },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          try { resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) }); }
          catch { resolve({ status: res.statusCode, headers: res.headers, body: data }); }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function makeInMemoryIdempotencyStore(Model) {
  const docs = new Map();
  const scopeKey = (d) => `${d.actorId}|${d.method}|${d.route}|${d.key}`;
  const byScope = new Map();

  Model.create = async (data) => {
    // Validate against actual Mongoose schema!
    const instance = new Model(data);
    await instance.validate();
    const sk = scopeKey(data);
    if (byScope.has(sk)) {
      const dup = new Error('E11000 duplicate key error');
      dup.code = 11000;
      throw dup;
    }
    const id = String(new mongoose.Types.ObjectId());
    const now = new Date();
    const doc = {
      _id: id,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    docs.set(id, doc);
    byScope.set(sk, id);
    return doc;
  };

  Model.findOne = (q) => ({
    lean: async () => {
      const id = byScope.get(scopeKey(q));
      return id ? { ...docs.get(id) } : null;
    },
  });

  Model.findOneAndUpdate = async (filter, update) => {
    const doc = docs.get(String(filter._id));
    if (!doc) return null;
    if (filter.status && doc.status !== filter.status) return null;
    if (filter.fingerprint && doc.fingerprint !== filter.fingerprint) return null;
    const set = update.$set || update;
    Object.assign(doc, set, { updatedAt: new Date() });
    return { ...doc };
  };

  return { docs, byScope };
}

async function main() {
  const backendRoot = path.resolve(__dirname, '../..');

  process.env.RPC_URL = TEST_RPC_URL;
  process.env.SIGNER_PROVIDER = 'hardhat';
  delete process.env.PRIVATE_KEY;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.IDEMPOTENCY_STALE_SECONDS = '30';

  const IdempotencyRecord = require('../../src/models/IdempotencyRecord');
  const { canonicalStringify, computeFingerprint } = require('../../src/middleware/idempotency');

  // 1. Verify schema indexes protect IN_PROGRESS & UNKNOWN from TTL expiry
  const indexes = IdempotencyRecord.schema.indexes();
  const uniqIdx = indexes.find(([fields, opts]) => opts.unique && fields.actorId && fields.key);
  assert.ok(uniqIdx, 'Unique compound index on (actorId, method, route, key) must exist');
  const ttlIdx = indexes.find(([fields, opts]) => fields.expiresAt === 1 && opts.expireAfterSeconds === 0);
  assert.ok(ttlIdx, 'TTL index on expiresAt must exist');
  assert.deepStrictEqual(
    ttlIdx[1].partialFilterExpression.status.$in.sort(),
    ['COMPLETED', 'FAILED_PRE_SUBMIT'],
    'TTL index must NEVER expire IN_PROGRESS or UNKNOWN records'
  );
  console.log('PASS [1] Schema indexes enforce uniqueness and exclude IN_PROGRESS/UNKNOWN from TTL');

  // 2. Deterministic SHA-256 fingerprint ignores JSON key order
  const fp1 = computeFingerprint({ actorId: 'farmer1', method: 'POST', route: '/api/harvest', body: { a: 1, b: { y: 2, x: 3 } } });
  const fp2 = computeFingerprint({ actorId: 'farmer1', method: 'POST', route: '/api/harvest', body: { b: { x: 3, y: 2 }, a: 1 } });
  const fp3 = computeFingerprint({ actorId: 'farmer1', method: 'POST', route: '/api/harvest', body: { a: 2, b: { x: 3, y: 2 } } });
  assert.strictEqual(fp1, fp2);
  assert.notStrictEqual(fp1, fp3);
  assert.strictEqual(canonicalStringify({ b: 1, a: 2 }), '{"a":2,"b":1}');
  console.log('PASS [2] Deterministic SHA-256 request fingerprint verified');

  const store = makeInMemoryIdempotencyStore(IdempotencyRecord);
  const auditStub = installAuditStub();
  const { resetBlockchainCache } = require('../../src/config/blockchain');

  // Spin up ephemeral Hardhat node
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
  try {
    await waitForRpc(TEST_RPC_URL);

    provider = new ethers.JsonRpcProvider(TEST_RPC_URL);
    const signer = await provider.getSigner(0);
    const signerAddr = await signer.getAddress();
    const artifact = require('../../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json');
    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
    const contract = await factory.deploy(signerAddr);
    await contract.waitForDeployment();
    process.env.CONTRACT_ADDRESS = await contract.getAddress();

    for (const r of ['FARMER_ROLE', 'PROCESSOR_ROLE', 'DISTRIBUTOR_ROLE', 'SUPPLIER_ROLE', 'SHOPKEEPER_ROLE']) {
      const tx = await contract.grantRole(await contract[r](), signerAddr);
      await tx.wait();
    }

    const BatchStock = require('../../src/models/BatchStock');
    const Packet = require('../../src/models/Packet');
    const StageUser = require('../../src/models/StageUser');
    const errorHandler = require('../../src/middleware/errorHandler');

    StageUser.findById = (id) => ({
      select: () => ({
        lean: async () => (
          id === 'farmer-id-1'
            ? { _id: 'farmer-id-1', username: 'farmer1', stage: 'farmer', isActive: true }
            : id === 'farmer-id-2'
            ? { _id: 'farmer-id-2', username: 'farmer2', stage: 'farmer', isActive: true }
            : null
        ),
      }),
    });
    BatchStock.findOneAndUpdate = async (_f, u) => u;
    Packet.findOneAndUpdate = async () => null;

    const apiRouter = require('../../src/route');
    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    app.use(errorHandler);
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const farmerTok = jwt.sign({ id: 'farmer-id-1', stage: 'farmer', type: 'stage_user' }, TEST_JWT_SECRET, { expiresIn: '1h' });
    const farmer2Tok = jwt.sign({ id: 'farmer-id-2', stage: 'farmer', type: 'stage_user' }, TEST_JWT_SECRET, { expiresIn: '1h' });

    // 3. Invalid Idempotency-Key format rejected with 400
    const badKey = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'IDEMP1', farmer_id: 'farmer1', product_name: 'Turmeric',
      harvest_date: '2026-12-21', gps_coordinates: '16.852400, 74.581500',
      fertilizer: 'Compost', organic_status: 'Organic', quantity_gm: 500,
    }, { Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'bad!' });
    assert.strictEqual(badKey.status, 400);
    assert.strictEqual(badKey.body.code, 'INVALID_IDEMPOTENCY_KEY');
    console.log('PASS [3] Invalid Idempotency-Key rejected with 400');

    // 4. First request succeeds & records COMPLETED with txHash + non-null expiresAt
    const harvestPayload = {
      batch_id: 'IDEMP1', farmer_id: 'farmer1', product_name: 'Turmeric',
      harvest_date: '2026-12-21', gps_coordinates: '16.852400, 74.581500',
      fertilizer: 'Compost', organic_status: 'Organic', quantity_gm: 500,
    };
    const r1 = await request(baseUrl, 'POST', '/api/harvest', harvestPayload, {
      Authorization: `Bearer ${farmerTok}`,
      'Idempotency-Key': 'key-harvest-001',
    });
    assert.strictEqual(r1.status, 200, JSON.stringify(r1.body));
    assert.ok(r1.body.txHash);
    const savedRec = Array.from(store.docs.values())[0];
    assert.strictEqual(savedRec.status, 'COMPLETED');
    assert.strictEqual(savedRec.txHash, r1.body.txHash);
    assert.ok(savedRec.expiresAt instanceof Date);
    console.log('PASS [4] First request executes on-chain and persists COMPLETED + txHash');

    // 5. Identical retry (with different JSON key order) replays EXACT original response (no 2nd tx!)
    const reorderedPayload = {
      quantity_gm: 500, organic_status: 'Organic', fertilizer: 'Compost',
      gps_coordinates: '16.852400, 74.581500', harvest_date: '2026-12-21',
      product_name: 'Turmeric', farmer_id: 'farmer1', batch_id: 'IDEMP1',
    };
    const r2 = await request(baseUrl, 'POST', '/api/harvest', reorderedPayload, {
      Authorization: `Bearer ${farmerTok}`,
      'Idempotency-Key': 'key-harvest-001',
    });
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.headers['idempotent-replayed'], 'true');
    assert.strictEqual(r2.body.txHash, r1.body.txHash);
    console.log('PASS [5] Identical retry replays exact txHash with Idempotent-Replayed: true');

    // 6. Same key with DIFFERENT payload returns 409 IDEMPOTENCY_KEY_REUSED
    const diffPayload = { ...harvestPayload, quantity_gm: 999 };
    const r3 = await request(baseUrl, 'POST', '/api/harvest', diffPayload, {
      Authorization: `Bearer ${farmerTok}`,
      'Idempotency-Key': 'key-harvest-001',
    });
    assert.strictEqual(r3.status, 409);
    assert.strictEqual(r3.body.code, 'IDEMPOTENCY_KEY_REUSED');
    console.log('PASS [6] Same key with different payload rejected with 409 IDEMPOTENCY_KEY_REUSED');

    // 7. Same key string scoped to DIFFERENT actor is isolated and succeeds independently
    const otherActor = await request(baseUrl, 'POST', '/api/harvest', {
      ...harvestPayload, batch_id: 'IDEMP2', farmer_id: 'farmer2',
    }, {
      Authorization: `Bearer ${farmer2Tok}`,
      'Idempotency-Key': 'key-harvest-001',
    });
    assert.strictEqual(otherActor.status, 200, JSON.stringify(otherActor.body));
    assert.notStrictEqual(otherActor.body.txHash, r1.body.txHash);
    console.log('PASS [7] Idempotency keys are strictly scoped per actor identity');

    // 8. Concurrent duplicate requests create ONLY ONE blockchain transaction
    const concPayload = { ...harvestPayload, batch_id: 'IDEMP-CONC', farmer_id: 'farmer1' };
    const [c1, c2, c3] = await Promise.all([
      request(baseUrl, 'POST', '/api/harvest', concPayload, { Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'key-concurrent-001' }),
      request(baseUrl, 'POST', '/api/harvest', concPayload, { Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'key-concurrent-001' }),
      request(baseUrl, 'POST', '/api/harvest', concPayload, { Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'key-concurrent-001' }),
    ]);
    const statuses = [c1.status, c2.status, c3.status].sort();
    assert.strictEqual(statuses.filter((s) => s === 200).length, 1, `Expected exactly 1 success, got ${statuses}`);
    assert.strictEqual(statuses.filter((s) => s === 409).length, 2, `Expected 2 409 conflicts, got ${statuses}`);
    console.log('PASS [8] Concurrent duplicate requests execute exactly 1 on-chain tx');

    // 9. Pre-submit failure transitions to FAILED_PRE_SUBMIT so retry can proceed cleanly
    const spoofed = await request(baseUrl, 'POST', '/api/harvest', {
      ...harvestPayload, batch_id: 'IDEMP-RETRY', farmer_id: 'wrongFarmer',
    }, { Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'key-presubmit-001' });
    assert.strictEqual(spoofed.status, 403);
    const failedRec = Array.from(store.docs.values()).find((d) => d.key === 'key-presubmit-001');
    assert.strictEqual(failedRec.status, 'FAILED_PRE_SUBMIT');
    assert.strictEqual(failedRec.txState, 'NOT_SUBMITTED');
    // Retry with same key & same payload? Note: mismatch rejects with 409; test same payload on transient pre-submit error:
    const fpMatch = computeFingerprint({
      actorId: 'farmer1',
      method: 'POST',
      route: '/api/harvest',
      body: { ...harvestPayload, batch_id: 'IDEMP-PRE-OK', farmer_id: 'farmer1' },
    });
    const manualRec = await IdempotencyRecord.create({
      actorId: 'farmer1', method: 'POST', route: '/api/harvest', key: 'key-reclaim-001',
      fingerprint: fpMatch, status: 'FAILED_PRE_SUBMIT', txState: 'NOT_SUBMITTED', expiresAt: new Date(Date.now() + 60000),
    });
    assert.strictEqual(manualRec.status, 'FAILED_PRE_SUBMIT');
    const reclaimedRes = await request(baseUrl, 'POST', '/api/harvest', {
      ...harvestPayload, batch_id: 'IDEMP-PRE-OK', farmer_id: 'farmer1',
    }, { Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'key-reclaim-001' });
    assert.strictEqual(reclaimedRes.status, 200, JSON.stringify(reclaimedRes.body));
    console.log('PASS [9] Pre-submit failure transitions safely and allows legitimate retry');

    // 10. UNKNOWN tx outcome stays permanently (expiresAt: null) and is NEVER resubmitted
    const unkPayload = { ...harvestPayload, batch_id: 'IDEMP-UNK', farmer_id: 'farmer1' };
    const unkFp = computeFingerprint({ actorId: 'farmer1', method: 'POST', route: '/api/harvest', body: unkPayload });
    const unkTxHash = '0x' + 'd'.repeat(64);
    await IdempotencyRecord.create({
      actorId: 'farmer1', method: 'POST', route: '/api/harvest', key: 'key-unknown-001',
      fingerprint: unkFp, status: 'UNKNOWN', txState: 'UNKNOWN', txHash: unkTxHash, expiresAt: null,
    });
    const unkRetry = await request(baseUrl, 'POST', '/api/harvest', unkPayload, {
      Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'key-unknown-001',
    });
    assert.strictEqual(unkRetry.status, 409);
    assert.strictEqual(unkRetry.body.code, 'IDEMPOTENCY_TX_UNKNOWN');
    assert.strictEqual(unkRetry.body.txHash, unkTxHash);
    assert.strictEqual(await contract.batchExists('IDEMP-UNK'), false, 'UNKNOWN key must NEVER resubmit');
    console.log('PASS [10] UNKNOWN transaction preserves txHash, never auto-expires, never resubmits');

    // 11. Stale/abandoned IN_PROGRESS record refuses blind resubmission
    const stalePayload = { ...harvestPayload, batch_id: 'IDEMP-STALE', farmer_id: 'farmer1' };
    const staleFp = computeFingerprint({ actorId: 'farmer1', method: 'POST', route: '/api/harvest', body: stalePayload });
    const staleDoc = await IdempotencyRecord.create({
      actorId: 'farmer1', method: 'POST', route: '/api/harvest', key: 'key-stale-001',
      fingerprint: staleFp, status: 'IN_PROGRESS', expiresAt: null,
    });
    staleDoc.updatedAt = new Date(Date.now() - 120 * 1000); // older than 30s threshold
    const staleRetry = await request(baseUrl, 'POST', '/api/harvest', stalePayload, {
      Authorization: `Bearer ${farmerTok}`, 'Idempotency-Key': 'key-stale-001',
    });
    assert.strictEqual(staleRetry.status, 409);
    assert.strictEqual(staleRetry.body.code, 'IDEMPOTENCY_IN_PROGRESS_STALE');
    assert.strictEqual(await contract.batchExists('IDEMP-STALE'), false);
    console.log('PASS [11] Abandoned IN_PROGRESS record blocks blind resubmission safely');

    console.log('\nBATCH 2D-1 IDEMPOTENCY SUITE: ALL 11 CHECKS PASSED');
  } finally {
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
    auditStub.restore();
    resetBlockchainCache();
    if (provider) provider.destroy();
    hhNode.kill();
  }
}

main().catch((err) => {
  console.error('BATCH 2D-1 TEST FAILED:', err);
  process.exit(1);
});
