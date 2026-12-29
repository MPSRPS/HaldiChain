const mongoose = require('mongoose');

const indexedHarvestSchema = new mongoose.Schema(
  {
    chainId: { type: String, required: true },
    contractAddress: { type: String, required: true, lowercase: true, trim: true },
    batchId: { type: String, required: true, trim: true },
    farmerId: { type: String, required: true, trim: true, index: true },
    productName: { type: String, default: '' },
    harvestDate: { type: String, default: '' },
    quantityGm: { type: Number, default: 0 },
    availableGm: { type: Number, default: 0 },
    usedGm: { type: Number, default: 0 },
    remainingGm: { type: Number, default: 0 },
    processingRecorded: { type: Boolean, default: false },
    moistureContentBps: { type: Number, default: null },
    curcuminContentBps: { type: Number, default: null },
    harvestTxHash: { type: String, default: null },
    harvestBlockNumber: { type: Number, default: null },
    harvestTimestamp: { type: Date, default: null },
    processingTxHash: { type: String, default: null },
    processingBlockNumber: { type: Number, default: null },
    processingTimestamp: { type: Date, default: null },
    lastBlockNumber: { type: Number, default: 0 },
    lastBlockHash: { type: String, default: null },
  },
  { timestamps: true, versionKey: false }
);

indexedHarvestSchema.index(
  { chainId: 1, contractAddress: 1, batchId: 1 },
  { unique: true, name: 'uniq_indexed_harvest_batch' }
);
indexedHarvestSchema.index({ chainId: 1, contractAddress: 1, farmerId: 1 });

module.exports = mongoose.model('IndexedHarvest', indexedHarvestSchema);
