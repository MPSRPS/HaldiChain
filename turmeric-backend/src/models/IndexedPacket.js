const mongoose = require('mongoose');

const indexedPacketSchema = new mongoose.Schema(
  {
    chainId: { type: String, required: true },
    contractAddress: { type: String, required: true, lowercase: true, trim: true },
    packetId: { type: String, required: true, trim: true },
    batchId: { type: String, required: true, trim: true, index: true },
    currentStage: {
      type: String,
      enum: ['processing', 'distributor', 'supplier', 'shopkeeper'],
      required: true,
      index: true,
    },
    isSold: { type: Boolean, default: false, index: true },
    soldAt: { type: Date, default: null },
    soldTxHash: { type: String, default: null },
    soldBy: { type: String, default: null },
    stageTxHashes: {
      processing: { type: String, default: null },
      distributor: { type: String, default: null },
      supplier: { type: String, default: null },
      shopkeeper: { type: String, default: null },
    },
    stageTimestamps: {
      processing: { type: Date, default: null },
      distributor: { type: Date, default: null },
      supplier: { type: Date, default: null },
      shopkeeper: { type: Date, default: null },
    },
    stageActors: {
      distributor: { type: String, default: null },
      supplier: { type: String, default: null },
      shopkeeper: { type: String, default: null },
    },
    lastBlockNumber: { type: Number, default: 0 },
    lastBlockHash: { type: String, default: null },
  },
  { timestamps: true, versionKey: false }
);

indexedPacketSchema.index(
  { chainId: 1, contractAddress: 1, packetId: 1 },
  { unique: true, name: 'uniq_indexed_packet' }
);
indexedPacketSchema.index({ chainId: 1, contractAddress: 1, batchId: 1, currentStage: 1 });
indexedPacketSchema.index({ chainId: 1, contractAddress: 1, batchId: 1, currentStage: 1, isSold: 1 });

module.exports = mongoose.model('IndexedPacket', indexedPacketSchema);
