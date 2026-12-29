const { ethers } = require('ethers');
const { getContractAsync, getProvider, getSigner } = require('../config/blockchain');
const { percentToBps } = require('../utils/percent');
const { retryRead } = require('../utils/rpc');
const {
  executeContractTx,
  resetNonceState,
  syncNonceFromChain,
} = require('../utils/txManager');

// ── Nonce Helpers (backed by serialized AsyncMutex txManager) ────────────────

async function getCurrentNonce() {
  const signer = await getSigner();
  const addr = await signer.getAddress();
  return retryRead(() => signer.provider.getTransactionCount(addr, 'pending'), {
    label: 'getTransactionCount',
  });
}

async function resetNonce() {
  resetNonceState();
}

async function syncNonce() {
  const signer = await getSigner();
  return syncNonceFromChain(signer);
}

// ── Write Functions (Contract v2 via serialized txManager) ───────────────────

async function addHarvest(data, overrides = {}) {
  const contract = await getContractAsync();
  const quantityGm = Number(data.quantity_gm);
  if (!Number.isInteger(quantityGm) || quantityGm <= 0) {
    const err = new Error('quantity_gm must be a positive integer.');
    err.status = 400;
    throw err;
  }
  return executeContractTx({
    contract,
    methodName: 'addHarvest',
    args: [
      data.batch_id,
      [
        data.farmer_id,
        data.product_name,
        data.batch_id,
        data.harvest_date,
        data.gps_coordinates,
        data.fertilizer,
        data.organic_status,
        quantityGm,
      ],
    ],
    overrides,
  });
}

async function setBatchProcessing(batch_id, data, overrides = {}) {
  const contract = await getContractAsync();
  const moistureBps =
    data.moisture_content_bps !== undefined
      ? Number(data.moisture_content_bps)
      : percentToBps(data.moisture_content, 'moisture_content');
  const curcuminBps =
    data.curcumin_content_bps !== undefined
      ? Number(data.curcumin_content_bps)
      : percentToBps(data.curcumin_content, 'curcumin_content');

  if (!Number.isInteger(moistureBps) || moistureBps < 0 || moistureBps > 10000) {
    const err = new Error('Invalid moisture_content_bps (must be integer 0..10000).');
    err.status = 400;
    throw err;
  }
  if (!Number.isInteger(curcuminBps) || curcuminBps < 0 || curcuminBps > 10000) {
    const err = new Error('Invalid curcumin_content_bps (must be integer 0..10000).');
    err.status = 400;
    throw err;
  }

  return executeContractTx({
    contract,
    methodName: 'setBatchProcessing',
    args: [
      batch_id,
      [
        data.batch_id || batch_id,
        data.processing_gps,
        data.grinding_facility_name,
        moistureBps,
        curcuminBps,
        data.heavy_metals,
        data.physical_properties,
        data.packaging_date,
        data.packaging_unit,
        data.expiry_date,
        data.sending_box_code,
        data.distributor_id,
      ],
    ],
    overrides,
  });
}

async function createPackets(batch_id, farmer_id, count, weightPerPacketGm, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'createPackets',
    args: [batch_id, farmer_id, count, weightPerPacketGm],
    overrides,
  });
}

async function addDistributor(data, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'addDistributor',
    args: [
      data.packet_id,
      [
        data.distributor_id,
        data.gps_coordinates,
        data.received_box_code,
        data.dispatch_date,
        data.sending_box_code,
        data.supplier_id,
      ],
    ],
    overrides,
  });
}

async function distributorReceiveBatch(packet_ids, data, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'distributorReceiveBatch',
    args: [
      packet_ids,
      [
        data.distributor_id,
        data.gps_coordinates,
        data.received_box_code,
        data.dispatch_date,
        data.sending_box_code,
        data.supplier_id,
      ],
    ],
    overrides,
  });
}

async function addSupplier(data, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'addSupplier',
    args: [
      data.packet_id,
      [
        data.supplier_id,
        data.received_box_code,
        data.gps_coordinates,
        data.receipt_date,
        data.shopkeeper_id,
        data.packet_id,
      ],
    ],
    overrides,
  });
}

async function supplierReceiveBatch(packet_ids, data, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'supplierReceiveBatch',
    args: [
      packet_ids,
      [
        data.supplier_id,
        data.received_box_code,
        data.gps_coordinates,
        data.receipt_date,
        data.shopkeeper_id,
        '',
      ],
    ],
    overrides,
  });
}

async function addShopkeeper(data, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'addShopkeeper',
    args: [
      data.packet_id,
      [
        data.shopkeeper_id,
        data.packet_id,
        data.gps_coordinates,
        data.date_received,
      ],
    ],
    overrides,
  });
}

async function shopkeeperReceiveBatch(packet_ids, data, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'shopkeeperReceiveBatch',
    args: [
      packet_ids,
      [
        data.shopkeeper_id,
        '',
        data.gps_coordinates,
        data.date_received,
      ],
    ],
    overrides,
  });
}

async function markPacketSold(packet_id, shopkeeper_id, overrides = {}) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'markPacketSold',
    args: [packet_id, shopkeeper_id],
    overrides,
  });
}

// ── Read Functions (retry with exponential backoff) ──────────────────────────

async function readContract(label, fn) {
  const c = await getContractAsync();
  return retryRead(() => fn(c), { label });
}

async function isPacketSold(packet_id) {
  return readContract('isPacketSold', (c) => c.isPacketSold(packet_id));
}

async function getSaleInfo(packet_id) {
  const info = await readContract('getSaleInfo', (c) => c.getSaleInfo(packet_id));
  const soldAtSec = Number(info.soldAt ?? info[1] ?? 0);
  return {
    sold: Boolean(info.sold ?? info[0]),
    soldAt: soldAtSec,
    soldAtIso: soldAtSec > 0 ? new Date(soldAtSec * 1000).toISOString() : null,
    shopkeeperId: String(info.shopkeeperId ?? info[2] ?? ''),
  };
}

async function getBatchStock(batch_id) {
  const stock = await readContract('getBatchStock', (c) => c.getBatchStock(batch_id));
  return {
    quantityGm: Number(stock.quantityGm ?? stock[0] ?? 0),
    availableGm: Number(stock.availableGm ?? stock[1] ?? 0),
    usedGm: Number(stock.usedGm ?? stock[2] ?? 0),
    remainingGm: Number(stock.remainingGm ?? stock[3] ?? 0),
  };
}

async function batchProcessingExists(batch_id) {
  return Boolean(await readContract('batchProcessingExists', (c) => c.batchProcessingExists(batch_id)));
}

async function getBatchProcessing(batch_id) {
  return readContract('getBatchProcessing', (c) => c.getBatchProcessing(batch_id));
}

async function getPacket(packet_id) {
  return readContract('getPacket', (c) => c.getPacket(packet_id));
}

async function getPacketStage(packet_id) {
  return Number(await readContract('getPacketStage', (c) => c.getPacketStage(packet_id)));
}

async function getHarvest(batch_id) {
  return readContract('getHarvest', (c) => c.getHarvest(batch_id));
}

async function getProcessing(batch_id) {
  return readContract('getProcessing', (c) => c.getProcessing(batch_id));
}

async function getDistributor(packet_id) {
  return readContract('getDistributor', (c) => c.getDistributor(packet_id));
}

async function getSupplier(packet_id) {
  return readContract('getSupplier', (c) => c.getSupplier(packet_id));
}

async function getShopkeeper(packet_id) {
  return readContract('getShopkeeper', (c) => c.getShopkeeper(packet_id));
}

async function getBatchPacketCount(batch_id) {
  return readContract('getBatchPacketCount', (c) => c.getBatchPacketCount(batch_id));
}

async function batchExists(batch_id) {
  return readContract('batchExists', (c) => c.batchExists(batch_id));
}

async function packetIdExists(packet_id) {
  return readContract('packetIdExists', (c) => c.packetIdExists(packet_id));
}

async function checkFarmerBatchExists(farmer_id, batch_id) {
  return readContract('checkFarmerBatchExists', (c) => c.checkFarmerBatchExists(farmer_id, batch_id));
}

async function getHarvestForBatch(batch_id) {
  return readContract('getHarvestForBatch', (c) => c.getHarvestForBatch(batch_id));
}

async function isPaused() {
  return Boolean(await readContract('paused', (c) => c.paused()));
}

// ── Stage Existence Checks ───────────────────────────────────────────────────

async function checkDistributorExists(packet_id) {
  try {
    const distributor = await getDistributor(packet_id);
    return Boolean(distributor && distributor.distributor_id && distributor.distributor_id.length > 0);
  } catch {
    return false;
  }
}

async function checkSupplierExists(packet_id) {
  try {
    const supplier = await getSupplier(packet_id);
    return Boolean(supplier && supplier.supplier_id && supplier.supplier_id.length > 0);
  } catch {
    return false;
  }
}

async function checkShopkeeperExists(packet_id) {
  try {
    const shopkeeper = await getShopkeeper(packet_id);
    return Boolean(shopkeeper && shopkeeper.shopkeeper_id && shopkeeper.shopkeeper_id.length > 0);
  } catch {
    return false;
  }
}

async function validatePacketForStage(packet_id, stage) {
  const exists = await packetIdExists(packet_id);
  if (!exists) {
    return {
      valid: false,
      message: 'Packet ID does not exist. Packet must be created by processing stage first.',
    };
  }

  const currentStage = await getPacketStage(packet_id);
  const expected = {
    distributor: { code: 1, label: 'processing', dupCheck: checkDistributorExists, dupMsg: 'already been used in the distributor stage.' },
    supplier: { code: 2, label: 'distributor', dupCheck: checkSupplierExists, dupMsg: 'already been used in the supplier stage.' },
    shopkeeper: { code: 3, label: 'supplier', dupCheck: checkShopkeeperExists, dupMsg: 'already been used in the shopkeeper stage.' },
  }[stage];

  if (expected) {
    if (await expected.dupCheck(packet_id)) {
      return { valid: false, message: `This packet ID has ${expected.dupMsg}` };
    }
    if (currentStage !== expected.code) {
      return { valid: false, message: `Packet must currently be at "${expected.label}" stage before moving to "${stage}".` };
    }
  }

  return { valid: true, message: 'Packet ID is valid and available for this stage.' };
}

// ── Farmer / Batch Queries (replaced by incremental indexer in Phase 2D) ─────

async function getAllFarmersAndBatches() {
  const c = await getContractAsync();
  const provider = getProvider();
  const contractAddress = c.target || c.address || process.env.CONTRACT_ADDRESS;
  if (!contractAddress) return {};

  const code = await retryRead(() => provider.getCode(contractAddress), { label: 'getCode' });
  if (code === '0x') return {};

  let events = [];
  try {
    if (c.filters && typeof c.filters.HarvestRecorded === 'function') {
      const filter = c.filters.HarvestRecorded();
      const recorded = await retryRead(() => c.queryFilter(filter, 0, 'latest'), {
        label: 'queryFilter HarvestRecorded',
      });
      for (const ev of recorded) {
        events.push({
          args: {
            farmer_id: String(ev.args?.farmer_id ?? ev.args?.[0] ?? ''),
            batch_id: String(ev.args?.batch_id ?? ev.args?.[1] ?? ''),
          },
        });
      }
    } else {
      throw new Error('HarvestRecorded filter not available');
    }
  } catch {
    const iface = new ethers.Interface([
      'event HarvestRecorded(string farmer_id, string batch_id, uint256 quantity_gm, uint256 available_gm, uint256 timestamp)',
    ]);
    const topic = ethers.id('HarvestRecorded(string,string,uint256,uint256,uint256)');
    const logs = await retryRead(
      () => provider.getLogs({ address: contractAddress, topics: [topic], fromBlock: 0, toBlock: 'latest' }),
      { label: 'getLogs HarvestRecorded' }
    );
    for (const log of logs) {
      try {
        const parsed = iface.parseLog({ topics: log.topics, data: log.data });
        events.push({
          args: {
            farmer_id: String(parsed.args.farmer_id),
            batch_id: String(parsed.args.batch_id),
          },
        });
      } catch (_) {}
    }
  }

  const farmerMap = {};
  for (const event of events) {
    const farmerId = String(event.args?.farmer_id ?? '');
    const batchId = String(event.args?.batch_id ?? '');
    if (
      !farmerId || !batchId ||
      farmerId === 'undefined' || batchId === 'undefined' ||
      farmerId === '[object Object]' || batchId === '[object Object]'
    ) {
      continue;
    }
    if (!farmerMap[farmerId]) farmerMap[farmerId] = [];
    if (!farmerMap[farmerId].includes(batchId)) farmerMap[farmerId].push(batchId);
  }
  return farmerMap;
}

async function getBatchesForFarmer(farmer_id) {
  const farmerMap = await getAllFarmersAndBatches();
  return farmerMap[farmer_id] || [];
}

async function getAllFarmers() {
  const farmerMap = await getAllFarmersAndBatches();
  return Object.keys(farmerMap);
}

// ── AccessControl Helpers ────────────────────────────────────────────────────

async function grantRole(roleBytes32, account) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'grantRole',
    args: [roleBytes32, account],
  });
}

async function revokeRole(roleBytes32, account) {
  const contract = await getContractAsync();
  return executeContractTx({
    contract,
    methodName: 'revokeRole',
    args: [roleBytes32, account],
  });
}

async function hasRole(roleBytes32, account) {
  return readContract('hasRole', (c) => c.hasRole(roleBytes32, account));
}

module.exports = {
  getCurrentNonce,
  resetNonce,
  syncNonce,

  addHarvest,
  setBatchProcessing,
  createPackets,
  addDistributor,
  distributorReceiveBatch,
  addSupplier,
  supplierReceiveBatch,
  addShopkeeper,
  shopkeeperReceiveBatch,
  markPacketSold,

  isPacketSold,
  getSaleInfo,
  getBatchStock,
  batchProcessingExists,
  getBatchProcessing,
  getPacket,
  getPacketStage,
  getHarvest,
  getProcessing,
  getDistributor,
  getSupplier,
  getShopkeeper,
  getBatchPacketCount,
  batchExists,
  packetIdExists,
  checkFarmerBatchExists,
  getHarvestForBatch,
  isPaused,

  checkDistributorExists,
  checkSupplierExists,
  checkShopkeeperExists,
  validatePacketForStage,

  getAllFarmersAndBatches,
  getBatchesForFarmer,
  getAllFarmers,

  grantRole,
  revokeRole,
  hasRole,
};
