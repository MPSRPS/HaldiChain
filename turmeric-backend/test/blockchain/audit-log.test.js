const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { ethers } = require('ethers');

const TEST_PORT_RPC = 18548;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT_RPC}`;
const TEST_JWT_SECRET = 'isolated-phase2d2-audit-log-secret-key-9876543210';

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

function makeInMemoryAuditStore(AuditLog, AuditChainState) {
  let stateDoc = null;
  const logs = [];
  let failWrites = false;

  AuditChainState.findOne = (q) => ({
    lean: async () => (stateDoc && stateDoc._id === q._id ? { ...stateDoc } : null),
  });
  AuditChainState.create = async (data) => {
    if (failWrites) throw new Error('Simulated AuditLog DB outage');
    if (stateDoc && stateDoc._id === data._id) {
      const e = new Error('dup'); e.code = 11000; throw e;
    }
    stateDoc = { ...data };
    return { ...stateDoc };
  };
  AuditChainState.findOneAndUpdate = async (filter, update) => {
    if (failWrites) throw new Error('Simulated AuditLog DB outage');
    if (!stateDoc || stateDoc._id !== filter._id) return null;
    if (filter.sequence !== undefined && stateDoc.sequence !== filter.sequence) return null;
    if (filter.lastHash !== undefined && stateDoc.lastHash !== filter.lastHash) return null;
    Object.assign(stateDoc, update.$set);
    return { ...stateDoc };
  };

  AuditLog.create = async (data) => {
    if (failWrites) throw new Error('Simulated AuditLog DB outage');
    const instance = new AuditLog(data);
    await instance.validate();
    if (logs.some((l) => l.sequence === data.sequence || l.entryHash === data.entryHash)) {
      const e = new Error('dup'); e.code = 11000; throw e;
    }
    const stored = { _id: String(new mongoose.Types.ObjectId()), ...data };
    logs.push(stored);
    return stored;
  };

  const matchFilter = (doc, filter = {}) => {
    for (const [k, v] of Object.entries(filter)) {
      if (k === 'timestamp' && v && typeof v === 'object') {
        const t = new Date(doc.timestamp).getTime();
        if (v.$gte && t < new Date(v.$gte).getTime()) return false;
        if (v.$lte && t > new Date(v.$lte).getTime()) return false;
        continue;
      }
      if (doc[k] !== v) return false;
    }
    return true;
  };

  AuditLog.find = (filter = {}) => {
    let sortObj = null;
    let skipN = 0;
    let limitN = null;
    const chain = {
      sort(s) { sortObj = s; return chain; },
      skip(n) { skipN = n; return chain; },
      limit(n) { limitN = n; return chain; },
      async lean() {
        let out = logs.filter((d) => matchFilter(d, filter));
        if (sortObj && sortObj.sequence !== undefined) {
          const dir = sortObj.sequence;
          out = out.slice().sort((a, b) => (a.sequence - b.sequence) * dir);
        }
        if (skipN) out = out.slice(skipN);
        if (limitN != null) out = out.slice(0, limitN);
        return out.map((d) => ({ ...d }));
      },
    };
    return chain;
  };
  AuditLog.countDocuments = async (filter = {}) => logs.filter((d) => matchFilter(d, filter)).length;

  return {
    logs,
    getState: () => stateDoc,
    setFailWrites: (v) => { failWrites = v; },
    reset: () => { stateDoc = null; logs.length = 0; failWrites = false; },
  };
}

async function main() {
  const backendRoot = path.resolve(__dirname, '../..');
  process.env.RPC_URL = TEST_RPC_URL;
  process.env.SIGNER_PROVIDER = 'hardhat';
  delete process.env.PRIVATE_KEY;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  const { AuditLog, AuditChainState, BLOCKED_MUTATION_OPS } = require('../../src/models/AuditLog');
  const { sanitizeMetadata, appendAuditLog, verifyAuditChain } = require('../../src/services/auditService');

  // 1. Sensitive field sanitization
  const clean = sanitizeMetadata({
    batchId: 'B001',
    password: 'should-never-appear',
    nested: {
      jwtToken: 'secret-tok',
      privateKey: '0xdeadbeef',
      mongodb_uri: 'mongodb+srv://u:p@host/db',
      rpcUrl: 'https://eth-sepolia.example/key',
      safeField: 'kept',
    },
    note: 'Authorization Bearer abc.def.ghi leaked',
    rawJwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjEyMzQ1In0.signaturepart1234',
  });
  const serialized = JSON.stringify(clean);
  assert.ok(!serialized.includes('should-never-appear'));
  assert.ok(!serialized.includes('secret-tok'));
  assert.ok(!serialized.includes('0xdeadbeef'));
  assert.ok(!serialized.includes('mongodb+srv://'));
  assert.ok(!serialized.includes('eth-sepolia.example'));
  assert.ok(!serialized.includes('abc.def.ghi'));
  assert.ok(!serialized.includes('signaturepart1234'));
  assert.strictEqual(clean.batchId, 'B001');
  assert.strictEqual(clean.nested.safeField, 'kept');
  console.log('PASS [1] Strict sanitizer redacts passwords, JWTs, keys, URIs, and Bearer strings');

  // 2. Append-only Mongoose pre-hooks block all mutation/delete ops
  for (const op of BLOCKED_MUTATION_OPS) {
    assert.throws(
      () => AuditLog.schema.s.hooks.execPreSync(op, AuditLog.find({})),
      /append-only/
    );
  }
  console.log(`PASS [2] Append-only pre-hooks block all ${BLOCKED_MUTATION_OPS.length} mutation/delete ops`);

  const store = makeInMemoryAuditStore(AuditLog, AuditChainState);

  // 3. 10 concurrent audit writes produce a strictly linear, gap-free, valid hash chain
  const writes = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      appendAuditLog({
        actorId: idx % 2 === 0 ? 'farmer1' : 'admin1',
        actorRole: idx % 2 === 0 ? 'farmer' : 'admin',
        action: `TEST_ACTION_${idx}`,
        resourceType: 'batch',
        resourceId: `B${idx}`,
        outcome: 'SUCCESS',
        requestId: `req-${idx}`,
      })
    )
  );
  assert.strictEqual(writes.length, 10);
  const seqs = store.logs.map((l) => l.sequence).sort((a, b) => a - b);
  assert.deepStrictEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const vOk = await verifyAuditChain();
  assert.strictEqual(vOk.valid, true);
  assert.strictEqual(vOk.totalChecked, 10);
  console.log('PASS [3] 10 concurrent audit writes form a valid, gap-free SHA-256 hash chain');

  // 4. Detect modified record tampering
  const origResourceId = store.logs[4].resourceId;
  store.logs[4].resourceId = 'TAMPERED-ID';
  const vTampered = await verifyAuditChain();
  assert.strictEqual(vTampered.valid, false);
  assert.strictEqual(vTampered.brokenAtSequence, store.logs[4].sequence);
  assert.match(vTampered.reason, /Tampered payload/i);
  store.logs[4].resourceId = origResourceId;
  assert.strictEqual((await verifyAuditChain()).valid, true);
  console.log('PASS [4] Tampered audit record detected at exact sequence number');

  // 5. Detect deleted/missing entry
  const removed = store.logs.splice(2, 1)[0];
  const vDeleted = await verifyAuditChain();
  assert.strictEqual(vDeleted.valid, false);
  assert.match(vDeleted.reason, /Missing or out-of-order/i);
  store.logs.splice(2, 0, removed);
  assert.strictEqual((await verifyAuditChain()).valid, true);
  console.log('PASS [5] Deleted/missing audit entry detected accurately');

  // Reset store for live Hardhat + Express API checks
  store.reset();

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
    const txRole = await contract.grantRole(await contract.FARMER_ROLE(), signerAddr);
    await txRole.wait();

    // Stub Admin, StageUser, BatchStock in-memory (no MongoDB Atlas)
    const Admin = require('../../src/models/Admin');
    const StageUser = require('../../src/models/StageUser');
    const BatchStock = require('../../src/models/BatchStock');
    Admin.findById = (id) => ({
      select: () => ({
        lean: async () => (id === 'admin-1' ? { _id: 'admin-1', username: 'rootadmin' } : null),
      }),
    });
    StageUser.findById = (id) => ({
      select: () => ({
        lean: async () => (id === 'farmer-1' ? { _id: 'farmer-1', username: 'farmer1', stage: 'farmer', isActive: true } : null),
      }),
    });
    BatchStock.findOneAndUpdate = async (_f, u) => u;

    const requestIdMiddleware = require('../../src/middleware/requestId');
    const auditRoutes = require('../../src/routes/audit');
    const apiRoutes = require('../../src/route');
    const errorHandler = require('../../src/middleware/errorHandler');

    const app = express();
    app.use(requestIdMiddleware);
    app.use(express.json());
    app.use('/api', apiRoutes);
    app.use('/api/admin', auditRoutes);
    app.use(errorHandler);
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const adminTok = jwt.sign({ id: 'admin-1', type: 'admin' }, TEST_JWT_SECRET, { expiresIn: '1h' });
    const farmerTok = jwt.sign({ id: 'farmer-1', stage: 'farmer', type: 'stage_user' }, TEST_JWT_SECRET, { expiresIn: '1h' });

    // 6. Unauthorized audit access blocked (401 unauth, 403 stage user) + no DELETE route
    assert.strictEqual((await request(baseUrl, 'GET', '/api/admin/audit-logs')).status, 401);
    assert.strictEqual((await request(baseUrl, 'GET', '/api/admin/audit-logs', null, { Authorization: `Bearer ${farmerTok}` })).status, 403);
    assert.strictEqual((await request(baseUrl, 'GET', '/api/admin/audit-logs/verify', null, { Authorization: `Bearer ${farmerTok}` })).status, 403);
    assert.strictEqual((await request(baseUrl, 'DELETE', '/api/admin/audit-logs/1', null, { Authorization: `Bearer ${adminTok}` })).status, 404);
    console.log('PASS [6] Audit APIs restricted to Admin only; no mutation/delete routes exist');

    // 7. Confirmed harvest writes audit log with txHash & X-Request-Id correlation ID
    const hRes = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'AUD1', farmer_id: 'farmer1', product_name: 'Turmeric',
      harvest_date: '2026-12-21', gps_coordinates: '16.852400, 74.581500',
      fertilizer: 'Compost', organic_status: 'Organic', quantity_gm: 500,
    }, { Authorization: `Bearer ${farmerTok}`, 'X-Request-Id': 'corr-harvest-001' });
    assert.strictEqual(hRes.status, 200, JSON.stringify(hRes.body));
    assert.strictEqual(hRes.body.auditLogged, true);
    assert.strictEqual(hRes.headers['x-request-id'], 'corr-harvest-001');

    // Query & filter via admin API
    const logsRes = await request(baseUrl, 'GET', '/api/admin/audit-logs?actorId=farmer1&action=HARVEST_RECORDED&page=1&limit=10', null, {
      Authorization: `Bearer ${adminTok}`,
    });
    assert.strictEqual(logsRes.status, 200);
    assert.strictEqual(logsRes.body.pagination.total, 1);
    assert.strictEqual(logsRes.body.items[0].txHash, hRes.body.txHash);
    assert.strictEqual(logsRes.body.items[0].requestId, 'corr-harvest-001');
    assert.strictEqual(logsRes.body.items[0].actorRole, 'farmer');
    const verifyRes = await request(baseUrl, 'GET', '/api/admin/audit-logs/verify', null, { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(verifyRes.status, 200);
    assert.strictEqual(verifyRes.body.valid, true);
    console.log('PASS [7] Harvest records verified audit log with txHash, correlation ID, filter & chain verify');

    // 8. Audit write failure AFTER confirmed blockchain tx NEVER reports tx as failed
    store.setFailWrites(true);
    const hFailAudit = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'AUD2', farmer_id: 'farmer1', product_name: 'Turmeric',
      harvest_date: '2026-12-22', gps_coordinates: '16.852400, 74.581500',
      fertilizer: 'Compost', organic_status: 'Organic', quantity_gm: 600,
    }, { Authorization: `Bearer ${farmerTok}` });
    store.setFailWrites(false);
    assert.strictEqual(hFailAudit.status, 200, 'Confirmed chain tx must stay 200 even if AuditLog fails');
    assert.ok(hFailAudit.body.txHash);
    assert.strictEqual(hFailAudit.body.auditLogged, false);
    assert.strictEqual(await contract.batchExists('AUD2'), true);
    console.log('PASS [8] AuditLog outage after confirmed tx keeps HTTP 200 + txHash + auditLogged:false');

    console.log('\nBATCH 2D-2 AUDIT LOG SUITE: ALL 8 CHECKS PASSED');
  } finally {
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
    try { require('../../src/config/blockchain').resetBlockchainCache(); } catch (_) {}
    if (provider) provider.destroy();
    hhNode.kill();
  }
}

main().catch((err) => {
  console.error('BATCH 2D-2 TEST FAILED:', err);
  process.exit(1);
});
