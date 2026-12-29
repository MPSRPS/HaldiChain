const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const router = express.Router();
const {
  addHarvest,
  setBatchProcessing,
  createPackets,
  addDistributor,
  distributorReceiveBatch,
  addSupplier,
  supplierReceiveBatch,
  addShopkeeper,
  shopkeeperReceiveBatch,
  getPacket,
  getHarvest,
  getProcessing,
  getDistributor,
  getSupplier,
  getShopkeeper,
  getBatchPacketCount,
  getBatchStock,
  batchProcessingExists,
  batchExists,
  packetIdExists,
  getAllFarmersAndBatches,
  getBatchesForFarmer,
  getAllFarmers,
  getHarvestForBatch,
  getBatchProcessing,
  validatePacketForStage,
  markPacketSold,
  getSaleInfo,
} = require('./services/contractService');
const { percentToBps, bpsToPercent } = require('./utils/percent');
const { stageGuard, stageGuardAny, bindActorId } = require('./middleware/stageRole');
const authMiddleware = require('./middleware/auth');
const { extractBearerToken } = require('./middleware/auth');
const { getJwtSecret } = require('./config/env');
const { writeLimiter, publicReadLimiter } = require('./middleware/rateLimit');
const { idempotencyMiddleware } = require('./middleware/idempotency');
const { recordAuditSafe } = require('./services/auditService');
const {
  harvestSchema,
  createPacketsSchema,
  distributorSingleSchema,
  distributorReceiveSchema,
  supplierSingleSchema,
  supplierReceiveSchema,
  shopkeeperSingleSchema,
  shopkeeperReceiveSchema,
  markSoldSchema,
  validateBody,
} = require('./validation/schemas');
const BatchStock = require('./models/BatchStock');
const Packet = require('./models/Packet');
const Admin = require('./models/Admin');
const StageUser = require('./models/StageUser');
const IndexedEvent = require('./models/IndexedEvent');
const IndexedHarvest = require('./models/IndexedHarvest');
const IndexedPacket = require('./models/IndexedPacket');
const SyncCursor = require('./models/SyncCursor');
const { getCursorId } = require('./services/indexer');
const { getProvider, getContractAsync, getVerifiedChainId } = require('./config/blockchain');
const { fetchLogsChunked } = require('./utils/rpc');

/**
 * Return active indexed scope ONLY if SyncCursor exists and is healthy (not RESET_REQUIRED).
 * Returns null so read endpoints fall back cleanly to authoritative on-chain queries.
 */
async function getHealthyIndexScope() {
  if (mongoose.connection.readyState !== 1) return null;
  try {
    const contract = await getContractAsync();
    const chainId = String(await getVerifiedChainId());
    const contractAddress = String(contract.target || contract.address).toLowerCase();
    const cursor = await SyncCursor.findOne({ _id: getCursorId(chainId, contractAddress) }).lean();
    if (!cursor || cursor.status === 'RESET_REQUIRED' || cursor.lastBlock < 0) {
      return null;
    }
    return { chainId, contractAddress, lastIndexedBlock: cursor.lastBlock };
  } catch {
    return null;
  }
}

// ---------------- On-chain packet queries (chunked for strict RPC free tiers) ----------------
async function getPacketsForBatchFromChain(batchId) {
  const contract = await getContractAsync();
  const provider = getProvider();
  const chainId = String(await getVerifiedChainId());
  const address = contract.target || contract.address;
  const iface = contract.interface;

  const topicRegistered = iface.getEvent('PacketRegisteredPlain').topicHash;
  const regLogs = await fetchLogsChunked(provider, {
    address,
    topics: [topicRegistered],
    chainId,
    label: 'getPackets:PacketRegisteredPlain',
  });

  const packets = new Map();
  for (const log of regLogs) {
    try {
      const parsed = iface.parseLog({ topics: log.topics, data: log.data });
      const pid = String(parsed.args?.unique_packet_id ?? parsed.args?.[0] ?? '');
      const bId = String(parsed.args?.batch_id ?? parsed.args?.[1] ?? '');
      const stage = String(parsed.args?.current_stage ?? parsed.args?.[2] ?? '');
      if (bId === batchId && pid) {
        packets.set(pid, { batchId: bId, stage });
      }
    } catch (_) {}
  }

  if (packets.size === 0) return [];

  const topicStageUpdatedPlain = iface.getEvent('PacketStageUpdatedPlain').topicHash;
  const stageLogs = await fetchLogsChunked(provider, {
    address,
    topics: [topicStageUpdatedPlain],
    chainId,
    label: 'getPackets:PacketStageUpdatedPlain',
  });
  for (const log of stageLogs) {
    try {
      const parsed = iface.parseLog({ topics: log.topics, data: log.data });
      const pid = String(parsed.args?.unique_packet_id ?? parsed.args?.[0] ?? '');
      const newStage = String(parsed.args?.new_stage ?? parsed.args?.[2] ?? '');
      if (packets.has(pid) && newStage) {
        packets.set(pid, { batchId, stage: newStage });
      }
    } catch (_) {}
  }

  return Array.from(packets.entries()).map(([packet_id, v]) => ({
    packet_id,
    batch_id: v.batchId,
    current_stage: v.stage,
  }));
}

async function getPacketIdsByBatchAndStageFromChain(batchId, stage) {
  // Fast path: read candidate packet IDs from healthy MongoDB index (zero eth_getLogs RPC calls).
  // Callers performing writes still verify authoritative live stage on-chain via validatePacketForStage().
  const scope = await getHealthyIndexScope();
  if (scope) {
    const docs = await IndexedPacket.find({
      chainId: scope.chainId,
      contractAddress: scope.contractAddress,
      batchId,
      currentStage: stage,
    }).lean();
    if (docs.length > 0) {
      return docs.map((d) => String(d.packetId)).sort();
    }
  }

  const all = await getPacketsForBatchFromChain(batchId);
  return all
    .filter((p) => p.current_stage === stage)
    .map((p) => p.packet_id)
    .sort();
}

/**
 * Best-effort mirror of authoritative on-chain stock into MongoDB BatchStock.
 * Never throws: callers return txHash + dbSynced=false if persistence fails after confirmation.
 */
async function syncBatchStockFromChain(batchId, farmerId, onChainStock, packetSizeGm = null) {
  try {
    const update = {
      farmer_id: farmerId || '',
      batch_id: batchId,
      quantity_gm: onChainStock.quantityGm,
      available_gm: onChainStock.availableGm,
      used_gm: onChainStock.usedGm,
    };
    if (packetSizeGm != null) {
      update.packet_size_gm = packetSizeGm;
    }
    await BatchStock.findOneAndUpdate(
      { batch_id: batchId },
      update,
      { upsert: true, new: true }
    );
    return { dbSynced: true, warning: null };
  } catch (dbErr) {
    console.error(`[db-sync] Failed to sync BatchStock for batch ${batchId}:`, dbErr.message);
    return {
      dbSynced: false,
      warning: 'Blockchain transaction confirmed, but MongoDB stock cache failed to update. Safe to reconcile from chain.',
    };
  }
}

/**
 * Compare incoming batch processing data against the immutable on-chain record.
 * Returns an array of conflicting field names.
 */
function findBatchProcessingConflicts(existingBp, incoming) {
  const conflicts = [];
  const stringFields = [
    'processing_gps',
    'grinding_facility_name',
    'heavy_metals',
    'physical_properties',
    'packaging_date',
    'expiry_date',
    'sending_box_code',
    'distributor_id',
  ];

  for (const field of stringFields) {
    const existingVal = String(existingBp[field] ?? '').trim();
    const incomingVal = String(incoming[field] ?? '').trim();
    if (existingVal !== incomingVal) {
      conflicts.push(field);
    }
  }

  if (Number(existingBp.moisture_content_bps ?? -1) !== incoming.moisture_content_bps) {
    conflicts.push('moisture_content');
  }
  if (Number(existingBp.curcumin_content_bps ?? -1) !== incoming.curcumin_content_bps) {
    conflicts.push('curcumin_content');
  }
  if (incoming.packaging_unit && String(existingBp.packaging_unit ?? '').trim() !== String(incoming.packaging_unit).trim()) {
    conflicts.push('packaging_unit');
  }

  return conflicts;
}

// ---------------- POST ROUTES ---------------- //

// Harvest (actor identity strictly bound to authenticated farmer JWT + DB username)
router.post("/harvest", writeLimiter, stageGuard('farmer'), validateBody(harvestSchema), idempotencyMiddleware(), async (req, res, next) => {
  try {
    const farmer_id = bindActorId(req, 'farmer_id');
    const payload = { ...req.validatedBody, farmer_id };

    const tx = await addHarvest(payload);
    const receipt = await tx.wait();

    let syncResult = { dbSynced: true, warning: null };
    try {
      const onChainStock = await getBatchStock(payload.batch_id);
      syncResult = await syncBatchStockFromChain(payload.batch_id, farmer_id, onChainStock);
    } catch (stockReadErr) {
      console.error(`[db-sync] Post-harvest stock read failed for ${payload.batch_id}:`, stockReadErr.message);
      syncResult = {
        dbSynced: false,
        warning: 'Harvest confirmed on-chain, but stock cache sync failed. Safe to reconcile from chain.',
      };
    }

    const audit = await recordAuditSafe({
      actorId: farmer_id,
      actorRole: 'farmer',
      action: 'HARVEST_RECORDED',
      resourceType: 'batch',
      resourceId: payload.batch_id,
      outcome: 'SUCCESS',
      txHash: receipt.hash,
      requestId: req.requestId,
      metadata: { quantity_gm: payload.quantity_gm, blockNumber: receipt.blockNumber, dbSynced: syncResult.dbSynced },
    });

    return res.status(200).json({
      message: "Harvest recorded on-chain",
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      dbSynced: syncResult.dbSynced,
      auditLogged: audit.auditLogged,
      ...(syncResult.warning ? { warning: syncResult.warning } : {}),
    });
  } catch (error) {
    return next(error);
  }
});

// Deprecated legacy single-packet processing route (zero UI callers verified)
router.post("/processing", writeLimiter, stageGuard('processing'), async (req, res) => {
  return res.status(410).json({
    error: "This legacy endpoint has been deprecated in Contract v2. Use POST /api/batches/:batchId/create-packets instead.",
    replacement: "/api/batches/:batchId/create-packets",
  });
});

// Deprecated legacy packet registration route (zero UI callers verified)
router.post("/packet", writeLimiter, stageGuard('processing'), async (req, res) => {
  return res.status(410).json({
    error: "This legacy endpoint has been deprecated in Contract v2. Packets are minted atomically via POST /api/batches/:batchId/create-packets.",
    replacement: "/api/batches/:batchId/create-packets",
  });
});

// Distributor (single packet - legacy compatibility)
router.post("/distributor", writeLimiter, stageGuard('distributor'), validateBody(distributorSingleSchema), async (req, res, next) => {
  try {
    const distributor_id = bindActorId(req, 'distributor_id');
    const payload = { ...req.validatedBody, distributor_id };

    const validation = await validatePacketForStage(payload.packet_id, 'distributor');
    if (!validation.valid) {
      return res.status(400).json({ error: validation.message });
    }
    const tx = await addDistributor(payload);
    const receipt = await tx.wait();
    let dbSynced = true;
    try {
      await Packet.findOneAndUpdate(
        { packet_id: payload.packet_id },
        { current_stage: 'distributor' },
        { new: true }
      );
    } catch (dbErr) {
      dbSynced = false;
      console.error('[db-sync] Failed to update legacy Packet cache:', dbErr.message);
    }
    return res.status(200).json({
      message: "Distributor recorded on-chain",
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      dbSynced,
    });
  } catch (error) {
    return next(error);
  }
});

// Atomic bulk receive: processing -> distributor (max 100 packets in ONE tx)
router.post("/distributor/receive", writeLimiter, stageGuard('distributor'), validateBody(distributorReceiveSchema), idempotencyMiddleware(), async (req, res, next) => {
  try {
    const distributor_id = bindActorId(req, 'distributor_id');
    const { batch_id, count, gps_coordinates, received_box_code, dispatch_date, sending_box_code, supplier_id } = req.validatedBody;

    const available = await getPacketIdsByBatchAndStageFromChain(batch_id, 'processing');
    if (available.length < count) {
      return res.status(400).json({
        error: `Only ${available.length} packet(s) available at processing for this batch. Requested: ${count}.`,
      });
    }
    const ids = available.slice(0, count);

    for (const packet_id of ids) {
      const validation = await validatePacketForStage(packet_id, 'distributor');
      if (!validation.valid) {
        return res.status(400).json({ error: `Packet ${packet_id}: ${validation.message}` });
      }
    }

    const tx = await distributorReceiveBatch(ids, {
      distributor_id,
      gps_coordinates,
      received_box_code,
      dispatch_date,
      sending_box_code,
      supplier_id,
    });
    const receipt = await tx.wait();

    const audit = await recordAuditSafe({
      actorId: distributor_id,
      actorRole: 'distributor',
      action: 'DISTRIBUTOR_RECEIVE_BATCH',
      resourceType: 'batch',
      resourceId: batch_id,
      outcome: 'SUCCESS',
      txHash: receipt.hash,
      requestId: req.requestId,
      metadata: { count, packetIds: ids, supplier_id, blockNumber: receipt.blockNumber },
    });

    return res.status(200).json({
      message: `Received ${count} packet(s) at distributor.`,
      packetIds: ids,
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      auditLogged: audit.auditLogged,
    });
  } catch (error) {
    return next(error);
  }
});

// Supplier (single packet - legacy compatibility)
router.post("/supplier", writeLimiter, stageGuard('supplier'), validateBody(supplierSingleSchema), async (req, res, next) => {
  try {
    const supplier_id = bindActorId(req, 'supplier_id');
    const payload = { ...req.validatedBody, supplier_id };

    const validation = await validatePacketForStage(payload.packet_id, 'supplier');
    if (!validation.valid) {
      return res.status(400).json({ error: validation.message });
    }
    const tx = await addSupplier(payload);
    const receipt = await tx.wait();
    let dbSynced = true;
    try {
      await Packet.findOneAndUpdate(
        { packet_id: payload.packet_id },
        { current_stage: 'supplier' },
        { new: true }
      );
    } catch (dbErr) {
      dbSynced = false;
      console.error('[db-sync] Failed to update legacy Packet cache:', dbErr.message);
    }
    return res.status(200).json({
      message: "Supplier recorded on-chain",
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      dbSynced,
    });
  } catch (error) {
    return next(error);
  }
});

// Atomic bulk receive: distributor -> supplier (max 100 packets in ONE tx)
router.post("/supplier/receive", writeLimiter, stageGuard('supplier'), validateBody(supplierReceiveSchema), idempotencyMiddleware(), async (req, res, next) => {
  try {
    const supplier_id = bindActorId(req, 'supplier_id');
    const { batch_id, count, received_box_code, gps_coordinates, receipt_date, shopkeeper_id } = req.validatedBody;

    const available = await getPacketIdsByBatchAndStageFromChain(batch_id, 'distributor');
    if (available.length < count) {
      return res.status(400).json({
        error: `Only ${available.length} packet(s) available at distributor for this batch. Requested: ${count}.`,
      });
    }
    const ids = available.slice(0, count);

    for (const packet_id of ids) {
      const validation = await validatePacketForStage(packet_id, 'supplier');
      if (!validation.valid) {
        return res.status(400).json({ error: `Packet ${packet_id}: ${validation.message}` });
      }
    }

    const tx = await supplierReceiveBatch(ids, {
      supplier_id,
      received_box_code,
      gps_coordinates,
      receipt_date,
      shopkeeper_id,
    });
    const receipt = await tx.wait();

    const audit = await recordAuditSafe({
      actorId: supplier_id,
      actorRole: 'supplier',
      action: 'SUPPLIER_RECEIVE_BATCH',
      resourceType: 'batch',
      resourceId: batch_id,
      outcome: 'SUCCESS',
      txHash: receipt.hash,
      requestId: req.requestId,
      metadata: { count, packetIds: ids, shopkeeper_id, blockNumber: receipt.blockNumber },
    });

    return res.status(200).json({
      message: `Received ${count} packet(s) at supplier.`,
      packetIds: ids,
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      auditLogged: audit.auditLogged,
    });
  } catch (error) {
    return next(error);
  }
});

// Shopkeeper (single packet - legacy compatibility)
router.post("/shopkeeper", writeLimiter, stageGuard('shopkeeper'), validateBody(shopkeeperSingleSchema), async (req, res, next) => {
  try {
    const shopkeeper_id = bindActorId(req, 'shopkeeper_id');
    const payload = { ...req.validatedBody, shopkeeper_id };

    const validation = await validatePacketForStage(payload.packet_id, 'shopkeeper');
    if (!validation.valid) {
      return res.status(400).json({ error: validation.message });
    }
    const tx = await addShopkeeper(payload);
    const receipt = await tx.wait();
    let dbSynced = true;
    try {
      await Packet.findOneAndUpdate(
        { packet_id: payload.packet_id },
        { current_stage: 'shopkeeper' },
        { new: true }
      );
    } catch (dbErr) {
      dbSynced = false;
      console.error('[db-sync] Failed to update legacy Packet cache:', dbErr.message);
    }
    return res.status(200).json({
      message: "Shopkeeper recorded on-chain",
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      dbSynced,
    });
  } catch (error) {
    return next(error);
  }
});

// Atomic bulk receive: supplier -> shopkeeper (max 100 packets in ONE tx)
router.post("/shopkeeper/receive", writeLimiter, stageGuard('shopkeeper'), validateBody(shopkeeperReceiveSchema), idempotencyMiddleware(), async (req, res, next) => {
  try {
    const shopkeeper_id = bindActorId(req, 'shopkeeper_id');
    const { batch_id, count, gps_coordinates, date_received } = req.validatedBody;

    const available = await getPacketIdsByBatchAndStageFromChain(batch_id, 'supplier');
    if (available.length < count) {
      return res.status(400).json({
        error: `Only ${available.length} packet(s) available at supplier for this batch. Requested: ${count}.`,
      });
    }
    const ids = available.slice(0, count);

    for (const packet_id of ids) {
      const validation = await validatePacketForStage(packet_id, 'shopkeeper');
      if (!validation.valid) {
        return res.status(400).json({ error: `Packet ${packet_id}: ${validation.message}` });
      }
    }

    const tx = await shopkeeperReceiveBatch(ids, {
      shopkeeper_id,
      gps_coordinates,
      date_received,
    });
    const receipt = await tx.wait();

    const audit = await recordAuditSafe({
      actorId: shopkeeper_id,
      actorRole: 'shopkeeper',
      action: 'SHOPKEEPER_RECEIVE_BATCH',
      resourceType: 'batch',
      resourceId: batch_id,
      outcome: 'SUCCESS',
      txHash: receipt.hash,
      requestId: req.requestId,
      metadata: { count, packetIds: ids, blockNumber: receipt.blockNumber },
    });

    return res.status(200).json({
      message: `Received ${count} packet(s) at shopkeeper.`,
      packetIds: ids,
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      auditLogged: audit.auditLogged,
    });
  } catch (error) {
    return next(error);
  }
});

// ---------------- GET JOURNEY (Public, rate-limited) ---------------- //
router.get("/journey/:packetId", publicReadLimiter, async (req, res, next) => {
  try {
    const packetId = String(req.params.packetId || '').trim();
    if (!packetId) {
      return res.status(400).json({ error: "Packet ID is required." });
    }
    const packetRaw = await getPacket(packetId);

    if (!packetRaw || !packetRaw.exists) {
      return res.status(404).json({ error: "Packet not found on-chain." });
    }

    const [distributorRaw, supplierRaw, shopkeeperRaw, saleInfo] = await Promise.all([
      getDistributor(packetId),
      getSupplier(packetId),
      getShopkeeper(packetId),
      getSaleInfo(packetId),
    ]);

    const packet = {
      unique_packet_id: packetRaw.unique_packet_id,
      batch_id: packetRaw.batch_id,
      current_stage: packetRaw.current_stage,
      exists: packetRaw.exists,
      is_sold: saleInfo.sold,
      sold_at: saleInfo.soldAtIso,
      sold_by: saleInfo.sold ? saleInfo.shopkeeperId : null,
    };

    const batchId = packet.batch_id;
    const [harvestRaw, processingRaw, batchProcessingRaw] = await Promise.all([
      getHarvest(batchId),
      getProcessing(batchId),
      getBatchProcessing(batchId),
    ]);

    const harvest = harvestRaw?.batch_id ? {
      farmer_id: harvestRaw.farmer_id,
      product_name: harvestRaw.product_name,
      batch_id: harvestRaw.batch_id,
      harvest_date: harvestRaw.harvest_date,
      gps_coordinates: harvestRaw.gps_coordinates,
      fertilizer: harvestRaw.fertilizer,
      organic_status: harvestRaw.organic_status,
      quantity_gm: harvestRaw.quantity_gm != null ? String(harvestRaw.quantity_gm) : undefined,
    } : null;

    const processingFromBatch = batchProcessingRaw?.batch_id ? {
      batch_id: batchProcessingRaw.batch_id,
      processing_gps: batchProcessingRaw.processing_gps,
      grinding_facility_name: batchProcessingRaw.grinding_facility_name,
      moisture_content: bpsToPercent(batchProcessingRaw.moisture_content_bps),
      curcumin_content: bpsToPercent(batchProcessingRaw.curcumin_content_bps),
      moisture_content_bps: Number(batchProcessingRaw.moisture_content_bps ?? 0),
      curcumin_content_bps: Number(batchProcessingRaw.curcumin_content_bps ?? 0),
      heavy_metals: batchProcessingRaw.heavy_metals,
      physical_properties: batchProcessingRaw.physical_properties,
      packaging_date: batchProcessingRaw.packaging_date,
      packaging_unit: batchProcessingRaw.packaging_unit,
      packet_id: packetId,
      expiry_date: batchProcessingRaw.expiry_date,
      sending_box_code: batchProcessingRaw.sending_box_code,
      distributor_id: batchProcessingRaw.distributor_id,
    } : null;

    const processingLegacy = processingRaw?.batch_id ? {
      batch_id: processingRaw.batch_id,
      processing_gps: processingRaw.processing_gps,
      grinding_facility_name: processingRaw.grinding_facility_name,
      moisture_content: bpsToPercent(processingRaw.moisture_content_bps),
      curcumin_content: bpsToPercent(processingRaw.curcumin_content_bps),
      moisture_content_bps: Number(processingRaw.moisture_content_bps ?? 0),
      curcumin_content_bps: Number(processingRaw.curcumin_content_bps ?? 0),
      heavy_metals: processingRaw.heavy_metals,
      physical_properties: processingRaw.physical_properties,
      packaging_date: processingRaw.packaging_date,
      packaging_unit: processingRaw.packaging_unit,
      packet_id: processingRaw.packet_id,
      expiry_date: processingRaw.expiry_date,
      sending_box_code: processingRaw.sending_box_code,
      distributor_id: processingRaw.distributor_id,
    } : null;

    const processing = processingFromBatch || processingLegacy;

    const distributor = distributorRaw?.distributor_id ? {
      distributor_id: distributorRaw.distributor_id,
      gps_coordinates: distributorRaw.gps_coordinates,
      received_box_code: distributorRaw.received_box_code,
      dispatch_date: distributorRaw.dispatch_date,
      sending_box_code: distributorRaw.sending_box_code,
      supplier_id: distributorRaw.supplier_id,
    } : null;

    const supplier = supplierRaw?.supplier_id ? {
      supplier_id: supplierRaw.supplier_id,
      received_box_code: supplierRaw.received_box_code,
      gps_coordinates: supplierRaw.gps_coordinates,
      receipt_date: supplierRaw.receipt_date,
      shopkeeper_id: supplierRaw.shopkeeper_id,
      packet_id: supplierRaw.packet_id,
    } : null;

    const shopkeeper = shopkeeperRaw?.shopkeeper_id ? {
      shopkeeper_id: shopkeeperRaw.shopkeeper_id,
      packet_id: shopkeeperRaw.packet_id,
      gps_coordinates: shopkeeperRaw.gps_coordinates,
      date_received: shopkeeperRaw.date_received,
      is_sold: saleInfo.sold,
      sold_at: saleInfo.soldAtIso,
    } : null;

    return res.status(200).json({
      packet,
      harvest,
      processing,
      distributor,
      supplier,
      shopkeeper,
      sale: {
        is_sold: saleInfo.sold,
        sold_at: saleInfo.soldAtIso,
        shopkeeper_id: saleInfo.sold ? saleInfo.shopkeeperId : null,
      },
      verifiedOnChain: true,
    });
  } catch (error) {
    return next(error);
  }
});

async function adminOrProcessingGuard(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required.', message: 'Authentication required.' });
    }
    let decoded;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch (err) {
      if (err.name === 'TokenExpiredError' || err.name === 'JsonWebTokenError' || err.name === 'NotBeforeError') {
        return res.status(401).json({ error: 'Invalid or expired token.', message: 'Invalid or expired token.' });
      }
      throw err;
    }

    if (decoded.type === 'stage_user') {
      const dbUser = await StageUser.findById(decoded.id).select('_id username stage isActive').lean();
      if (!dbUser || !dbUser.isActive) {
        return res.status(401).json({ error: 'Stage user not found or inactive.', message: 'Stage user not found or inactive.' });
      }
      if (dbUser.stage !== 'processing') {
        return res.status(403).json({
          error: 'Forbidden: requires processing or admin access.',
          message: 'Forbidden: requires processing or admin access.',
        });
      }
      req.stageUser = { id: String(dbUser._id), username: dbUser.username, stage: dbUser.stage };
      return next();
    }

    const admin = await Admin.findById(decoded.id).select('_id username').lean();
    if (!admin) {
      return res.status(401).json({ error: 'Invalid or expired token.', message: 'Invalid or expired token.' });
    }
    req.admin = admin;
    return next();
  } catch (err) {
    return next(err);
  }
}

function summarizeIndexedEvent(ev) {
  switch (ev.eventName) {
    case 'HarvestRecorded':
      return `Harvest batch ${ev.batchId || '—'} recorded by ${ev.actorId || 'farmer'}`;
    case 'BatchProcessingRecorded':
      return `Processing lab report recorded for batch ${ev.batchId || '—'}`;
    case 'PacketRegisteredPlain':
      return `Packet ${ev.packetId || '—'} minted in batch ${ev.batchId || '—'}`;
    case 'PacketStageUpdatedPlain':
      return `Packet ${ev.packetId || '—'} moved to ${ev.data?.newStage || ev.data?.new_stage || 'next stage'}`;
    case 'PacketSold':
      return `Packet ${ev.packetId || '—'} marked sold by ${ev.actorId || 'shopkeeper'}`;
    default:
      return `${ev.eventName}${ev.batchId ? ` (${ev.batchId})` : ''}`;
  }
}

// ---------------- ADMIN DASHBOARD: STATS & RECENT ACTIVITY ---------------- //

router.get("/stats", publicReadLimiter, authMiddleware, async (req, res, next) => {
  try {
    const scope = await getHealthyIndexScope();
    const packetsByStage = {
      processing: 0,
      distributor: 0,
      supplier: 0,
      shopkeeper: 0,
    };
    const stageUsersByRole = {
      farmer: 0,
      processing: 0,
      distributor: 0,
      supplier: 0,
      shopkeeper: 0,
    };

    const stageUsers = await StageUser.find().select('stage isActive').lean();
    let activeStageUsers = 0;
    for (const u of stageUsers) {
      if (u.isActive) activeStageUsers += 1;
      if (u.stage && Object.prototype.hasOwnProperty.call(stageUsersByRole, u.stage)) {
        stageUsersByRole[u.stage] += 1;
      }
    }

    if (scope) {
      const [harvests, packets] = await Promise.all([
        IndexedHarvest.find({ chainId: scope.chainId, contractAddress: scope.contractAddress }).lean(),
        IndexedPacket.find({ chainId: scope.chainId, contractAddress: scope.contractAddress }).lean(),
      ]);

      const farmerSet = new Set();
      let processedBatches = 0;
      let totalQuantityGm = 0;
      let remainingStockGm = 0;
      for (const h of harvests) {
        if (h.farmerId) farmerSet.add(h.farmerId);
        if (h.processingRecorded) processedBatches += 1;
        totalQuantityGm += Number(h.quantityGm || 0);
        remainingStockGm += Number(h.remainingGm || 0);
      }

      let soldPackets = 0;
      for (const p of packets) {
        if (p.currentStage && Object.prototype.hasOwnProperty.call(packetsByStage, p.currentStage)) {
          packetsByStage[p.currentStage] += 1;
        }
        if (p.isSold) soldPackets += 1;
      }

      return res.status(200).json({
        source: 'indexed',
        lastIndexedBlock: scope.lastIndexedBlock,
        totals: {
          farmers: farmerSet.size,
          batches: harvests.length,
          processedBatches,
          packets: packets.length,
          soldPackets,
          unsoldPackets: Math.max(0, packets.length - soldPackets),
          totalQuantityGm,
          remainingStockGm,
          stageUsers: stageUsers.length,
          activeStageUsers,
        },
        packetsByStage,
        stageUsersByRole,
      });
    }

    // Safe fallback when indexer has not yet synced
    const farmerMap = await getAllFarmersAndBatches();
    const farmerNames = Object.keys(farmerMap || {});
    const batchIds = Array.from(new Set(Object.values(farmerMap || {}).flat()));
    let totalQuantityGm = 0;
    let remainingStockGm = 0;
    let processedBatches = 0;
    let totalPackets = 0;

    for (const batchId of batchIds) {
      try {
        const [stock, hasProc, pktCount] = await Promise.all([
          getBatchStock(batchId),
          batchProcessingExists(batchId),
          getBatchPacketCount(batchId),
        ]);
        totalQuantityGm += Number(stock.quantityGm || 0);
        remainingStockGm += Number(stock.remainingGm || 0);
        if (hasProc) processedBatches += 1;
        totalPackets += Number(pktCount || 0);
      } catch (_) {}
    }

    return res.status(200).json({
      source: 'chain_fallback',
      lastIndexedBlock: null,
      totals: {
        farmers: farmerNames.length,
        batches: batchIds.length,
        processedBatches,
        packets: totalPackets,
        soldPackets: null,
        unsoldPackets: null,
        totalQuantityGm,
        remainingStockGm,
        stageUsers: stageUsers.length,
        activeStageUsers,
      },
      packetsByStage,
      stageUsersByRole,
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/activity", publicReadLimiter, authMiddleware, async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const scope = await getHealthyIndexScope();
    if (!scope) {
      return res.status(200).json({
        source: 'chain_fallback',
        lastIndexedBlock: null,
        items: [],
        message: 'Event indexer is not yet synced. Activity feed populates once indexed.',
      });
    }

    const events = await IndexedEvent.find({
      chainId: scope.chainId,
      contractAddress: scope.contractAddress,
    })
      .sort({ blockNumber: -1, logIndex: -1 })
      .limit(limit)
      .lean();

    const items = events.map((ev) => ({
      id: `${ev.txHash}:${ev.logIndex}`,
      eventName: ev.eventName,
      batchId: ev.batchId || null,
      packetId: ev.packetId || null,
      actorId: ev.actorId || null,
      blockNumber: ev.blockNumber,
      txHash: ev.txHash,
      timestamp: ev.timestamp ? new Date(ev.timestamp).toISOString() : null,
      summary: summarizeIndexedEvent(ev),
    }));

    return res.status(200).json({
      source: 'indexed',
      lastIndexedBlock: scope.lastIndexedBlock,
      items,
    });
  } catch (error) {
    return next(error);
  }
});

// ---------------- FARMER / BATCH READS (INDEXED WITH CHAIN FALLBACK) ----------------
router.get("/farmers", publicReadLimiter, async (req, res, next) => {
  try {
    const scope = await getHealthyIndexScope();
    if (scope) {
      const docs = await IndexedHarvest.find({ chainId: scope.chainId, contractAddress: scope.contractAddress }).lean();
      if (docs.length > 0) {
        const farmers = Array.from(new Set(docs.map((d) => d.farmerId).filter(Boolean))).sort();
        return res.status(200).json({ farmers, source: 'indexed', lastIndexedBlock: scope.lastIndexedBlock });
      }
    }
    const farmers = await getAllFarmers();
    return res.status(200).json({ farmers, source: 'chain_fallback' });
  } catch (error) {
    return next(error);
  }
});

router.get("/batches", publicReadLimiter, async (req, res, next) => {
  try {
    const scope = await getHealthyIndexScope();
    if (scope) {
      const docs = await IndexedHarvest.find({ chainId: scope.chainId, contractAddress: scope.contractAddress }).lean();
      if (docs.length > 0) {
        const batches = Array.from(new Set(docs.map((d) => d.batchId).filter(Boolean))).sort();
        return res.status(200).json({ batches, source: 'indexed', lastIndexedBlock: scope.lastIndexedBlock });
      }
    }
    const farmerMap = await getAllFarmersAndBatches();
    const batchIds = Array.from(new Set(Object.values(farmerMap || {}).flat()));
    return res.status(200).json({ batches: batchIds, source: 'chain_fallback' });
  } catch (error) {
    return next(error);
  }
});

router.get("/farmers/:farmerId/batches", publicReadLimiter, async (req, res, next) => {
  try {
    const { farmerId } = req.params;
    const batches = await getBatchesForFarmer(farmerId);

    const batchesWithCount = await Promise.all(
      batches.map(async (batchId) => {
        try {
          const [count, harvest, stock] = await Promise.all([
            getBatchPacketCount(batchId),
            getHarvestForBatch(batchId),
            getBatchStock(batchId),
          ]);
          return {
            batchId,
            packetCount: count.toString(),
            harvestDate: harvest?.harvest_date || '',
            productName: harvest?.product_name || '',
            availableGm: stock.remainingGm,
            quantityGm: stock.quantityGm,
            usedGm: stock.usedGm,
          };
        } catch (err) {
          return {
            batchId,
            packetCount: '0',
            harvestDate: '',
            productName: '',
            availableGm: null,
            quantityGm: null,
            usedGm: null,
          };
        }
      })
    );

    return res.status(200).json({ batches: batchesWithCount });
  } catch (error) {
    return next(error);
  }
});

router.get("/batches/:batchId/packet-count", publicReadLimiter, async (req, res, next) => {
  try {
    const { batchId } = req.params;
    const [count, exists] = await Promise.all([
      getBatchPacketCount(batchId),
      batchExists(batchId),
    ]);
    return res.status(200).json({
      batchId,
      packetCount: count.toString(),
      exists,
    });
  } catch (error) {
    return next(error);
  }
});

// Cleanup legacy MongoDB Packet collection records that don't exist on-chain
router.post(
  "/batches/:batchId/cleanup-invalid-packets",
  writeLimiter,
  stageGuardAny(['processing', 'distributor', 'supplier', 'shopkeeper']),
  async (req, res, next) => {
    try {
      const { batchId } = req.params;
      const mode = String(req.query.mode || 'ms');
      let deleted = 0;

      if (mode === 'ms') {
        const result = await Packet.deleteMany({ batch_id: batchId, packet_id: /-\d{13}$/ });
        deleted = result?.deletedCount || 0;
      } else if (mode === 'onchain') {
        const list = await Packet.find({ batch_id: batchId }).select('packet_id').lean();
        for (const p of list) {
          const exists = await packetIdExists(p.packet_id);
          if (!exists) {
            const r = await Packet.deleteOne({ packet_id: p.packet_id });
            deleted += r?.deletedCount || 0;
          }
        }
      } else {
        return res.status(400).json({ error: "Invalid mode. Use ms|onchain." });
      }

      return res.status(200).json({ message: "Cleanup completed.", batchId, deleted, mode });
    } catch (error) {
      return next(error);
    }
  }
);

// Authoritative on-chain batch stock info
router.get("/batches/:batchId/info", publicReadLimiter, async (req, res, next) => {
  try {
    const { batchId } = req.params;
    const packetSizeGm = req.query.packet_size_gm ? Number(req.query.packet_size_gm) : null;
    const exists = await batchExists(batchId);
    if (!exists) {
      return res.status(404).json({ error: "Batch not found." });
    }

    const [stock, harvest, hasProcessing] = await Promise.all([
      getBatchStock(batchId),
      getHarvestForBatch(batchId),
      batchProcessingExists(batchId),
    ]);

    const maxPackets =
      packetSizeGm && packetSizeGm > 0 && stock.remainingGm > 0
        ? Math.floor(stock.remainingGm / packetSizeGm)
        : null;

    return res.status(200).json({
      batchId,
      farmerId: harvest?.farmer_id || null,
      quantityGm: stock.quantityGm,
      totalAvailableGm: stock.availableGm,
      availableGm: stock.remainingGm,
      usedGm: stock.usedGm,
      remainingGm: stock.remainingGm,
      processingRecorded: hasProcessing,
      packetSizeGm: packetSizeGm || null,
      maxPackets,
      exists: true,
    });
  } catch (error) {
    return next(error);
  }
});

// Create multiple packets from batch (processing stage)
router.post(
  "/batches/:batchId/create-packets",
  writeLimiter,
  stageGuard('processing'),
  validateBody(createPacketsSchema),
  idempotencyMiddleware(),
  async (req, res, next) => {
    try {
      const { batchId } = req.params;
      const {
        packet_size_gm,
        count,
        processing_gps,
        grinding_facility_name,
        moisture_content,
        curcumin_content,
        heavy_metals,
        physical_properties,
        packaging_date,
        expiry_date,
        sending_box_code,
        distributor_id,
      } = req.validatedBody;

      const moistureBps = percentToBps(moisture_content, 'moisture_content');
      const curcuminBps = percentToBps(curcumin_content, 'curcumin_content');

      const exists = await batchExists(batchId);
      if (!exists) {
        return res.status(400).json({ error: "Batch does not exist. Register harvest first." });
      }

      const [stock, harvest, hasProcessing] = await Promise.all([
        getBatchStock(batchId),
        getHarvestForBatch(batchId),
        batchProcessingExists(batchId),
      ]);

      const maxPackets = stock.remainingGm <= 0 ? 0 : Math.floor(stock.remainingGm / packet_size_gm);
      if (count > maxPackets) {
        return res.status(400).json({
          error: `Cannot create ${count} packets. Maximum allowed from remaining on-chain stock (${stock.remainingGm} gm) is ${maxPackets}.`,
        });
      }

      const farmerId = harvest?.farmer_id;
      const batchProcessingPayload = {
        batch_id: batchId,
        processing_gps,
        grinding_facility_name,
        moisture_content_bps: moistureBps,
        curcumin_content_bps: curcuminBps,
        heavy_metals,
        physical_properties,
        packaging_date,
        packaging_unit: `${packet_size_gm}g`,
        expiry_date,
        sending_box_code,
        distributor_id,
      };

      let processingTxHash = null;
      if (hasProcessing) {
        const existingBp = await getBatchProcessing(batchId);
        const conflicts = findBatchProcessingConflicts(existingBp, batchProcessingPayload);
        if (conflicts.length > 0) {
          return res.status(409).json({
            error: `Batch processing record already exists on-chain and cannot be overwritten. Conflicting field(s): ${conflicts.join(', ')}.`,
            conflictingFields: conflicts,
          });
        }
      } else {
        const txBatch = await setBatchProcessing(batchId, batchProcessingPayload);
        const batchReceipt = await txBatch.wait();
        processingTxHash = batchReceipt.hash;
      }

      const tx = await createPackets(batchId, farmerId, count, packet_size_gm);
      const receipt = await tx.wait();

      const contract = await getContractAsync();
      const contractAddress = (contract.target || contract.address || '').toLowerCase();
      const iface = contract.interface;
      const topicRegistered = iface.getEvent('PacketRegisteredPlain').topicHash;
      const packetIds = [];

      for (const l of receipt.logs || []) {
        const addrOk = !contractAddress || String(l.address || '').toLowerCase() === contractAddress;
        if (!addrOk || l.topics?.[0] !== topicRegistered) continue;
        try {
          const parsed = iface.parseLog({ topics: l.topics, data: l.data });
          const pid = String(parsed.args?.unique_packet_id ?? parsed.args?.[0] ?? '');
          const bId = String(parsed.args?.batch_id ?? parsed.args?.[1] ?? '');
          const stage = String(parsed.args?.current_stage ?? parsed.args?.[2] ?? '');
          if (pid && bId === batchId && stage === 'processing') packetIds.push(pid);
        } catch (_) {}
      }

      if (packetIds.length === 0) {
        return res.status(500).json({
          error: "Packets were created on-chain, but backend could not parse PacketRegisteredPlain events. Ensure CONTRACT_ADDRESS and ABI match.",
          txHash: receipt.hash,
        });
      }

      let syncResult = { dbSynced: true, warning: null };
      try {
        const updatedStock = await getBatchStock(batchId);
        syncResult = await syncBatchStockFromChain(batchId, farmerId, updatedStock, packet_size_gm);
      } catch (stockErr) {
        console.error(`[db-sync] Post-createPackets stock sync failed for ${batchId}:`, stockErr.message);
        syncResult = {
          dbSynced: false,
          warning: 'Packets confirmed on-chain, but MongoDB stock cache failed to update. Safe to reconcile from chain.',
        };
      }

      const audit = await recordAuditSafe({
        actorId: req.stageUser.username,
        actorRole: 'processing',
        action: 'PACKETS_CREATED',
        resourceType: 'batch',
        resourceId: batchId,
        outcome: 'SUCCESS',
        txHash: receipt.hash,
        requestId: req.requestId,
        metadata: {
          count: packetIds.length,
          packet_size_gm,
          processingTxHash,
          moisture_content,
          curcumin_content,
          blockNumber: receipt.blockNumber,
          dbSynced: syncResult.dbSynced,
        },
      });

      return res.status(200).json({
        message: `Created ${packetIds.length} packet(s) for batch ${batchId}.`,
        packetIds,
        batchId,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber,
        ...(processingTxHash ? { processingTxHash } : {}),
        dbSynced: syncResult.dbSynced,
        auditLogged: audit.auditLogged,
        ...(syncResult.warning ? { warning: syncResult.warning } : {}),
      });
    } catch (error) {
      return next(error);
    }
  }
);

router.get("/batches/:batchId/packets", publicReadLimiter, adminOrProcessingGuard, async (req, res, next) => {
  try {
    const { batchId } = req.params;
    const scope = await getHealthyIndexScope();
    if (scope) {
      const docs = await IndexedPacket.find({
        chainId: scope.chainId,
        contractAddress: scope.contractAddress,
        batchId,
      }).lean();
      if (docs.length > 0) {
        const packets = docs
          .sort((a, b) => a.packetId.localeCompare(b.packetId))
          .map((d) => ({
            packet_id: d.packetId,
            current_stage: d.currentStage,
            is_sold: Boolean(d.isSold),
            sold_at: d.soldAt ? new Date(d.soldAt).toISOString() : null,
            sold_tx_hash: d.soldTxHash || null,
          }));
        return res.status(200).json({
          batchId,
          count: packets.length,
          packetIds: packets.map((p) => p.packet_id),
          packets,
          source: 'indexed',
          lastIndexedBlock: scope.lastIndexedBlock,
        });
      }
    }

    const rawPackets = await getPacketsForBatchFromChain(batchId);
    const packets = await Promise.all(
      rawPackets
        .sort((a, b) => a.packet_id.localeCompare(b.packet_id))
        .map(async (p) => {
          let is_sold = false;
          let sold_at = null;
          if (p.current_stage === 'shopkeeper') {
            try {
              const saleInfo = await getSaleInfo(p.packet_id);
              is_sold = Boolean(saleInfo.sold);
              sold_at = saleInfo.soldAtIso;
            } catch (_) {}
          }
          return {
            packet_id: p.packet_id,
            current_stage: p.current_stage,
            is_sold,
            sold_at,
            sold_tx_hash: null,
          };
        })
    );
    return res.status(200).json({
      batchId,
      count: packets.length,
      packetIds: packets.map((p) => p.packet_id),
      packets,
      source: 'chain_fallback',
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/batches/:batchId/packets-by-stage", publicReadLimiter, async (req, res, next) => {
  try {
    const { batchId } = req.params;
    const stage = req.query.stage || 'processing';
    const validStages = ['processing', 'distributor', 'supplier', 'shopkeeper'];
    if (!validStages.includes(stage)) {
      return res.status(400).json({ error: "Invalid stage." });
    }
    const scope = await getHealthyIndexScope();
    if (scope) {
      const docs = await IndexedPacket.find({
        chainId: scope.chainId,
        contractAddress: scope.contractAddress,
        batchId,
        currentStage: stage,
      }).lean();
      if (docs.length > 0) {
        const packetIds = docs.map((d) => d.packetId).sort();
        return res.status(200).json({
          batchId,
          stage,
          count: packetIds.length,
          packetIds,
          source: 'indexed',
          lastIndexedBlock: scope.lastIndexedBlock,
        });
      }
    }
    const packetIds = await getPacketIdsByBatchAndStageFromChain(batchId, stage);
    return res.status(200).json({ batchId, stage, count: packetIds.length, packetIds, source: 'chain_fallback' });
  } catch (error) {
    return next(error);
  }
});

// ---------------- SHOPKEEPER: PACKETS INVENTORY + SALE ----------------

async function getShopkeeperBatchInventory(batchId) {
  const scope = await getHealthyIndexScope();
  if (scope) {
    const docs = await IndexedPacket.find({
      chainId: scope.chainId,
      contractAddress: scope.contractAddress,
      batchId,
      currentStage: 'shopkeeper',
    }).lean();
    if (docs.length > 0) {
      let sold = 0;
      const packets = docs
        .sort((a, b) => a.packetId.localeCompare(b.packetId))
        .map((d) => {
          if (d.isSold) sold += 1;
          return {
            packet_id: d.packetId,
            is_sold: Boolean(d.isSold),
            sold_at: d.soldAt ? new Date(d.soldAt).toISOString() : null,
            sold_tx_hash: d.soldTxHash || '',
          };
        });
      return {
        packets,
        counts: { total: packets.length, sold, unsold: Math.max(0, packets.length - sold) },
        source: 'indexed',
        lastIndexedBlock: scope.lastIndexedBlock,
      };
    }
  }

  const ids = await getPacketIdsByBatchAndStageFromChain(batchId, 'shopkeeper');
  const packets = [];
  let sold = 0;
  for (const packet_id of ids) {
    const saleInfo = await getSaleInfo(packet_id);
    if (saleInfo.sold) sold += 1;
    packets.push({
      packet_id,
      is_sold: saleInfo.sold,
      sold_at: saleInfo.soldAtIso,
      sold_tx_hash: '',
    });
  }
  const total = ids.length;
  const unsold = Math.max(0, total - sold);
  return { packets, counts: { total, sold, unsold }, source: 'chain_fallback' };
}

router.get("/shopkeeper/batches/:batchId/packets", publicReadLimiter, stageGuard('shopkeeper'), async (req, res, next) => {
  try {
    const { batchId } = req.params;
    const status = String(req.query.status || 'all');
    if (!['all', 'sold', 'unsold'].includes(status)) {
      return res.status(400).json({ error: "Invalid status filter. Use all|sold|unsold." });
    }

    const inv = await getShopkeeperBatchInventory(batchId);
    const filtered =
      status === 'sold' ? inv.packets.filter((p) => p.is_sold) :
      status === 'unsold' ? inv.packets.filter((p) => !p.is_sold) :
      inv.packets;

    return res.status(200).json({
      batchId,
      status,
      counts: inv.counts,
      packets: filtered,
      source: inv.source,
      ...(inv.lastIndexedBlock != null ? { lastIndexedBlock: inv.lastIndexedBlock } : {}),
    });
  } catch (error) {
    return next(error);
  }
});

router.post(
  "/shopkeeper/packets/:packetId/mark-sold",
  writeLimiter,
  stageGuard('shopkeeper'),
  validateBody(markSoldSchema),
  idempotencyMiddleware(),
  async (req, res, next) => {
    try {
      const { packetId } = req.params;
      const shopkeeper_id = bindActorId(req, 'shopkeeper_id');

      const existingSale = await getSaleInfo(packetId);
      if (existingSale.sold) {
        return res.status(400).json({ error: "Packet is already marked as sold." });
      }
      if (existingSale.shopkeeperId && existingSale.shopkeeperId !== shopkeeper_id) {
        return res.status(403).json({
          error: "Forbidden: this packet belongs to a different shopkeeper account.",
        });
      }

      const tx = await markPacketSold(packetId, shopkeeper_id);
      const receipt = await tx.wait();

      const [packetRaw, updatedSale] = await Promise.all([
        getPacket(packetId),
        getSaleInfo(packetId),
      ]);
      const batchId = packetRaw?.batch_id ? String(packetRaw.batch_id) : '';
      const inv = batchId
        ? await getShopkeeperBatchInventory(batchId)
        : { counts: { total: 0, sold: 0, unsold: 0 } };

      const audit = await recordAuditSafe({
        actorId: shopkeeper_id,
        actorRole: 'shopkeeper',
        action: 'PACKET_SOLD',
        resourceType: 'packet',
        resourceId: packetId,
        outcome: 'SUCCESS',
        txHash: receipt.hash,
        requestId: req.requestId,
        metadata: { batchId, sold_at: updatedSale.soldAtIso, blockNumber: receipt.blockNumber },
      });

      return res.status(200).json({
        message: "Packet marked as sold (on-chain).",
        packet_id: packetId,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber,
        sold_at: updatedSale.soldAtIso,
        batchId,
        counts: inv.counts,
        auditLogged: audit.auditLogged,
      });
    } catch (error) {
      return next(error);
    }
  }
);

router.get("/packets/:packetId/exists", publicReadLimiter, async (req, res, next) => {
  try {
    const { packetId } = req.params;
    const exists = await packetIdExists(packetId);
    return res.status(200).json({ packetId, exists });
  } catch (error) {
    return next(error);
  }
});

router.get("/packets/:packetId/validate/:stage", publicReadLimiter, async (req, res, next) => {
  try {
    const { packetId, stage } = req.params;
    const validation = await validatePacketForStage(packetId, stage);
    return res.status(200).json({
      packetId,
      stage,
      valid: validation.valid,
      message: validation.message,
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
