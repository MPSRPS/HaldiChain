const mongoose = require('mongoose');

const indexedEventSchema = new mongoose.Schema(
  {
    chainId: { type: String, required: true },
    contractAddress: { type: String, required: true, lowercase: true, trim: true },
    blockNumber: { type: Number, required: true, index: true },
    blockHash: { type: String, required: true },
    txHash: { type: String, required: true },
    logIndex: { type: Number, required: true },
    eventName: { type: String, required: true, index: true },
    batchId: { type: String, default: null, index: true },
    packetId: { type: String, default: null, index: true },
    actorId: { type: String, default: null, index: true },
    timestamp: { type: Date, default: null },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, versionKey: false }
);

// Prevent duplicate indexing across restarts, retries, and overlapping scans
indexedEventSchema.index(
  { chainId: 1, contractAddress: 1, txHash: 1, logIndex: 1 },
  { unique: true, name: 'uniq_indexed_event_log' }
);
indexedEventSchema.index({ chainId: 1, contractAddress: 1, blockNumber: 1 });
indexedEventSchema.index({ chainId: 1, contractAddress: 1, eventName: 1, batchId: 1 });
indexedEventSchema.index({ chainId: 1, contractAddress: 1, eventName: 1, packetId: 1 });

module.exports = mongoose.model('IndexedEvent', indexedEventSchema);
