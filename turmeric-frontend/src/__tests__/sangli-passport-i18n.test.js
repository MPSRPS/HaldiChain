import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import leaflet from 'leaflet';
import App from '../App';
import TrackingPage from '../components/TrackingPage';
import TurmericPassport from '../components/TurmericPassport';
import QrScannerModal, { extractPacketIdFromQr } from '../components/QrScannerModal';
import StageDataEntryForm from '../components/StageDataEntryForm';
import { LanguageProvider } from '../context/LanguageContext';
import { StageAuthProvider } from '../context/StageAuthContext';
import { API, stageApi } from '../config/api';

jest.mock('leaflet', () => {
  const mockMap = {
    setView: jest.fn().mockReturnThis(),
    fitBounds: jest.fn().mockReturnThis(),
    remove: jest.fn(),
  };
  return {
    __esModule: true,
    default: {
      map: jest.fn(() => mockMap),
      tileLayer: jest.fn(() => ({ addTo: jest.fn() })),
      divIcon: jest.fn((opts) => opts),
      marker: jest.fn(() => ({ addTo: jest.fn().mockReturnThis(), bindPopup: jest.fn().mockReturnThis() })),
      polyline: jest.fn(() => ({ addTo: jest.fn().mockReturnThis() })),
      latLngBounds: jest.fn(() => ({ pad: jest.fn().mockReturnThis() })),
    },
  };
});

global.IS_REACT_ACT_ENVIRONMENT = true;

function flush() {
  return new Promise((r) => setTimeout(r, 25));
}

describe('Sangli Identity, Turmeric Passport, EN/MR/HI Language Toggle & QR Scanner', () => {
  let container;
  let root;
  const origMediaDevices = navigator.mediaDevices;
  const origSecureContext = window.isSecureContext;
  const origGeo = navigator.geolocation;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.history.pushState({}, '', '/');
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    // CRA 5 resetMocks: true clears jest.mock factories before each test
    const mockMap = {
      setView: jest.fn().mockReturnThis(),
      fitBounds: jest.fn().mockReturnThis(),
      remove: jest.fn(),
    };
    leaflet.map.mockReturnValue(mockMap);
    leaflet.tileLayer.mockReturnValue({ addTo: jest.fn() });
    leaflet.divIcon.mockImplementation((opts) => opts);
    leaflet.marker.mockReturnValue({ addTo: jest.fn().mockReturnThis(), bindPopup: jest.fn().mockReturnThis() });
    leaflet.polyline.mockReturnValue({ addTo: jest.fn().mockReturnThis() });
    leaflet.latLngBounds.mockReturnValue({ pad: jest.fn().mockReturnThis() });
    jest.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    Object.defineProperty(navigator, 'mediaDevices', { value: origMediaDevices, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: origSecureContext, configurable: true });
    Object.defineProperty(navigator, 'geolocation', { value: origGeo, configurable: true });
    jest.restoreAllMocks();
  });

  test('Homepage displays Sangli GI context, Peve storage, honest disclaimer, preview badge & © 2026 copyright', async () => {
    await act(async () => { root.render(<App />); });

    const section = container.querySelector('[data-testid="sangli-heritage-section"]');
    expect(section).not.toBeNull();
    expect(section.textContent).toContain('Sangli');
    expect(section.textContent).toContain('Peve');
    expect(section.textContent).toContain('7 November 2018');
    expect(section.textContent).toContain('496');

    const disclaimer = container.querySelector('[data-testid="gi-disclaimer"]');
    expect(disclaimer.textContent).toContain(
      'HaldiChain provides digital supply-chain traceability. It does not issue official GI certification or independently certify GI authenticity.'
    );
    expect(container.textContent).toContain('Illustrative preview');
    expect(container.textContent).toContain('© 2026 HaldiChain');
  });

  test('TurmericPassport renders real records honestly and displays "Not recorded" for missing fields', async () => {
    await act(async () => {
      root.render(
        <LanguageProvider>
          <TurmericPassport
            journeyData={{
              packet: { unique_packet_id: 'PKT-REAL-01', batch_id: 'B-REAL' },
              harvest: { product_name: 'Rajapuri Turmeric', gps_coordinates: '16.8524, 74.5815' },
            }}
            isSold={false}
            verifiedOnChain={false}
          />
        </LanguageProvider>
      );
    });

    const passport = container.querySelector('[data-testid="turmeric-passport"]');
    expect(passport.textContent).toContain('PKT-REAL-01');
    expect(passport.textContent).toContain('B-REAL');
    expect(passport.textContent).toContain('Rajapuri Turmeric');
    expect(passport.textContent).toContain('16.8524, 74.5815');
    expect(passport.textContent).toContain('Not recorded');
    expect(passport.textContent).toContain('Not verified on-chain');
    expect(passport.textContent).toContain('1 of 5 stages recorded');
    expect(passport.textContent).toContain('does not issue official GI certification');
  });

  test('Language toggle switches EN | मराठी | हिंदी across Home, Tracking SOLD banner & Farmer form and persists in localStorage', async () => {
    // 1. Switch on HomePage to Marathi and verify persistence
    await act(async () => { root.render(<App />); });
    await act(async () => { container.querySelector('[data-lang-btn="mr"]').click(); });
    expect(localStorage.getItem('haldichainLang')).toBe('mr');
    expect(container.textContent).toContain('सांगली हळद');
    expect(container.textContent).toContain('© 2026 HaldiChain');

    // 2. Switch to Hindi
    await act(async () => { container.querySelector('[data-lang-btn="hi"]').click(); });
    expect(localStorage.getItem('haldichainLang')).toBe('hi');
    expect(container.textContent).toContain('सांगली हल्दी');

    // 3. Farmer form respects persisted Hindi language without mutating IDs
    localStorage.setItem('stageToken', 'stg-i18n');
    jest.spyOn(stageApi, 'get').mockResolvedValue({ data: { stageUser: { username: 'farmer_sgl', stage: 'farmer' } } });
    Object.defineProperty(navigator, 'geolocation', {
      value: { watchPosition: jest.fn(() => 1), clearWatch: jest.fn() },
      configurable: true,
    });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(
        <LanguageProvider>
          <StageAuthProvider>
            <StageDataEntryForm />
          </StageAuthProvider>
        </LanguageProvider>
      );
      await flush();
    });
    expect(container.textContent).toContain('फसल कटाई डेटा प्रविष्टि');
    expect(container.textContent).toContain('कटाई सबमिट करें');
    expect(container.querySelector('input[name="farmer_id"]').value).toBe('farmer_sgl');
  });

  test('TrackingPage keeps ALREADY SOLD warning above TurmericPassport in Marathi/English and never opens camera automatically', async () => {
    const getUserMedia = jest.fn();
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    jest.spyOn(API, 'getJourney').mockResolvedValue({
      data: {
        verifiedOnChain: true,
        packet: { unique_packet_id: 'PKT-SOLD-7', batch_id: 'B7', is_sold: true },
        harvest: { product_name: 'Sangli Turmeric', gps_coordinates: '16.85, 74.58', harvest_date: '2026-12-20', organic_status: 'Organic' },
        processing: { moisture_content: 5.5, curcumin_content: 3.25, heavy_metals: 'Pass' },
        sale: { is_sold: true, sold_at: '2026-12-25T10:00:00Z', shopkeeper_id: 'shop_1', sold_tx_hash: '0xabc123' },
      },
    });

    window.history.pushState({}, '', '/tracking?packetId=PKT-SOLD-7');
    await act(async () => {
      root.render(
        <LanguageProvider>
          <TrackingPage />
        </LanguageProvider>
      );
      await flush();
    });

    // Camera must NOT be requested on page mount
    expect(getUserMedia).not.toHaveBeenCalled();

    const soldBanner = container.querySelector('[data-testid="tracking-sold-banner"]');
    const passport = container.querySelector('[data-testid="turmeric-passport"]');
    expect(soldBanner).not.toBeNull();
    expect(passport).not.toBeNull();
    // Ensure SOLD warning strictly precedes TurmericPassport in DOM order
    expect(soldBanner.compareDocumentPosition(passport) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(passport.textContent).toContain('5.50%');
    expect(passport.textContent).toContain('3.25%');
    expect(passport.textContent).toContain('0xabc123');

    // Switch TrackingPage live to Marathi — IDs & numbers stay untouched
    await act(async () => { container.querySelector('[data-lang-btn="mr"]').click(); });
    expect(soldBanner.textContent).toContain('आधीच विकले गेले');
    expect(passport.textContent).toContain('PKT-SOLD-7');
    expect(passport.textContent).toContain('5.50%');
  });

  test('extractPacketIdFromQr validates safe URLs/IDs and blocks unsafe payloads', () => {
    expect(extractPacketIdFromQr('https://haldichain.vercel.app/tracking?packetId=FARM-B01-001')).toBe('FARM-B01-001');
    expect(extractPacketIdFromQr('http://192.168.29.118:3001/#/tracking?packetId=PKT_99.1')).toBe('PKT_99.1');
    expect(extractPacketIdFromQr('PKT-PLAIN-42')).toBe('PKT-PLAIN-42');
    expect(extractPacketIdFromQr('javascript:alert(1)')).toBeNull();
    expect(extractPacketIdFromQr('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(extractPacketIdFromQr('https://evil.example.com/no-packet')).toBeNull();
    expect(extractPacketIdFromQr('<script>alert(1)</script>')).toBeNull();
    expect(extractPacketIdFromQr('   ')).toBeNull();
  });

  test('QrScannerModal handles permission denial gracefully and stops media tracks on unmount', async () => {
    const denyErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: jest.fn().mockRejectedValue(denyErr) },
      configurable: true,
    });

    await act(async () => {
      root.render(
        <LanguageProvider>
          <QrScannerModal onDetected={jest.fn()} onClose={jest.fn()} />
        </LanguageProvider>
      );
      await flush();
    });
    expect(container.textContent).toContain('Camera permission was denied');

    // Now simulate granted stream and verify tracks stop on unmount
    const stopSpy = jest.fn();
    const fakeStream = { getTracks: () => [{ stop: stopSpy }] };
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: jest.fn().mockResolvedValue(fakeStream) },
      configurable: true,
    });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(
        <LanguageProvider>
          <QrScannerModal onDetected={jest.fn()} onClose={jest.fn()} />
        </LanguageProvider>
      );
      await flush();
    });
    await act(async () => { root.unmount(); });
    expect(stopSpy).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });
});
