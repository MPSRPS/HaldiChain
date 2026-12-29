const SyncCursor = require('../models/SyncCursor');
const IndexedEvent = require('../models/IndexedEvent');
const IndexedHarvest = require('../models/IndexedHarvest');
const IndexedPacket = require('../models/IndexedPacket');
const BatchStock = require('../models/BatchStock');
const { getContractAsync, getProvider, getVerifiedChainId } = require('../config/blockchain');
const { syncOnce, getCursorId } = require('./indexer');
const { recordAuditSafe } = require('./auditService');
const { retryRead, fetchLogsChunked } = require('../utils/rpc');

/**
 * Read-only reconciliation comparing MongoDB projections against live authoritative on-chain state.
 * Never mutates blockchain or database records.
 */
async function runReconciliation() {
  const contract = await getContractAsync();
  const provider = getProvider();
  const chainId = String(await getVerifiedChainId());
  const contractAddress = String(contract.target || contract.address).toLowerCase();
  const scope = { chainId, contractAddress };

  const code = await retryRead(() => provider.getCode(contractAddress), { label: 'reconcile:getCode' });
  if (!code || code === '0x') {
    return {
      inSync: false,
      chainId,
      contractAddress,
      error: 'No deployed contract bytecode found at configured CONTRACT_ADDRESS.',
      summary: { totalDiscrepancies: 1 },
    };
  }

  const cursor = await SyncCursor.findOne({ _id: getCursorId(chainId, contractAddress) }).lean();

  // Check for duplicate indexed events defensively (unique index should prevent these)
  const allEvents = await IndexedEvent.find(scope).lean();
  const eventKeys = new Set();
  const duplicateEvents = [];
  for (const ev of allEvents) {
    const k = `${ev.txHash}:${ev.logIndex}`;
    if (eventKeys.has(k)) {
      duplicateEvents.push({ txHash: ev.txHash, logIndex: ev.logIndex, eventName: ev.eventName });
    } else {
      eventKeys.add(k);
    }
  }

  // Gather authoritative batch IDs from on-chain HarvestRecorded logs (chunked for RPC free tiers)
  const harvestTopic = contract.interface.getEvent('HarvestRecorded').topicHash;
  const rawHarvestLogs = await fetchLogsChunked(provider, {
    address: contractAddress,
    topics: [harvestTopic],
    chainId,
    label: 'reconcile:HarvestRecorded',
  });
  const onChainBatchIds = Array.from(
    new Set(
      rawHarvestLogs
        .map((log) => {
          try {
            return String(contract.interface.parseLog({ topics: log.topics, data: log.data }).args.batch_id);
          } catch (_) {
            return '';
          }
        })
        .filter(Boolean)
    )
  );

  const indexedHarvests = await IndexedHarvest.find(scope).lean();
  const harvestByBatch = new Map(indexedHarvests.map((h) => [h.batchId, h]));

  const missingHarvestProjections = [];
  const staleBatchStock = [];
  const processingMismatches = [];
  const missingTxMetadata = [];

  for (const batchId of onChainBatchIds) {
    const [stock, hasProcessing] = await Promise.all([
      retryRead(() => contract.getBatchStock(batchId), { label: 'reconcile:getBatchStock' }),
      retryRead(() => contract.batchProcessingExists(batchId), { label: 'reconcile:batchProcessingExists' }),
    ]);

    const chainQty = Number(stock.quantityGm ?? stock[0] ?? 0);
    const chainAvail = Number(stock.availableGm ?? stock[1] ?? 0);
    const chainUsed = Number(stock.usedGm ?? stock[2] ?? 0);

    const proj = harvestByBatch.get(batchId);
    if (!proj) {
      missingHarvestProjections.push(batchId);
    } else {
      if (proj.quantityGm !== chainQty || proj.availableGm !== chainAvail || proj.usedGm !== chainUsed) {
        staleBatchStock.push({
          source: 'IndexedHarvest',
          batchId,
          chain: { quantityGm: chainQty, availableGm: chainAvail, usedGm: chainUsed },
          db: { quantityGm: proj.quantityGm, availableGm: proj.availableGm, usedGm: proj.usedGm },
        });
      }
      if (Boolean(proj.processingRecorded) !== Boolean(hasProcessing)) {
        processingMismatches.push({
          batchId,
          chainProcessingRecorded: Boolean(hasProcessing),
          dbProcessingRecorded: Boolean(proj.processingRecorded),
        });
      } else if (hasProcessing) {
        const bp = await retryRead(() => contract.getBatchProcessing(batchId), { label: 'reconcile:getBatchProcessing' });
        if (
          Number(proj.moistureContentBps) !== Number(bp.moisture_content_bps) ||
          Number(proj.curcuminContentBps) !== Number(bp.curcumin_content_bps)
        ) {
          processingMismatches.push({
            batchId,
            chain: {
              moistureContentBps: Number(bp.moisture_content_bps),
              curcuminContentBps: Number(bp.curcumin_content_bps),
            },
            db: {
              moistureContentBps: proj.moistureContentBps,
              curcuminContentBps: proj.curcuminContentBps,
            },
          });
        }
      }
      if (!proj.harvestTxHash) {
        missingTxMetadata.push({ type: 'harvest', id: batchId, field: 'harvestTxHash' });
      }
      if (hasProcessing && !proj.processingTxHash) {
        missingTxMetadata.push({ type: 'processing', id: batchId, field: 'processingTxHash' });
      }
    }

    // Also verify BatchStock cache mirror if present
    const bs = await BatchStock.findOne({ batch_id: batchId }).lean();
    if (bs && (bs.quantity_gm !== chainQty || bs.available_gm !== chainAvail || bs.used_gm !== chainUsed)) {
      staleBatchStock.push({
        source: 'BatchStock',
        batchId,
        chain: { quantityGm: chainQty, availableGm: chainAvail, usedGm: chainUsed },
        db: { quantityGm: bs.quantity_gm, availableGm: bs.available_gm, usedGm: bs.used_gm },
      });
    }
  }

  // Verify packets against on-chain state (chunked for RPC free tiers)
  const pktTopic = contract.interface.getEvent('PacketRegisteredPlain').topicHash;
  const rawPktLogs = await fetchLogsChunked(provider, {
    address: contractAddress,
    topics: [pktTopic],
    chainId,
    label: 'reconcile:PacketRegisteredPlain',
  });
  const onChainPacketIds = Array.from(
    new Set(
      rawPktLogs
        .map((log) => {
          try {
            return String(contract.interface.parseLog({ topics: log.topics, data: log.data }).args.unique_packet_id);
          } catch (_) {
            return '';
          }
        })
        .filter(Boolean)
    )
  );

  const indexedPackets = await IndexedPacket.find(scope).lean();
  const pktById = new Map(indexedPackets.map((p) => [p.packetId, p]));

  const missingPacketProjections = [];
  const stageMismatches = [];
  const saleStatusMismatches = [];

  for (const packetId of onChainPacketIds) {
    const [chainPkt, saleInfo] = await Promise.all([
      retryRead(() => contract.getPacket(packetId), { label: 'reconcile:getPacket' }),
      retryRead(() => contract.getSaleInfo(packetId), { label: 'reconcile:getSaleInfo' }),
    ]);

    const chainStage = String(chainPkt.current_stage || '');
    const chainSold = Boolean(saleInfo.sold ?? saleInfo[0]);
    const proj = pktById.get(packetId);

    if (!proj) {
      missingPacketProjections.push(packetId);
      continue;
    }
    if (proj.currentStage !== chainStage) {
      stageMismatches.push({ packetId, chainStage, dbStage: proj.currentStage });
    }
    if (Boolean(proj.isSold) !== chainSold) {
      saleStatusMismatches.push({ packetId, chainSold, dbSold: Boolean(proj.isSold) });
    }
    if (chainSold && !proj.soldTxHash) {
      missingTxMetadata.push({ type: 'packet_sale', id: packetId, field: 'soldTxHash' });
    }
    if (!proj.stageTxHashes?.processing) {
      missingTxMetadata.push({ type: 'packet_stage', id: packetId, field: 'stageTxHashes.processing' });
    }
  }

  const totalDiscrepancies =
    duplicateEvents.length +
    missingHarvestProjections.length +
    staleBatchStock.length +
    processingMismatches.length +
    missingPacketProjections.length +
    stageMismatches.length +
    saleStatusMismatches.length +
    missingTxMetadata.length;

  return {
    inSync: totalDiscrepancies === 0,
    checkedAt: new Date().toISOString(),
    chainId,
    contractAddress,
    cursor: cursor
      ? { lastBlock: cursor.lastBlock, lastBlockHash: cursor.lastBlockHash, status: cursor.status }
      : null,
    summary: {
      totalBatchesOnChain: onChainBatchIds.length,
      totalPacketsOnChain: onChainPacketIds.length,
      totalIndexedEvents: allEvents.length,
      totalDiscrepancies,
    },
    discrepancies: {
      missingHarvestProjections,
      staleBatchStock,
      processingMismatches,
      missingPacketProjections,
      stageMismatches,
      saleStatusMismatches,
      missingTxMetadata,
      duplicateEvents,
    },
  };
}

/**
 * Rebuild ALL off-chain MongoDB projections strictly from canonical blockchain data.
 * Never modifies blockchain state. Requires explicit confirm === true safeguard.
 */
async function rebuildProjections({ confirm = false, actorId = 'admin', requestId = null } = {}) {
  if (confirm !== true) {
    const err = new Error('Rebuild safeguard: explicit { "confirm": true } is required to rebuild off-chain projections.');
    err.status = 400;
    throw err;
  }

  await recordAuditSafe({
    actorId,
    actorRole: 'admin',
    action: 'RECONCILE_REBUILD_START',
    resourceType: 'indexer',
    resourceId: 'global',
    outcome: 'SUCCESS',
    requestId,
  });

  const syncResult = await syncOnce({ forceFromDeployment: true });
  if (!syncResult.ok) {
    await recordAuditSafe({
      actorId,
      actorRole: 'admin',
      action: 'RECONCILE_REBUILD_COMPLETE',
      resourceType: 'indexer',
      resourceId: 'global',
      outcome: 'FAILURE',
      requestId,
      metadata: { action: syncResult.action },
    });
    const err = new Error('Cannot rebuild projections: contract bytecode not found on configured RPC.');
    err.status = 503;
    throw err;
  }

  const report = await runReconciliation();

  await recordAuditSafe({
    actorId,
    actorRole: 'admin',
    action: 'RECONCILE_REBUILD_COMPLETE',
    resourceType: 'indexer',
    resourceId: 'global',
    outcome: report.inSync ? 'SUCCESS' : 'FAILURE',
    requestId,
    metadata: {
      eventsIndexed: syncResult.eventsIndexed,
      lastIndexedBlock: syncResult.lastIndexedBlock,
      totalDiscrepancies: report.summary.totalDiscrepancies,
    },
  });

  return {
    message: 'Off-chain projections rebuilt strictly from authoritative blockchain data.',
    syncResult,
    reconciliation: report,
  };
}

module.exports = {
  runReconciliation,
  rebuildProjections,
};
