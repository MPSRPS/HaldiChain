/**
 * Runs before `npm start` (via "prestart" in package.json).
 * Detects the local network IPv4 address for plain-HTTP WiFi testing, while
 * NEVER clobbering existing HTTPS URLs or explicit custom configurations.
 *
 * Opt-out / preservation rules:
 *  - PRESERVE_ENV_LOCAL=true  -> skips modifying .env.local completely.
 *  - HTTPS=true               -> skips writing http:// LAN URLs (avoids mixed content).
 *  - Existing https:// value  -> preserved untouched for that key.
 */
const os = require('os');
const fs = require('fs');
const path = require('path');

const FRONTEND_PORT = process.env.PORT || 3001;
const BACKEND_PORT = 3000; // Express backend port

function getNetworkIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

function getEnvValue(contents, key) {
  const match = contents.match(new RegExp(`^${key}=(.*)$`, 'm'));
  return match ? match[1].trim() : null;
}

function isHttpsUrl(val) {
  return typeof val === 'string' && /^https:\/\//i.test(val.trim());
}

/**
 * Pure helper computing updated .env.local contents without side effects.
 */
function resolveNetworkEnvUpdates({ existingContents = '', env = {}, ip = 'localhost', frontendPort = 3001, backendPort = 3000 } = {}) {
  if (String(env.PRESERVE_ENV_LOCAL || '').toLowerCase() === 'true') {
    return { updated: false, reason: 'PRESERVE_ENV_LOCAL=true', contents: existingContents, notices: [] };
  }
  if (String(env.HTTPS || '').toLowerCase() === 'true') {
    return {
      updated: false,
      reason: 'HTTPS=true',
      contents: existingContents,
      notices: ['HTTPS=true detected; skipping plain http:// LAN URL rewrite to avoid mixed-content errors.'],
    };
  }

  const existingQr = getEnvValue(existingContents, 'REACT_APP_QR_BASE_URL');
  const existingApi = getEnvValue(existingContents, 'REACT_APP_API_URL');
  const preserveQr = isHttpsUrl(existingQr);
  const preserveApi = isHttpsUrl(existingApi);
  const notices = [];

  if (preserveQr) notices.push('Preserving existing HTTPS REACT_APP_QR_BASE_URL.');
  if (preserveApi) notices.push('Preserving existing HTTPS REACT_APP_API_URL.');

  if (preserveQr && preserveApi) {
    return { updated: false, reason: 'EXISTING_HTTPS', contents: existingContents, notices };
  }

  let next = existingContents;
  if (!preserveQr) {
    next = next.replace(/^REACT_APP_QR_BASE_URL=.*$/m, '');
  }
  if (!preserveApi) {
    next = next.replace(/^REACT_APP_API_URL=.*$/m, '');
  }
  next = next.replace(/\n{3,}/g, '\n\n').trim();
  if (next) next += '\n';

  if (!preserveQr) next += `REACT_APP_QR_BASE_URL=http://${ip}:${frontendPort}\n`;
  if (!preserveApi) next += `REACT_APP_API_URL=http://${ip}:${backendPort}\n`;

  return {
    updated: true,
    reason: 'LAN_HTTP_SET',
    contents: next,
    notices,
    frontendUrl: preserveQr ? existingQr : `http://${ip}:${frontendPort}`,
    backendUrl: preserveApi ? existingApi : `http://${ip}:${backendPort}`,
  };
}

function main() {
  const envLocalPath = path.join(__dirname, '..', '.env.local');
  const existingContents = fs.existsSync(envLocalPath) ? fs.readFileSync(envLocalPath, 'utf8') : '';
  const result = resolveNetworkEnvUpdates({
    existingContents,
    env: process.env,
    ip: getNetworkIP(),
    frontendPort: FRONTEND_PORT,
    backendPort: BACKEND_PORT,
  });

  for (const notice of result.notices) {
    console.log(`[set-network-url] ${notice}`);
  }

  if (!result.updated) {
    console.log(`[set-network-url] Left .env.local unchanged (${result.reason}).`);
    return;
  }

  fs.writeFileSync(envLocalPath, result.contents);
  console.log('\nHaldiChain local network URLs updated:');
  console.log(`   Frontend (QR):  ${result.frontendUrl}`);
  console.log(`   Backend  (API): ${result.backendUrl}\n`);
}

if (require.main === module) {
  main();
}

module.exports = { resolveNetworkEnvUpdates, isHttpsUrl, getEnvValue };
