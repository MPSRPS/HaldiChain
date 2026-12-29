const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const { getJwtSecret } = require('../config/env');

function extractBearerToken(req) {
  const header = req.header('Authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

const authMiddleware = async (req, res, next) => {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required.', message: 'Authentication required.' });
    }

    const decoded = jwt.verify(token, getJwtSecret());

    // Explicitly block stage_user tokens from ever accessing admin routes
    if (decoded.type && decoded.type !== 'admin') {
      return res.status(403).json({ error: 'Forbidden: admin access required.', message: 'Forbidden: admin access required.' });
    }

    const admin = await Admin.findById(decoded.id).select('_id username').lean();
    if (!admin) {
      return res.status(401).json({ error: 'Invalid or expired token.', message: 'Invalid or expired token.' });
    }

    req.admin = admin;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError' || error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      return res.status(401).json({ error: 'Invalid or expired token.', message: 'Invalid or expired token.' });
    }
    return next(error);
  }
};

module.exports = authMiddleware;
module.exports.extractBearerToken = extractBearerToken;
