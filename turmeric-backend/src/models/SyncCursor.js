const mongoose = require('mongoose');

const syncCursorSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true }, // `${chainId}:${contractAddressLower}`
    chainId: { type: String, required: true, index: true },
    contractAddress: { type: String, required: true, lowercase: true, trim: true },
    deploymentBlock: { type: Number, required: true, default: 0 },
    lastBlock: { type: Number, required: true, default: -1 },
    lastBlockHash: { type: String, default: null },
    lastSyncedAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['IDLE', 'SYNCING', 'ERROR', 'RESET_REQUIRED'],
      default: 'IDLE',
    },
    lastError: { type: String, default: null },
  },
  { timestamps: true, versionKey: false }
);

module.exports = mongoose.model('SyncCursor', syncCursorSchema);
