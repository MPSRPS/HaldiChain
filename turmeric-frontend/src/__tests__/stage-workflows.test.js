import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { webcrypto } from 'crypto';
import { API } from '../config/api';
import TransactionFeedback from '../components/TransactionFeedback';
import StageDashboard, { ProcessingQRLookup } from '../components/StageDashboard';
import StageDataEntryForm from '../components/StageDataEntryForm';
import ShopkeeperPackets, { escapeCsvCell, buildPacketsCsv } from '../components/ShopkeeperPackets';

let mockStageUser = { id: 'u1', username: 'farmer1', stage: 'farmer' };
jest.mock('../context/StageAuthContext', () => ({
  useStageAuth: () => ({ stageUser: mockStageUser }),
}));

global.IS_REACT_ACT_ENVIRONMENT = true;
if (!window.crypto) {
  Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

function setInputValue(el, value) {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

function mockGeolocationFix(lat = 16.8524, lng = 74.5815, accuracy = 25) {
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      watchPosition: (success) => {
        setTimeout(() => success({ coords: { latitude: lat, longitude: lng, accuracy } }), 0);
        return 1;
      },
      clearWatch: jest.fn(),
    },
  });
}

describe('Phase 3C: Stage Dashboards, Forms, Tx Feedback, QR Reprint & Shopkeeper Inventory', () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mockStageUser = { id: 'u1', username: 'farmer1', stage: 'farmer' };
    mockGeolocationFix();
    jest.spyOn(API, 'getFarmers').mockResolvedValue({ data: { farmers: ['farmer1'] } });
    jest.spyOn(API, 'getBatchesForFarmer').mockResolvedValue({
      data: { batches: [{ batchId: 'B001', availableGm: 920 }] },
    });
    jest.spyOn(API, 'getBatchInfo').mockResolvedValue({
      data: { batchId: 'B001', availableGm: 920, remainingGm: 920, maxPackets: 9 },
    });
    jest.spyOn(API, 'getPacketsByStage').mockResolvedValue({
      data: { count: 120, packetIds: [] },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete process.env.REACT_APP_EXPLORER_BASE_URL;
    jest.restoreAllMocks();
  });

  test('All 5 stage dashboards render strictly role-scoped quick actions', async () => {
    for (const [stage, expectedTitle, expectQR, expectInv] of [
      ['farmer', 'Farmer Workspace', false, false],
      ['processing', 'Processing Workspace', true, false],
      ['distributor', 'Distributor Workspace', false, false],
      ['supplier', 'Supplier Workspace', false, false],
      ['shopkeeper', 'Shopkeeper Workspace', false, true],
    ]) {
      mockStageUser = { id: `id-${stage}`, username: `${stage}1`, stage };
      await act(async () => {
        root.render(<StageDashboard />);
        await flush();
      });
      expect(container.textContent).toContain(expectedTitle);
      expect(container.textContent.includes('All-Stage Packet QR Codes')).toBe(expectQR);
      expect(container.textContent.includes('Packets Inventory')).toBe(expectInv);
    }
  });

  test('ProcessingQRLookup fetches ALL stages via getAllBatchPackets without minting new IDs', async () => {
    mockStageUser = { id: 'p1', username: 'proc1', stage: 'processing' };
    const allPktsSpy = jest.spyOn(API, 'getAllBatchPackets').mockResolvedValue({
      data: {
        source: 'indexed',
        packets: [
          { packet_id: 'PKT-PROC', current_stage: 'processing', is_sold: false },
          { packet_id: 'PKT-DIST', current_stage: 'distributor', is_sold: false },
          { packet_id: 'PKT-SUP', current_stage: 'supplier', is_sold: false },
          { packet_id: 'PKT-SOLD', current_stage: 'shopkeeper', is_sold: true },
        ],
      },
    });
    const createSpy = jest.spyOn(API, 'createPackets');

    await act(async () => {
      root.render(<ProcessingQRLookup onBack={jest.fn()} />);
      await flush();
    });
    await act(async () => {
      setInputValue(container.querySelector('#qr-farmer'), 'farmer1');
      await flush();
    });
    await act(async () => {
      setInputValue(container.querySelector('#qr-batch'), 'B001');
    });
    const fetchBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Fetch All Packets'));
    await act(async () => {
      fetchBtn.click();
      await flush();
    });

    expect(allPktsSpy).toHaveBeenCalledWith('B001');
    expect(createSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('PKT-PROC');
    expect(container.textContent).toContain('PKT-DIST');
    expect(container.textContent).toContain('PKT-SUP');
    expect(container.textContent).toContain('PKT-SOLD');

    const soldFilter = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Sold (1)'));
    await act(async () => { soldFilter.click(); });
    expect(container.textContent).toContain('PKT-SOLD');
    expect(container.textContent).not.toContain('PKT-PROC');
  });

  test('TransactionFeedback distinguishes all 5 states and separate dbSynced=false warning', async () => {
    process.env.REACT_APP_EXPLORER_BASE_URL = 'https://sepolia.etherscan.io';

    for (const [props, expected] of [
      [{ txState: 'SUBMITTED', message: 'Sending...' }, 'Transaction Submitted'],
      [{ txState: 'PENDING', message: 'Waiting...' }, 'Transaction Pending Confirmation'],
      [{ txState: 'REVERTED', message: 'Reverted!' }, 'Transaction Reverted'],
      [{ txState: 'UNKNOWN', txHash: '0xdead', idempotencyKeyPreserved: true }, 'Transaction Outcome Unknown'],
    ]) {
      await act(async () => {
        root.render(<TransactionFeedback {...props} />);
      });
      expect(container.textContent).toContain(expected);
    }

    await act(async () => {
      root.render(
        <TransactionFeedback
          txState="CONFIRMED"
          message="Harvest confirmed."
          txHash="0xabc123"
          blockNumber={77}
          dbSynced={false}
          dbWarning="Cache update delayed."
        />
      );
    });
    expect(container.textContent).toContain('Transaction Confirmed On-Chain');
    expect(container.textContent).toContain('Database Synchronization Incomplete');
    expect(container.textContent).toContain('Cache update delayed.');
    expect(container.innerHTML).toContain('https://sepolia.etherscan.io/tx/0xabc123');
  });

  test('Farmer form keeps GPS readOnly, enforces fertilizer & qty > 0, and reuses Idempotency-Key on UNKNOWN retry', async () => {
    mockStageUser = { id: 'f1', username: 'farmer1', stage: 'farmer' };
    const seenKeys = [];
    const addHarvestSpy = jest.spyOn(API, 'addHarvest').mockImplementation(async (_payload, opts) => {
      seenKeys.push(opts.idempotencyKey);
      if (seenKeys.length === 1) {
        const err = new Error('Timeout waiting for confirmation');
        err.isTimeout = true;
        err.isUnknownOutcome = true;
        err.txState = 'UNKNOWN';
        err.txHash = '0x999';
        throw err;
      }
      return { data: { txHash: '0x999', blockNumber: 12, dbSynced: true } };
    });

    await act(async () => {
      root.render(<StageDataEntryForm onBack={jest.fn()} />);
    });
    await act(async () => {
      await flush();
    });

    const gpsInput = container.querySelector('input[name="gps_coordinates"]');
    expect(gpsInput.readOnly).toBe(true);
    expect(gpsInput.getAttribute('aria-readonly')).toBe('true');
    expect(gpsInput.value).toBe('16.852400, 74.581500');

    const fertInput = container.querySelector('input[name="fertilizer"]');
    expect(fertInput.required).toBe(true);

    // Zero quantity blocked client-side
    await act(async () => {
      setInputValue(container.querySelector('input[name="product_name"]'), 'Turmeric');
      setInputValue(container.querySelector('input[name="batch_id"]'), 'B100');
      setInputValue(container.querySelector('input[name="quantity_gm"]'), '0');
      setInputValue(container.querySelector('input[name="harvest_date"]'), '2026-12-28');
      setInputValue(fertInput, 'Compost');
      setInputValue(container.querySelector('select[name="organic_status"]'), 'Organic');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(addHarvestSpy).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/positive whole number/i);

    // Valid qty -> first submit gets UNKNOWN, second retry MUST reuse EXACT same Idempotency-Key
    await act(async () => {
      setInputValue(container.querySelector('input[name="quantity_gm"]'), '500');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(container.textContent).toContain('Transaction Outcome Unknown');
    expect(seenKeys.length).toBe(1);

    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(seenKeys.length).toBe(2);
    expect(seenKeys[1]).toBe(seenKeys[0]);
    expect(container.textContent).toContain('Transaction Confirmed On-Chain');
    expect(container.querySelector('input[name="gps_coordinates"]').value).toBe('16.852400, 74.581500');
  });

  test('Processor form rejects >100% or >2 decimals and keeps normal decimal percentages', async () => {
    mockStageUser = { id: 'p1', username: 'proc1', stage: 'processing' };
    const createSpy = jest.spyOn(API, 'createPackets').mockResolvedValue({
      data: { message: 'Created 2 packet(s)', packetIds: ['P1', 'P2'], txHash: '0xaaa', blockNumber: 5, dbSynced: true },
    });

    await act(async () => {
      root.render(<StageDataEntryForm onBack={jest.fn()} />);
      await flush();
      await flush();
    });
    await act(async () => {
      setInputValue(container.querySelector('select'), 'farmer1');
      await flush();
    });
    const selects = container.querySelectorAll('select');
    await act(async () => {
      setInputValue(selects[1], 'B001');
      await flush();
    });

    await act(async () => {
      setInputValue(container.querySelector('input[name="grinding_facility_name"]'), 'Unit 1');
      setInputValue(container.querySelector('input[name="moisture_content"]'), '5.555');
      setInputValue(container.querySelector('input[name="curcumin_content"]'), '3.25');
      setInputValue(container.querySelector('select[name="heavy_metals"]'), 'Pass');
      setInputValue(container.querySelector('input[name="physical_properties"]'), 'Fine');
      setInputValue(container.querySelector('input[name="packaging_date"]'), '2026-12-28');
      setInputValue(container.querySelector('input[name="expiry_date"]'), '2027-12-28');
      setInputValue(container.querySelector('input[name="sending_box_code"]'), 'BOX1');
      setInputValue(container.querySelector('input[name="distributor_id"]'), 'dist1');
      const sizeSelect = Array.from(container.querySelectorAll('select')).find((s) => s.innerHTML.includes('100 gm'));
      setInputValue(sizeSelect, '100');
      await flush();
    });
    const countInput = container.querySelector('input[placeholder="e.g. 5"]');
    await act(async () => { setInputValue(countInput, '2'); });

    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(createSpy).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/0\.00 and 100\.00/i);

    await act(async () => {
      setInputValue(container.querySelector('input[name="moisture_content"]'), '5.5');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy.mock.calls[0][1].moisture_content).toBe('5.5');
    expect(createSpy.mock.calls[0][1].curcumin_content).toBe('3.25');
  });

  test('Distributor handover rejects >100 packets atomically without silent splitting', async () => {
    mockStageUser = { id: 'd1', username: 'dist1', stage: 'distributor' };
    const distSpy = jest.spyOn(API, 'distributorReceive');

    await act(async () => {
      root.render(<StageDataEntryForm onBack={jest.fn()} />);
      await flush();
      await flush();
    });
    await act(async () => {
      setInputValue(container.querySelector('select'), 'farmer1');
      await flush();
    });
    await act(async () => {
      setInputValue(container.querySelectorAll('select')[1], 'B001');
      await flush();
    });
    await act(async () => {
      setInputValue(container.querySelector('input[name="received_box_code"]'), 'BOX1');
      setInputValue(container.querySelector('input[name="dispatch_date"]'), '2026-12-28');
      setInputValue(container.querySelector('input[name="sending_box_code"]'), 'BOX2');
      setInputValue(container.querySelector('input[name="supplier_id"]'), 'sup1');
      const countInput = container.querySelector('input[type="number"]');
      setInputValue(countInput, '101');
    });

    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(distSpy).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/limited to 100 packets/i);
  });

  test('ShopkeeperPackets supports search, locked sold rows, irreversible modal, and safe CSV export', async () => {
    mockStageUser = { id: 's1', username: 'shop1', stage: 'shopkeeper' };
    jest.spyOn(API, 'getAllBatches').mockResolvedValue({ data: { batches: ['B001'] } });
    jest.spyOn(API, 'getShopkeeperBatchPackets').mockResolvedValue({
      data: {
        source: 'indexed',
        counts: { total: 2, sold: 1, unsold: 1 },
        packets: [
          {
            packet_id: 'PKT-UNSOLD', current_stage: 'shopkeeper', is_sold: false, sold_at: null, sold_tx_hash: '',
          },
          {
            packet_id: 'PKT-SOLD', current_stage: 'shopkeeper', is_sold: true,
            sold_at: '2026-12-28T10:00:00Z', sold_tx_hash: '0x1234567890abcdef',
          },
        ],
      },
    });
    const soldSpy = jest.spyOn(API, 'markPacketSold').mockResolvedValue({
      data: { message: 'Marked sold', txHash: '0xfff', blockNumber: 20, sold_at: '2026-12-28T11:00:00Z' },
    });

    await act(async () => {
      root.render(<ShopkeeperPackets onBack={jest.fn()} />);
      await flush();
    });
    await act(async () => {
      setInputValue(container.querySelector('#shop-batch'), 'B001');
      await flush();
    });

    expect(container.textContent).toContain('PKT-UNSOLD');
    expect(container.textContent).toContain('PKT-SOLD');
    expect(container.textContent).toContain('Sold (locked)');

    // Search filters list
    await act(async () => {
      setInputValue(container.querySelector('input[aria-label="Search packets by ID"]'), 'PKT-UNSOLD');
    });
    expect(container.textContent).not.toContain('PKT-SOLD');

    // Mark Sold requires accessible confirmation modal explaining irreversibility
    const markBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Mark Sold');
    await act(async () => { markBtn.click(); });
    expect(soldSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Confirm Irreversible Sale');

    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Confirm Mark Sold');
    await act(async () => {
      confirmBtn.click();
      await flush();
    });
    expect(soldSpy).toHaveBeenCalledTimes(1);

    // CSV formula-injection neutralization + RFC-4180 quoting
    expect(escapeCsvCell('=cmd|"/C calc"!A0')).toBe('"\'=cmd|""/C calc""!A0"');
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    const csv = buildPacketsCsv([{ packet_id: '=BAD', is_sold: false }], 'B001');
    expect(csv).toContain("'=BAD");
  });
});
