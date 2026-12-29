const PERCENT_REGEX = /^\d+(?:\.\d{1,2})?$/;
const MAX_BPS = 10000;

/**
 * Convert a percentage (0.00 to 100.00, max 2 decimal places) to integer basis points x100.
 * Uses string splitting rather than float multiplication to avoid IEEE-754 rounding errors
 * (e.g. "5.55" -> 555, "5.5" -> 550, "3.25" -> 325, "0" -> 0, "100.00" -> 10000).
 */
function percentToBps(input, fieldName = 'percentage') {
  if (input === undefined || input === null || input === '') {
    const err = new Error(`Missing required field: ${fieldName}`);
    err.status = 400;
    throw err;
  }

  if (typeof input === 'number' && !Number.isFinite(input)) {
    const err = new Error(`Invalid ${fieldName}. Must be a finite number between 0.00 and 100.00.`);
    err.status = 400;
    throw err;
  }

  const raw = String(input).trim();
  if (!PERCENT_REGEX.test(raw)) {
    const err = new Error(
      `Invalid ${fieldName} ("${raw}"). Enter a number from 0.00 to 100.00 with at most 2 decimal places.`
    );
    err.status = 400;
    throw err;
  }

  const [wholePart, fracPart = ''] = raw.split('.');
  const bps = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));

  if (!Number.isInteger(bps) || bps < 0 || bps > MAX_BPS) {
    const err = new Error(`Invalid ${fieldName} ("${raw}"). Value must be between 0.00 and 100.00.`);
    err.status = 400;
    throw err;
  }

  return bps;
}

/**
 * Convert integer basis points (0..10000) back to a decimal percentage number (0..100).
 * Examples: 550 -> 5.5, 325 -> 3.25, 0 -> 0, 10000 -> 100.
 */
function bpsToPercent(bpsInput) {
  const bps = Number(bpsInput);
  if (!Number.isInteger(bps) || bps < 0 || bps > MAX_BPS) {
    return null;
  }
  return bps / 100;
}

module.exports = {
  MAX_BPS,
  percentToBps,
  bpsToPercent,
};
