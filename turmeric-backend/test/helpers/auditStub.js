const { AuditLog, AuditChainState } = require('../../src/models/AuditLog');

/**
 * Test-only in-memory stub for AuditLog & AuditChainState.
 * Use ONLY in test suites where audit persistence is NOT under test so they
 * do not stall on Mongoose's 10s buffering timeout when MongoDB is disconnected.
 * Do NOT use in phase2d2-audit.test.js, which tests real audit behavior.
 */
function installAuditStub() {
  const originals = {
    stateFindOne: AuditChainState.findOne,
    stateCreate: AuditChainState.create,
    stateFindOneAndUpdate: AuditChainState.findOneAndUpdate,
    logCreate: AuditLog.create,
  };

  let seq = 0;
  let lastHash = '0'.repeat(64);
  const entries = [];

  AuditChainState.findOne = () => ({
    lean: async () => ({ _id: 'global', sequence: seq, lastHash }),
  });
  AuditChainState.create = async (doc) => {
    seq = doc.sequence ?? 0;
    lastHash = doc.lastHash ?? lastHash;
    return { _id: 'global', sequence: seq, lastHash };
  };
  AuditChainState.findOneAndUpdate = async (_filter, update) => {
    if (update?.$set) {
      if (update.$set.sequence !== undefined) seq = update.$set.sequence;
      if (update.$set.lastHash !== undefined) lastHash = update.$set.lastHash;
    }
    return { _id: 'global', sequence: seq, lastHash };
  };
  AuditLog.create = async (doc) => {
    entries.push(doc);
    return doc;
  };

  return {
    entries,
    reset() {
      seq = 0;
      lastHash = '0'.repeat(64);
      entries.length = 0;
    },
    restore() {
      AuditChainState.findOne = originals.stateFindOne;
      AuditChainState.create = originals.stateCreate;
      AuditChainState.findOneAndUpdate = originals.stateFindOneAndUpdate;
      AuditLog.create = originals.logCreate;
    },
  };
}

module.exports = { installAuditStub };
