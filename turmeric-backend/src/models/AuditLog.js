const mongoose = require('mongoose');

/**
 * Monotonic head-pointer document used to serialize hash-chain appends
 * safely across concurrent requests and multiple backend instances.
 */
const auditChainStateSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true }, // 'global'
    sequence: { type: Number, required: true, default: 0 },
    lastHash: { type: String, required: true, default: '0'.repeat(64) },
  },
  { timestamps: true, versionKey: false }
);

const auditLogSchema = new mongoose.Schema(
  {
    sequence: { type: Number, required: true, unique: true },
    prevHash: { type: String, required: true },
    entryHash: { type: String, required: true, unique: true },
    timestamp: { type: Date, required: true, default: () => new Date() },
    actorId: { type: String, required: true, trim: true, index: true },
    actorRole: {
      type: String,
      required: true,
      enum: ['admin', 'farmer', 'processing', 'distributor', 'supplier', 'shopkeeper', 'system', 'anonymous'],
      index: true,
    },
    action: { type: String, required: true, trim: true, index: true },
    resourceType: { type: String, required: true, trim: true, index: true },
    resourceId: { type: String, default: null, trim: true, index: true },
    outcome: {
      type: String,
      required: true,
      enum: ['SUCCESS', 'FAILURE', 'UNKNOWN'],
      index: true,
    },
    txHash: { type: String, default: null, index: true },
    requestId: { type: String, default: null, index: true },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  {
    versionKey: false,
    timestamps: false, // explicit timestamp field included in canonical hash
  }
);

auditLogSchema.index({ timestamp: -1, sequence: -1 });
auditLogSchema.index({ actorId: 1, timestamp: -1 });
auditLogSchema.index({ resourceType: 1, resourceId: 1, timestamp: -1 });

// Application-level append-only enforcement.
// NOTE: This protects against accidental/unauthorized app mutations, NOT against
// a privileged database administrator directly modifying MongoDB collections.
const BLOCKED_MUTATION_OPS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

for (const op of BLOCKED_MUTATION_OPS) {
  auditLogSchema.pre(op, function blockAuditMutation() {
    const err = new Error(`AuditLog is append-only: "${op}" operation is prohibited.`);
    err.status = 403;
    err.code = 'AUDIT_LOG_APPEND_ONLY';
    throw err;
  });
}

const AuditChainState = mongoose.model('AuditChainState', auditChainStateSchema);
const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = {
  AuditLog,
  AuditChainState,
  GENESIS_HASH: '0'.repeat(64),
  BLOCKED_MUTATION_OPS,
};
