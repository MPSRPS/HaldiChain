import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { StageAuthProvider, useStageAuth } from '../context/StageAuthContext';
import AdminLogin from '../components/AdminLogin';
import Header from '../components/Header';
import StageDataEntryForm from '../components/StageDataEntryForm';
import App from '../App';
import { adminApi, stageApi, API } from '../config/api';

// Stub Leaflet in jsdom so App routing integration never crashes on canvas/DOM layout APIs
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

function setInputValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function setSelectValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function DualSessionProbe({ onSnapshot }) {
  const admin = useAuth();
  const stage = useStageAuth();
  React.useEffect(() => {
    onSnapshot({ admin, stage });
  });
  return (
    <div>
      <span data-testid="admin-auth">{String(admin.isAuthenticated)}</span>
      <span data-testid="admin-user">{admin.admin?.username || ''}</span>
      <span data-testid="stage-auth">{String(stage.isAuthenticated)}</span>
      <span data-testid="stage-user">{stage.stageUser?.username || ''}</span>
      <button type="button" data-testid="admin-logout" onClick={() => admin.logout()}>
        Admin Logout
      </button>
      <button type="button" data-testid="stage-logout" onClick={() => stage.logout()}>
        Stage Logout
      </button>
    </div>
  );
}

describe('Phase 3F: Dual-Session Auth, Bootstrap Fail-Closed, Routing Guards, Header & GPS/Stage Limits', () => {
  let container;
  let root;
  const origSecureContext = window.isSecureContext;
  const origGeolocation = navigator.geolocation;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    window.history.pushState({}, '', '/');
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    Object.defineProperty(window, 'isSecureContext', { value: origSecureContext, configurable: true });
    Object.defineProperty(navigator, 'geolocation', { value: origGeolocation, configurable: true });
    jest.restoreAllMocks();
  });

  test('AuthProvider and StageAuthProvider isolate dual sessions across boot and logout (even if backend logout fails)', async () => {
    localStorage.setItem('adminToken', 'adm-jwt-1');
    localStorage.setItem('stageToken', 'stg-jwt-1');

    const adminGet = jest.spyOn(adminApi, 'get').mockResolvedValue({
      data: { admin: { username: 'boss_admin' } },
    });
    const stageGet = jest.spyOn(stageApi, 'get').mockResolvedValue({
      data: { stageUser: { username: 'farm_user_1', stage: 'farmer' } },
    });
    const adminLogoutPost = jest.spyOn(adminApi, 'post').mockRejectedValue(new Error('Network down'));

    let snap = null;
    await act(async () => {
      root.render(
        <AuthProvider>
          <StageAuthProvider>
            <DualSessionProbe onSnapshot={(s) => { snap = s; }} />
          </StageAuthProvider>
        </AuthProvider>
      );
    });

    expect(adminGet).toHaveBeenCalledWith('/api/auth/me');
    expect(stageGet).toHaveBeenCalledWith('/api/stage/me');
    expect(container.querySelector('[data-testid="admin-auth"]').textContent).toBe('true');
    expect(container.querySelector('[data-testid="admin-user"]').textContent).toBe('boss_admin');
    expect(container.querySelector('[data-testid="stage-auth"]').textContent).toBe('true');
    expect(container.querySelector('[data-testid="stage-user"]').textContent).toBe('farm_user_1');

    // Admin logout clears ONLY adminToken even when backend logout endpoint fails
    await act(async () => {
      container.querySelector('[data-testid="admin-logout"]').click();
    });
    expect(adminLogoutPost).toHaveBeenCalledWith('/api/auth/logout');
    expect(localStorage.getItem('adminToken')).toBeNull();
    expect(localStorage.getItem('stageToken')).toBe('stg-jwt-1');
    expect(container.querySelector('[data-testid="admin-auth"]').textContent).toBe('false');
    expect(container.querySelector('[data-testid="stage-auth"]').textContent).toBe('true');

    // Stage logout clears ONLY stageToken
    await act(async () => {
      container.querySelector('[data-testid="stage-logout"]').click();
    });
    expect(localStorage.getItem('stageToken')).toBeNull();
    expect(container.querySelector('[data-testid="stage-auth"]').textContent).toBe('false');
    expect(snap).not.toBeNull();
  });

  test('Expired/invalid JWT clears only its own session and AuthProvider.register never overwrites an active admin token', async () => {
    localStorage.setItem('adminToken', 'expired-adm');
    localStorage.setItem('stageToken', 'valid-stg');

    jest.spyOn(adminApi, 'get').mockRejectedValue({ status: 401, message: 'Token expired' });
    jest.spyOn(stageApi, 'get').mockResolvedValue({
      data: { stageUser: { username: 'proc_1', stage: 'processing' } },
    });

    await act(async () => {
      root.render(
        <AuthProvider>
          <StageAuthProvider>
            <DualSessionProbe onSnapshot={() => {}} />
          </StageAuthProvider>
        </AuthProvider>
      );
    });

    expect(localStorage.getItem('adminToken')).toBeNull();
    expect(localStorage.getItem('stageToken')).toBe('valid-stg');
    expect(container.querySelector('[data-testid="admin-auth"]').textContent).toBe('false');
    expect(container.querySelector('[data-testid="stage-auth"]').textContent).toBe('true');

    // Now verify AuthProvider.register does NOT overwrite an existing adminToken
    localStorage.setItem('adminToken', 'existing-active-adm');
    jest.spyOn(adminApi, 'post').mockResolvedValue({
      data: { token: 'new-bootstrap-token', admin: { username: 'other' } },
    });
    let latestAdmin = null;
    await act(async () => {
      root.render(
        <AuthProvider>
          <StageAuthProvider>
            <DualSessionProbe onSnapshot={(s) => { latestAdmin = s.admin; }} />
          </StageAuthProvider>
        </AuthProvider>
      );
    });
    await act(async () => {
      await latestAdmin.register({ username: 'second_admin', password: 'StrongPassword!1' });
    });
    expect(localStorage.getItem('adminToken')).toBe('existing-active-adm');
  });

  test('AdminLogin fails closed when bootstrap-status rejects and enforces username/password minimums during initial setup', async () => {
    jest.spyOn(API, 'getBootstrapStatus').mockRejectedValueOnce(new Error('Backend offline'));
    const onRegister = jest.fn();

    await act(async () => {
      root.render(<AdminLogin onLogin={jest.fn()} onRegister={onRegister} isLoading={false} />);
    });

    // Fail-closed: registration toggle MUST remain hidden when bootstrap-status fails
    expect(container.textContent).not.toContain('First-time setup?');

    // Now simulate uninitialized instance (bootstrap-status resolves initialized: false)
    jest.spyOn(API, 'getBootstrapStatus').mockResolvedValueOnce({ data: { initialized: false } });
    await act(async () => {
      root.render(<AdminLogin onLogin={jest.fn()} onRegister={onRegister} isLoading={false} />);
    });
    // Force clean remount so useEffect re-runs
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(<AdminLogin onLogin={jest.fn()} onRegister={onRegister} isLoading={false} />);
    });

    const toggle = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('First-time setup?')
    );
    expect(toggle).toBeDefined();
    await act(async () => { toggle.click(); });

    const userInput = container.querySelector('#admin-username');
    const passInput = container.querySelector('#admin-password');
    const form = container.querySelector('form');

    // Short username rejected before calling onRegister
    await act(async () => {
      setInputValue(userInput, 'ab');
      setInputValue(passInput, 'longenough123');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onRegister).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]').textContent).toContain('at least 3 characters');

    // Short password rejected before calling onRegister
    await act(async () => {
      setInputValue(userInput, 'rootadmin');
      setInputValue(passInput, 'short');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onRegister).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]').textContent).toContain('at least 8 characters');
  });

  test('App routing renders Illustrative preview on /, 404 NotFoundPage on unknown paths, and guards /admin/panel and /stage/dashboard', async () => {
    // 1. Landing page "/" keeps honest Illustrative preview label
    window.history.pushState({}, '', '/');
    await act(async () => { root.render(<App />); });
    expect(container.textContent).toContain('Illustrative preview');

    // 2. Unknown route renders 404 page instead of redirecting to "/"
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      window.history.pushState({}, '', '/does-not-exist');
      root.render(<App />);
    });
    expect(container.textContent).toContain('404');
    expect(window.location.pathname).toBe('/does-not-exist');

    // 3. Unauthenticated /admin/panel redirects to /admin/login
    jest.spyOn(API, 'getBootstrapStatus').mockResolvedValue({ data: { initialized: true } });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      window.history.pushState({}, '', '/admin/panel');
      root.render(<App />);
    });
    expect(window.location.pathname).toBe('/admin/login');
    expect(container.textContent).toContain('Admin Login');

    // 4. Unauthenticated /stage/dashboard redirects to /stage/login
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      window.history.pushState({}, '', '/stage/dashboard');
      root.render(<App />);
    });
    expect(window.location.pathname).toBe('/stage/login');
  });

  test('Header shows admin identity, fires mobile drawer toggle and logout callbacks, and handles unauthenticated state', async () => {
    localStorage.setItem('adminToken', 'adm-hdr-jwt');
    jest.spyOn(adminApi, 'get').mockResolvedValue({
      data: { admin: { username: 'ops_admin' } },
    });
    const logoutPost = jest.spyOn(adminApi, 'post').mockResolvedValue({ data: { ok: true } });
    const onToggle = jest.fn();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AuthProvider>
            <Header onToggleMobileMenu={onToggle} />
          </AuthProvider>
        </MemoryRouter>
      );
    });

    expect(container.textContent).toContain('ops_admin');
    const menuBtn = container.querySelector('button[aria-label="Open navigation menu"]');
    expect(menuBtn).not.toBeNull();
    await act(async () => { menuBtn.click(); });
    expect(onToggle).toHaveBeenCalledTimes(1);

    const logoutBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Logout')
    );
    await act(async () => { logoutBtn.click(); });
    expect(logoutPost).toHaveBeenCalledWith('/api/auth/logout');
    expect(container.textContent).toContain('Verified');
  });

  test('StageDataEntryForm clears active GPS watchPosition on unmount and handles insecure context & permission denied errors', async () => {
    const clearWatch = jest.fn();
    const watchPosition = jest.fn(() => 42);
    Object.defineProperty(navigator, 'geolocation', {
      value: { watchPosition, clearWatch },
      configurable: true,
    });
    localStorage.setItem('stageToken', 'gps-jwt-1');
    jest.spyOn(stageApi, 'get').mockResolvedValue({
      data: { stageUser: { username: 'farmer_w', stage: 'farmer' } },
    });

    await act(async () => {
      root.render(
        <StageAuthProvider>
          <StageDataEntryForm />
        </StageAuthProvider>
      );
    });
    expect(watchPosition).toHaveBeenCalledTimes(1);

    // Unmounting must cancel the active watchPosition ID
    await act(async () => {
      root.unmount();
    });
    expect(clearWatch).toHaveBeenCalledWith(42);

    // Re-mount under permission denied (code: 1)
    const deniedWatch = jest.fn((_ok, errCb) => {
      errCb({ code: 1, message: 'User denied Geolocation' });
      return 99;
    });
    Object.defineProperty(navigator, 'geolocation', {
      value: { watchPosition: deniedWatch, clearWatch: jest.fn() },
      configurable: true,
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <StageAuthProvider>
          <StageDataEntryForm />
        </StageAuthProvider>
      );
    });
    expect(container.textContent.toLowerCase()).toContain('denied');

    // Re-mount under insecure context (non-HTTPS, non-localhost)
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(
        <StageAuthProvider>
          <StageDataEntryForm />
        </StageAuthProvider>
      );
    });
    expect(container.textContent).toContain('HTTPS or http://localhost');
  });

  test('Supplier and Shopkeeper handovers enforce the 100-packet atomic cap without splitting transactions', async () => {
    const mockGeo = {
      watchPosition: jest.fn((ok) => {
        ok({ coords: { latitude: 15.35, longitude: 75.1, accuracy: 25 } });
        return 1;
      }),
      clearWatch: jest.fn(),
    };
    Object.defineProperty(navigator, 'geolocation', { value: mockGeo, configurable: true });

    jest.spyOn(API, 'getFarmers').mockResolvedValue({ data: { farmers: ['FARM1'] } });
    jest.spyOn(API, 'getBatchesForFarmer').mockResolvedValue({
      data: { batches: [{ batchId: 'B101', availableGm: 920 }] },
    });
    jest.spyOn(API, 'getPacketsByStage').mockResolvedValue({
      data: { count: 150, packetIds: Array.from({ length: 150 }, (_, i) => `P-${i + 1}`) },
    });
    const supplierSpy = jest.spyOn(API, 'supplierReceive');
    const shopkeeperSpy = jest.spyOn(API, 'shopkeeperReceive');
    const tick = () => new Promise((r) => setTimeout(r, 25));

    for (const [stage, spy] of [['supplier', supplierSpy], ['shopkeeper', shopkeeperSpy]]) {
      localStorage.setItem('stageToken', `${stage}-jwt`);
      jest.spyOn(stageApi, 'get').mockResolvedValue({
        data: { stageUser: { username: `${stage}_1`, stage } },
      });

      await act(async () => {
        root.unmount();
        root = createRoot(container);
        root.render(
          <StageAuthProvider>
            <StageDataEntryForm />
          </StageAuthProvider>
        );
        await tick();
        await tick();
      });

      await act(async () => { setSelectValue(container.querySelector('select'), 'FARM1'); await tick(); });
      await act(async () => { setSelectValue(container.querySelectorAll('select')[1], 'B101'); await tick(); });

      const countInput = container.querySelector('input[type="number"]');
      expect(countInput).not.toBeNull();
      await act(async () => { setInputValue(countInput, '101'); });

      const form = container.querySelector('form');
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await tick();
      });

      expect(spy).not.toHaveBeenCalled();
      expect(container.textContent).toContain('limited to 100 packets');
      expect(container.textContent).toContain('does not silently split');
    }
  });
});
