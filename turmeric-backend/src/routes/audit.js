const express = require('express');
const authMiddleware = require('../middleware/auth');
const { queryAuditLogs, verifyAuditChain } = require('../services/auditService');

const router = express.Router();

// Admin-only read-only audit log endpoints (NO create/update/delete routes exposed!)
router.get('/audit-logs', authMiddleware, async (req, res, next) => {
  try {
    const {
      page,
      limit,
      actorId,
      actorRole,
      action,
      resourceType,
      resourceId,
      outcome,
      from,
      to,
    } = req.query;

    const result = await queryAuditLogs({
      page,
      limit,
      actorId,
      actorRole,
      action,
      resourceType,
      resourceId,
      outcome,
      from,
      to,
    });

    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
});

router.get('/audit-logs/verify', authMiddleware, async (req, res, next) => {
  try {
    const verification = await verifyAuditChain();
    return res.status(200).json(verification);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
