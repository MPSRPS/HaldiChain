const fs = require('fs');
const path = require('path');
const SyncCursor = require('../models/SyncCursor');
const IndexedEvent = require('../models/IndexedEvent');
const IndexedHarvest = require('../models/IndexedHarvest');
const IndexedPacket = require('../models/IndexedPacket');
const BatchStock = require('../models/BatchStock');
const { getContractAsync, getProvider, getVerifiedChainId } = require('../config/blockchain');
const { retryRead } = require('../utils/rpc');
const { AsyncMutex } = require('../utils/txManager');

const INDEXER_EVENTS = new Set([
  'HarvestRecorded',
  'BatchProcessingRecorded',
  'PacketRegisteredPlain',
  'PacketStageUpdatedPlain',
  'PacketSold',
]);

const _syncMutex = new AsyncMutex();
let _pollTimer = null;
let _inFlightSync = null;
let _shuttingDown = false;
let _lastHealth = {
  running: false,
  synced: false,
  chainId: null,
  contractAddress: null,
  lastIndexedBlock: -1,
  headBlock: null,
  safeHeadBlock: null,
  lagBlocks: null,
  confirmations: 0,
  status: 'IDLE',
  lastError: null,
  lastSyncedAt: null,
};

function getCursorId(chainId, contractAddress) {
  return `${chainId}:${String(contractAddress).toLowerCase()}`;
}

function getConfirmationDepth(chainId) {
  const configured = process.env.INDEXER_CONFIRMATIONS;
  if (configured !== undefined && configured !== '') {
    const n = parseInt(configured, 10);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  // Local Hardhat: 0 confirmations by default; public networks (e.g. Sepolia): 3
  return String(chainId) === '31337' ? 0 : 3;
}

function getChunkSize() {
  const n = parseInt(process.env.INDEXER_CHUNK_SIZE || '2000', 10);
  return Number.isInteger(n) && n > 0 ? n : 2000;
}

function resolveDeploymentBlock(chainId, contractAddress) {
  const envBlock = process.env.DEPLOYMENT_BLOCK;
  if (envBlock !== undefined && envBlock !== '') {
    const n = parseInt(envBlock, 10);
    if (Number.isInteger(n) && n >= 0) return n;
  }

  // Check deployments/*.json manifests matching both chainId and contract address
  try {
    const deployDir = path.resolve(__dirname, '../../deployments');
    if (fs.existsSync(deployDir)) {
      for (const file of fs.readdirSync(deployDir)) {
        if (!file.endsWith('.json')) continue;
        const manifest = JSON.parse(fs.readFileSync(path.join(deployDir, file), 'utf8'));
        if (
          String(manifest.chainId) === String(chainId) &&
          String(manifest.address || '').toLowerCase() === String(contractAddress).toLowerCase() &&
          Number.isInteger(Number(manifest.blockNumber)) &&
          Number(manifest.blockNumber) >= 0
        ) {
          return Number(manifest.blockNumber);
        }
      }
    }
  } catch (_) {}

  return 0;
}

async function getBlockTimestamp(provider, blockNumber, blockCache) {
  if (blockCache.has(blockNumber)) return blockCache.get(blockNumber);
  const rawHex = '0x' + Number(blockNumber).toString(16);
  const block = await retryRead(() => provider.send('eth_getBlockByNumber', [rawHex, false]), {
    label: `getBlock(${blockNumber})`,
  });
  const info = {
    hash: block?.hash || null,
    timestamp: block?.timestamp != null ? new Date(parseInt(block.timestamp, 16) * 1000) : null,
  };
  blockCache.set(blockNumber, info);
  return info;
}

async function wipeProjections(scope) {
  await Promise.all([
    IndexedEvent.deleteMany(scope),
    IndexedHarvest.deleteMany(scope),
    IndexedPacket.deleteMany(scope),
  ]);
}

async function upsertEvent(eventDoc) {
  const filter = {
    chainId: eventDoc.chainId,
    contractAddress: eventDoc.contractAddress,
    txHash: eventDoc.txHash,
    logIndex: eventDoc.logIndex,
  };
  await IndexedEvent.findOneAndUpdate(filter, { $set: eventDoc }, { upsert: true, new: true });
}

async function applyHarvestProjection({ scope, contract, batchId, txHash, blockNumber, blockHash, timestamp }) {
  const [harvest, stock] = await Promise.all([
    retryRead(() => contract.getHarvest(batchId), { label: 'getHarvest' }),
    retryRead(() => contract.getBatchStock(batchId), { label: 'getBatchStock' }),
  ]);
  const quantityGm = Number(stock.quantityGm ?? stock[0] ?? harvest.quantity_gm ?? 0);
  const availableGm = Number(stock.availableGm ?? stock[1] ?? 0);
  const usedGm = Number(stock.usedGm ?? stock[2] ?? 0);
  const remainingGm = Number(stock.remainingGm ?? stock[3] ?? 0);

  await IndexedHarvest.findOneAndUpdate(
    { ...scope, batchId },
    {
      $set: {
        ...scope,
        batchId,
        farmerId: String(harvest.farmer_id || ''),
        productName: String(harvest.product_name || ''),
        harvestDate: String(harvest.harvest_date || ''),
        quantityGm,
        availableGm,
        usedGm,
        remainingGm,
        harvestTxHash: txHash,
        harvestBlockNumber: blockNumber,
        harvestTimestamp: timestamp,
        lastBlockNumber: blockNumber,
        lastBlockHash: blockHash,
      },
    },
    { upsert: true, new: true }
  );

  // Best-effort sync of BatchStock mirror
  await BatchStock.findOneAndUpdate(
    { batch_id: batchId },
    {
      $set: {
        farmer_id: String(harvest.farmer_id || ''),
        batch_id: batchId,
        quantity_gm: quantityGm,
        available_gm: availableGm,
        used_gm: usedGm,
      },
    },
    { upsert: true, new: true }
  ).catch(() => {});
}

async function applyProcessingProjection({ scope, contract, batchId, txHash, blockNumber, blockHash, timestamp }) {
  const bp = await retryRead(() => contract.getBatchProcessing(batchId), { label: 'getBatchProcessing' });
  await IndexedHarvest.findOneAndUpdate(
    { ...scope, batchId },
    {
      $set: {
        processingRecorded: true,
        moistureContentBps: Number(bp.moisture_content_bps ?? 0),
        curcuminContentBps: Number(bp.curcumin_content_bps ?? 0),
        processingTxHash: txHash,
        processingBlockNumber: blockNumber,
        processingTimestamp: timestamp,
        lastBlockNumber: blockNumber,
        lastBlockHash: blockHash,
      },
    },
    { upsert: true, new: true }
  );
}

async function applyPacketRegisteredProjection({ scope, contract, packetId, batchId, txHash, blockNumber, blockHash, timestamp }) {
  const [pkt, stock] = await Promise.all([
    retryRead(() => contract.getPacket(packetId), { label: 'getPacket' }),
    retryRead(() => contract.getBatchStock(batchId), { label: 'getBatchStock' }),
  ]);

  await IndexedPacket.findOneAndUpdate(
    { ...scope, packetId },
    {
      $set: {
        ...scope,
        packetId,
        batchId: String(pkt.batch_id || batchId),
        currentStage: String(pkt.current_stage || 'processing'),
        'stageTxHashes.processing': txHash,
        'stageTimestamps.processing': timestamp,
        lastBlockNumber: blockNumber,
        lastBlockHash: blockHash,
      },
      $setOnInsert: {
        isSold: false,
        soldAt: null,
        soldTxHash: null,
        soldBy: null,
      },
    },
    { upsert: true, new: true }
  );

  // Keep parent batch remainingGm current on-chain
  await IndexedHarvest.findOneAndUpdate(
    { ...scope, batchId },
    {
      $set: {
        usedGm: Number(stock.usedGm ?? stock[2] ?? 0),
        remainingGm: Number(stock.remainingGm ?? stock[3] ?? 0),
        lastBlockNumber: blockNumber,
        lastBlockHash: blockHash,
      },
    }
  );
}

async function applyPacketStageUpdatedProjection({ scope, contract, packetId, newStage, txHash, blockNumber, blockHash, timestamp }) {
  let actorId = null;
  if (newStage === 'distributor') {
    const d = await retryRead(() => contract.getDistributor(packetId), { label: 'getDistributor' });
    actorId = String(d.distributor_id || '') || null;
  } else if (newStage === 'supplier') {
    const s = await retryRead(() => contract.getSupplier(packetId), { label: 'getSupplier' });
    actorId = String(s.supplier_id || '') || null;
  } else if (newStage === 'shopkeeper') {
    const sh = await retryRead(() => contract.getShopkeeper(packetId), { label: 'getShopkeeper' });
    actorId = String(sh.shopkeeper_id || '') || null;
  }

  const pkt = await retryRead(() => contract.getPacket(packetId), { label: 'getPacket' });
  const stageKey = String(newStage || pkt.current_stage || '');
  const setFields = {
    batchId: String(pkt.batch_id || ''),
    currentStage: stageKey,
    lastBlockNumber: blockNumber,
    lastBlockHash: blockHash,
  };
  if (['distributor', 'supplier', 'shopkeeper'].includes(stageKey)) {
    setFields[`stageTxHashes.${stageKey}`] = txHash;
    setFields[`stageTimestamps.${stageKey}`] = timestamp;
    setFields[`stageActors.${stageKey}`] = actorId;
  }

  await IndexedPacket.findOneAndUpdate(
    { ...scope, packetId },
    { $set: setFields },
    { upsert: true, new: true }
  );

  return actorId;
}

async function resolvePlainPacketIdFromSoldLog({ provider, iface, log }) {
  // PacketSold(string indexed packet_id, string indexed batch_id, string shopkeeper_id, uint256 timestamp)
  // Indexed strings are hashed in log topics; decode original plaintext from tx calldata!
  try {
    const tx = await retryRead(() => provider.getTransaction(log.transactionHash), {
      label: 'getTransaction(PacketSold)',
    });
    if (tx && tx.data) {
      const parsedTx = iface.parseTransaction({ data: tx.data });
      if (parsedTx && parsedTx.name === 'markPacketSold') {
        return String(parsedTx.args[0] || '');
      }
    }
  } catch (_) {}
  return null;
}

async function applyPacketSoldProjection({ scope, contract, packetId, shopkeeperId, soldAtDate, txHash, blockNumber, blockHash }) {
  if (!packetId) return;
  const [pkt, sale] = await Promise.all([
    retryRead(() => contract.getPacket(packetId), { label: 'getPacket' }),
    retryRead(() => contract.getSaleInfo(packetId), { label: 'getSaleInfo' }),
  ]);
  const authoritativeSoldAt = Number(sale.soldAt ?? sale[1] ?? 0) > 0
    ? new Date(Number(sale.soldAt ?? sale[1]) * 1000)
    : soldAtDate;

  await IndexedPacket.findOneAndUpdate(
    { ...scope, packetId },
    {
      $set: {
        batchId: String(pkt.batch_id || ''),
        currentStage: String(pkt.current_stage || 'shopkeeper'),
        isSold: Boolean(sale.sold ?? sale[0] ?? true),
        soldAt: authoritativeSoldAt,
        soldTxHash: txHash,
        soldBy: String(sale.shopkeeperId ?? sale[2] ?? shopkeeperId ?? ''),
        lastBlockNumber: blockNumber,
        lastBlockHash: blockHash,
      },
    },
    { upsert: true, new: true }
  );
}

/**
 * Rebuild IndexedHarvest / IndexedPacket projections for all batches/packets
 * touched by blocks > commonBlock after a reorg rollback.
 */
async function replayAffectedProjectionsFromSurvivingEvents({ scope, contract, affectedBatches, affectedPackets }) {
  for (const batchId of affectedBatches) {
    const events = await IndexedEvent.find({
      ...scope,
      batchId,
      eventName: { $in: ['HarvestRecorded', 'BatchProcessingRecorded'] },
    }).sort({ blockNumber: 1, logIndex: 1 }).lean();

    if (events.length === 0) {
      await IndexedHarvest.deleteOne({ ...scope, batchId });
      continue;
    }
    await IndexedHarvest.deleteOne({ ...scope, batchId });
    for (const ev of events) {
      if (ev.eventName === 'HarvestRecorded') {
        await applyHarvestProjection({
          scope, contract, batchId,
          txHash: ev.txHash, blockNumber: ev.blockNumber, blockHash: ev.blockHash, timestamp: ev.timestamp,
        });
      } else if (ev.eventName === 'BatchProcessingRecorded') {
        await applyProcessingProjection({
          scope, contract, batchId,
          txHash: ev.txHash, blockNumber: ev.blockNumber, blockHash: ev.blockHash, timestamp: ev.timestamp,
        });
      }
    }
  }

  for (const packetId of affectedPackets) {
    const events = await IndexedEvent.find({
      ...scope,
      packetId,
      eventName: { $in: ['PacketRegisteredPlain', 'PacketStageUpdatedPlain', 'PacketSold'] },
    }).sort({ blockNumber: 1, logIndex: 1 }).lean();

    if (events.length === 0) {
      await IndexedPacket.deleteOne({ ...scope, packetId });
      continue;
    }
    await IndexedPacket.deleteOne({ ...scope, packetId });
    for (const ev of events) {
      if (ev.eventName === 'PacketRegisteredPlain') {
        await applyPacketRegisteredProjection({
          scope, contract, packetId, batchId: ev.batchId,
          txHash: ev.txHash, blockNumber: ev.blockNumber, blockHash: ev.blockHash, timestamp: ev.timestamp,
        });
      } else if (ev.eventName === 'PacketStageUpdatedPlain') {
        await applyPacketStageUpdatedProjection({
          scope, contract, packetId, newStage: ev.data?.newStage,
          txHash: ev.txHash, blockNumber: ev.blockNumber, blockHash: ev.blockHash, timestamp: ev.timestamp,
        });
      } else if (ev.eventName === 'PacketSold') {
        await applyPacketSoldProjection({
          scope, contract, packetId, shopkeeperId: ev.actorId, soldAtDate: ev.timestamp,
          txHash: ev.txHash, blockNumber: ev.blockNumber, blockHash: ev.blockHash,
        });
      }
    }
  }
}

async function detectAndHandleReorgOrReset({ provider, contract, scope, cursor, headBlock }) {
  if (cursor.lastBlock < cursor.deploymentBlock) {
    return { action: 'NONE', cursor };
  }

  // Case 1: Tip regressed below cursor -> definite local chain reset or deep reorg
  if (headBlock < cursor.lastBlock) {
    await wipeProjections(scope);
    const resetCursor = await SyncCursor.findOneAndUpdate(
      { _id: cursor._id },
      {
        $set: {
          lastBlock: cursor.deploymentBlock - 1,
          lastBlockHash: null,
          status: 'SYNCING',
          lastError: 'Chain height regressed below cursor; projections reset for clean re-index.',
        },
      },
      { new: true }
    );
    return { action: 'CHAIN_RESET', cursor: resetCursor };
  }

  // Case 2: Check block hash at cursor.lastBlock (uncached direct RPC call for reorg detection!)
  const cursorHex = '0x' + Number(cursor.lastBlock).toString(16);
  const liveBlockAtCursor = await retryRead(
    () => provider.send('eth_getBlockByNumber', [cursorHex, false]),
    { label: `getBlock(${cursor.lastBlock})` }
  );
  if (cursor.lastBlockHash && liveBlockAtCursor?.hash === cursor.lastBlockHash) {
    return { action: 'NONE', cursor };
  }

  // Block hash mismatch! Walk backward through distinct indexed block numbers to find last common canonical block.
  const distinctEvents = await IndexedEvent.find({
    ...scope,
    blockNumber: { $lte: cursor.lastBlock },
  }).sort({ blockNumber: -1 }).lean();

  const seenBlocks = new Map();
  for (const ev of distinctEvents) {
    if (!seenBlocks.has(ev.blockNumber)) {
      seenBlocks.set(ev.blockNumber, ev.blockHash);
    }
  }

  let commonBlock = null;
  let commonBlockHash = null;
  for (const [bNum, storedHash] of seenBlocks.entries()) {
    const bHex = '0x' + Number(bNum).toString(16);
    const liveBlock = await retryRead(
      () => provider.send('eth_getBlockByNumber', [bHex, false]),
      { label: `getBlock(${bNum})` }
    );
    if (liveBlock?.hash && liveBlock.hash === storedHash) {
      commonBlock = bNum;
      commonBlockHash = liveBlock.hash;
      break;
    }
  }

  if (commonBlock === null) {
    // No common block found (e.g. fresh Hardhat node reset) -> wipe and re-index from deploymentBlock
    await wipeProjections(scope);
    const resetCursor = await SyncCursor.findOneAndUpdate(
      { _id: cursor._id },
      {
        $set: {
          lastBlock: cursor.deploymentBlock - 1,
          lastBlockHash: null,
          status: 'SYNCING',
          lastError: 'No common canonical block found; projections reset for clean re-index.',
        },
      },
      { new: true }
    );
    return { action: 'CHAIN_RESET', cursor: resetCursor };
  }

  // Roll back orphaned events above commonBlock and rebuild affected projections
  const orphanedEvents = await IndexedEvent.find({
    ...scope,
    blockNumber: { $gt: commonBlock },
  }).lean();

  const affectedBatches = new Set();
  const affectedPackets = new Set();
  for (const ev of orphanedEvents) {
    if (ev.batchId) affectedBatches.add(ev.batchId);
    if (ev.packetId) affectedPackets.add(ev.packetId);
  }

  await IndexedEvent.deleteMany({ ...scope, blockNumber: { $gt: commonBlock } });
  await replayAffectedProjectionsFromSurvivingEvents({
    scope,
    contract,
    affectedBatches,
    affectedPackets,
  });

  const rewoundCursor = await SyncCursor.findOneAndUpdate(
    { _id: cursor._id },
    {
      $set: {
        lastBlock: commonBlock,
        lastBlockHash: commonBlockHash,
        status: 'SYNCING',
        lastError: `Reorg detected above block ${commonBlock}; rolled back ${orphanedEvents.length} orphaned event(s).`,
      },
    },
    { new: true }
  );

  return {
    action: 'REORG_ROLLED_BACK',
    rolledBackToBlock: commonBlock,
    rolledBackEvents: orphanedEvents.length,
    cursor: rewoundCursor,
  };
}

/**
 * Perform a single serialized incremental sync pass from cursor.lastBlock + 1 to safeHead.
 */
async function syncOnce({ forceFromDeployment = false } = {}) {
  return _syncMutex.runExclusive(async () => {
    const contract = await getContractAsync();
    const provider = getProvider();
    const chainId = String(await getVerifiedChainId());
    const contractAddress = String(contract.target || contract.address).toLowerCase();
    const scope = { chainId, contractAddress };
    const cursorId = getCursorId(chainId, contractAddress);
    const deploymentBlock = resolveDeploymentBlock(chainId, contractAddress);
    const confirmations = getConfirmationDepth(chainId);

    // 1) Verify deployed bytecode exists (detect stale address / reset local node)
    const code = await retryRead(() => provider.getCode(contractAddress), { label: 'getCode(indexer)' });
    if (!code || code === '0x') {
      await SyncCursor.findOneAndUpdate(
        { _id: cursorId },
        {
          $set: {
            chainId,
            contractAddress,
            deploymentBlock,
            status: 'RESET_REQUIRED',
            lastError: 'No contract bytecode found at configured CONTRACT_ADDRESS.',
          },
        },
        { upsert: true, new: true }
      );
      _lastHealth = {
        ..._lastHealth,
        synced: false,
        chainId,
        contractAddress,
        status: 'RESET_REQUIRED',
        lastError: 'No contract bytecode found at configured CONTRACT_ADDRESS.',
      };
      return { ok: false, action: 'MISSING_CONTRACT', eventsIndexed: 0 };
    }

    const headBlockHex = await retryRead(() => provider.send('eth_blockNumber', []), { label: 'eth_blockNumber' });
    const headBlock = typeof headBlockHex === 'string' ? parseInt(headBlockHex, 16) : Number(headBlockHex);
    const safeHead = Math.max(-1, headBlock - confirmations);

    let cursor = await SyncCursor.findOne({ _id: cursorId }).lean();
    if (!cursor || forceFromDeployment) {
      if (forceFromDeployment) await wipeProjections(scope);
      cursor = await SyncCursor.findOneAndUpdate(
        { _id: cursorId },
        {
          $set: {
            chainId,
            contractAddress,
            deploymentBlock,
            lastBlock: deploymentBlock - 1,
            lastBlockHash: null,
            status: 'SYNCING',
            lastError: null,
          },
        },
        { upsert: true, new: true }
      );
    }

    // 2) Detect reorg or local Hardhat chain reset
    const divergence = forceFromDeployment
      ? { action: 'FULL_REBUILD', cursor }
      : await detectAndHandleReorgOrReset({ provider, contract, scope, cursor, headBlock });
    cursor = divergence.cursor;

    const fromStart = Math.max(deploymentBlock, cursor.lastBlock + 1);
    let totalEventsIndexed = 0;
    const chunkSize = getChunkSize();
    const iface = contract.interface;
    const blockCache = new Map();

    if (fromStart <= safeHead) {
      for (let chunkFrom = fromStart; chunkFrom <= safeHead; chunkFrom += chunkSize) {
        const chunkTo = Math.min(safeHead, chunkFrom + chunkSize - 1);
        // Use direct uncached eth_getLogs RPC call so fast reorgs never read ethers v6's 250ms cache
        const fromHex = '0x' + Number(chunkFrom).toString(16);
        const toHex = '0x' + Number(chunkTo).toString(16);
        const rawLogs = await retryRead(
          () => provider.send('eth_getLogs', [{ address: contractAddress, fromBlock: fromHex, toBlock: toHex }]),
          { label: `getLogs(${chunkFrom}-${chunkTo})` }
        );
        const logs = (rawLogs || []).map((l) => ({
          ...l,
          blockNumber: typeof l.blockNumber === 'string' ? parseInt(l.blockNumber, 16) : Number(l.blockNumber),
          logIndex: typeof l.logIndex === 'string' ? parseInt(l.logIndex, 16) : Number(l.logIndex ?? l.index ?? 0),
          index: typeof l.logIndex === 'string' ? parseInt(l.logIndex, 16) : Number(l.index ?? l.logIndex ?? 0),
        }));

        logs.sort((a, b) => (a.blockNumber - b.blockNumber) || (a.logIndex - b.logIndex));

        for (const log of logs) {
          let parsed;
          try {
            parsed = iface.parseLog({ topics: log.topics, data: log.data });
          } catch {
            continue;
          }
          if (!parsed || !INDEXER_EVENTS.has(parsed.name)) continue;

          const logIndex = Number(log.index ?? log.logIndex ?? 0);
          const blockInfo = await getBlockTimestamp(provider, log.blockNumber, blockCache);
          const blockHash = log.blockHash || blockInfo.hash;
          const eventTimestamp = blockInfo.timestamp;

          if (parsed.name === 'HarvestRecorded') {
            const farmerId = String(parsed.args.farmer_id);
            const batchId = String(parsed.args.batch_id);
            const ts = parsed.args.timestamp ? new Date(Number(parsed.args.timestamp) * 1000) : eventTimestamp;
            await upsertEvent({
              ...scope, blockNumber: log.blockNumber, blockHash, txHash: log.transactionHash, logIndex,
              eventName: 'HarvestRecorded', batchId, packetId: null, actorId: farmerId, timestamp: ts,
              data: {
                quantityGm: Number(parsed.args.quantity_gm),
                availableGm: Number(parsed.args.available_gm),
              },
            });
            await applyHarvestProjection({
              scope, contract, batchId, txHash: log.transactionHash,
              blockNumber: log.blockNumber, blockHash, timestamp: ts,
            });
            totalEventsIndexed++;
          } else if (parsed.name === 'BatchProcessingRecorded') {
            const batchId = String(parsed.args.batch_id);
            const ts = parsed.args.timestamp ? new Date(Number(parsed.args.timestamp) * 1000) : eventTimestamp;
            await upsertEvent({
              ...scope, blockNumber: log.blockNumber, blockHash, txHash: log.transactionHash, logIndex,
              eventName: 'BatchProcessingRecorded', batchId, packetId: null, actorId: null, timestamp: ts,
              data: {
                moistureContentBps: Number(parsed.args.moisture_content_bps),
                curcuminContentBps: Number(parsed.args.curcumin_content_bps),
              },
            });
            await applyProcessingProjection({
              scope, contract, batchId, txHash: log.transactionHash,
              blockNumber: log.blockNumber, blockHash, timestamp: ts,
            });
            totalEventsIndexed++;
          } else if (parsed.name === 'PacketRegisteredPlain') {
            const packetId = String(parsed.args.unique_packet_id);
            const batchId = String(parsed.args.batch_id);
            await upsertEvent({
              ...scope, blockNumber: log.blockNumber, blockHash, txHash: log.transactionHash, logIndex,
              eventName: 'PacketRegisteredPlain', batchId, packetId, actorId: null, timestamp: eventTimestamp,
              data: { currentStage: String(parsed.args.current_stage) },
            });
            await applyPacketRegisteredProjection({
              scope, contract, packetId, batchId, txHash: log.transactionHash,
              blockNumber: log.blockNumber, blockHash, timestamp: eventTimestamp,
            });
            totalEventsIndexed++;
          } else if (parsed.name === 'PacketStageUpdatedPlain') {
            const packetId = String(parsed.args.unique_packet_id);
            const prevStage = String(parsed.args.previous_stage);
            const newStage = String(parsed.args.new_stage);
            const actorId = await applyPacketStageUpdatedProjection({
              scope, contract, packetId, newStage, txHash: log.transactionHash,
              blockNumber: log.blockNumber, blockHash, timestamp: eventTimestamp,
            });
            const pktDoc = await IndexedPacket.findOne({ ...scope, packetId }).lean();
            await upsertEvent({
              ...scope, blockNumber: log.blockNumber, blockHash, txHash: log.transactionHash, logIndex,
              eventName: 'PacketStageUpdatedPlain', batchId: pktDoc?.batchId || null, packetId, actorId,
              timestamp: eventTimestamp,
              data: { previousStage: prevStage, newStage },
            });
            totalEventsIndexed++;
          } else if (parsed.name === 'PacketSold') {
            const shopkeeperId = String(parsed.args.shopkeeper_id);
            const ts = parsed.args.timestamp ? new Date(Number(parsed.args.timestamp) * 1000) : eventTimestamp;
            const plainPacketId = await resolvePlainPacketIdFromSoldLog({ provider, iface, log });
            let batchId = null;
            if (plainPacketId) {
              const pkt = await retryRead(() => contract.getPacket(plainPacketId), { label: 'getPacket(sold)' });
              batchId = String(pkt.batch_id || '') || null;
              await applyPacketSoldProjection({
                scope, contract, packetId: plainPacketId, shopkeeperId, soldAtDate: ts,
                txHash: log.transactionHash, blockNumber: log.blockNumber, blockHash,
              });
            }
            await upsertEvent({
              ...scope, blockNumber: log.blockNumber, blockHash, txHash: log.transactionHash, logIndex,
              eventName: 'PacketSold', batchId, packetId: plainPacketId, actorId: shopkeeperId, timestamp: ts,
              data: { shopkeeperId },
            });
            totalEventsIndexed++;
          }
        }

        // Advance cursor ONLY after every event & projection in this chunk succeeded
        const endBlockInfo = await getBlockTimestamp(provider, chunkTo, blockCache);
        cursor = await SyncCursor.findOneAndUpdate(
          { _id: cursorId },
          {
            $set: {
              lastBlock: chunkTo,
              lastBlockHash: endBlockInfo.hash,
              lastSyncedAt: new Date(),
              status: 'IDLE',
              lastError: null,
            },
          },
          { new: true }
        );
      }
    } else {
      cursor = await SyncCursor.findOneAndUpdate(
        { _id: cursorId },
        { $set: { status: 'IDLE', lastSyncedAt: new Date(), lastError: null } },
        { new: true }
      );
    }

    const lagBlocks = Math.max(0, safeHead - (cursor.lastBlock ?? -1));
    _lastHealth = {
      running: Boolean(_pollTimer),
      synced: lagBlocks === 0,
      chainId,
      contractAddress,
      lastIndexedBlock: cursor.lastBlock,
      headBlock,
      safeHeadBlock: safeHead,
      lagBlocks,
      confirmations,
      status: cursor.status,
      lastError: null,
      lastSyncedAt: cursor.lastSyncedAt,
    };

    return {
      ok: true,
      action: divergence.action,
      ...(divergence.rolledBackToBlock != null ? { rolledBackToBlock: divergence.rolledBackToBlock } : {}),
      ...(divergence.rolledBackEvents != null ? { rolledBackEvents: divergence.rolledBackEvents } : {}),
      eventsIndexed: totalEventsIndexed,
      lastIndexedBlock: cursor.lastBlock,
      headBlock,
      safeHeadBlock: safeHead,
      lagBlocks,
    };
  });
}

function runTrackedSync() {
  if (_shuttingDown) return Promise.resolve(null);
  if (_inFlightSync) return _inFlightSync;
  _inFlightSync = syncOnce()
    .catch((err) => {
      console.error('[indexer] Sync error:', err.message);
      _lastHealth = { ..._lastHealth, synced: false, status: 'ERROR', lastError: err.message };
      return null;
    })
    .finally(() => {
      _inFlightSync = null;
    });
  return _inFlightSync;
}

function startIndexer() {
  if (_pollTimer) return false; // Prevent duplicate background workers
  _shuttingDown = false;
  const intervalMs = Number(process.env.INDEXER_POLL_MS || 5000);
  runTrackedSync();
  _pollTimer = setInterval(() => {
    runTrackedSync();
  }, intervalMs);
  if (typeof _pollTimer.unref === 'function') _pollTimer.unref();
  _lastHealth = { ..._lastHealth, running: true };
  return true;
}

async function stopIndexer(waitTimeoutMs = 5000) {
  _shuttingDown = true;
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
  if (_inFlightSync) {
    let timer;
    await Promise.race([
      _inFlightSync,
      new Promise((resolve) => {
        timer = setTimeout(resolve, waitTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]).finally(() => clearTimeout(timer));
  }
  _lastHealth = { ..._lastHealth, running: false };
}

function getIndexerHealth() {
  return { ..._lastHealth };
}

async function getActiveScope() {
  const contract = await getContractAsync();
  const chainId = String(await getVerifiedChainId());
  const contractAddress = String(contract.target || contract.address).toLowerCase();
  return { chainId, contractAddress, contract };
}

module.exports = {
  INDEXER_EVENTS,
  getCursorId,
  getConfirmationDepth,
  resolveDeploymentBlock,
  getActiveScope,
  syncOnce,
  startIndexer,
  stopIndexer,
  getIndexerHealth,
  wipeProjections,
};
