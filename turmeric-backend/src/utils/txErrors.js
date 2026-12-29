const TX_STATES = Object.freeze({
  NOT_SUBMITTED: 'NOT_SUBMITTED',
  SUBMITTED_PENDING: 'SUBMITTED_PENDING',
  CONFIRMED: 'CONFIRMED',
  REVERTED: 'REVERTED',
  UNKNOWN: 'UNKNOWN',
});

const STAGE_LABELS = ['None', 'Processing', 'Distributor', 'Supplier', 'Shopkeeper'];

const CUSTOM_ERROR_MAP = {
  AccessControlUnauthorizedAccount: () => ({
    status: 403,
    code: 'ONCHAIN_UNAUTHORIZED',
    message: 'On-chain signer is not authorized for this supply chain role.',
  }),
  EnforcedPause: () => ({
    status: 503,
    code: 'CONTRACT_PAUSED',
    message: 'Supply chain contract is temporarily paused by administrator.',
  }),
  BatchAlreadyExists: (args) => ({
    status: 409,
    code: 'BATCH_ALREADY_EXISTS',
    message: `Batch "${args.batchId}" already exists on-chain.`,
  }),
  BatchProcessingAlreadyExists: (args) => ({
    status: 409,
    code: 'PROCESSING_ALREADY_EXISTS',
    message: `Processing record for batch "${args.batchId}" already exists and cannot be overwritten.`,
  }),
  PacketAlreadyExists: (args) => ({
    status: 409,
    code: 'PACKET_ALREADY_EXISTS',
    message: `Packet "${args.packetId}" already exists on-chain.`,
  }),
  StageAlreadyRecorded: (args) => ({
    status: 409,
    code: 'STAGE_ALREADY_RECORDED',
    message: `Stage "${STAGE_LABELS[Number(args.stage)] || args.stage}" is already recorded for packet "${args.packetId}".`,
  }),
  PacketAlreadySold: (args) => ({
    status: 409,
    code: 'PACKET_ALREADY_SOLD',
    message: `Packet "${args.packetId}" has already been sold and cannot be modified.`,
  }),
  BatchNotFound: (args) => ({
    status: 404,
    code: 'BATCH_NOT_FOUND',
    message: `Batch "${args.batchId}" was not found on-chain.`,
  }),
  PacketNotFound: (args) => ({
    status: 404,
    code: 'PACKET_NOT_FOUND',
    message: `Packet "${args.packetId}" was not found on-chain.`,
  }),
  BatchProcessingRequired: (args) => ({
    status: 400,
    code: 'PROCESSING_REQUIRED',
    message: `Batch processing record is required before minting packets for batch "${args.batchId}".`,
  }),
  InsufficientBatchStock: (args) => ({
    status: 400,
    code: 'INSUFFICIENT_STOCK',
    message: `Insufficient batch stock on-chain (requested ${args.requestedGm}g, remaining ${args.remainingGm}g).`,
  }),
  InvalidBasisPoints: (args) => ({
    status: 400,
    code: 'INVALID_BASIS_POINTS',
    message: `Invalid percentage value for ${args.field}.`,
  }),
  InvalidQuantity: () => ({
    status: 400,
    code: 'INVALID_QUANTITY',
    message: 'Quantity must be a positive integer.',
  }),
  InvalidCount: (args) => ({
    status: 400,
    code: 'INVALID_COUNT',
    message: `Invalid packet count (${args.count}).`,
  }),
  EmptyString: (args) => ({
    status: 400,
    code: 'EMPTY_FIELD',
    message: `Required on-chain field "${args.field}" cannot be empty.`,
  }),
  BatchIdMismatch: () => ({
    status: 400,
    code: 'BATCH_ID_MISMATCH',
    message: 'Batch ID mismatch between parameter and record.',
  }),
  FarmerMismatch: () => ({
    status: 400,
    code: 'FARMER_MISMATCH',
    message: 'Farmer ID does not match the registered harvest batch owner.',
  }),
  InvalidStageTransition: (args) => ({
    status: 400,
    code: 'INVALID_STAGE_TRANSITION',
    message: `Packet "${args.packetId}" is at "${STAGE_LABELS[Number(args.current)] || args.current}" and cannot transition from "${STAGE_LABELS[Number(args.expected)] || args.expected}".`,
  }),
  ShopkeeperMismatch: (args) => ({
    status: 403,
    code: 'SHOPKEEPER_MISMATCH',
    message: `Packet "${args.packetId}" belongs to a different shopkeeper account.`,
  }),
};

class TransactionExecutionError extends Error {
  constructor({ message, status = 500, code = 'TX_ERROR', txState = TX_STATES.NOT_SUBMITTED, txHash = null, blockNumber = null, cause = null }) {
    super(message);
    this.name = 'TransactionExecutionError';
    this.status = status;
    this.code = code;
    this.txState = txState;
    this.txHash = txHash;
    this.blockNumber = blockNumber;
    this.cause = cause;
  }
}

function extractRevertData(err) {
  return (
    err?.data ||
    err?.error?.data ||
    err?.info?.error?.data ||
    (typeof err?.revert === 'object' ? err?.revert?.data : null) ||
    null
  );
}

/**
 * Decode a Solidity custom error from an ethers error using the contract Interface.
 * Returns { status, code, message } or null if not decodable.
 */
function decodeContractError(err, iface) {
  if (!err || !iface) return null;

  // 1) Already parsed by ethers v6
  if (err.revert?.name && CUSTOM_ERROR_MAP[err.revert.name]) {
    const argsObj = {};
    const errFrag = iface.getError(err.revert.name);
    if (errFrag && err.revert.args) {
      errFrag.inputs.forEach((inp, idx) => { argsObj[inp.name] = err.revert.args[idx]; });
    }
    return CUSTOM_ERROR_MAP[err.revert.name](argsObj);
  }

  // 2) Parse raw hex revert data
  const rawData = extractRevertData(err);
  if (typeof rawData === 'string' && rawData.startsWith('0x') && rawData.length >= 10) {
    try {
      const parsed = iface.parseError(rawData);
      if (parsed && CUSTOM_ERROR_MAP[parsed.name]) {
        const argsObj = {};
        parsed.fragment.inputs.forEach((inp, idx) => { argsObj[inp.name] = parsed.args[idx]; });
        return CUSTOM_ERROR_MAP[parsed.name](argsObj);
      }
      if (parsed) {
        return {
          status: 400,
          code: `CONTRACT_ERROR_${parsed.name.toUpperCase()}`,
          message: `Smart contract rejected transaction (${parsed.name}).`,
        };
      }
    } catch (_) {
      // fall through
    }
  }

  return null;
}

module.exports = {
  TX_STATES,
  TransactionExecutionError,
  decodeContractError,
};
