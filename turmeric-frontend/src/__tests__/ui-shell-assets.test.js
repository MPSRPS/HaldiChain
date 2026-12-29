import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import ErrorBoundary from '../components/ErrorBoundary';
import NotFoundPage from '../components/NotFoundPage';
import StageLogin from '../components/StageLogin';
import ChatbotWidget from '../components/ChatbotWidget';
import manifest from '../../public/manifest.json';

global.IS_REACT_ACT_ENVIRONMENT = true;

function Boom() {
  throw new Error('Synthetic render crash');
}

function setInputValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Phase 3E: ErrorBoundary, 404 Page, StageLogin Accessibility, Chatbot & Assets', () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    jest.restoreAllMocks();
  });

  test('ErrorBoundary catches render exceptions and shows safe HaldiChain recovery UI', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      root.render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      );
    });

    const fallback = container.querySelector('[data-testid="error-boundary-fallback"]');
    expect(fallback).not.toBeNull();
    expect(container.textContent).toContain('Something went wrong');
    expect(container.textContent).not.toContain('Synthetic render crash'); // never leaks stack/internal error
    expect(container.textContent).toContain('Reload Page');
    expect(container.textContent).toContain('Go Home');
  });

  test('ErrorBoundary renders children normally when no render error occurs', async () => {
    await act(async () => {
      root.render(
        <ErrorBoundary>
          <div>Healthy Child</div>
        </ErrorBoundary>
      );
    });
    expect(container.textContent).toContain('Healthy Child');
  });

  test('NotFoundPage renders 404 guidance with links to valid routes', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <NotFoundPage />
        </MemoryRouter>
      );
    });

    expect(container.textContent).toContain('404');
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/');
    expect(hrefs).toContain('/tracking');
    expect(hrefs).toContain('/stage/login');
    expect(hrefs).toContain('/admin/login');
  });

  test('StageLogin uses static classes, proper labels, accessible password toggle, and alert role', async () => {
    const loginMock = jest.fn().mockRejectedValue(new Error('Invalid credentials'));
    await act(async () => {
      root.render(<StageLogin onLogin={loginMock} isLoading={false} showBackButton={false} />);
    });

    // Click Farmer card
    const farmerBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Farmer')
    );
    await act(async () => { farmerBtn.click(); });

    const userInput = container.querySelector('#stage-username');
    const passInput = container.querySelector('#stage-password');
    expect(userInput).not.toBeNull();
    expect(passInput).not.toBeNull();
    expect(container.querySelector('label[for="stage-username"]')).not.toBeNull();
    expect(container.querySelector('label[for="stage-password"]')).not.toBeNull();

    // Password toggle aria-label works
    const toggleBtn = container.querySelector('button[aria-label="Show password"]');
    expect(toggleBtn).not.toBeNull();
    await act(async () => { toggleBtn.click(); });
    expect(passInput.type).toBe('text');
    expect(container.querySelector('button[aria-label="Hide password"]')).not.toBeNull();

    // Submit error shows role="alert"
    await act(async () => {
      setInputValue(userInput, 'farmer1');
      setInputValue(passInput, 'wrongpass');
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]').textContent).toContain('Invalid credentials');
  });

  test('ChatbotWidget provides dialog semantics and Escape-key close when configured', async () => {
    await act(async () => {
      root.render(<ChatbotWidget chatbotUrl="https://example.invalid/chat" />);
    });
    const openBtn = document.body.querySelector('button[aria-label^="Open chatbot"]');
    expect(openBtn).not.toBeNull();
    await act(async () => { openBtn.click(); });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  test('manifest.json contains valid HaldiChain branding and icon entries', () => {
    expect(manifest.short_name).toBe('HaldiChain');
    expect(manifest.theme_color).toBe('#173B27');
    const srcs = manifest.icons.map((i) => i.src);
    expect(srcs).toContain('favicon.svg');
    expect(srcs).toContain('favicon.ico');
    expect(srcs).toContain('logo192.png');
    expect(srcs).toContain('logo512.png');
  });

  test('set-network-url helper preserves HTTPS URLs and respects PRESERVE_ENV_LOCAL / HTTPS=true', () => {
    // Load via Node require path cleanly
    const helper = require('../../scripts/set-network-url.js');

    const httpsExisting = 'REACT_APP_QR_BASE_URL=https://haldi.local\nREACT_APP_API_URL=https://api.haldi.local\n';
    const r1 = helper.resolveNetworkEnvUpdates({ existingContents: httpsExisting, ip: '192.168.1.50' });
    expect(r1.updated).toBe(false);
    expect(r1.reason).toBe('EXISTING_HTTPS');
    expect(r1.contents).toBe(httpsExisting);

    const r2 = helper.resolveNetworkEnvUpdates({
      existingContents: 'REACT_APP_API_URL=http://localhost:3000\n',
      env: { PRESERVE_ENV_LOCAL: 'true' },
      ip: '192.168.1.50',
    });
    expect(r2.updated).toBe(false);
    expect(r2.reason).toBe('PRESERVE_ENV_LOCAL=true');

    const r3 = helper.resolveNetworkEnvUpdates({
      existingContents: '',
      env: { HTTPS: 'true' },
      ip: '192.168.1.50',
    });
    expect(r3.updated).toBe(false);
    expect(r3.reason).toBe('HTTPS=true');

    const r4 = helper.resolveNetworkEnvUpdates({
      existingContents: 'REACT_APP_QR_BASE_URL=https://qr.local\nREACT_APP_EXPLORER_BASE_URL=https://sepolia.etherscan.io\n',
      env: {},
      ip: '192.168.1.50',
      frontendPort: 3001,
      backendPort: 3000,
    });
    expect(r4.updated).toBe(true);
    expect(r4.contents).toContain('REACT_APP_QR_BASE_URL=https://qr.local');
    expect(r4.contents).toContain('REACT_APP_API_URL=http://192.168.1.50:3000');
    expect(r4.contents).toContain('REACT_APP_EXPLORER_BASE_URL=https://sepolia.etherscan.io');
  });
});
