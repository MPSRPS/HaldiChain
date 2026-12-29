const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { ethers } = require('ethers');

const { installAuditStub } = require('../helpers/auditStub');

// Completely isolated test config — NEVER loads .env or touches production MongoDB
const TEST_PORT_RPC = 18545;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT_RPC}`;
const TEST_JWT_SECRET = 'isolated-test-only-jwt-secret-not-for-prod-123456';
const HARDHAT_LOCAL_TEST_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

function waitForRpc(url, timeoutMs = 60000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.request(
        url,
        { method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res) => {
          res.resume();
          res.on('end', () => resolve());
        }
      );
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          return reject(new Error('Timed out waiting for ephemeral Hardhat RPC'));
        }
        setTimeout(check, 250);
      });
      req.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }));
      req.end();
    };
    check();
  });
}

function request(baseUrl, method, urlPath, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const payload = body ? JSON.stringify(body) : null;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function makeStageToken(stage, id = `${stage}-test-id`) {
  return jwt.sign({ id, stage, type: 'stage_user' }, TEST_JWT_SECRET, { expiresIn: '1h' });
}

async function main() {
  const backendRoot = path.resolve(__dirname, '../..');
  const hhNode = spawn(
    process.execPath,
    [
      path.join(backendRoot, 'node_modules', 'hardhat', 'internal', 'cli', 'cli.js'),
      'node',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(TEST_PORT_RPC),
    ],
    {
      cwd: backendRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HARDHAT_DISABLE_TELEMETRY_PROMPT: 'true' },
    }
  );
  let hhErr = '';
  hhNode.stderr.on('data', (d) => { hhErr += d.toString(); });
  hhNode.stdout.on('data', () => {});

  let server;
  let provider;
  let auditStub;
  let resetBlockchainCache;
  try {
    try {
      await waitForRpc(TEST_RPC_URL);
    } catch (e) {
      if (hhErr) console.error('Hardhat stderr:', hhErr);
      throw e;
    }

    // Deploy Contract v2 cleanly onto isolated ephemeral Hardhat node (disable ethers v6 250ms RPC cache)
    provider = new ethers.JsonRpcProvider(TEST_RPC_URL, undefined, { cacheTimeout: -1 });
    const wallet = new ethers.Wallet(HARDHAT_LOCAL_TEST_PK, provider);
    const artifact = require('../../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json');
    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
    const contract = await factory.deploy(wallet.address);
    await contract.waitForDeployment();
    const contractAddress = await contract.getAddress();

    let nextNonce = parseInt(await provider.send('eth_getTransactionCount', [wallet.address, 'pending']), 16);
    for (const r of ['FARMER_ROLE', 'PROCESSOR_ROLE', 'DISTRIBUTOR_ROLE', 'SUPPLIER_ROLE', 'SHOPKEEPER_ROLE']) {
      const tx = await contract.grantRole(await contract[r](), wallet.address, { nonce: nextNonce++ });
      await tx.wait();
    }

    // Configure isolated environment BEFORE requiring backend modules
    process.env.RPC_URL = TEST_RPC_URL;
    process.env.PRIVATE_KEY = HARDHAT_LOCAL_TEST_PK;
    process.env.CONTRACT_ADDRESS = contractAddress;
    process.env.JWT_SECRET = TEST_JWT_SECRET;

    // Isolate BatchStock, Packet & StageUser models in-memory (NEVER connects to MongoDB Atlas)
    auditStub = installAuditStub();
    ({ resetBlockchainCache } = require('../../src/config/blockchain'));
    const BatchStock = require('../../src/models/BatchStock');
    const Packet = require('../../src/models/Packet');
    const StageUser = require('../../src/models/StageUser');
    const errorHandler = require('../../src/middleware/errorHandler');
    const stageUsersById = new Map([
      ['farmer-test-id', { _id: 'farmer-test-id', username: 'farmer1', stage: 'farmer', isActive: true }],
      ['processing-test-id', { _id: 'processing-test-id', username: 'proc1', stage: 'processing', isActive: true }],
      ['distributor-test-id', { _id: 'distributor-test-id', username: 'dist1', stage: 'distributor', isActive: true }],
      ['supplier-test-id', { _id: 'supplier-test-id', username: 'sup1', stage: 'supplier', isActive: true }],
      ['shopkeeper-test-id', { _id: 'shopkeeper-test-id', username: 'shop1', stage: 'shopkeeper', isActive: true }],
    ]);
    StageUser.findById = (id) => ({
      select: () => ({
        lean: async () => stageUsersById.get(String(id)) || null,
      }),
    });
    let simulateDbFailure = false;
    const stockStore = new Map();
    BatchStock.findOneAndUpdate = async (filter, update) => {
      if (simulateDbFailure) {
        throw new Error('Simulated MongoDB outage after confirmed chain tx');
      }
      stockStore.set(filter.batch_id, { ...update });
      return update;
    };
    Packet.findOneAndUpdate = async () => null;
    Packet.deleteMany = async () => ({ deletedCount: 0 });
    Packet.find = () => ({ select: () => ({ lean: async () => [] }) });

    const apiRouter = require('../../src/route');
    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    app.use(errorHandler);

    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const farmerTok = makeStageToken('farmer', 'farmer-test-id');
    const procTok = makeStageToken('processing', 'processing-test-id');
    const distTok = makeStageToken('distributor', 'distributor-test-id');
    const supTok = makeStageToken('supplier', 'supplier-test-id');
    const shopTok = makeStageToken('shopkeeper', 'shopkeeper-test-id');

    // 1. Deprecated endpoints return 410 Gone
    const dep1 = await request(baseUrl, 'POST', '/api/processing', {}, procTok);
    assert.strictEqual(dep1.status, 410, 'POST /api/processing must return 410');
    const dep2 = await request(baseUrl, 'POST', '/api/packet', {}, procTok);
    assert.strictEqual(dep2.status, 410, 'POST /api/packet must return 410');
    console.log('PASS [1] Deprecated endpoints return 410 Gone');

    // 2. Harvest rejects invalid GPS & zero quantity
    const badGps = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'B001', farmer_id: 'farmer1', product_name: 'Turmeric',
      harvest_date: '2026-12-21', gps_coordinates: '999, 74.5',
      fertilizer: 'Compost', organic_status: 'Organic', quantity_gm: 1000,
    }, farmerTok);
    assert.strictEqual(badGps.status, 400);

    const zeroQty = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'B001', farmer_id: 'farmer1', product_name: 'Turmeric',
      harvest_date: '2026-12-21', gps_coordinates: '16.852400, 74.581500',
      fertilizer: 'Compost', organic_status: 'Organic', quantity_gm: 0,
    }, farmerTok);
    assert.strictEqual(zeroQty.status, 400);
    console.log('PASS [2] Harvest rejects invalid GPS and zero quantity');

    // 3. Valid harvest succeeds & syncs stock
    const h1 = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'B001', farmer_id: 'farmer1', product_name: 'Sangli Turmeric',
      harvest_date: '2026-12-21', gps_coordinates: '16.852400, 74.581500',
      fertilizer: 'Organic Compost', organic_status: 'Organic', quantity_gm: 1000,
    }, farmerTok);
    assert.strictEqual(h1.status, 200, JSON.stringify(h1.body));
    assert.strictEqual(h1.body.dbSynced, true);
    assert.ok(h1.body.txHash);
    assert.ok(stockStore.has('B001'));
    console.log('PASS [3] Harvest recorded on-chain and mirrored to DB');

    // 4. DB failure AFTER confirmed chain tx returns 200 with dbSynced:false + txHash
    simulateDbFailure = true;
    const h2 = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'B002', farmer_id: 'farmer1', product_name: 'Erode Turmeric',
      harvest_date: '2026-12-22', gps_coordinates: '11.341000, 77.717200',
      fertilizer: 'Vermicompost', organic_status: 'Organic', quantity_gm: 500,
    }, farmerTok);
    simulateDbFailure = false;
    assert.strictEqual(h2.status, 200, 'Confirmed chain tx must not return 500 on DB failure');
    assert.strictEqual(h2.body.dbSynced, false);
    assert.ok(h2.body.txHash);
    assert.ok(h2.body.warning);
    console.log('PASS [4] Confirmed chain tx survives DB outage with dbSynced:false + warning');

    // 5. Decimal lab values (5.5% moisture, 3.25% curcumin) create packets cleanly
    const baseProcessing = {
      packet_size_gm: 100,
      count: 2,
      processing_gps: '16.855000, 74.590000',
      grinding_facility_name: 'Sri Ram Unit',
      moisture_content: 5.5,
      curcumin_content: 3.25,
      heavy_metals: 'Pass',
      physical_properties: 'Fine yellow powder',
      packaging_date: '2026-12-23',
      expiry_date: '2027-12-23',
      sending_box_code: 'BOX-P1',
      distributor_id: 'dist1',
    };
    const cp1 = await request(baseUrl, 'POST', '/api/batches/B001/create-packets', baseProcessing, procTok);
    assert.strictEqual(cp1.status, 200, JSON.stringify(cp1.body));
    assert.strictEqual(cp1.body.packetIds.length, 2);
    assert.ok(cp1.body.processingTxHash);
    console.log('PASS [5] Decimal lab values (5.5, 3.25) converted to bps and minted 2 packets');

    // 6. Conflicting immutable processing data returns 409 Conflict
    const conflict = await request(baseUrl, 'POST', '/api/batches/B001/create-packets', {
      ...baseProcessing,
      count: 1,
      moisture_content: 8.5,
    }, procTok);
    assert.strictEqual(conflict.status, 409, JSON.stringify(conflict.body));
    assert.ok(conflict.body.conflictingFields.includes('moisture_content'));
    console.log('PASS [6] Conflicting batch processing rejected with 409 Conflict');

    // 7. Identical processing data mints additional packet from remaining on-chain stock
    const cp2 = await request(baseUrl, 'POST', '/api/batches/B001/create-packets', {
      ...baseProcessing,
      count: 1,
    }, procTok);
    assert.strictEqual(cp2.status, 200, JSON.stringify(cp2.body));
    const bInfo = await request(baseUrl, 'GET', '/api/batches/B001/info?packet_size_gm=100');
    assert.strictEqual(bInfo.status, 200);
    assert.strictEqual(bInfo.body.remainingGm, 620); // 920 - 300
    assert.strictEqual(bInfo.body.maxPackets, 6);
    console.log('PASS [7] Identical processing mints extra packet & authoritative on-chain stock matches (620g)');

    // 8. Atomic batch receive rejects > 100 packets before sending tx
    const over100 = await request(baseUrl, 'POST', '/api/distributor/receive', {
      batch_id: 'B001', count: 101, distributor_id: 'dist1',
      gps_coordinates: '18.520400, 73.856700', received_box_code: 'BOX-P1',
      dispatch_date: '2026-12-24', sending_box_code: 'BOX-D1', supplier_id: 'sup1',
    }, distTok);
    assert.strictEqual(over100.status, 400);
    assert.match(over100.body.error, /100/);
    console.log('PASS [8] Atomic batch receive rejects count > 100 without splitting');

    // 9. Atomic handoffs: distributor -> supplier -> shopkeeper (1 tx each)
    const dRes = await request(baseUrl, 'POST', '/api/distributor/receive', {
      batch_id: 'B001', count: 3, distributor_id: 'dist1',
      gps_coordinates: '18.520400, 73.856700', received_box_code: 'BOX-P1',
      dispatch_date: '2026-12-24', sending_box_code: 'BOX-D1', supplier_id: 'sup1',
    }, distTok);
    assert.strictEqual(dRes.status, 200, JSON.stringify(dRes.body));
    assert.ok(dRes.body.txHash);

    const sRes = await request(baseUrl, 'POST', '/api/supplier/receive', {
      batch_id: 'B001', count: 3, supplier_id: 'sup1',
      received_box_code: 'BOX-D1', gps_coordinates: '19.076000, 72.877700',
      receipt_date: '2026-12-25', shopkeeper_id: 'shop1',
    }, supTok);
    assert.strictEqual(sRes.status, 200, JSON.stringify(sRes.body));
    assert.ok(sRes.body.txHash);

    const shRes = await request(baseUrl, 'POST', '/api/shopkeeper/receive', {
      batch_id: 'B001', count: 3, shopkeeper_id: 'shop1',
      gps_coordinates: '19.080000, 72.880000', date_received: '2026-12-26',
    }, shopTok);
    assert.strictEqual(shRes.status, 200, JSON.stringify(shRes.body));
    assert.ok(shRes.body.txHash);
    console.log('PASS [9] Full atomic batch handoffs succeeded (1 tx per stage)');

    // 10. Shopkeeper mark-sold + journey verification (404 + sold status + decoded bps)
    const targetPid = shRes.body.packetIds[0];
    const notFound = await request(baseUrl, 'GET', '/api/journey/DOES-NOT-EXIST');
    assert.strictEqual(notFound.status, 404);

    const soldRes = await request(baseUrl, 'POST', `/api/shopkeeper/packets/${encodeURIComponent(targetPid)}/mark-sold`, {
      shopkeeper_id: 'shop1',
    }, shopTok);
    assert.strictEqual(soldRes.status, 200, JSON.stringify(soldRes.body));
    assert.ok(soldRes.body.sold_at);

    const journey = await request(baseUrl, 'GET', `/api/journey/${encodeURIComponent(targetPid)}`);
    assert.strictEqual(journey.status, 200, JSON.stringify(journey.body));
    assert.strictEqual(journey.body.processing.moisture_content, 5.5);
    assert.strictEqual(journey.body.processing.curcumin_content, 3.25);
    assert.strictEqual(journey.body.processing.moisture_content_bps, 550);
    assert.strictEqual(journey.body.processing.curcumin_content_bps, 325);
    assert.strictEqual(journey.body.packet.is_sold, true);
    assert.ok(journey.body.packet.sold_at);
    assert.strictEqual(journey.body.sale.is_sold, true);
    assert.strictEqual(journey.body.sale.shopkeeper_id, 'shop1');
    console.log('PASS [10] Journey returns 404 on unknown ID, decoded 5.5/3.25, and on-chain sold_at');

    // 11. Shopkeeper inventory shows persisted on-chain sold_at
    const inv = await request(baseUrl, 'GET', '/api/shopkeeper/batches/B001/packets?status=sold', null, shopTok);
    assert.strictEqual(inv.status, 200);
    assert.strictEqual(inv.body.counts.total, 3);
    assert.strictEqual(inv.body.counts.sold, 1);
    assert.strictEqual(inv.body.counts.unsold, 2);
    assert.ok(inv.body.packets[0].sold_at);
    console.log('PASS [11] Shopkeeper inventory reflects on-chain sold status and timestamp');

    // 12. Verify getAllFarmersAndBatches uses v2 5-arg HarvestRecorded event
    const farmers = await request(baseUrl, 'GET', '/api/farmers');
    assert.strictEqual(farmers.status, 200);
    assert.ok(farmers.body.farmers.includes('farmer1'));
    console.log('PASS [12] Event-based farmer discovery works with v2 HarvestRecorded');

    console.log('\nPHASE 2A INTEGRATION SUITE: ALL 12 CHECKS PASSED');
  } finally {
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
    if (auditStub) auditStub.restore();
    if (resetBlockchainCache) resetBlockchainCache();
    if (provider) provider.destroy();
    hhNode.kill();
  }
}

main().catch((err) => {
  console.error('INTEGRATION TEST FAILED:', err);
  process.exit(1);
});
