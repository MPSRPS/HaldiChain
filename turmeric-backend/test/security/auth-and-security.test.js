const assert = require('assert');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const { installAuditStub } = require('../helpers/auditStub');

// Completely isolated security test config — NEVER loads .env or touches MongoDB Atlas
const STRONG_SECRET = 'isolated-phase2b-security-test-secret-key-9876543210';
process.env.JWT_SECRET = STRONG_SECRET;
process.env.AUTH_RATE_LIMIT_MAX = '5'; // Low threshold to verify 429 cleanly
process.env.AUTH_RATE_LIMIT_WINDOW_MS = '60000';
process.env.ALLOWED_ORIGINS = 'https://allowed.example.com';

const { getJwtSecret, validateRuntimeEnv } = require('../../src/config/env');
const Admin = require('../../src/models/Admin');
const StageUser = require('../../src/models/StageUser');
const contractService = require('../../src/services/contractService');
const blockchain = require('../../src/config/blockchain');
const errorHandler = require('../../src/middleware/errorHandler');

function request(baseUrl, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    const hdrs = { 'Content-Type': 'application/json', ...headers };
    const payload = body != null ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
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

async function main() {
  // 1. Env validation: missing/weak JWT secret fails safely
  const savedSecret = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  assert.throws(() => getJwtSecret(), /JWT_SECRET/);
  process.env.JWT_SECRET = 'too-short';
  assert.throws(() => getJwtSecret(), /at least 32/);
  assert.throws(() => validateRuntimeEnv(), /Startup configuration check failed/);
  process.env.JWT_SECRET = 'your-secret-key';
  process.env.NODE_ENV = 'production';
  assert.throws(() => getJwtSecret(), /at least 32/);
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = STRONG_SECRET;
  console.log('PASS [1] Missing/weak JWT_SECRET fails fast with no hardcoded fallback');

  // In-memory Admin & StageUser repositories (zero Atlas connection)
  const admins = new Map();
  const stageUsers = new Map();
  const makeAdminDoc = (data) => {
    const id = new mongoose.Types.ObjectId().toString();
    const doc = {
      _id: id,
      username: data.username,
      passwordHash: null,
      async save() {
        this.passwordHash = await bcrypt.hash(data.password, 6);
        admins.set(id, this);
        return this;
      },
      async comparePassword(pw) {
        return bcrypt.compare(pw, this.passwordHash);
      },
    };
    return doc;
  };
  const makeStageDoc = (data) => {
    const id = new mongoose.Types.ObjectId().toString();
    const doc = {
      _id: id,
      username: data.username,
      stage: data.stage,
      isActive: true,
      createdBy: data.createdBy,
      passwordHash: null,
      async save() {
        this.passwordHash = await bcrypt.hash(data.password, 6);
        stageUsers.set(id, this);
        return this;
      },
      async comparePassword(pw) {
        return bcrypt.compare(pw, this.passwordHash);
      },
    };
    return doc;
  };

  Admin.countDocuments = async () => admins.size;
  Admin.findOne = (q) => {
    const found = Array.from(admins.values()).find((a) => a.username === q.username) || null;
    if (found) found.lean = async () => found;
    return found || { lean: async () => null };
  };
  Admin.findById = (id) => ({
    select: () => ({ lean: async () => admins.get(String(id)) || null }),
  });
  // Intercept constructor
  const authRouterPath = require.resolve('../../src/routes/auth');
  const stageAuthRouterPath = require.resolve('../../src/routes/stageAuth');

  // Patch model prototypes cleanly for constructor usage
  const auditStub = installAuditStub();
  const origAdminSave = Admin.prototype.save;
  const origStageSave = StageUser.prototype.save;
  Admin.prototype.save = async function () {
    const hash = await bcrypt.hash(this.password, 6);
    const id = String(this._id || new mongoose.Types.ObjectId());
    this._id = id;
    const saved = {
      _id: id,
      username: this.username,
      passwordHash: hash,
      comparePassword: (pw) => bcrypt.compare(pw, hash),
    };
    admins.set(id, saved);
    return saved;
  };
  StageUser.prototype.save = async function () {
    const hash = await bcrypt.hash(this.password, 6);
    const id = String(this._id || new mongoose.Types.ObjectId());
    this._id = id;
    const saved = {
      _id: id,
      username: this.username,
      stage: this.stage,
      isActive: this.isActive !== false,
      createdBy: this.createdBy,
      passwordHash: hash,
      comparePassword: (pw) => bcrypt.compare(pw, hash),
    };
    stageUsers.set(id, saved);
    return saved;
  };
  StageUser.findOne = (q) => {
    const match = Array.from(stageUsers.values()).find((u) => {
      if (q.username && u.username !== q.username) return false;
      if (q.stage && u.stage !== q.stage) return false;
      if (q.isActive !== undefined && u.isActive !== q.isActive) return false;
      return true;
    }) || null;
    if (match) match.lean = async () => match;
    return match || { lean: async () => null };
  };
  StageUser.findById = (id) => ({
    select: () => ({ lean: async () => stageUsers.get(String(id)) || null }),
  });
  StageUser.findByIdAndDelete = (id) => {
    const existed = stageUsers.get(String(id)) || null;
    stageUsers.delete(String(id));
    return {
      catch: async () => existed,
      lean: async () => existed,
      then: (res, rej) => Promise.resolve(existed).then(res, rej),
    };
  };
  StageUser.find = () => ({
    select: () => ({
      populate: () => ({
        sort: () => ({ lean: async () => Array.from(stageUsers.values()) }),
      }),
    }),
  });

  // Stub blockchain signer/role calls for pure auth/rollback unit tests
  let mockSignerHasRole = true;
  let mockGrantShouldFail = false;
  blockchain.getContract = () => ({
    FARMER_ROLE: () => '0x' + '1'.repeat(64),
    PROCESSOR_ROLE: () => '0x' + '2'.repeat(64),
    DISTRIBUTOR_ROLE: () => '0x' + '3'.repeat(64),
    SUPPLIER_ROLE: () => '0x' + '4'.repeat(64),
    SHOPKEEPER_ROLE: () => '0x' + '5'.repeat(64),
  });
  blockchain.getContractAsync = async () => blockchain.getContract();
  blockchain.getWallet = () => ({ address: '0x000000000000000000000000000000000000dEaD' });
  blockchain.getSigner = async () => ({
    address: '0x000000000000000000000000000000000000dEaD',
    getAddress: async () => '0x000000000000000000000000000000000000dEaD',
  });
  contractService.hasRole = async () => mockSignerHasRole;
  contractService.grantRole = async () => {
    if (mockGrantShouldFail) throw new Error('Simulated on-chain grantRole revert');
    return { wait: async () => ({ hash: '0x' + 'a'.repeat(64) }) };
  };

  delete require.cache[authRouterPath];
  delete require.cache[stageAuthRouterPath];
  const authRoutes = require('../../src/routes/auth');
  const stageAuthRoutes = require('../../src/routes/stageAuth');
  const apiRoutes = require('../../src/route');

  const app = express();
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use('/api/auth', authRoutes);
  app.use('/api/stage', stageAuthRoutes);
  app.use('/api', apiRoutes);
  app.use(errorHandler);

  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 2. First-admin bootstrap succeeds when 0 admins exist
    const bs0 = await request(baseUrl, 'GET', '/api/auth/bootstrap-status');
    assert.strictEqual(bs0.body.initialized, false);
    const boot = await request(baseUrl, 'POST', '/api/auth/register', {
      username: 'rootadmin',
      password: 'StrongPassword#1',
    });
    assert.strictEqual(boot.status, 201, JSON.stringify(boot.body));
    const adminToken = boot.body.token;
    assert.ok(adminToken);
    assert.ok(boot.headers['x-content-type-options'] === 'nosniff', 'Helmet header missing');
    console.log('PASS [2] First-admin bootstrap succeeds + Helmet security headers active');

    // 3. Unauthorized subsequent admin registration blocked with 401
    const unauthReg = await request(baseUrl, 'POST', '/api/auth/register', {
      username: 'attacker',
      password: 'StrongPassword#2',
    });
    assert.strictEqual(unauthReg.status, 401, JSON.stringify(unauthReg.body));
    console.log('PASS [3] Unauthorized subsequent POST /api/auth/register blocked with 401');

    // 4. Authenticated admin can register a second admin; wrong password fails login
    const secondAdmin = await request(baseUrl, 'POST', '/api/auth/register', {
      username: 'admin2',
      password: 'StrongPassword#3',
    }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(secondAdmin.status, 201, JSON.stringify(secondAdmin.body));
    const badLogin = await request(baseUrl, 'POST', '/api/auth/login', {
      username: 'rootadmin',
      password: 'WrongPassword!',
    });
    assert.strictEqual(badLogin.status, 401);
    console.log('PASS [4] Authenticated admin registration allowed; wrong password returns 401');

    // 5. Invalid/weak Zod payload rejected with clean 400
    const badPayload = await request(baseUrl, 'POST', '/api/stage/create', {
      username: 'a',
      password: '123',
      stage: 'invalid_stage',
    }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(badPayload.status, 400);
    assert.strictEqual(badPayload.body.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(badPayload.body.details));
    console.log('PASS [5] Invalid payload rejected by Zod with structured 400');

    // 6. Stage-user creation fails cleanly with ZERO orphan when custodial signer lacks role
    mockSignerHasRole = false;
    const noRoleCreate = await request(baseUrl, 'POST', '/api/stage/create', {
      username: 'orphanfarmer',
      password: 'StrongPassword#4',
      stage: 'farmer',
    }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(noRoleCreate.status, 400);
    assert.strictEqual(noRoleCreate.body.code, 'MISSING_ONCHAIN_ROLE');
    assert.strictEqual(stageUsers.size, 0, 'Must NOT leave orphaned DB user');
    console.log('PASS [6] Missing on-chain role blocks stage-user creation with zero orphan');

    // 7. Stage-user creation rolls back DB user if explicit wallet grantRole fails
    mockSignerHasRole = false;
    mockGrantShouldFail = true;
    const rollbackCreate = await request(baseUrl, 'POST', '/api/stage/create', {
      username: 'rollbackfarmer',
      password: 'StrongPassword#5',
      stage: 'farmer',
      walletAddress: '0x000000000000000000000000000000000000bEEF',
    }, { Authorization: `Bearer ${adminToken}` });
    mockGrantShouldFail = false;
    mockSignerHasRole = true;
    assert.strictEqual(rollbackCreate.status, 502);
    assert.strictEqual(rollbackCreate.body.code, 'ROLE_GRANT_FAILED');
    assert.strictEqual(stageUsers.size, 0, 'Must roll back orphaned DB user on grant failure');
    console.log('PASS [7] On-chain grant failure rolls back stage user cleanly (zero orphan)');

    // 8. Valid custodial stage-user creation succeeds without ACCOUNT_ADDRESS env var
    const farmerCreate = await request(baseUrl, 'POST', '/api/stage/create', {
      username: 'farmer1',
      password: 'StrongPassword#6',
      stage: 'farmer',
    }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(farmerCreate.status, 201, JSON.stringify(farmerCreate.body));
    const farmerId = farmerCreate.body.stageUser.id;
    const farmerToken = jwt.sign({ id: farmerId, stage: 'farmer', type: 'stage_user' }, STRONG_SECRET, { expiresIn: '1h' });
    console.log('PASS [8] Custodial stage-user creation succeeds without ACCOUNT_ADDRESS');

    // 9. Expired & invalid JWT return 401 (including GET /api/stage/me!)
    const expiredTok = jwt.sign({ id: farmerId, stage: 'farmer', type: 'stage_user' }, STRONG_SECRET, { expiresIn: -10 });
    const expMe = await request(baseUrl, 'GET', '/api/stage/me', null, { Authorization: `Bearer ${expiredTok}` });
    assert.strictEqual(expMe.status, 401, 'Expired JWT must return 401 not 500');
    const badMe = await request(baseUrl, 'GET', '/api/stage/me', null, { Authorization: 'Bearer not.a.jwt' });
    assert.strictEqual(badMe.status, 401);
    console.log('PASS [9] Expired and invalid JWTs return 401 (never 500)');

    // 10. Cross-role access blocked (stage token on admin route; farmer on processing route)
    const stageOnAdmin = await request(baseUrl, 'GET', '/api/stage/all', null, { Authorization: `Bearer ${farmerToken}` });
    assert.strictEqual(stageOnAdmin.status, 403);
    const stageOnAdminReg = await request(baseUrl, 'POST', '/api/auth/register', {
      username: 'sneakyadmin',
      password: 'StrongPassword#9',
    }, { Authorization: `Bearer ${farmerToken}` });
    assert.strictEqual(stageOnAdminReg.status, 403);
    const farmerOnProc = await request(baseUrl, 'POST', '/api/batches/B1/create-packets', {}, { Authorization: `Bearer ${farmerToken}` });
    assert.strictEqual(farmerOnProc.status, 403);
    console.log('PASS [10] Cross-role access attempts rejected with 403');

    // 11. Actor-ID spoofing blocked (farmer1 claiming farmer_id="farmer2")
    const spoofHarvest = await request(baseUrl, 'POST', '/api/harvest', {
      batch_id: 'B099',
      farmer_id: 'farmer2',
      product_name: 'Turmeric',
      harvest_date: '2026-12-21',
      gps_coordinates: '16.852400, 74.581500',
      fertilizer: 'Compost',
      organic_status: 'Organic',
      quantity_gm: 500,
    }, { Authorization: `Bearer ${farmerToken}` });
    assert.strictEqual(spoofHarvest.status, 403, JSON.stringify(spoofHarvest.body));
    assert.match(spoofHarvest.body.error, /actor identity mismatch/i);
    console.log('PASS [11] Actor-ID spoofing rejected with 403 Forbidden');

    // 12. Rate limiter triggers 429 Too Many Requests on repeated auth attempts
    let hit429 = false;
    for (let i = 0; i < 6; i++) {
      const r = await request(baseUrl, 'POST', '/api/auth/login', {
        username: 'rootadmin',
        password: 'wrong-password',
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.strictEqual(hit429, true, 'Auth rate limiter must trigger 429');
    console.log('PASS [12] Rate limiter enforces 429 Too Many Requests');

    // 13. Malformed JSON returns sanitized 400 (no stack trace leaked)
    const badJson = await request(baseUrl, 'POST', '/api/harvest', '{not-json', { Authorization: `Bearer ${farmerToken}` });
    assert.strictEqual(badJson.status, 400);
    assert.strictEqual(badJson.body.code, 'INVALID_JSON');
    assert.ok(!JSON.stringify(badJson.body).includes('SyntaxError'));
    console.log('PASS [13] Malformed JSON returns sanitized 400');

    console.log('\nPHASE 2B SECURITY SUITE: ALL 13 CHECKS PASSED');
  } finally {
    server.closeAllConnections?.();
    server.close();
    auditStub.restore();
    Admin.prototype.save = origAdminSave;
    StageUser.prototype.save = origStageSave;
    blockchain.resetBlockchainCache?.();
    process.env.JWT_SECRET = savedSecret;
  }
}

main().catch((err) => {
  console.error('SECURITY TEST FAILED:', err);
  process.exit(1);
});
