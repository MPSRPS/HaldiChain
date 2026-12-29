const { rateLimit } = require('express-rate-limit');

function buildLimiter({ windowMs, max, message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message, message, code: 'RATE_LIMITED' },
  });
}

// Strict limiter on login/register endpoints against brute-force attacks
const authLimiter = buildLimiter({
  windowMs: Number(process.env.AUTH_RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 20),
  message: 'Too many authentication attempts. Please try again later.',
});

// Moderate limiter on state-mutating blockchain/DB write routes
const writeLimiter = buildLimiter({
  windowMs: Number(process.env.WRITE_RATE_LIMIT_WINDOW_MS || 60 * 1000),
  max: Number(process.env.WRITE_RATE_LIMIT_MAX || 60),
  message: 'Too many write requests. Please slow down and try again.',
});

// Generous limiter on public tracking / lookup routes to prevent RPC exhaustion
const publicReadLimiter = buildLimiter({
  windowMs: Number(process.env.READ_RATE_LIMIT_WINDOW_MS || 60 * 1000),
  max: Number(process.env.READ_RATE_LIMIT_MAX || 120),
  message: 'Too many requests. Please wait a moment and try again.',
});

module.exports = {
  buildLimiter,
  authLimiter,
  writeLimiter,
  publicReadLimiter,
};
