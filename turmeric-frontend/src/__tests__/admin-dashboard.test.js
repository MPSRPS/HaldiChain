import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { webcrypto } from 'crypto';
import { adminApi, publicApi, API } from '../config/api';
import Dashboard from '../components/Dashboard';
import Sidebar, { ADMIN_NAV_ITEMS } from '../components/Sidebar';
import AdminPanel from '../components/AdminPanel';
import RoleManager from '../components/RoleManager';
import AuditLogViewer from '../components/AuditLogViewer';
import ReconciliationPanel from '../components/ReconciliationPanel';

// Mock Recharts ResponsiveContainer cleanly in jsdom (no ResizeObserver / layout engine)
jest.mock('recharts', () => {
  const ReactLib = require('react');
  const Box = ({ children, ...props }) => ReactLib.createElement('div', { 'data-testid': props.className || 'recharts-mock' }, children);
  return {
    ResponsiveContainer: Box,
    BarChart: Box,
    Bar: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    CartesianGrid: () => null,
    PieChart: Box,
    Pie: Box,
    Cell: () => null,
    Legend: () => null,
  };
});

global.IS_REACT_ACT_ENVIRONMENT = true;
if (!window.crypto) {
  Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function setInputValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

describe('Phase 3B: Admin Dashboard, Navigation & Governance Components', () => {
  let container;
  let root;
  let origAdminAdapter;
  let origPublicAdapter;

  beforeEach(() => {
    localStorage.setItem('adminToken', 'test-admin-jwt');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    origAdminAdapter = adminApi.defaults.adapter;
    origPublicAdapter = publicApi.defaults.adapter;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    adminApi.defaults.adapter = origAdminAdapter;
    publicApi.defaults.adapter = origPublicAdapter;
    jest.restoreAllMocks();
  });

  test('Dashboard renders real KPIs, degraded 503 health badge, and searchable activity', async () => {
    jest.spyOn(API, 'getStats').mockResolvedValue({
      data: {
        source: 'indexed',
        lastIndexedBlock: 42,
        totals: {
          farmers: 3, batches: 5, processedBatches: 4, packets: 12,
          soldPackets: 7, unsoldPackets: 5, totalQuantityGm: 5000,
          remainingStockGm: 1400, stageUsers: 6, activeStageUsers: 5,
        },
        packetsByStage: { processing: 2, distributor: 1, supplier: 2, shopkeeper: 7 },
        stageUsersByRole: { farmer: 2, processing: 1, distributor: 1, supplier: 1, shopkeeper: 1 },
      },
    });
    jest.spyOn(API, 'getRecentActivity').mockResolvedValue({
      data: {
        source: 'indexed',
        items: [
          {
            id: '0x1:0',
            eventName: 'HarvestRecorded',
            batchId: 'B100',
            actorId: 'farmer_rao',
            blockNumber: 40,
            txHash: '0x1111111111111111111111111111111111111111111111111111111111111111',
            timestamp: '2026-12-28T10:00:00.000Z',
            summary: 'Harvest batch B100 recorded by farmer_rao',
          },
          {
            id: '0x2:0',
            eventName: 'PacketSold',
            packetId: 'PKT-99',
            actorId: 'shop_one',
            blockNumber: 42,
            txHash: '0x2222222222222222222222222222222222222222222222222222222222222222',
            timestamp: '2026-12-28T11:00:00.000Z',
            summary: 'Packet PKT-99 marked sold by shop_one',
          },
        ],
      },
    });
    // Simulate HTTP 503 readiness response with degraded MongoDB
    jest.spyOn(API, 'getHealthReady').mockRejectedValue({
      response: {
        status: 503,
        data: {
          status: 'not_ready',
          checks: {
            initialized: { ok: true, status: 'ok' },
            database: { ok: false, status: 'unavailable' },
            rpc: { ok: true, status: 'ok' },
            contract: { ok: true, status: 'deployed' },
            indexer: { ok: true, status: 'synced', lagBlocks: 0 },
          },
        },
      },
    });

    await act(async () => {
      root.render(<Dashboard onNavigate={jest.fn()} />);
      await flush();
    });

    expect(container.textContent).toContain('1.40 kg');
    expect(container.textContent).toContain('Synced · #42');
    expect(container.textContent).toContain('Degraded / Not Ready');
    expect(container.textContent).toContain('farmer_rao');
    expect(container.textContent).toContain('PKT-99');

    // Filter activity by search term
    const searchInput = container.querySelector('input[aria-label="Search recent activity"]');
    await act(async () => {
      setInputValue(searchInput, 'PKT-99');
    });
    expect(container.textContent).toContain('PKT-99');
    expect(container.textContent).not.toContain('farmer_rao');
  });

  test('Dashboard shows error banner and empty states when API fails', async () => {
    jest.spyOn(API, 'getStats').mockRejectedValue(new Error('Stats endpoint offline'));
    jest.spyOn(API, 'getRecentActivity').mockResolvedValue({ data: { source: 'chain_fallback', items: [] } });
    jest.spyOn(API, 'getHealthReady').mockRejectedValue(new Error('Probe unreachable'));

    await act(async () => {
      root.render(<Dashboard onNavigate={jest.fn()} />);
      await flush();
    });

    expect(container.textContent).toContain('Stats endpoint offline');
    expect(container.textContent).toContain('No indexed packet stage data available yet.');
    expect(container.textContent).toContain('Probe unavailable');
  });

  test('Sidebar displays all 6 required navigation tabs and marks active item', async () => {
    const onSelect = jest.fn();
    await act(async () => {
      root.render(<Sidebar activeTab="audit-logs" setActiveTab={onSelect} />);
    });

    expect(ADMIN_NAV_ITEMS.map((i) => i.label)).toEqual([
      'Overview', 'Stage Users', 'On-Chain Roles', 'Audit Logs', 'Reconciliation', 'Track Packet',
    ]);
    const activeBtn = container.querySelector('button[aria-current="page"]');
    expect(activeBtn.textContent).toContain('Audit Logs');

    const rolesBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('On-Chain Roles'));
    await act(async () => { rolesBtn.click(); });
    expect(onSelect).toHaveBeenCalledWith('roles');

    // Default Overview view keeps System Tools collapsed until opened
    await act(async () => {
      root.render(<Sidebar activeTab="dashboard" setActiveTab={onSelect} />);
    });
    const sysToggle = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('System Tools'));
    expect(sysToggle).toBeDefined();
  });

  test('AdminPanel lists users without passwords and creates user with optional walletAddress', async () => {
    jest.spyOn(API, 'getStageUsers').mockResolvedValue({
      data: {
        stageUsers: [
          { _id: 'u1', username: 'farmer_one', stage: 'farmer', isActive: true, createdAt: '2026-12-20T00:00:00Z' },
        ],
      },
    });
    const createSpy = jest.spyOn(API, 'createStageUser').mockResolvedValue({
      data: { message: 'Stage user created successfully.' },
    });

    await act(async () => {
      root.render(<AdminPanel />);
      await flush();
    });

    expect(container.textContent).toContain('farmer_one');
    expect(container.innerHTML).not.toMatch(/passwordHash/i);

    const openBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Create Stage User'));
    await act(async () => { openBtn.click(); });

    await act(async () => {
      setInputValue(container.querySelector('#su-username'), 'farmer_two');
      setInputValue(container.querySelector('#su-password'), 'StrongPass#123');
      setInputValue(container.querySelector('#su-wallet'), '0x1111111111111111111111111111111111111111');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });

    expect(createSpy).toHaveBeenCalledWith({
      username: 'farmer_two',
      password: 'StrongPass#123',
      stage: 'farmer',
      walletAddress: '0x1111111111111111111111111111111111111111',
    });
  });

  test('RoleManager checks role and requires confirmation modal before granting', async () => {
    const addr = '0x2222222222222222222222222222222222222222';
    jest.spyOn(API, 'hasRole').mockResolvedValue({ data: { hasRole: false } });
    const grantSpy = jest.spyOn(API, 'grantRole').mockResolvedValue({
      data: { message: 'Role granted', txHash: '0xaaa', blockNumber: 12 },
    });

    await act(async () => {
      root.render(<RoleManager />);
    });
    await act(async () => {
      setInputValue(container.querySelector('#role-account'), addr);
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });

    expect(container.textContent).toContain('Role Not Assigned');
    const grantBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Grant Role');
    await act(async () => { grantBtn.click(); });
    expect(grantSpy).not.toHaveBeenCalled(); // Confirmation modal must block immediate tx!
    expect(container.textContent).toContain('Confirm Role Grant');

    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Confirm Grant');
    await act(async () => {
      confirmBtn.click();
      await flush();
    });
    expect(grantSpy).toHaveBeenCalledWith('FARMER_ROLE', addr);
    expect(container.textContent).toContain('Role granted');
  });

  test('AuditLogViewer renders logs, disclosure note, and hash-chain verification', async () => {
    jest.spyOn(API, 'getAuditLogs').mockResolvedValue({
      data: {
        items: [
          {
            sequence: 1, timestamp: '2026-12-28T09:00:00Z', actorId: 'admin',
            actorRole: 'admin', action: 'ADMIN_LOGIN', resourceType: 'admin',
            resourceId: 'a1', outcome: 'SUCCESS', txHash: null, entryHash: 'h1',
          },
        ],
        pagination: { page: 1, limit: 15, total: 1, totalPages: 1 },
      },
    });
    jest.spyOn(API, 'verifyAuditLogs').mockResolvedValue({
      data: { valid: true, totalChecked: 1, headSequence: 1, headHash: 'abc123' },
    });

    await act(async () => {
      root.render(<AuditLogViewer />);
      await flush();
    });

    expect(container.textContent).toContain('ADMIN_LOGIN');
    expect(container.textContent).toMatch(/not an independent guarantee against privileged database administrators/i);

    const verifyBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Verify Hash Chain'));
    await act(async () => {
      verifyBtn.click();
      await flush();
    });
    expect(container.textContent).toContain('Hash chain intact — 1 record(s) verified.');
  });

  test('ReconciliationPanel never auto-rebuilds on mount and requires explicit confirmation checkbox', async () => {
    jest.spyOn(API, 'getReconciliation').mockResolvedValue({
      data: {
        inSync: false,
        checkedAt: '2026-12-28T12:00:00Z',
        cursor: { lastBlock: 10, status: 'SYNCED' },
        summary: { totalBatchesOnChain: 2, totalPacketsOnChain: 4, totalIndexedEvents: 8, totalDiscrepancies: 1 },
        discrepancies: {
          missingHarvestProjections: ['B2'],
          staleBatchStock: [], processingMismatches: [], missingPacketProjections: [],
          stageMismatches: [], saleStatusMismatches: [], missingTxMetadata: [], duplicateEvents: [],
        },
      },
    });
    const rebuildSpy = jest.spyOn(API, 'rebuildProjections').mockResolvedValue({
      data: {
        message: 'Rebuilt OK',
        reconciliation: {
          inSync: true,
          summary: { totalBatchesOnChain: 2, totalPacketsOnChain: 4, totalIndexedEvents: 8, totalDiscrepancies: 0 },
          discrepancies: {},
        },
      },
    });

    await act(async () => {
      root.render(<ReconciliationPanel />);
      await flush();
    });

    expect(rebuildSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Drift detected: 1 discrepancy found.');
    expect(container.textContent).toContain('B2');

    const openRebuild = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Rebuild Projections'));
    await act(async () => { openRebuild.click(); });

    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Confirm Rebuild');
    expect(confirmBtn.disabled).toBe(true);

    const checkbox = container.querySelector('input[type="checkbox"]');
    await act(async () => { checkbox.click(); });
    expect(confirmBtn.disabled).toBe(false);

    await act(async () => {
      confirmBtn.click();
      await flush();
    });
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Rebuilt OK');
  });
});
