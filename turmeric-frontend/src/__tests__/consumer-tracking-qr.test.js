import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { webcrypto } from 'crypto';
import QRCode from 'qrcode';
import { API } from '../config/api';
import { parseGpsCoords, extractJourneyWaypoints, haversineKm } from '../utils/gps';
import PacketQRModal, { buildSafeTrackingUrl, populatePrintDocument } from '../components/PacketQRModal';
import JourneyMap from '../components/JourneyMap';
import TrackingPage from '../components/TrackingPage';

const mockMapInstance = {
  setView: jest.fn().mockReturnThis(),
  fitBounds: jest.fn().mockReturnThis(),
  remove: jest.fn(),
};
const mockTileAddTo = jest.fn();
const mockMarkerInstance = {
  addTo: jest.fn().mockReturnThis(),
  bindPopup: jest.fn().mockReturnThis(),
};
const mockPolylineAddTo = jest.fn();

jest.mock('leaflet', () => ({
  __esModule: true,
  default: {
    map: jest.fn(() => mockMapInstance),
    tileLayer: jest.fn(() => ({ addTo: mockTileAddTo })),
    marker: jest.fn(() => mockMarkerInstance),
    polyline: jest.fn(() => ({ addTo: mockPolylineAddTo })),
    latLngBounds: jest.fn((pts) => pts),
    divIcon: jest.fn((opts) => opts),
  },
}));

global.IS_REACT_ACT_ENVIRONMENT = true;
if (!window.crypto) {
  Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function setInputValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Phase 3D: Safe Local QR, GPS Validation, JourneyMap & Honest TrackingPage', () => {
  let container;
  let root;
  const L = require('leaflet').default;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.history.replaceState({}, '', '/tracking');
    jest.clearAllMocks();

    // CRA 5 enables resetMocks: true by default — restore mock implementations each test
    L.map.mockImplementation(() => mockMapInstance);
    L.tileLayer.mockImplementation(() => ({ addTo: mockTileAddTo }));
    L.marker.mockImplementation(() => mockMarkerInstance);
    L.polyline.mockImplementation(() => ({ addTo: mockPolylineAddTo }));
    L.latLngBounds.mockImplementation((pts) => pts);
    L.divIcon.mockImplementation((opts) => opts);
    mockMapInstance.setView.mockReturnThis();
    mockMapInstance.fitBounds.mockReturnThis();
    mockMarkerInstance.addTo.mockReturnThis();
    mockMarkerInstance.bindPopup.mockReturnThis();

    // Silence jsdom's unimplemented canvas warning from QRCodeCanvas
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    jest.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  test('parseGpsCoords validates bounds strictly and rejects malformed/empty values', () => {
    expect(parseGpsCoords('16.8524, 74.5815')).toEqual({
      lat: 16.8524,
      lng: 74.5815,
      formatted: '16.852400, 74.581500',
    });
    expect(parseGpsCoords('')).toBeNull();
    expect(parseGpsCoords(null)).toBeNull();
    expect(parseGpsCoords('abc, def')).toBeNull();
    expect(parseGpsCoords('91, 74.5')).toBeNull();
    expect(parseGpsCoords('16.8, -181')).toBeNull();
    expect(parseGpsCoords('NaN, 74.5')).toBeNull();
  });

  test('extractJourneyWaypoints extracts only real valid coordinates and computes straight-line km', () => {
    const waypoints = extractJourneyWaypoints({
      harvest: { farmer_id: 'f1', harvest_date: '2026-12-20', gps_coordinates: '16.852400, 74.581500' },
      processing: { grinding_facility_name: 'Unit 1', processing_gps: 'INVALID_GPS' },
      distributor: { distributor_id: 'd1', gps_coordinates: '19.076000, 72.877700' },
      supplier: null,
      shopkeeper: { shopkeeper_id: 's1', gps_coordinates: '999, 0' },
    });

    expect(waypoints).toHaveLength(2);
    expect(waypoints[0].stageKey).toBe('harvest');
    expect(waypoints[0].distanceFromPrevKm).toBeNull();
    expect(waypoints[1].stageKey).toBe('distributor');
    const km = haversineKm(waypoints[0], waypoints[1]);
    expect(km).toBeGreaterThan(280);
    expect(km).toBeLessThan(340);
  });

  test('PacketQRModal eliminates XSS, blocks non-http(s) URLs, and uses local qrcode.toDataURL', async () => {
    expect(() => buildSafeTrackingUrl('P1', 'javascript:alert(1)')).toThrow(/http/i);
    expect(buildSafeTrackingUrl('P/1', 'https://haldichain.example')).toBe(
      'https://haldichain.example/tracking?packetId=P%2F1'
    );

    const maliciousId = '<img src=x onerror=alert(1)>';
    const doc = document.implementation.createHTMLDocument('print-test');
    populatePrintDocument(doc, [
      { packetId: maliciousId, url: 'https://haldichain.example/tracking?packetId=x', dataUrl: 'data:image/png;base64,AAAA' },
    ]);

    expect(doc.querySelectorAll('script')).toHaveLength(0);
    expect(doc.querySelectorAll('img')).toHaveLength(1);
    expect(doc.querySelector('img').getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(doc.querySelector('img').getAttribute('onerror')).toBeNull();
    expect(doc.querySelector('.pid').textContent).toBe(maliciousId);
    expect(doc.documentElement.innerHTML).not.toMatch(/api\.qrserver\.com/i);

    const toDataUrlSpy = jest.spyOn(QRCode, 'toDataURL').mockResolvedValue('data:image/png;base64,LOCALQR');
    const fakeDoc = document.implementation.createHTMLDocument('popup');
    const fakeWin = { document: fakeDoc, focus: jest.fn(), print: jest.fn() };
    jest.spyOn(window, 'open').mockReturnValue(fakeWin);

    await act(async () => {
      root.render(
        <PacketQRModal packetIds={['PKT-EXISTING-1']} baseUrl="https://haldichain.example" onClose={jest.fn()} />
      );
    });
    const printBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Print All'));
    await act(async () => {
      printBtn.click();
      await flush();
    });

    expect(toDataUrlSpy).toHaveBeenCalledTimes(1);
    expect(fakeDoc.querySelector('.pid').textContent).toBe('PKT-EXISTING-1');
    expect(fakeDoc.documentElement.innerHTML).not.toMatch(/api\.qrserver\.com/i);
  });

  test('JourneyMap handles 0, 1, and multiple waypoints honestly and cleans up on unmount', async () => {
    // 0 valid waypoints -> honest empty state, no map initialized
    await act(async () => {
      root.render(<JourneyMap journeyData={{ harvest: { gps_coordinates: 'bad' } }} />);
    });
    expect(container.querySelector('[data-testid="journey-map-empty"]')).not.toBeNull();
    expect(L.map).not.toHaveBeenCalled();

    // 1 valid waypoint -> map with 1 marker, setView, NO polyline
    await act(async () => {
      root.render(<JourneyMap journeyData={{ harvest: { gps_coordinates: '16.8524, 74.5815', farmer_id: 'f1' } }} />);
    });
    expect(L.map).toHaveBeenCalledTimes(1);
    expect(L.marker).toHaveBeenCalledTimes(1);
    expect(L.polyline).not.toHaveBeenCalled();
    expect(mockMapInstance.setView).toHaveBeenCalledTimes(1);

    // 2 valid waypoints -> OSM attribution + polyline + fitBounds + cleanup on unmount
    jest.clearAllMocks();
    await act(async () => {
      root.render(
        <JourneyMap
          journeyData={{
            harvest: { gps_coordinates: '16.8524, 74.5815', farmer_id: 'f1' },
            distributor: { gps_coordinates: '19.0760, 72.8777', distributor_id: 'd1' },
          }}
        />
      );
    });
    expect(L.tileLayer).toHaveBeenCalledWith(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      expect.objectContaining({ attribution: expect.stringContaining('OpenStreetMap') })
    );
    expect(L.polyline).toHaveBeenCalledTimes(1);
    expect(mockMapInstance.fitBounds).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    expect(mockMapInstance.remove).toHaveBeenCalled();
    root = createRoot(container);
  });

  test('TrackingPage distinguishes empty validation, 404 not found, and network error with retry', async () => {
    const getJourneySpy = jest.spyOn(API, 'getJourney');

    await act(async () => { root.render(<TrackingPage />); });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(getJourneySpy).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/valid packet ID/i);

    // 404 Not Found
    const notFoundErr = new Error('Packet not found on-chain.');
    notFoundErr.status = 404;
    getJourneySpy.mockRejectedValueOnce(notFoundErr);
    await act(async () => { setInputValue(container.querySelector('input[aria-label="Packet ID"]'), 'UNKNOWN-9'); });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(container.querySelector('[data-testid="tracking-not-found"]')).not.toBeNull();

    // Network error + Retry
    getJourneySpy.mockRejectedValueOnce(new Error('RPC offline'));
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(container.querySelector('[data-testid="tracking-error"]')).not.toBeNull();
    expect(container.textContent).toContain('RPC offline');
  });

  test('TrackingPage renders Authentic/Unsold preserving false/0 & hiding raw bps, and warns on SOLD', async () => {
    jest.spyOn(API, 'getJourney').mockResolvedValueOnce({
      data: {
        verifiedOnChain: true,
        packet: { unique_packet_id: 'PKT-1', batch_id: 'B1', current_stage: 'shopkeeper', is_sold: false },
        processing: {
          moisture_content: 0,
          curcumin_content: 3.25,
          moisture_content_bps: 0,
          curcumin_content_bps: 325,
          processing_gps: '16.855, 74.59',
        },
        sale: { is_sold: false, sold_at: null, shopkeeper_id: null },
      },
    });

    await act(async () => { root.render(<TrackingPage />); });
    await act(async () => { setInputValue(container.querySelector('input[aria-label="Packet ID"]'), 'PKT-1'); });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });

    expect(container.querySelector('[data-testid="tracking-unsold-banner"]')).not.toBeNull();
    expect(container.textContent).toContain('Verified Unsold Record');
    // Packet info accordion auto-selected first -> preserves is_sold: false as "No"
    expect(container.textContent).toContain('No');

    // Expand Processing -> formats 0 as 0.00%, 3.25 as 3.25%, hides raw *_bps keys
    const procBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Processing & Quality'));
    await act(async () => { procBtn.click(); });
    expect(container.textContent).toContain('0.00%');
    expect(container.textContent).toContain('3.25%');
    expect(container.textContent).not.toMatch(/bps/i);

    // SOLD packet -> unmistakable warning banner
    jest.spyOn(API, 'getJourney').mockResolvedValueOnce({
      data: {
        verifiedOnChain: true,
        packet: { unique_packet_id: 'PKT-SOLD', batch_id: 'B1', current_stage: 'shopkeeper', is_sold: true },
        sale: { is_sold: true, sold_at: '2026-12-28T10:00:00.000Z', shopkeeper_id: 'shop1' },
      },
    });
    await act(async () => { setInputValue(container.querySelector('input[aria-label="Packet ID"]'), 'PKT-SOLD'); });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(container.querySelector('[data-testid="tracking-sold-banner"]')).not.toBeNull();
    expect(container.textContent).toContain('ALREADY SOLD');
    expect(container.textContent).toContain('shop1');
  });

  test('TrackingPage auto-loads ?packetId= immediately without artificial 2.8s delay', async () => {
    window.history.replaceState({}, '', '/tracking?packetId=AUTO-42');
    const getJourneySpy = jest.spyOn(API, 'getJourney').mockResolvedValue({
      data: {
        verifiedOnChain: true,
        packet: { unique_packet_id: 'AUTO-42', batch_id: 'B1', current_stage: 'processing', is_sold: false },
        sale: { is_sold: false, sold_at: null, shopkeeper_id: null },
      },
    });

    const t0 = Date.now();
    await act(async () => { root.render(<TrackingPage />); });
    await act(async () => { await flush(); });
    const elapsed = Date.now() - t0;

    expect(getJourneySpy).toHaveBeenCalledWith('AUTO-42');
    expect(container.textContent).toContain('Verified Unsold Record');
    expect(elapsed).toBeLessThan(1500);
  });
});
