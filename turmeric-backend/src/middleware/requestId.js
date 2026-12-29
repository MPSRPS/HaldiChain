const crypto = require('crypto');

const SAFE_REQ_ID_REGEX = /^[a-zA-Z0-9._:-]{1,128}$/;

function requestIdMiddleware(req, res, next) {
  const incoming = req.header('X-Request-Id');
  const reqId =
    incoming && SAFE_REQ_ID_REGEX.test(incoming.trim())
      ? incoming.trim()
      : crypto.randomUUID();
  req.requestId = reqId;
  res.setHeader('X-Request-Id', reqId);
  next();
}

module.exports = requestIdMiddleware;
