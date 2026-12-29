const express = require('express');
const { ethers } = require('ethers');
const authMiddleware = require('../middleware/auth');
const { getContractAsync } = require('../config/blockchain');
const { grantRole, revokeRole, hasRole } = require('../services/contractService');
const { recordAuditSafe } = require('../services/auditService');
const { roleMutationSchema, validateBody } = require('../validation/schemas');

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

router.post('/grant', authMiddleware, validateBody(roleMutationSchema), async (req, res, next) => {
  try {
    const { role, account } = req.validatedBody;
    const roleBytes = await resolveRoleBytes(role);
    const tx = await grantRole(roleBytes, ethers.getAddress(account));
    const receipt = await tx.wait();
    const audit = await recordAuditSafe({
      actorId: req.admin.username,
      actorRole: 'admin',
      action: 'ROLE_GRANT',
      resourceType: 'role',
      resourceId: `${role.toUpperCase()}:${ethers.getAddress(account)}`,
      outcome: 'SUCCESS',
      txHash: receipt.hash,
      requestId: req.requestId,
      metadata: { role: role.toUpperCase(), account: ethers.getAddress(account), blockNumber: receipt.blockNumber },
    });
    return res.json({
      message: 'Role granted',
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      auditLogged: audit.auditLogged,
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/revoke', authMiddleware, validateBody(roleMutationSchema), async (req, res, next) => {
  try {
    const { role, account } = req.validatedBody;
    const roleBytes = await resolveRoleBytes(role);
    const tx = await revokeRole(roleBytes, ethers.getAddress(account));
    const receipt = await tx.wait();
    const audit = await recordAuditSafe({
      actorId: req.admin.username,
      actorRole: 'admin',
      action: 'ROLE_REVOKE',
      resourceType: 'role',
      resourceId: `${role.toUpperCase()}:${ethers.getAddress(account)}`,
      outcome: 'SUCCESS',
      txHash: receipt.hash,
      requestId: req.requestId,
      metadata: { role: role.toUpperCase(), account: ethers.getAddress(account), blockNumber: receipt.blockNumber },
    });
    return res.json({
      message: 'Role revoked',
      txHash: receipt.hash,
      blockNumber: receipt.blockNumber,
      auditLogged: audit.auditLogged,
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/has', authMiddleware, async (req, res, next) => {
  try {
    const { role, account } = req.query;
    if (!role || !account || !ethers.isAddress(String(account))) {
      return res.status(400).json({ error: 'Valid role and Ethereum account address are required.' });
    }
    const roleBytes = await resolveRoleBytes(String(role));
    const result = await hasRole(roleBytes, ethers.getAddress(String(account)));
    return res.json({ hasRole: Boolean(result) });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
