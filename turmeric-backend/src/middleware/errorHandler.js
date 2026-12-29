const { TransactionExecutionError } = require('../utils/txErrors');

/**
 * Centralized sanitized Express error handler.
 * Never exposes stack traces, DB URIs, private keys, JWT internals, or raw Solidity calldata.
 */
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  // Structured blockchain transaction / revert errors
  if (err instanceof TransactionExecutionError || err?.name === 'TransactionExecutionError') {
    return res.status(err.status || 500).json({
      error: err.message,
      message: err.message,
      code: err.code || 'TX_ERROR',
      txState: err.txState,
      ...(err.txHash ? { txHash: err.txHash } : {}),
      ...(err.blockNumber != null ? { blockNumber: err.blockNumber } : {}),
    });
  }

  // Zod validation errors
  if (err && err.name === 'ZodError' && Array.isArray(err.issues)) {
    const details = err.issues.map((i) => ({
      field: i.path.join('.') || 'body',
      message: i.message,
    }));
    const msg = details.map((d) => `${d.field}: ${d.message}`).join('; ');
    return res.status(400).json({
      error: `Validation failed: ${msg}`,
      message: `Validation failed: ${msg}`,
      code: 'VALIDATION_ERROR',
      details,
    });
  }

  // Malformed JSON request body
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: 'Malformed JSON request body.',
      message: 'Malformed JSON request body.',
      code: 'INVALID_JSON',
    });
  }

  // Payload too large
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Request payload is too large.',
      message: 'Request payload is too large.',
      code: 'PAYLOAD_TOO_LARGE',
    });
  }

  // JWT errors
  if (err && (err.name === 'TokenExpiredError' || err.name === 'JsonWebTokenError' || err.name === 'NotBeforeError')) {
    return res.status(401).json({
      error: 'Invalid or expired token.',
      message: 'Invalid or expired token.',
      code: 'UNAUTHORIZED',
    });
  }

  // CORS rejection
  if (err && err.code === 'CORS_ORIGIN_DENIED') {
    return res.status(403).json({
      error: 'Origin not allowed by CORS policy.',
      message: 'Origin not allowed by CORS policy.',
      code: 'CORS_DENIED',
    });
  }

  // MongoDB duplicate key
  if (err && err.code === 11000) {
    return res.status(409).json({
      error: 'A record with this unique value already exists.',
      message: 'A record with this unique value already exists.',
      code: 'DUPLICATE_RECORD',
    });
  }

  // Unconfigured KMS or unsafe signer config
  if (err && (err.code === 'KMS_NOT_CONFIGURED' || err.code === 'UNSAFE_SIGNER_CONFIG' || err.code === 'SIGNER_KEY_MISSING')) {
    const status = err.status || 503;
    return res.status(status).json({
      error: err.message,
      message: err.message,
      code: err.code,
    });
  }

  // Explicit 4xx application errors
  const status = Number(err?.status || err?.statusCode || 500);
  if (status >= 400 && status < 500) {
    const safeMsg = err?.message || 'Request failed.';
    return res.status(status).json({
      error: safeMsg,
      message: safeMsg,
      ...(err?.conflictingFields ? { conflictingFields: err.conflictingFields } : {}),
      ...(err?.replacement ? { replacement: err.replacement } : {}),
    });
  }

  // Unexpected 5xx errors: log full details server-side only, never leak internals
  console.error('[server-error]', {
    method: req.method,
    path: req.originalUrl,
    name: err?.name,
    code: err?.code,
    message: err?.message,
  });

  return res.status(500).json({
    error: 'Internal server error.',
    message: 'Internal server error.',
    code: 'INTERNAL_ERROR',
  });
}

module.exports = errorHandler;
