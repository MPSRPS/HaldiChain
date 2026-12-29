const express = require('express');
const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const authMiddleware = require('../middleware/auth');
const { getJwtSecret } = require('../config/env');
const { authLimiter } = require('../middleware/rateLimit');
const { recordAuditSafe } = require('../services/auditService');
const { adminRegisterSchema, adminLoginSchema, validateBody } = require('../validation/schemas');

const router = express.Router();

// Safe check for UI to know whether initial bootstrap registration is open
router.get('/bootstrap-status', async (req, res, next) => {
  try {
    const count = await Admin.countDocuments();
    return res.json({ initialized: count > 0 });
  } catch (error) {
    return next(error);
  }
});

// Register admin:
// - When NO admins exist yet: allows initial bootstrap admin creation.
// - Once at least one admin exists: strictly requires an authenticated Admin JWT.
router.post('/register', authLimiter, validateBody(adminRegisterSchema), async (req, res, next) => {
  try {
    const adminCount = await Admin.countDocuments();
    if (adminCount > 0) {
      let authorized = false;
      await new Promise((resolve) => {
        authMiddleware(req, res, (err) => {
          if (!err && req.admin) authorized = true;
          resolve();
        });
      });
      if (res.headersSent) return;
      if (!authorized) {
        return res.status(403).json({
          error: 'Admin registration is closed. Only an existing administrator can create additional admins.',
          message: 'Admin registration is closed. Only an existing administrator can create additional admins.',
        });
      }
    }

    const { username, password } = req.validatedBody;
    const existingAdmin = await Admin.findOne({ username }).lean();
    if (existingAdmin) {
      return res.status(409).json({
        error: 'An admin with this username already exists.',
        message: 'An admin with this username already exists.',
      });
    }

    const admin = new Admin({ username, password });
    await admin.save();

    const token = jwt.sign(
      { id: admin._id, type: 'admin' },
      getJwtSecret(),
      { expiresIn: '24h' }
    );

    await recordAuditSafe({
      actorId: req.admin?.username || admin.username,
      actorRole: 'admin',
      action: adminCount === 0 ? 'ADMIN_BOOTSTRAP' : 'ADMIN_REGISTER',
      resourceType: 'admin',
      resourceId: String(admin._id),
      outcome: 'SUCCESS',
      requestId: req.requestId,
      metadata: { targetUsername: admin.username },
    });

    return res.status(201).json({
      message: adminCount === 0 ? 'Initial admin bootstrapped successfully' : 'Admin created successfully',
      token,
      admin: {
        id: admin._id,
        username: admin.username,
      },
    });
  } catch (error) {
    return next(error);
  }
});

// Login admin
router.post('/login', authLimiter, validateBody(adminLoginSchema), async (req, res, next) => {
  try {
    const { username, password } = req.validatedBody;

    const admin = await Admin.findOne({ username });
    if (!admin) {
      await recordAuditSafe({
        actorId: username,
        actorRole: 'anonymous',
        action: 'ADMIN_LOGIN',
        resourceType: 'admin',
        resourceId: username,
        outcome: 'FAILURE',
        requestId: req.requestId,
        metadata: { reason: 'invalid_credentials' },
      });
      return res.status(401).json({ error: 'Invalid credentials', message: 'Invalid credentials' });
    }

    const isMatch = await admin.comparePassword(password);
    if (!isMatch) {
      await recordAuditSafe({
        actorId: username,
        actorRole: 'anonymous',
        action: 'ADMIN_LOGIN',
        resourceType: 'admin',
        resourceId: String(admin._id),
        outcome: 'FAILURE',
        requestId: req.requestId,
        metadata: { reason: 'invalid_credentials' },
      });
      return res.status(401).json({ error: 'Invalid credentials', message: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { id: admin._id, type: 'admin' },
      getJwtSecret(),
      { expiresIn: '24h' }
    );

    await recordAuditSafe({
      actorId: admin.username,
      actorRole: 'admin',
      action: 'ADMIN_LOGIN',
      resourceType: 'admin',
      resourceId: String(admin._id),
      outcome: 'SUCCESS',
      requestId: req.requestId,
    });

    return res.json({
      message: 'Login successful',
      token,
      admin: {
        id: admin._id,
        username: admin.username,
      },
    });
  } catch (error) {
    return next(error);
  }
});

// Get current admin
router.get('/me', authMiddleware, async (req, res) => {
  return res.json({
    admin: {
      id: req.admin._id,
      username: req.admin.username,
    },
  });
});

// Logout (stateless JWT client-side removal)
router.post('/logout', (req, res) => {
  return res.json({ message: 'Logout successful' });
});

module.exports = router;
