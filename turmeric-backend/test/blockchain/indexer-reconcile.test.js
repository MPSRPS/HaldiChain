const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { ethers } = require('ethers');

const { installAuditStub } = require('../helpers/auditStub');

const TEST_PORT_RPC = 18549;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT_RPC}`;
const TEST_JWT_SECRET = 'isolated-phase2d3-indexer-secret-key-0123456789';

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

function setDotted(obj, key, val) {
  const parts = key.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
}

function matches(doc, filter = {}) {
  for (const [k, v] of Object.entries(filter)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (v.$lte !== undefined && !(doc[k] <= v.$lte)) return false;
      if (v.$gt !== undefined && !(doc[k] > v.$gt)) return false;
      if (v.$in !== undefined && !v.$in.includes(doc[k])) return false;
      continue;
    }
    if (doc[k] !== v) return false;
  }
  return true;
}

function makeCollection(Model, uniqueKeyFn) {
  const docs = [];

  const applyUpdate = (doc, update, isInsert) => {
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k.includes('.')) setDotted(doc, k, v);
        else doc[k] = v;
      }
    }
    if (isInsert && update.$setOnInsert) {
      for (const [k, v] of Object.entries(update.$setOnInsert)) {
        if (k.includes('.')) setDotted(doc, k, v);
        else if (doc[k] === undefined) doc[k] = v;
      }
    }
  };

  Model.findOne = (filter) => ({
    lean: async () => {
      const found = docs.find((d) => matches(d, filter));
      return found ? JSON.parse(JSON.stringify(found)) : null;
    },
  });

  Model.find = (filter = {}) => {
    let sortObj = null;
    const chain = {
      sort(s) { sortObj = s; return chain; },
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
        const fresh = { _id: filter._id || String(new mongoose.Types.ObjectId()), ...filter };
        applyUpdate(fresh, update, true);
        if (uniqueKeyFn) {
          const uk = uniqueKeyFn(fresh);
          if (docs.some((d) => uniqueKeyFn(d) === uk)) {
            const e = new Error('dup'); e.code = 11000; throw e;
          }
        }
        docs.push(fresh);
        return JSON.parse(JSON.stringify(fresh));
      }
      applyUpdate(docs[idx], update, false);
      return JSON.parse(JSON.stringify(docs[idx]));
    };
    const p = exec();
    p.catch = (...a) => exec().catch(...a);
    return p;
  };

  Model.deleteOne = async (filter) => {
    const idx = docs.findIndex((d) => matches(d, filter));
    if (idx !== -1) { docs.splice(idx, 1); return { deletedCount: 1 }; }
    return { deletedCount: 0 };
  };

  Model.deleteMany = async (filter = {}) => {
    let removed = 0;
    for (let i = docs.length - 1; i >= 0; i--) {
      if (matches(docs[i], filter)) { docs.splice(i, 1); removed++; }
    }
    return { deletedCount: removed };
  };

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
  const BatchStock = require('../../src/models/BatchStock');
  const Admin = require('../../src/models/Admin');
  const StageUser = require('../../src/models/StageUser');

  const cursorCol = makeCollection(SyncCursor, (d) => d._id);
  const eventCol = makeCollection(IndexedEvent, (d) => `${d.chainId}|${d.contractAddress}|${d.txHash}|${d.logIndex}`);
  const harvestCol = makeCollection(IndexedHarvest, (d) => `${d.chainId}|${d.contractAddress}|${d.batchId}`);
  const packetCol = makeCollection(IndexedPacket, (d) => `${d.chainId}|${d.contractAddress}|${d.packetId}`);
  const stockCol = makeCollection(BatchStock, (d) => d.batch_id);

  // Fast in-memory AuditLog stubs so tests don't wait 10s on Mongoose buffering
  const auditStub = installAuditStub();

  Admin.findById = (id) => ({ select: () => ({ lean: async () => (id === 'admin-1' ? { _id: 'admin-1', username: 'rootadmin' } : null) }) });
  StageUser.findById = (id) => ({ select: () => ({ lean: async () => (id === 'shop-1' ? { _id: 'shop-1', username: 'shop1', stage: 'shopkeeper', isActive: true } : null) }) });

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

    let getSigner, getContractAsync;
    ({ getSigner, getContractAsync, resetBlockchainCache } = require('../../src/config/blockchain'));
    const { syncOnce } = require('../../src/services/indexer');
    const { runReconciliation, rebuildProjections } = require('../../src/services/reconcile');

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

    const c = await getContractAsync();
    let nonce = await signer.provider.getTransactionCount(signerAddr, 'pending');
    for (const r of ['FARMER_ROLE', 'PROCESSOR_ROLE', 'DISTRIBUTOR_ROLE', 'SUPPLIER_ROLE', 'SHOPKEEPER_ROLE']) {
      const tx = await c.grantRole(await c[r](), signerAddr, { nonce: nonce++ });
      await tx.wait();
    }

    // 1. Mine full lifecycle events on-chain
    await (await c.addHarvest('B1', ['farmer1', 'Sangli Turmeric', 'B1', '2026-12-21', '16.852400, 74.581500', 'Compost', 'Organic', 1000], { nonce: nonce++ })).wait();
    await (await c.setBatchProcessing('B1', ['B1', '16.855000, 74.590000', 'Sri Ram Unit', 550, 325, 'Pass', 'Fine powder', '2026-12-22', '100g', '2027-12-22', 'BOX-P1', 'dist1'], { nonce: nonce++ })).wait();
    const mintReceipt = await (await c.createPackets('B1', 'farmer1', 2, 100, { nonce: nonce++ })).wait();
    const packetIds = [];
    for (const log of mintReceipt.logs) {
      try {
        const parsed = c.interface.parseLog({ topics: log.topics, data: log.data });
        if (parsed?.name === 'PacketRegisteredPlain') packetIds.push(parsed.args.unique_packet_id);
      } catch (_) {}
    }
    await (await c.distributorReceiveBatch(packetIds, ['dist1', '18.520400, 73.856700', 'BOX-P1', '2026-12-23', 'BOX-D1', 'sup1'], { nonce: nonce++ })).wait();
    await (await c.supplierReceiveBatch(packetIds, ['sup1', 'BOX-D1', '19.076000, 72.877700', '2026-12-24', 'shop1', ''], { nonce: nonce++ })).wait();
    await (await c.shopkeeperReceiveBatch(packetIds, ['shop1', '', '19.080000, 72.880000', '2026-12-25'], { nonce: nonce++ })).wait();
    const soldTx = await (await c.markPacketSold(packetIds[0], 'shop1', { nonce: nonce++ })).wait();

    // 1. Initial event backfill
    const sync1 = await syncOnce();
    assert.strictEqual(sync1.ok, true);
    assert.ok(sync1.eventsIndexed >= 9); // 1 harvest + 1 proc + 2 reg + 6 stage + 1 sold = 11
    assert.strictEqual(harvestCol.docs.length, 1);
    assert.strictEqual(packetCol.docs.length, 2);
    const soldDoc = packetCol.docs.find((p) => p.packetId === packetIds[0]);
    assert.strictEqual(soldDoc.isSold, true);
    assert.strictEqual(soldDoc.soldTxHash, soldTx.hash, 'PacketSold must decode real plaintext packet_id & persist txHash!');
    assert.strictEqual(soldDoc.currentStage, 'shopkeeper');
    assert.ok(soldDoc.stageTxHashes.distributor && soldDoc.stageTxHashes.supplier && soldDoc.stageTxHashes.shopkeeper);
    console.log(`PASS [1] Initial backfill indexed ${sync1.eventsIndexed} events including decoded PacketSold txHash`);

    // 2. Incremental sync & duplicate-event idempotency
    const evCountBefore = eventCol.docs.length;
    const sync2 = await syncOnce();
    assert.strictEqual(sync2.eventsIndexed, 0);
    assert.strictEqual(eventCol.docs.length, evCountBefore);
    // Add one new harvest -> only 1 event indexed incrementally
    await (await c.addHarvest('B2', ['farmer2', 'Erode Turmeric', 'B2', '2026-12-26', '11.341000, 77.717200', 'Compost', 'Organic', 500], { nonce: nonce++ })).wait();
    const sync3 = await syncOnce();
    assert.strictEqual(sync3.eventsIndexed, 1);
    assert.strictEqual(harvestCol.docs.length, 2);
    console.log('PASS [2] Incremental sync processes only new blocks with zero duplicate events');

    // 3. Confirmation depth holds back unconfirmed tip block
    process.env.INDEXER_CONFIRMATIONS = '2';
    const b2HarvestCount = eventCol.docs.length;
    await (await c.addHarvest('B3', ['farmer3', 'Salem Turmeric', 'B3', '2026-12-26', '11.664300, 78.146000', 'Compost', 'Organic', 500], { nonce: nonce++ })).wait();
    const syncHeld = await syncOnce();
    assert.strictEqual(syncHeld.eventsIndexed, 0, 'Confirmation depth=2 must hold back fresh tip event');
    assert.strictEqual(eventCol.docs.length, b2HarvestCount);
    // Mine 2 more blocks -> now confirmed and indexed!
    await provider.send('evm_mine', []);
    await provider.send('evm_mine', []);
    const syncReleased = await syncOnce();
    assert.strictEqual(syncReleased.eventsIndexed, 1);
    process.env.INDEXER_CONFIRMATIONS = '0';
    console.log('PASS [3] Confirmation depth holds unconfirmed events until required depth reached');

    // 4. REAL Hardhat EVM reorg test using evm_snapshot + evm_revert + diverging block!
    const snapId = await provider.send('evm_snapshot', []);
    // Branch A: mine B_ORPHAN
    await (await c.addHarvest('B_ORPHAN', ['farmerA', 'Orphan', 'B_ORPHAN', '2026-12-27', '16.850000, 74.580000', 'Compost', 'Organic', 500], { nonce: nonce++ })).wait();
    const syncBranchA = await syncOnce();
    assert.strictEqual(syncBranchA.eventsIndexed, 1);
    assert.ok(harvestCol.docs.some((h) => h.batchId === 'B_ORPHAN'));

    // Revert chain state to snapshot & mine DIFFERENT Branch B tx -> real blockHash divergence!
    await provider.send('evm_revert', [snapId]);
    nonce = await signer.provider.getTransactionCount(signerAddr, 'pending');
    await (await c.addHarvest('B_CANON', ['farmerB', 'Canonical', 'B_CANON', '2026-12-27', '16.850000, 74.580000', 'Compost', 'Organic', 600], { nonce: nonce++ })).wait();
    const syncReorg = await syncOnce();
    assert.ok(['REORG_ROLLED_BACK', 'CHAIN_RESET'].includes(syncReorg.action), `Expected reorg/reset action, got ${syncReorg.action}`);
    assert.ok(!harvestCol.docs.some((h) => h.batchId === 'B_ORPHAN'), 'Orphaned branch A harvest must be rolled back');
    assert.ok(harvestCol.docs.some((h) => h.batchId === 'B_CANON'), 'Canonical branch B harvest must be indexed');
    console.log(`PASS [4] Real EVM reorg (${syncReorg.action}) rolled back B_ORPHAN and indexed B_CANON`);

    // 5. Express API reads prefer indexed projections + include real sold_tx_hash
    const apiRoutes = require('../../src/route');
    const reconcileRoutes = require('../../src/routes/reconcile');
    const errorHandler = require('../../src/middleware/errorHandler');
    const app = express();
    app.use(express.json());
    app.use('/api', apiRoutes);
    app.use('/api/admin', reconcileRoutes);
    app.use(errorHandler);
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const adminTok = jwt.sign({ id: 'admin-1', type: 'admin' }, TEST_JWT_SECRET, { expiresIn: '1h' });
    const shopTok = jwt.sign({ id: 'shop-1', stage: 'shopkeeper', type: 'stage_user' }, TEST_JWT_SECRET, { expiresIn: '1h' });

    const farmersRes = await request(baseUrl, 'GET', '/api/farmers');
    assert.strictEqual(farmersRes.status, 200);
    assert.strictEqual(farmersRes.body.source, 'indexed');
    assert.ok(farmersRes.body.farmers.includes('farmer1') && farmersRes.body.farmers.includes('farmerB'));

    const batchesRes = await request(baseUrl, 'GET', '/api/batches');
    assert.strictEqual(batchesRes.body.source, 'indexed');
    assert.ok(batchesRes.body.batches.includes('B1') && batchesRes.body.batches.includes('B_CANON'));

    const invRes = await request(baseUrl, 'GET', '/api/shopkeeper/batches/B1/packets?status=sold', null, {
      Authorization: `Bearer ${shopTok}`,
    });
    assert.strictEqual(invRes.body.source, 'indexed');
    assert.strictEqual(invRes.body.packets[0].sold_tx_hash, soldTx.hash);
    console.log('PASS [5] Read APIs serve indexed projections with real sold_tx_hash');

    // 6. Clean reconciliation reports inSync: true, 0 discrepancies
    const recClean = await request(baseUrl, 'GET', '/api/admin/reconcile', null, { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(recClean.status, 200, JSON.stringify(recClean.body));
    assert.strictEqual(recClean.body.inSync, true, JSON.stringify(recClean.body.discrepancies));
    assert.strictEqual(recClean.body.summary.totalDiscrepancies, 0);
    console.log('PASS [6] Clean reconciliation reports inSync:true with 0 discrepancies');

    // 7. Inject DB drift -> reconciliation catches missing projection, stale stock, stage mismatch, missing txHash
    harvestCol.docs.splice(harvestCol.docs.findIndex((h) => h.batchId === 'B2'), 1);
    const b1Stock = stockCol.docs.find((s) => s.batch_id === 'B1');
    if (b1Stock) b1Stock.used_gm = 9999;
    const p0 = packetCol.docs.find((p) => p.packetId === packetIds[0]);
    p0.currentStage = 'distributor';
    p0.isSold = false;
    p0.soldTxHash = null;

    const recDrift = await request(baseUrl, 'GET', '/api/admin/reconcile', null, { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(recDrift.body.inSync, false);
    assert.ok(recDrift.body.discrepancies.missingHarvestProjections.includes('B2'));
    assert.ok(recDrift.body.discrepancies.staleBatchStock.some((d) => d.source === 'BatchStock' && d.batchId === 'B1'));
    assert.ok(recDrift.body.discrepancies.stageMismatches.some((d) => d.packetId === packetIds[0]));
    assert.ok(recDrift.body.discrepancies.saleStatusMismatches.some((d) => d.packetId === packetIds[0]));
    assert.ok(recDrift.body.discrepancies.missingTxMetadata.some((d) => d.id === packetIds[0]));
    console.log('PASS [7] Reconciliation detects missing harvest, stale stock, stage/sale drift & missing txHash');

    // 8. Admin-only rebuild requires { confirm: true } and restores 100% inSync idempotently
    assert.strictEqual((await request(baseUrl, 'POST', '/api/admin/reconcile/rebuild', {}, { Authorization: `Bearer ${adminTok}` })).status, 400);
    assert.strictEqual((await request(baseUrl, 'POST', '/api/admin/reconcile/rebuild', { confirm: true }, { Authorization: `Bearer ${shopTok}` })).status, 403);
    const reb1 = await request(baseUrl, 'POST', '/api/admin/reconcile/rebuild', { confirm: true }, { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(reb1.status, 200, JSON.stringify(reb1.body));
    assert.strictEqual(reb1.body.reconciliation.inSync, true);
    const evCountAfterRebuild = eventCol.docs.length;
    // Repeat rebuild -> idempotent!
    const reb2 = await request(baseUrl, 'POST', '/api/admin/reconcile/rebuild', { confirm: true }, { Authorization: `Bearer ${adminTok}` });
    assert.strictEqual(reb2.body.reconciliation.inSync, true);
    assert.strictEqual(eventCol.docs.length, evCountAfterRebuild);
    console.log('PASS [8] Rebuild requires confirm:true, is admin-only, idempotent, and restores inSync:true');

    // 9. Missing contract bytecode marks cursor RESET_REQUIRED & APIs fall back to chain safely
    process.env.CONTRACT_ADDRESS = '0x000000000000000000000000000000000000dEaD';
    resetBlockchainCache();
    const missingSync = await syncOnce();
    assert.strictEqual(missingSync.ok, false);
    assert.strictEqual(missingSync.action, 'MISSING_CONTRACT');
    assert.ok(cursorCol.docs.some((cur) => cur.status === 'RESET_REQUIRED'));
    console.log('PASS [9] Missing contract bytecode flagged as RESET_REQUIRED');

    console.log('\nBATCH 2D-3 INDEXER & RECONCILIATION SUITE: ALL 9 CHECKS PASSED');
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
  console.error('BATCH 2D-3 TEST FAILED:', err);
  process.exit(1);
});
