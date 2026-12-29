const mongoose = require('mongoose');

const IDEMPOTENCY_STATUSES = ['IN_PROGRESS', 'COMPLETED', 'UNKNOWN', 'FAILED_PRE_SUBMIT'];

const idempotencyRecordSchema = new mongoose.Schema(
  {
    actorId: { type: String, required: true, trim: true },
    method: { type: String, required: true, uppercase: true, trim: true },
    route: { type: String, required: true, trim: true },
    key: { type: String, required: true, trim: true, minlength: 8, maxlength: 128 },
    fingerprint: { type: String, required: true },
    status: {
      type: String,
      required: true,
      enum: IDEMPOTENCY_STATUSES,
      default: 'IN_PROGRESS',
    },
    txHash: { type: String, default: null },
    txState: {
      type: String,
      enum: ['NOT_SUBMITTED', 'SUBMITTED_PENDING', 'CONFIRMED', 'REVERTED', 'UNKNOWN', null],
      default: null,
    },
    responseStatus: { type: Number, default: null },
    responseBody: { type: mongoose.Schema.Types.Mixed, default: null },
    // Null while IN_PROGRESS or UNKNOWN so uncertain/active records NEVER auto-expire!
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Unique compound index enforcing single reservation per (actor, method, route, key)
idempotencyRecordSchema.index(
  { actorId: 1, method: 1, route: 1, key: 1 },
  { unique: true, name: 'uniq_idempotency_scope' }
);

// Partial TTL index: ONLY expires COMPLETED or FAILED_PRE_SUBMIT records with a Date expiresAt.
// IN_PROGRESS and UNKNOWN records are strictly excluded from automatic expiration.
idempotencyRecordSchema.index(
  { expiresAt: 1 },
  {
    expireAfterSeconds: 0,
    name: 'ttl_completed_idempotency',
    partialFilterExpression: {
      status: { $in: ['COMPLETED', 'FAILED_PRE_SUBMIT'] },
      expiresAt: { $type: 'date' },
    },
  }
);

module.exports = mongoose.model('IdempotencyRecord', idempotencyRecordSchema);
module.exports.IDEMPOTENCY_STATUSES = IDEMPOTENCY_STATUSES;
