const jwt = require('jsonwebtoken');
const StageUser = require('../models/StageUser');
const { getJwtSecret } = require('../config/env');
const { extractBearerToken } = require('./auth');

const ROLE_MAP = {
  farmer: 'FARMER_ROLE',
  processing: 'PROCESSOR_ROLE',
  distributor: 'DISTRIBUTOR_ROLE',
  supplier: 'SUPPLIER_ROLE',
  shopkeeper: 'SHOPKEEPER_ROLE',
};

/**
 * Verify stage-user JWT AND reload authoritative identity (username, stage, isActive)
 * from MongoDB so deactivated users or spoofed payloads cannot perform stage actions.
 */
async function authenticateStageUser(req, res) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.', message: 'Authentication required.' });
    return null;
  }

  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret());
  } catch (err) {
    if (err.name === 'TokenExpiredError' || err.name === 'JsonWebTokenError' || err.name === 'NotBeforeError') {
      res.status(401).json({ error: 'Invalid or expired token.', message: 'Invalid or expired token.' });
      return null;
    }
    throw err;
  }

  if (decoded.type !== 'stage_user' || !decoded.id) {
    res.status(401).json({ error: 'Invalid token type.', message: 'Invalid token type.' });
    return null;
  }

  const dbUser = await StageUser.findById(decoded.id).select('_id username stage isActive').lean();
  if (!dbUser || !dbUser.isActive) {
    res.status(401).json({ error: 'Stage user not found or inactive.', message: 'Stage user not found or inactive.' });
    return null;
  }

  if (decoded.stage && dbUser.stage !== decoded.stage) {
    res.status(401).json({ error: 'Token stage no longer matches account.', message: 'Token stage no longer matches account.' });
    return null;
  }

  return dbUser;
}

function stageGuard(requiredStage) {
  return async (req, res, next) => {
    try {
      const dbUser = await authenticateStageUser(req, res);
      if (!dbUser) return;

      if (dbUser.stage !== requiredStage) {
        return res.status(403).json({
          error: `Forbidden: requires "${requiredStage}" role.`,
          message: `Forbidden: requires "${requiredStage}" role.`,
        });
      }

      req.stageUser = {
        id: String(dbUser._id),
        username: dbUser.username,
        stage: dbUser.stage,
      };
      req.stageRoleKey = ROLE_MAP[dbUser.stage];
      next();
    } catch (err) {
      next(err);
    }
  };
}

function stageGuardAny(allowedStages) {
  const allowed = new Set(allowedStages || []);
  return async (req, res, next) => {
    try {
      const dbUser = await authenticateStageUser(req, res);
      if (!dbUser) return;

      if (!allowed.has(dbUser.stage)) {
        return res.status(403).json({
          error: 'Forbidden: stage role not permitted.',
          message: 'Forbidden: stage role not permitted.',
        });
      }

      req.stageUser = {
        id: String(dbUser._id),
        username: dbUser.username,
        stage: dbUser.stage,
      };
      req.stageRoleKey = ROLE_MAP[dbUser.stage];
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Enforce strict server-side actor identity binding under the custodial signer model.
 * If the caller supplies an actor ID field in req.body that differs from their authenticated
 * username, reject immediately with 403 Forbidden. Always return the verified username.
 */
function bindActorId(req, bodyFieldName) {
  const verifiedActor = req.stageUser?.username;
  if (!verifiedActor) {
    const err = new Error('Authenticated actor identity missing.');
    err.status = 401;
    throw err;
  }
  const supplied = req.body?.[bodyFieldName];
  if (supplied !== undefined && supplied !== null && String(supplied).trim() !== '') {
    if (String(supplied).trim() !== verifiedActor) {
      const err = new Error(
        `Forbidden: actor identity mismatch for ${bodyFieldName}. Requests cannot act on behalf of another user.`
      );
      err.status = 403;
      throw err;
    }
  }
  return verifiedActor;
}

module.exports = {
  ROLE_MAP,
  authenticateStageUser,
  stageGuard,
  stageGuardAny,
  bindActorId,
};
