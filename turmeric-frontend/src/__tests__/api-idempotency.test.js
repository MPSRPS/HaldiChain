import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { webcrypto } from 'crypto';

// CRA 5's Jest 27 jsdom environment does not expose Web Crypto globally
global.IS_REACT_ACT_ENVIRONMENT = true;
if (!window.crypto) {
  Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
}
import {
  publicApi,
  adminApi,
  stageApi,
  API,
  READ_TIMEOUT_MS,
  WRITE_TIMEOUT_MS,
} from '../config/api';
import {
  generateIdempotencyKey,
  createOperationKeyManager,
  isUnknownTxError,
  getExplorerTxUrl,
} from '../utils/idempotency';
import AdminLogin from '../components/AdminLogin';
import ChatbotWidget from '../components/ChatbotWidget';

function mockAdapter(handler) {
  return async (config) => {
    const result = await handler(config);
    return {
      data: result.data ?? {},
      status: result.status ?? 200,
      statusText: 'OK',
      headers: result.headers || {},
      config,
    };
  };
}

describe('Phase 3A: API client isolation, idempotency, bootstrap & chatbot', () => {
  const origAdapters = {};

  beforeEach(() => {
    localStorage.clear();
    origAdapters.pub = publicApi.defaults.adapter;
    origAdapters.adm = adminApi.defaults.adapter;
    origAdapters.stg = stageApi.defaults.adapter;
  });

  afterEach(() => {
    publicApi.defaults.adapter = origAdapters.pub;
    adminApi.defaults.adapter = origAdapters.adm;
    stageApi.defaults.adapter = origAdapters.stg;
    delete process.env.REACT_APP_EXPLORER_BASE_URL;
  });

  test('publicApi, adminApi, and stageApi keep JWT tokens strictly isolated', async () => {
    localStorage.setItem('adminToken', 'admin-jwt-token');
    localStorage.setItem('stageToken', 'stage-jwt-token');

    const seen = {};
    publicApi.defaults.adapter = mockAdapter((cfg) => {
      seen.publicAuth = cfg.headers?.Authorization;
      return { data: { ok: true } };
    });
    adminApi.defaults.adapter = mockAdapter((cfg) => {
      seen.adminAuth = cfg.headers?.Authorization;
      return { data: { ok: true } };
    });
    stageApi.defaults.adapter = mockAdapter((cfg) => {
      seen.stageAuth = cfg.headers?.Authorization;
      return { data: { ok: true } };
    });

    await API.getFarmers();
    await API.getStats();
    await API.addHarvest({ batch_id: 'B1' }, { idempotencyKey: 'uuid-1' });

    expect(seen.publicAuth).toBeUndefined();
    expect(seen.adminAuth).toBe('Bearer admin-jwt-token');
    expect(seen.stageAuth).toBe('Bearer stage-jwt-token');
  });

  test('dynamic URL path parameters are encoded with encodeURIComponent', async () => {
    const urls = [];
    publicApi.defaults.adapter = mockAdapter((cfg) => { urls.push(cfg.url); return { data: {} }; });
    stageApi.defaults.adapter = mockAdapter((cfg) => { urls.push(cfg.url); return { data: {} }; });
    adminApi.defaults.adapter = mockAdapter((cfg) => { urls.push(cfg.url); return { data: {} }; });

    await API.getJourney('PKT/1 ?&a=b');
    await API.getBatchesForFarmer('farm er/1');
    await API.createPackets('B/1', { count: 1 }, { idempotencyKey: 'k1' });
    await API.markPacketSold('PKT/2#x', 'shop1', { idempotencyKey: 'k2' });
    await API.getAllBatchPackets('B 9/x');

    expect(urls).toEqual([
      '/api/journey/PKT%2F1%20%3F%26a%3Db',
      '/api/farmers/farm%20er%2F1/batches',
      '/api/batches/B%2F1/create-packets',
      '/api/shopkeeper/packets/PKT%2F2%23x/mark-sold',
      '/api/batches/B%209%2Fx/packets',
    ]);
  });

  test('write timeout is longer than read timeout and normalizes to UNKNOWN txState', async () => {
    expect(WRITE_TIMEOUT_MS).toBeGreaterThan(READ_TIMEOUT_MS);
    expect(WRITE_TIMEOUT_MS).toBeGreaterThanOrEqual(60000);

    let capturedTimeout;
    let capturedKey;
    stageApi.defaults.adapter = async (config) => {
      capturedTimeout = config.timeout;
      capturedKey = config.headers?.['Idempotency-Key'];
      const err = new Error('timeout of 90000ms exceeded');
      err.code = 'ECONNABORTED';
      err.config = config;
      throw err;
    };

    let caught;
    try {
      await API.addHarvest({ batch_id: 'B1' }, { idempotencyKey: 'key-timeout-1' });
    } catch (e) {
      caught = e;
    }

    expect(capturedTimeout).toBe(WRITE_TIMEOUT_MS);
    expect(capturedKey).toBe('key-timeout-1');
    expect(caught.isTimeout).toBe(true);
    expect(caught.isUnknownOutcome).toBe(true);
    expect(caught.txState).toBe('UNKNOWN');
    expect(isUnknownTxError(caught)).toBe(true);
    expect(caught.message).toMatch(/Do NOT assume the transaction failed/i);
  });

  test('operation key manager reuses key on identical retry and UNKNOWN, rotates after resolve or payload change', () => {
    const mgr = createOperationKeyManager();
    const k1 = mgr.getKey('harvest', { batch_id: 'B1', quantity_gm: 500 });
    expect(k1).toMatch(/^[0-9a-f-]{36}$/i);

    // Reordered keys = exact same logical operation -> MUST reuse key
    const k2 = mgr.getKey('harvest', { quantity_gm: 500, batch_id: 'B1' });
    expect(k2).toBe(k1);

    // Marked UNKNOWN -> retry STILL reuses exact same key
    mgr.markUnknown('harvest');
    expect(mgr.isLockedUnknown('harvest')).toBe(true);
    expect(mgr.getKey('harvest', { batch_id: 'B1', quantity_gm: 500 })).toBe(k1);

    // Resolved -> next operation gets fresh UUID
    mgr.markResolved('harvest');
    const k3 = mgr.getKey('harvest', { batch_id: 'B1', quantity_gm: 500 });
    expect(k3).not.toBe(k1);

    // Changed payload -> fresh UUID
    const k4 = mgr.getKey('harvest', { batch_id: 'B2', quantity_gm: 500 });
    expect(k4).not.toBe(k3);

    expect(generateIdempotencyKey()).not.toBe(generateIdempotencyKey());
  });

  test('getExplorerTxUrl respects REACT_APP_EXPLORER_BASE_URL', () => {
    expect(getExplorerTxUrl('0xabc')).toBeNull();
    process.env.REACT_APP_EXPLORER_BASE_URL = 'https://sepolia.etherscan.io/';
    expect(getExplorerTxUrl('0xabc')).toBe('https://sepolia.etherscan.io/tx/0xabc');
  });

  test('AdminLogin hides registration once bootstrapped and allows setup only when uninitialized', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <AdminLogin onLogin={jest.fn()} onRegister={jest.fn()} isLoading={false} initialBootstrapped={true} />
        );
      });
      expect(container.textContent).not.toMatch(/Create initial admin/i);
      expect(container.textContent).toMatch(/Admin Login/i);

      act(() => {
        root.render(
          <AdminLogin onLogin={jest.fn()} onRegister={jest.fn()} isLoading={false} initialBootstrapped={false} />
        );
      });
      expect(container.textContent).toMatch(/First-time setup/i);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  test('ChatbotWidget is disabled by default when REACT_APP_CHATBOT_URL is unset', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<ChatbotWidget />);
      });
      expect(container.innerHTML).toBe('');
      expect(document.body.innerHTML).not.toMatch(/landbot/i);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
