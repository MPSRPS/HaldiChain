const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { ethers } = require('ethers');
const StageUser = require('../models/StageUser');
const authMiddleware = require('../middleware/auth');
const { authenticateStageUser } = require('../middleware/stageRole');
const { authLimiter } = require('../middleware/rateLimit');
const { getJwtSecret } = require('../config/env');
const { getContractAsync, getSigner } = require('../config/blockchain');
const { grantRole, hasRole } = require('../services/contractService');
const { recordAuditSafe } = require('../services/auditService');
const { stageLoginSchema, createStageUserSchema, updateStageStatusSchema, validateBody } = require('../validation/schemas');

const router = express.Router();

async function resolveRoleBytes(role) {
  const c = await getContractAsync();
  const key = (role || '').toUpperCase();
  switch (key) {
    case 'FARMER_ROLE':
    case 'FARMER':
      return c.FARMER_ROLE();
    case 'PROCESSOR_ROLE':
    case 'PROCESSOR':
    case 'PROCESSING':
      return c.PROCESSOR_ROLE();
    case 'DISTRIBUTOR_ROLE':
    case 'DISTRIBUTOR':
      return c.DISTRIBUTOR_ROLE();
    case 'SUPPLIER_ROLE':
    case 'SUPPLIER':
      return c.SUPPLIER_ROLE();
    case 'SHOPKEEPER_ROLE':
    case 'SHOPKEEPER':
      return c.SHOPKEEPER_ROLE();
    default: {
      const err = new Error('Unknown role.');
      err.status = 400;
      throw err;
    }
  }
}

// Stage user login
router.post('/login', authLimiter, validateBody(stageLoginSchema), async (req, res, next) => {
  try {
    const { username, password, stage } = req.validatedBody;

    const stageUser = await StageUser.findOne({
      username,
      stage,
      isActive: true,
    });

    if (!stageUser) {
      await recordAuditSafe({
        actorId: username,
        actorRole: 'anonymous',
        action: 'STAGE_LOGIN',
        resourceType: 'stage_user',
        resourceId: username,
        outcome: 'FAILURE',
        requestId: req.requestId,
        metadata: { stage, reason: 'invalid_or_inactive' },
      });
      return res.status(401).json({
        error: 'Invalid credentials or inactive stage account.',
        message: 'Invalid credentials or inactive stage account.',
      });
    }

    const isMatch = await stageUser.comparePassword(password);
    if (!isMatch) {
      await recordAuditSafe({
        actorId: username,
        actorRole: 'anonymous',
        action: 'STAGE_LOGIN',
        resourceType: 'stage_user',
        resourceId: String(stageUser._id),
        outcome: 'FAILURE',
        requestId: req.requestId,
        metadata: { stage, reason: 'invalid_credentials' },
      });
      return res.status(401).json({
        error: 'Invalid credentials or inactive stage account.',
        message: 'Invalid credentials or inactive stage account.',
      });
    }

    const token = jwt.sign(
      {
        id: stageUser._id,
        stage: stageUser.stage,
        type: 'stage_user',
      },
      getJwtSecret(),
      { expiresIn: '24h' }
    );

    await recordAuditSafe({
      actorId: stageUser.username,
      actorRole: stageUser.stage,
      action: 'STAGE_LOGIN',
      resourceType: 'stage_user',
      resourceId: String(stageUser._id),
      outcome: 'SUCCESS',
      requestId: req.requestId,
      metadata: { stage: stageUser.stage },
    });

    return res.json({
      message: 'Login successful',
      token,
      stageUser: {
        id: stageUser._id,
        username: stageUser.username,
        stage: stageUser.stage,
      },
    });
  } catch (error) {
    return next(error);
  }
});

// Get current stage user (returns 401 on expired/invalid JWT — never 500)
router.get('/me', async (req, res, next) => {
  try {
    const dbUser = await authenticateStageUser(req, res);
    if (!dbUser) return;

    return res.json({
      stageUser: {
        id: dbUser._id,
        username: dbUser.username,
        stage: dbUser.stage,
      },
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * Create a stage user (admin only).
 * Fixes the ACCOUNT_ADDRESS orphan-user bug permanently:
 * - Validates username uniqueness and optional walletAddress BEFORE saving to MongoDB.
 * - In custodial signer mode (no walletAddress provided): verifies the backend signer
 *   holds the required on-chain role BEFORE creating the user (fails cleanly with zero orphan).
 * - If an explicit walletAddress is provided (future multi-signer mode): grants the role on-chain
 *   and rolls back the MongoDB record if the on-chain grant fails.
 */
router.post('/create', authMiddleware, validateBody(createStageUserSchema), async (req, res, next) => {
  let createdUserId = null;
  try {
    const { username, password, stage, walletAddress } = req.validatedBody;

    const existingUser = await StageUser.findOne({ username }).lean();
    if (existingUser) {
      return res.status(409).json({
        error: 'A stage user with this username already exists.',
        message: 'A stage user with this username already exists.',
      });
    }

    const roleName = stage.toUpperCase();
    const roleBytes = await resolveRoleBytes(roleName);

    // Pre-check BEFORE writing to MongoDB so failures never leave orphaned users
    let targetAccount = null;
    let grantMode = 'custodial_signer';

    if (walletAddress) {
      if (!ethers.isAddress(walletAddress)) {
        return res.status(400).json({
          error: 'Invalid Ethereum walletAddress.',
          message: 'Invalid Ethereum walletAddress.',
        });
      }
      targetAccount = ethers.getAddress(walletAddress);
      grantMode = 'explicit_wallet';
    } else {
      const signer = await getSigner();
      const signerAddr = await signer.getAddress();
      const signerHasRole = await hasRole(roleBytes, signerAddr);
      if (!signerHasRole) {
        return res.status(400).json({
          error: `Custodial backend signer does not hold ${roleName} on-chain. Grant the role before creating "${stage}" users.`,
          message: `Custodial backend signer does not hold ${roleName} on-chain. Grant the role before creating "${stage}" users.`,
          code: 'MISSING_ONCHAIN_ROLE',
        });
      }
      targetAccount = signerAddr;
    }

    const stageUser = new StageUser({
      username,
      password,
      stage,
      createdBy: req.admin._id,
    });
    await stageUser.save();
    createdUserId = stageUser._id;

    let txHash = null;
    if (grantMode === 'explicit_wallet') {
      try {
        const alreadyGranted = await hasRole(roleBytes, targetAccount);
        if (!alreadyGranted) {
          const tx = await grantRole(roleBytes, targetAccount);
          const receipt = await tx.wait();
          txHash = receipt.hash;
        }
      } catch (grantErr) {
        // Roll back DB record cleanly so zero orphaned accounts remain
        await StageUser.findByIdAndDelete(createdUserId);
        createdUserId = null;
        console.error('[stage-create] On-chain role grant failed, rolled back DB user:', grantErr.message);
        return res.status(502).json({
          error: 'Failed to grant on-chain role; stage user creation was rolled back.',
          message: 'Failed to grant on-chain role; stage user creation was rolled back.',
          code: 'ROLE_GRANT_FAILED',
        });
      }
    }

    await recordAuditSafe({
      actorId: req.admin.username,
      actorRole: 'admin',
      action: 'STAGE_USER_CREATE',
      resourceType: 'stage_user',
      resourceId: String(stageUser._id),
      outcome: 'SUCCESS',
      txHash,
      requestId: req.requestId,
      metadata: { targetUsername: stageUser.username, stage: stageUser.stage, mode: grantMode },
    });

    return res.status(201).json({
      message: grantMode === 'explicit_wallet'
        ? 'Stage user created and on-chain role verified/granted.'
        : 'Stage user created successfully (custodial signer role verified on-chain).',
      stageUser: {
        id: stageUser._id,
        username: stageUser.username,
        stage: stageUser.stage,
        isActive: stageUser.isActive,
      },
      blockchain: {
        mode: grantMode,
        roleVerified: roleName,
        ...(txHash ? { txHash } : {}),
      },
    });
  } catch (error) {
    if (createdUserId) {
      await StageUser.findByIdAndDelete(createdUserId).catch(() => {});
    }
    return next(error);
  }
});

// Get all stage users (admin only)
router.get('/all', authMiddleware, async (req, res, next) => {
  try {
    const stageUsers = await StageUser.find()
      .select('-password')
      .populate('createdBy', 'username')
      .sort({ createdAt: -1 })
      .lean();

    return res.json({ stageUsers });
  } catch (error) {
    return next(error);
  }
});

// Update stage user status (admin only)
router.patch('/:id/status', authMiddleware, validateBody(updateStageStatusSchema), async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid stage user ID.', message: 'Invalid stage user ID.' });
    }
    const { isActive } = req.validatedBody;
    const stageUser = await StageUser.findByIdAndUpdate(
      req.params.id,
      { isActive },
      { new: true }
    ).select('-password').lean();

    if (!stageUser) {
      return res.status(404).json({ error: 'Stage user not found.', message: 'Stage user not found.' });
    }

    await recordAuditSafe({
      actorId: req.admin.username,
      actorRole: 'admin',
      action: isActive ? 'STAGE_USER_ACTIVATE' : 'STAGE_USER_DEACTIVATE',
      resourceType: 'stage_user',
      resourceId: String(stageUser._id),
      outcome: 'SUCCESS',
      requestId: req.requestId,
      metadata: { targetUsername: stageUser.username, stage: stageUser.stage, isActive },
    });

    return res.json({
      message: 'Stage user status updated',
      stageUser,
    });
  } catch (error) {
    return next(error);
  }
});

// Delete stage user (admin only)
router.delete('/:id', authMiddleware, async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid stage user ID.', message: 'Invalid stage user ID.' });
    }
    const stageUser = await StageUser.findByIdAndDelete(req.params.id).lean();
    if (!stageUser) {
      return res.status(404).json({ error: 'Stage user not found.', message: 'Stage user not found.' });
    }

    await recordAuditSafe({
      actorId: req.admin.username,
      actorRole: 'admin',
      action: 'STAGE_USER_DELETE',
      resourceType: 'stage_user',
      resourceId: String(stageUser._id),
      outcome: 'SUCCESS',
      requestId: req.requestId,
      metadata: { targetUsername: stageUser.username, stage: stageUser.stage },
    });

    return res.json({ message: 'Stage user deleted successfully' });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
