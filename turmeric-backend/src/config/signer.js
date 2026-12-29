const { ethers } = require('ethers');

// Publicly known Hardhat Account #0 address — NEVER permitted on public networks
const HARDHAT_DEFAULT_ACCOUNT_0 = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const LOCAL_CHAIN_ID = 31337n;

function isLoopbackRpcUrl(rpcUrl) {
  try {
    const parsed = new URL(rpcUrl);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

class BaseSignerProvider {
  getName() {
    throw new Error('BaseSignerProvider.getName() must be implemented.');
  }
  async getSigner(_provider, _chainId, _rpcUrl) {
    throw new Error('BaseSignerProvider.getSigner() must be implemented.');
  }
}

/**
 * Local Hardhat development signer using unlocked JSON-RPC account (no PRIVATE_KEY needed in .env!).
 * Strictly restricted to:
 *   1. Non-production environment (NODE_ENV !== 'production')
 *   2. Loopback RPC URL (localhost / 127.0.0.1 / ::1)
 *   3. Local Hardhat chainId (31337)
 */
class HardhatUnlockedSignerProvider extends BaseSignerProvider {
  constructor(accountIndex = 0) {
    super();
    this.accountIndex = accountIndex;
  }

  getName() {
    return 'hardhat';
  }

  async getSigner(provider, chainId, rpcUrl) {
    if (process.env.NODE_ENV === 'production') {
      const err = new Error('HardhatUnlockedSignerProvider is strictly forbidden in production.');
      err.code = 'UNSAFE_SIGNER_CONFIG';
      throw err;
    }
    if (!isLoopbackRpcUrl(rpcUrl)) {
      const err = new Error(
        `HardhatUnlockedSignerProvider requires a loopback RPC URL (got host outside localhost/127.0.0.1).`
      );
      err.code = 'UNSAFE_SIGNER_CONFIG';
      throw err;
    }
    if (chainId !== LOCAL_CHAIN_ID) {
      const err = new Error(
        `HardhatUnlockedSignerProvider is restricted to chainId 31337 (got ${chainId}).`
      );
      err.code = 'UNSAFE_SIGNER_CONFIG';
      throw err;
    }

    const signer = await provider.getSigner(this.accountIndex);
    // Verify the unlocked account is responsive on the local node
    await signer.getAddress();
    return signer;
  }
}

/**
 * Environment-based private-key signer for dedicated testnet/staging demos.
 * - Never falls back to Hardhat Account #0.
 * - Refuses to use Hardhat Account #0 on any non-local network.
 * - Warns loudly if used in NODE_ENV=production (use KMS/HSM for real production custody).
 */
class EnvKeySignerProvider extends BaseSignerProvider {
  constructor(envVarName = null) {
    super();
    this.envVarName = envVarName;
  }

  getName() {
    return 'env';
  }

  async getSigner(provider, chainId) {
    const keyVar =
      this.envVarName ||
      (chainId === 11155111n && process.env.SEPOLIA_PRIVATE_KEY ? 'SEPOLIA_PRIVATE_KEY' : 'PRIVATE_KEY');

    const pk = process.env[keyVar];
    if (!pk || typeof pk !== 'string' || pk.trim() === '') {
      const err = new Error(`Signer private key environment variable "${keyVar}" is not set.`);
      err.code = 'SIGNER_KEY_MISSING';
      throw err;
    }

    let wallet;
    try {
      wallet = new ethers.Wallet(pk.trim(), provider);
    } catch {
      // Do NOT propagate original error message if it echoes key material
      const err = new Error(`Signer private key in "${keyVar}" is malformed.`);
      err.code = 'SIGNER_KEY_INVALID';
      throw err;
    }

    if (chainId !== LOCAL_CHAIN_ID && wallet.address.toLowerCase() === HARDHAT_DEFAULT_ACCOUNT_0) {
      const err = new Error(
        `Refusing to use the public Hardhat Account #0 key on non-local chainId ${chainId}. Configure a dedicated wallet.`
      );
      err.code = 'UNSAFE_SIGNER_CONFIG';
      throw err;
    }

    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[signer] WARNING: EnvKeySignerProvider is active in production. Migrate to a KMS/HSM-backed SignerProvider for real-value custody.'
      );
    }

    return wallet;
  }
}

/**
 * Production KMS / HSM SignerProvider interface placeholder.
 *
 * Integration Blueprint (e.g., AWS KMS with secp256k1 ECC_SECG_P256K1 key):
 * 1. Fetch DER-encoded SPKI public key via KMS `GetPublicKey`.
 * 2. Derive compressed/uncompressed secp256k1 public key -> keccak256 -> last 20 bytes = EVM address.
 * 3. Implement a custom `ethers.AbstractSigner` subclass:
 *    - `getAddress()`: return derived EVM address.
 *    - `signTransaction(tx)`: serialize unsigned EIP-1559 tx, hash with keccak256,
 *      call KMS `Sign(MessageType=DIGEST, SigningAlgorithm=ECDSA_SHA_256)`,
 *      normalize low-S (EIP-2), recover parity bit `v` (27/28) matching EVM address,
 *      return signed serialized tx.
 *    - `signMessage()` / `signTypedData()`: hash payload and sign digest identically.
 * 4. Ensure IAM policy grants `kms:Sign` and `kms:GetPublicKey` only to the backend workload role.
 *
 * Intentionally throws KMS_NOT_CONFIGURED until a real cloud adapter is installed & verified.
 */
class KmsSignerProvider extends BaseSignerProvider {
  getName() {
    return 'kms';
  }

  async getSigner() {
    const err = new Error(
      'KmsSignerProvider is an interface stub and is not yet configured with a live KMS/HSM adapter. Do not select SIGNER_PROVIDER=kms until a real provider is implemented and verified.'
    );
    err.code = 'KMS_NOT_CONFIGURED';
    err.status = 503;
    throw err;
  }
}

function selectSignerProvider(rpcUrl) {
  const configured = (process.env.SIGNER_PROVIDER || '').trim().toLowerCase();

  if (configured === 'hardhat') {
    const idx = Number(process.env.HARDHAT_SIGNER_INDEX || 0);
    return new HardhatUnlockedSignerProvider(Number.isInteger(idx) && idx >= 0 ? idx : 0);
  }
  if (configured === 'env') {
    return new EnvKeySignerProvider();
  }
  if (configured === 'kms') {
    return new KmsSignerProvider();
  }
  if (configured) {
    const err = new Error(
      `Unknown SIGNER_PROVIDER "${configured}". Supported values: "hardhat", "env", "kms".`
    );
    err.code = 'UNSAFE_SIGNER_CONFIG';
    throw err;
  }

  // Auto-selection when SIGNER_PROVIDER is unset:
  // 1) If PRIVATE_KEY is configured, preserve existing EnvKeySigner behavior.
  // 2) Otherwise on non-production loopback RPC, automatically use unlocked Hardhat signer.
  if (process.env.PRIVATE_KEY || process.env.SEPOLIA_PRIVATE_KEY) {
    return new EnvKeySignerProvider();
  }
  if (process.env.NODE_ENV !== 'production' && isLoopbackRpcUrl(rpcUrl)) {
    return new HardhatUnlockedSignerProvider(0);
  }

  const err = new Error(
    'No signer configured. Set SIGNER_PROVIDER ("hardhat" on localhost, "env" with PRIVATE_KEY/SEPOLIA_PRIVATE_KEY, or "kms").'
  );
  err.code = 'SIGNER_KEY_MISSING';
  throw err;
}

module.exports = {
  HARDHAT_DEFAULT_ACCOUNT_0,
  LOCAL_CHAIN_ID,
  isLoopbackRpcUrl,
  BaseSignerProvider,
  HardhatUnlockedSignerProvider,
  EnvKeySignerProvider,
  KmsSignerProvider,
  selectSignerProvider,
};
