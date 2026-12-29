import axios from 'axios';

// Backend API base URL:
// - Set REACT_APP_SAME_ORIGIN=true (or REACT_APP_API_URL="/" / explicit empty "") behind Caddy/Nginx
//   so requests use same-origin relative paths (/api/...), eliminating Mixed Content and CORS.
// - When REACT_APP_API_URL is undefined (plain local CRA dev without proxy), default to http://localhost:3000.
function resolveApiBaseUrl() {
  if (process.env.REACT_APP_SAME_ORIGIN === 'true') return '';
  const raw = process.env.REACT_APP_API_URL;
  if (raw === undefined) return 'http://localhost:3000';
  const trimmed = String(raw).trim();
  if (trimmed === '' || trimmed === '/') return '';
  return trimmed.replace(/\/+$/, '');
}

export const API_BASE_URL = resolveApiBaseUrl();

// Reads respond quickly; blockchain writes can wait for block confirmation on testnets
export const READ_TIMEOUT_MS = 15000;
export const WRITE_TIMEOUT_MS = 90000;

function attachErrorNormalizer(instance) {
  instance.interceptors.response.use(
    (res) => res,
    (err) => {
      const data = err?.response?.data || {};
      const status = err?.response?.status ?? null;
      const isTimeout =
        err?.code === 'ECONNABORTED' ||
        (typeof err?.message === 'string' && err.message.toLowerCase().includes('timeout'));
      const method = String(err?.config?.method || 'get').toLowerCase();
      const isWrite = method !== 'get' && method !== 'head' && method !== 'options';
      const hasIdempotencyKey = Boolean(
        err?.config?.headers?.['Idempotency-Key'] || err?.config?.headers?.['idempotency-key']
      );
      const isTxRequest = Boolean(err?.config?._isTxWrite || (isWrite && hasIdempotencyKey));
      const noServerResponse = !err?.response;

      // Critical safety rule: a client timeout or dropped response on a blockchain write
      // does NOT prove the transaction failed!
      const isUnknownOutcome =
        data.txState === 'UNKNOWN' ||
        data.code === 'TX_STATUS_UNKNOWN' ||
        data.code === 'IDEMPOTENCY_TX_UNKNOWN' ||
        (isTxRequest && (isTimeout || noServerResponse));

      err.status = status;
      err.code = data.code || (isTimeout ? 'CLIENT_TIMEOUT' : err.code);
      err.txState = data.txState || (isUnknownOutcome ? 'UNKNOWN' : null);
      err.txHash = data.txHash || null;
      err.blockNumber = data.blockNumber ?? null;
      err.conflictingFields = data.conflictingFields || null;
      err.details = data.details || null;
      err.isTimeout = isTimeout;
      err.isUnknownOutcome = isUnknownOutcome;

      const backendMsg = data.error || data.message;
      const contentType = String(err?.response?.headers?.['content-type'] || '');
      const hitHtml404 = status === 404 && !backendMsg && contentType.includes('text/html');
      if (backendMsg) {
        err.message = backendMsg;
      } else if (hitHtml404) {
        err.message =
          'Could not reach the HaldiChain backend server. Please make sure the backend is running on port 3000 and check REACT_APP_API_URL.';
      } else if (isUnknownOutcome) {
        err.message =
          'The request timed out or lost connection while waiting for confirmation. ' +
          'Do NOT assume the transaction failed — retry carefully with the same submission or verify status on-chain.';
      } else if (isTimeout) {
        err.message = 'Request timed out. Please check your connection and try again.';
      }

      return Promise.reject(err);
    }
  );
  return instance;
}

function createApiClient(tokenStorageKey = null) {
  const client = axios.create({
    baseURL: API_BASE_URL,
    headers: { 'Content-Type': 'application/json' },
    timeout: READ_TIMEOUT_MS,
  });

  if (tokenStorageKey) {
    client.interceptors.request.use(
      (config) => {
        const token = localStorage.getItem(tokenStorageKey);
        config.headers = config.headers || {};
        if (token) {
          config.headers.Authorization = `Bearer ${token}`;
        } else {
          delete config.headers.Authorization;
        }
        return config;
      },
      (error) => Promise.reject(error)
    );
  }

  return attachErrorNormalizer(client);
}

// Three strictly isolated Axios clients — ZERO global axios.defaults mutation!
export const publicApi = createApiClient(null);
export const adminApi = createApiClient('adminToken');
export const stageApi = createApiClient('stageToken');

function txWriteConfig({ idempotencyKey, timeout = WRITE_TIMEOUT_MS } = {}) {
  const headers = {};
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return {
    timeout,
    headers,
    _isTxWrite: true,
  };
}

const enc = (value) => encodeURIComponent(String(value ?? ''));

// Structured API helpers grouped by privilege boundary
export const API = {
  // ── Public endpoints (never attach Authorization header) ──────────────────
  getJourney: (packetId) => publicApi.get(`/api/journey/${enc(packetId)}`),
  getFarmers: () => publicApi.get('/api/farmers'),
  getBatchesForFarmer: (farmerId) => publicApi.get(`/api/farmers/${enc(farmerId)}/batches`),
  getAllBatches: () => publicApi.get('/api/batches'),
  getBatchPacketCount: (batchId) => publicApi.get(`/api/batches/${enc(batchId)}/packet-count`),
  getBatchInfo: (batchId, packetSizeGm) =>
    publicApi.get(`/api/batches/${enc(batchId)}/info`, {
      params: packetSizeGm != null ? { packet_size_gm: packetSizeGm } : {},
    }),
  getPacketsByStage: (batchId, stage) =>
    publicApi.get(`/api/batches/${enc(batchId)}/packets-by-stage`, { params: { stage } }),
  checkPacketExists: (packetId) => publicApi.get(`/api/packets/${enc(packetId)}/exists`),
  validatePacketForStage: (packetId, stage) =>
    publicApi.get(`/api/packets/${enc(packetId)}/validate/${enc(stage)}`),
  getBootstrapStatus: () => publicApi.get('/api/auth/bootstrap-status'),
  getHealthLive: () => publicApi.get('/api/health/live'),
  getHealthReady: () => publicApi.get('/api/health/ready'),

  // ── Stage-user authenticated endpoints (stageToken ONLY) ──────────────────
  addHarvest: (data, opts) =>
    stageApi.post('/api/harvest', data, txWriteConfig(opts)),
  createPackets: (batchId, data, opts) =>
    stageApi.post(`/api/batches/${enc(batchId)}/create-packets`, data, txWriteConfig(opts)),
  distributorReceive: (data, opts) =>
    stageApi.post('/api/distributor/receive', data, txWriteConfig(opts)),
  supplierReceive: (data, opts) =>
    stageApi.post('/api/supplier/receive', data, txWriteConfig(opts)),
  shopkeeperReceive: (data, opts) =>
    stageApi.post('/api/shopkeeper/receive', data, txWriteConfig(opts)),
  getShopkeeperBatchPackets: (batchId, status = 'all') =>
    stageApi.get(`/api/shopkeeper/batches/${enc(batchId)}/packets`, { params: { status } }),
  markPacketSold: (packetId, shopkeeper_id, opts) =>
    stageApi.post(
      `/api/shopkeeper/packets/${enc(packetId)}/mark-sold`,
      { shopkeeper_id },
      txWriteConfig(opts)
    ),
  getAllBatchPackets: (batchId, { useAdmin = false } = {}) =>
    (useAdmin ? adminApi : stageApi).get(`/api/batches/${enc(batchId)}/packets`),

  // ── Admin authenticated endpoints (adminToken ONLY) ───────────────────────
  getStats: () => adminApi.get('/api/stats'),
  getRecentActivity: (limit = 20) =>
    adminApi.get('/api/activity', { params: { limit } }),
  getStageUsers: () => adminApi.get('/api/stage/all'),
  createStageUser: (data) => adminApi.post('/api/stage/create', data, { timeout: WRITE_TIMEOUT_MS }),
  updateStageUserStatus: (userId, isActive) =>
    adminApi.patch(`/api/stage/${enc(userId)}/status`, { isActive }),
  deleteStageUser: (userId) => adminApi.delete(`/api/stage/${enc(userId)}`),
  hasRole: (role, account) =>
    adminApi.get('/api/roles/has', { params: { role, account } }),
  grantRole: (role, account) =>
    adminApi.post('/api/roles/grant', { role, account }, { timeout: WRITE_TIMEOUT_MS }),
  revokeRole: (role, account) =>
    adminApi.post('/api/roles/revoke', { role, account }, { timeout: WRITE_TIMEOUT_MS }),
  getAuditLogs: (params = {}) => adminApi.get('/api/admin/audit-logs', { params }),
  verifyAuditLogs: () => adminApi.get('/api/admin/audit-logs/verify'),
  getReconciliation: () => adminApi.get('/api/admin/reconcile'),
  rebuildProjections: () =>
    adminApi.post('/api/admin/reconcile/rebuild', { confirm: true }, { timeout: WRITE_TIMEOUT_MS }),
};

// Safe default export is publicApi so accidental imports can never leak auth tokens
export default publicApi;
