const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const { ethers } = require('ethers');

const {
  HARDHAT_DEFAULT_ACCOUNT_0,
  HardhatUnlockedSignerProvider,
  EnvKeySignerProvider,
  KmsSignerProvider,
  selectSignerProvider,
} = require('../../src/config/signer');
const { validateRuntimeEnv } = require('../../src/config/env');
const {
  getSigner,
  getContractAsync,
  getSignerProviderName,
  resetBlockchainCache,
} = require('../../src/config/blockchain');
const {
  TX_STATES,
  decodeContractError,
} = require('../../src/utils/txErrors');
const {
  retryRead,
} = require('../../src/utils/rpc');
const {
  executeContractTx,
  resetNonceState,
} = require('../../src/utils/txManager');

const TEST_PORT_RPC = 18546;
const TEST_RPC_URL = `http://127.0.0.1:${TEST_PORT_RPC}`;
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

async function main() {
  const backendRoot = path.resolve(__dirname, '../..');

  // ── Unit Checks (no RPC needed) ────────────────────────────────────────────
  // 1. Signer selection & unsafe config guards
  delete process.env.SIGNER_PROVIDER;
  delete process.env.PRIVATE_KEY;
  delete process.env.SEPOLIA_PRIVATE_KEY;
  process.env.NODE_ENV = 'development';
  assert.strictEqual(selectSignerProvider('http://127.0.0.1:8545').getName(), 'hardhat');
  process.env.NODE_ENV = 'production';
  assert.throws(() => selectSignerProvider('http://127.0.0.1:8545'), (e) => e.code === 'SIGNER_KEY_MISSING');
  process.env.SIGNER_PROVIDER = 'hardhat';
  await assert.rejects(
    () => new HardhatUnlockedSignerProvider(0).getSigner(null, 31337n, 'http://127.0.0.1:8545'),
    (e) => e.code === 'UNSAFE_SIGNER_CONFIG'
  );
  process.env.NODE_ENV = 'development';
  await assert.rejects(
    () => new HardhatUnlockedSignerProvider(0).getSigner(null, 31337n, 'https://eth-sepolia.example.com'),
    (e) => e.code === 'UNSAFE_SIGNER_CONFIG'
  );
  await assert.rejects(
    () => new HardhatUnlockedSignerProvider(0).getSigner(null, 11155111n, 'http://127.0.0.1:8545'),
    (e) => e.code === 'UNSAFE_SIGNER_CONFIG'
  );
  console.log('PASS [1] Hardhat unlocked signer strictly blocked on prod / non-loopback / non-31337');

  // 2. EnvKeySigner blocks Hardhat Account #0 on Sepolia (11155111)
  process.env.PRIVATE_KEY = HARDHAT_LOCAL_TEST_PK;
  await assert.rejects(
    () => new EnvKeySignerProvider('PRIVATE_KEY').getSigner(null, 11155111n),
    (e) => e.code === 'UNSAFE_SIGNER_CONFIG'
  );
  // Malformed key never leaks key material
  process.env.PRIVATE_KEY = 'not-a-valid-key-super-secret-fragment';
  await assert.rejects(
    () => new EnvKeySignerProvider('PRIVATE_KEY').getSigner(null, 31337n),
    (e) => e.code === 'SIGNER_KEY_INVALID' && !e.message.includes('super-secret-fragment')
  );
  delete process.env.PRIVATE_KEY;
  console.log('PASS [2] EnvKeySigner blocks Hardhat Account #0 on Sepolia and hides malformed key material');

  // 3. KmsSignerProvider fails honestly (never simulates success)
  await assert.rejects(
    () => new KmsSignerProvider().getSigner(),
    (e) => e.code === 'KMS_NOT_CONFIGURED' && e.status === 503
  );
  console.log('PASS [3] KmsSignerProvider fails explicitly with KMS_NOT_CONFIGURED (503)');

  // 4. validateRuntimeEnv allows omitting PRIVATE_KEY in local hardhat mode
  process.env.JWT_SECRET = 'phase2c-test-secret-key-at-least-32-chars-long!';
  process.env.CONTRACT_ADDRESS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
  process.env.RPC_URL = TEST_RPC_URL;
  process.env.SIGNER_PROVIDER = 'hardhat';
  delete process.env.PRIVATE_KEY;
  assert.doesNotThrow(() => validateRuntimeEnv());
  console.log('PASS [4] validateRuntimeEnv permits zero-PRIVATE_KEY local Hardhat development');

  // 5. retryRead handles transient RPC errors with backoff and eventually succeeds
  let attempts = 0;
  const val = await retryRead(
    async () => {
      attempts++;
      if (attempts < 3) {
        const err = new Error('transient socket hang up');
        err.code = 'ECONNRESET';
        throw err;
      }
      return 'recovered';
    },
    { retries: 3, baseDelayMs: 20, timeoutMs: 2000 }
  );
  assert.strictEqual(val, 'recovered');
  assert.strictEqual(attempts, 3);
  console.log('PASS [5] retryRead recovers from transient RPC errors with exponential backoff');

  // 6. Solidity custom-error decoder decodes real ABI errors accurately
  const artifact = require('../../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json');
  const iface = new ethers.Interface(artifact.abi);
  const encodedPaused = iface.encodeErrorResult('EnforcedPause', []);
  const decodedPaused = decodeContractError({ data: encodedPaused }, iface);
  assert.strictEqual(decodedPaused.status, 503);
  assert.strictEqual(decodedPaused.code, 'CONTRACT_PAUSED');
  const encodedBatchDup = iface.encodeErrorResult('BatchAlreadyExists', ['B123']);
  const decodedDup = decodeContractError({ data: encodedBatchDup }, iface);
  assert.strictEqual(decodedDup.status, 409);
  assert.strictEqual(decodedDup.code, 'BATCH_ALREADY_EXISTS');
  console.log('PASS [6] Solidity custom-error decoder maps ABI errors cleanly');

  // 7. Unknown tx outcome after broadcast (receipt wait timeout) preserves txHash, never retries
  let broadcastCount = 0;
  const fakeContractTimeout = {
    runner: {
      getAddress: async () => '0x0000000000000000000000000000000000000001',
      provider: { getTransactionCount: async () => 5 },
    },
    interface: iface,
    async fakeWrite() {
      broadcastCount++;
      return {
        hash: '0x' + 'f'.repeat(64),
        wait: () => new Promise(() => {}), // hangs forever -> triggers timeout
      };
    },
  };
  resetNonceState();
  await assert.rejects(
    () => executeContractTx({
      contract: fakeContractTimeout,
      methodName: 'fakeWrite',
      args: [],
      confirmTimeoutMs: 120,
    }),
    (err) => err.txState === TX_STATES.UNKNOWN && err.status === 504 && err.txHash === '0x' + 'f'.repeat(64)
  );
  assert.strictEqual(broadcastCount, 1, 'MUST NEVER blindly retry after broadcast returned txHash!');
  console.log('PASS [7] Receipt timeout classified as UNKNOWN, preserves txHash, never re-broadcasts');

  // 8. Pre-broadcast stale nonce conflict resyncs and retries safely (max 1)
  let nonceAttempts = [];
  let chainNonceVal = 12;
  const fakeContractNonce = {
    runner: {
      getAddress: async () => '0x0000000000000000000000000000000000000002',
      provider: { getTransactionCount: async () => chainNonceVal },
    },
    interface: iface,
    async fakeWrite(opts) {
      nonceAttempts.push(opts.nonce);
      if (nonceAttempts.length === 1) {
        chainNonceVal = 15; // external process bumped pending nonce
        const e = new Error('nonce too low');
        e.code = 'NONCE_EXPIRED';
        throw e;
      }
      return {
        hash: '0x' + 'e'.repeat(64),
        wait: async () => ({ status: 1, blockNumber: 42 }),
      };
    },
  };
  resetNonceState();
  const nonceRes = await executeContractTx({
    contract: fakeContractNonce,
    methodName: 'fakeWrite',
    args: [],
  });
  assert.deepStrictEqual(nonceAttempts, [12, 15]);
  assert.strictEqual(nonceRes.txState, TX_STATES.CONFIRMED);
  console.log('PASS [8] Pre-broadcast nonce conflict resyncs pending nonce and confirms cleanly');

  // ── Live Ephemeral Hardhat Integration Checks ──────────────────────────────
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
    await waitForRpc(TEST_RPC_URL);

    // Deploy using UNLOCKED Hardhat signer (NO PRIVATE_KEY env var!)
    resetBlockchainCache();
    delete process.env.PRIVATE_KEY;
    process.env.SIGNER_PROVIDER = 'hardhat';
    process.env.RPC_URL = TEST_RPC_URL;
    process.env.EXPECTED_CHAIN_ID = '31337';

    const unlockedSigner = await getSigner();
    const signerAddr = await unlockedSigner.getAddress();
    assert.strictEqual(getSignerProviderName(), 'hardhat');
    assert.strictEqual(signerAddr.toLowerCase(), HARDHAT_DEFAULT_ACCOUNT_0);

    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, unlockedSigner);
    const deployed = await factory.deploy(signerAddr);
    await deployed.waitForDeployment();
    const contractAddress = await deployed.getAddress();
    process.env.CONTRACT_ADDRESS = contractAddress;

    // Grant FARMER_ROLE via txManager
    const contract = await getContractAsync();
    const farmerRole = await contract.FARMER_ROLE();
    const gRes = await executeContractTx({
      contract,
      methodName: 'grantRole',
      args: [farmerRole, signerAddr],
    });
    assert.strictEqual(gRes.txState, TX_STATES.CONFIRMED);
    console.log('PASS [9] Unlocked Hardhat signer deployed & granted role without PRIVATE_KEY in .env');

    // 10. 5 CONCURRENT addHarvest calls via Promise.all — zero nonce collisions!
    const concurrentBatches = ['C1', 'C2', 'C3', 'C4', 'C5'];
    const results = await Promise.all(
      concurrentBatches.map((batchId) =>
        executeContractTx({
          contract,
          methodName: 'addHarvest',
          args: [
            batchId,
            ['farmer1', 'Turmeric', batchId, '2026-12-21', '16.852400, 74.581500', 'Compost', 'Organic', 500],
          ],
        })
      )
    );
    assert.strictEqual(results.length, 5);
    assert.ok(results.every((r) => r.txState === TX_STATES.CONFIRMED && r.txHash));
    const uniqueHashes = new Set(results.map((r) => r.txHash));
    assert.strictEqual(uniqueHashes.size, 5);
    console.log('PASS [10] 5 concurrent addHarvest calls succeeded via AsyncMutex with zero nonce collisions');

    // 11. Real on-chain custom error revert decoded cleanly (BatchAlreadyExists -> 409)
    await assert.rejects(
      () => executeContractTx({
        contract,
        methodName: 'addHarvest',
        args: [
          'C1',
          ['farmer1', 'Turmeric', 'C1', '2026-12-21', '16.852400, 74.581500', 'Compost', 'Organic', 500],
        ],
      }),
      (err) => err.txState === TX_STATES.NOT_SUBMITTED && err.status === 409 && err.code === 'BATCH_ALREADY_EXISTS'
    );
    console.log('PASS [11] Real on-chain revert decoded to HTTP 409 BATCH_ALREADY_EXISTS (NOT_SUBMITTED)');

    // 12. Wrong EXPECTED_CHAIN_ID fails fast cleanly
    resetBlockchainCache();
    process.env.EXPECTED_CHAIN_ID = '11155111';
    await assert.rejects(() => getSigner(), (e) => e.code === 'CHAIN_ID_MISMATCH');
    console.log('PASS [12] EXPECTED_CHAIN_ID mismatch fails fast safely');

    console.log('\nPHASE 2C SIGNER & TX RELIABILITY SUITE: ALL 12 CHECKS PASSED');
  } finally {
    resetNonceState();
    resetBlockchainCache();
    hhNode.kill();
  }
}

main().catch((err) => {
  console.error('PHASE 2C TEST FAILED:', err);
  process.exit(1);
});
