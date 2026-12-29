const { ethers } = require('ethers');
const path = require('path');
const fs = require('fs');
const { selectSignerProvider } = require('./signer');
const { withTimeout } = require('../utils/rpc');
const { resetNonceState } = require('../utils/txManager');

let cached = {
  provider: null,
  rpcUrl: null,
  chainId: null,
  signer: null,
  signerProviderName: null,
  contract: null,
  abi: null,
};

function getRpcUrl() {
  return process.env.RPC_URL || 'http://127.0.0.1:8545';
}

function loadContractAbi() {
  if (cached.abi) return cached.abi;
  const artifactPath = path.resolve(
    __dirname,
    '../../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json'
  );
  const bundledPath = path.resolve(__dirname, 'TurmericSupplyChain.json');
  const abiPath = fs.existsSync(artifactPath) ? artifactPath : bundledPath;
  if (!fs.existsSync(abiPath)) {
    throw new Error(`Contract JSON not found at ${abiPath}`);
  }
  const json = JSON.parse(fs.readFileSync(abiPath, 'utf8'));
  cached.abi = json.abi;
  return cached.abi;
}

function getProvider() {
  const rpcUrl = getRpcUrl();
  if (cached.provider && cached.rpcUrl === rpcUrl) return cached.provider;

  const fetchReq = new ethers.FetchRequest(rpcUrl);
  fetchReq.timeout = Number(process.env.RPC_TIMEOUT_MS || 15000);
  const provider = new ethers.JsonRpcProvider(fetchReq);

  cached.provider = provider;
  cached.rpcUrl = rpcUrl;
  cached.chainId = null;
  cached.signer = null;
  cached.contract = null;
  return provider;
}

async function getVerifiedChainId() {
  if (cached.chainId !== null) return cached.chainId;
  const provider = getProvider();
  const network = await withTimeout(
    provider.getNetwork(),
    Number(process.env.RPC_TIMEOUT_MS || 15000),
    'RPC getNetwork'
  );
  const actualChainId = network.chainId;

  const expectedRaw = process.env.EXPECTED_CHAIN_ID;
  if (expectedRaw !== undefined && expectedRaw !== '') {
    const expected = BigInt(expectedRaw);
    if (actualChainId !== expected) {
      const err = new Error(
        `Connected RPC chainId (${actualChainId}) does not match EXPECTED_CHAIN_ID (${expected}).`
      );
      err.code = 'CHAIN_ID_MISMATCH';
      throw err;
    }
  }

  cached.chainId = actualChainId;
  return actualChainId;
}

async function getSigner() {
  if (cached.signer) return cached.signer;
  const rpcUrl = getRpcUrl();
  const provider = getProvider();
  const chainId = await getVerifiedChainId();
  const signerProvider = selectSignerProvider(rpcUrl);
  const signer = await signerProvider.getSigner(provider, chainId, rpcUrl);

  cached.signer = signer;
  cached.signerProviderName = signerProvider.getName();
  return signer;
}

async function getContractAsync() {
  if (cached.contract) return cached.contract;
  const address = process.env.CONTRACT_ADDRESS;
  if (!address || !ethers.isAddress(address)) {
    const err = new Error('CONTRACT_ADDRESS must be set to a valid Ethereum address.');
    err.code = 'INVALID_CONTRACT_ADDRESS';
    throw err;
  }
  const signer = await getSigner();
  const abi = loadContractAbi();
  cached.contract = new ethers.Contract(address, abi, signer);
  return cached.contract;
}

// Synchronous legacy compatibility helpers (prefer getSigner / getContractAsync)
function getWallet() {
  if (cached.signer) return cached.signer;
  const pk = process.env.PRIVATE_KEY;
  if (!pk) {
    throw new Error('Async signer not initialized yet. Use await getSigner() (or set PRIVATE_KEY for sync legacy access).');
  }
  cached.signer = new ethers.Wallet(pk, getProvider());
  cached.signerProviderName = 'env';
  return cached.signer;
}

function getContract() {
  if (cached.contract) return cached.contract;
  const address = process.env.CONTRACT_ADDRESS;
  if (!address) throw new Error('CONTRACT_ADDRESS not set in environment');
  cached.contract = new ethers.Contract(address, loadContractAbi(), getWallet());
  return cached.contract;
}

function getSignerProviderName() {
  return cached.signerProviderName;
}

function resetBlockchainCache() {
  if (cached.provider && typeof cached.provider.destroy === 'function') {
    try {
      cached.provider.destroy();
    } catch (_) {}
  }
  cached = {
    provider: null,
    rpcUrl: null,
    chainId: null,
    signer: null,
    signerProviderName: null,
    contract: null,
    abi: null,
  };
  resetNonceState();
}

module.exports = {
  getRpcUrl,
  loadContractAbi,
  getProvider,
  getVerifiedChainId,
  getSigner,
  getWallet,
  getContractAsync,
  getContract,
  getSignerProviderName,
  resetBlockchainCache,
};
