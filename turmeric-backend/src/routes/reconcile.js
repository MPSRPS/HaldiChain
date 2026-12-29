const express = require('express');
const { z } = require('zod');
const authMiddleware = require('../middleware/auth');
const { runReconciliation, rebuildProjections } = require('../services/reconcile');
const { validateBody } = require('../validation/schemas');

const router = express.Router();

const rebuildSchema = z.object({
  confirm: z.literal(true, {
    errorMap: () => ({ message: 'Explicit confirm: true is required to rebuild projections.' }),
  }),
});

// Read-only discrepancy report (Admin only)
router.get('/reconcile', authMiddleware, async (req, res, next) => {
  try {
    const report = await runReconciliation();
    return res.status(200).json(report);
  } catch (error) {
    return next(error);
  }
});

// Safe, repeatable, auditable off-chain projection rebuild (Admin only, requires confirm: true)
router.post('/reconcile/rebuild', authMiddleware, validateBody(rebuildSchema), async (req, res, next) => {
  try {
    const result = await rebuildProjections({
      confirm: req.validatedBody.confirm,
      actorId: req.admin.username,
      requestId: req.requestId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
