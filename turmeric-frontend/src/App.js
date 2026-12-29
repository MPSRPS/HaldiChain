import React, { useState } from 'react';
import { LogOut, Sprout, Factory, Truck, Package, Store, ShieldCheck, Search, ArrowRight, Leaf, MapPin, Info, CheckCircle2, Clock } from 'lucide-react';
import { BrowserRouter, Routes, Route, Navigate, Link, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { StageAuthProvider, useStageAuth } from './context/StageAuthContext';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import Dashboard from './components/Dashboard';
import TrackingPage from './components/TrackingPage';
import AdminLogin from './components/AdminLogin';
import AdminPanel from './components/AdminPanel';
import RoleManager from './components/RoleManager';
import AuditLogViewer from './components/AuditLogViewer';
import ReconciliationPanel from './components/ReconciliationPanel';
import StageLogin from './components/StageLogin';
import StageDashboard from './components/StageDashboard';
import ChatbotWidget from './components/ChatbotWidget';
import ErrorBoundary from './components/ErrorBoundary';
import NotFoundPage from './components/NotFoundPage';
import LanguageToggle from './components/LanguageToggle';
import heroTurmeric from './assets/hero-turmeric.svg';
import sangliFields from './assets/sangli-fields.svg';
import storageCraft from './assets/storage-craft.svg';
import turmericPowder from './assets/turmeric-powder.svg';

/* ---------- Reusable loading screen ---------- */
function LoadingScreen({ accent = 'saffron' }) {
  const ringColor = accent === 'leaf' ? 'border-t-leaf' : 'border-t-saffron';
  return (
    <div className="min-h-screen bg-gradient-hero flex items-center justify-center">
      <div className="text-center animate-fade-up">
        <div className={`animate-spin rounded-full h-12 w-12 border-2 border-cream ${ringColor} mx-auto`}></div>
        <p className="mt-4 text-muted font-medium">Loading…</p>
      </div>
    </div>
  );
}

/* ---------- Auth guards ---------- */
function RequireAdminAuth({ children }) {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return <LoadingScreen accent="leaf" />;
  if (!isAuthenticated) return <Navigate to="/admin/login" replace />;
  return children;
}

function RequireStageAuth({ children }) {
  const { isAuthenticated, isLoading } = useStageAuth();
  if (isLoading) return <LoadingScreen accent="saffron" />;
  if (!isAuthenticated) return <Navigate to="/stage/login" replace />;
  return children;
}

/* ---------- Role-reactive Left Panel Themes for Stage Login ---------- */
const STAGE_PANEL_THEMES = {
  farmer: {
    bg: 'bg-gradient-forest',
    kicker: 'Farmer Portal',
    headline: 'Anchor every harvest straight from the field.',
    body: 'Auto-capture locked GPS coordinates, log crop variety and organic status, and protect Sangli origin records.',
  },
  processing: {
    bg: 'bg-gradient-to-br from-amber-700 via-saffron-deep to-earth',
    kicker: 'Processing Portal',
    headline: 'Record lab quality and seal QR-linked packets.',
    body: 'Enter verified moisture and curcumin percentages, respect weight limits, and reprint QR labels anytime.',
  },
  distributor: {
    bg: 'bg-gradient-to-br from-orange-900 via-orange-800 to-earth',
    kicker: 'Distributor Portal',
    headline: 'Track regional dispatch and custody handoffs.',
    body: 'Receive up to 100 packets atomically, log box codes, and confirm every supplier dispatch.',
  },
  supplier: {
    bg: 'bg-gradient-to-br from-amber-800 via-yellow-900 to-earth',
    kicker: 'Supplier Portal',
    headline: 'Verify wholesale arrival before retail release.',
    body: 'Check box codes on arrival, capture warehouse GPS, and hand stock directly to authorized shops.',
  },
  shopkeeper: {
    bg: 'bg-gradient-to-br from-stone-900 via-earth to-forest',
    kicker: 'Shopkeeper Portal',
    headline: 'Protect shoppers with final-sale ledger locks.',
    body: 'Review retail stock, export records safely, and mark sold packets irreversibly to deter QR reuse.',
  },
};

/* ---------- Stage Login Page (wrapped with role-reactive split screen) ---------- */
function StageLoginPage() {
  const { login, isAuthenticated, isLoading } = useStageAuth();
  const [isAuthLoading, setIsAuthLoading] = useState(false);
  const [activeStageId, setActiveStageId] = useState(null);
  const navigate = useNavigate();

  const handleLogin = async (credentials) => {
    setIsAuthLoading(true);
    try {
      await login(credentials);
      navigate('/stage/dashboard', { replace: true });
    } finally {
      setIsAuthLoading(false);
    }
  };

  if (!isLoading && isAuthenticated) return <Navigate to="/stage/dashboard" replace />;

  const panel = STAGE_PANEL_THEMES[activeStageId] || {
    bg: 'bg-gradient-forest',
    kicker: 'Stage Access',
    headline: 'Access your role dashboard and update the chain in real-time.',
    body: 'Sign in as farmer, processor, distributor, supplier, or shopkeeper to record stage-specific details with secure access.',
  };

  return (
    <div className="min-h-screen bg-gradient-hero">
      <div className="max-w-7xl mx-auto px-4 md:px-6 lg:px-8 py-8 sm:py-10">
        <div className="flex items-center justify-between gap-3 mb-6">
          <Link to="/" className="inline-flex items-center gap-2 text-forest font-semibold hover:text-saffron transition-colors">
            <div className="bg-gradient-saffron p-1.5 rounded-lg shadow-sm">
              <Leaf className="text-white" size={16} />
            </div>
            HaldiChain
          </Link>
          <LanguageToggle />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className={`hidden lg:flex lg:col-span-5 rounded-3xl ${panel.bg} text-white shadow-forest p-9 flex-col justify-between relative overflow-hidden transition-colors duration-300`}>
            <div className="absolute -right-14 -bottom-14 w-56 h-56 rounded-full bg-amber-400/15 blur-3xl pointer-events-none" />
            <div className="relative">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-300 mb-3">
                {panel.kicker}
              </p>
              <h1 className="font-display text-4xl leading-[1.1] font-semibold text-white mb-4">
                {panel.headline}
              </h1>
              <p className="text-white/80 text-base leading-relaxed">
                {panel.body}
              </p>
            </div>
            <div className="relative mt-8 pt-6 border-t border-white/15 flex items-center gap-3 text-sm text-amber-100/90">
              <ShieldCheck size={18} className="text-amber-300 flex-shrink-0" />
              <span>End-to-end traceability linked to every packet QR label.</span>
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="bg-[#FFFDF8] rounded-3xl shadow-elevated border border-cream p-1 sm:p-2">
              <StageLogin
                onLogin={handleLogin}
                isLoading={isAuthLoading}
                showBackButton={false}
                onStageChange={setActiveStageId}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Stage Dashboard ---------- */
function StageDashboardPage() {
  const { stageUser, logout } = useStageAuth();
  const { t } = useLanguage();
  const stageName = stageUser?.stage
    ? stageUser.stage.charAt(0).toUpperCase() + stageUser.stage.slice(1)
    : 'Stage';

  return (
    <div className="min-h-screen bg-gradient-hero">
      <header className="bg-parchment/90 backdrop-blur-md border-b border-cream sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="bg-gradient-forest p-2.5 rounded-xl shadow-soft">
              <Leaf className="text-amber-300" size={22} />
            </div>
            <div>
              <h1 className="font-display text-2xl font-semibold text-earth leading-tight">
                {stageName} Dashboard
              </h1>
              <p className="text-sm text-muted">Welcome back, {stageUser?.username}</p>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <LanguageToggle />
            <button
              onClick={logout}
              className="haldi-btn-danger"
            >
              <LogOut size={16} />
              <span>{t('logout')}</span>
            </button>
          </div>
        </div>
      </header>
      <main className="max-w-7xl mx-auto p-4 sm:p-6 lg:p-10">
        <StageDashboard />
      </main>
    </div>
  );
}

/* ---------- Interactive Supply-Chain Explorer ---------- */
function InteractiveChainExplorer({ t }) {
  const [activeIdx, setActiveIdx] = useState(0);

  const stages = [
    {
      icon: Sprout,
      label: t('stageFarmer'),
      tone: 'forest',
      badge: 'Origin Step',
      title: 'Harvest & Locked Field GPS',
      records: [
        'Crop variety, batch ID, and harvest date',
        'Auto-captured, read-only GPS coordinates',
        'Fertilizer used, quantity, and organic claim',
      ],
    },
    {
      icon: Factory,
      label: t('stageProcessor'),
      tone: 'saffron',
      badge: 'Quality Step',
      title: 'Lab Metrics & QR Packet Creation',
      records: [
        'Moisture & curcumin % (strict 0.00–100.00%)',
        'Weight-checked retail packet creation',
        'Heavy-metals status & printable QR codes',
      ],
    },
    {
      icon: Truck,
      label: t('stageDistributor'),
      tone: 'forest',
      badge: 'Logistics Step',
      title: 'Batch Dispatch & Box Handoff',
      records: [
        'Atomic handoff up to 100 packets per batch',
        'Incoming & outgoing box codes + dispatch GPS',
        'Assigned downstream supplier identity',
      ],
    },
    {
      icon: Package,
      label: t('stageSupplier'),
      tone: 'saffron',
      badge: 'Wholesale Step',
      title: 'Wholesale Arrival & Shop Assignment',
      records: [
        'Box-code verification on arrival',
        'Wholesale warehouse receipt date & GPS',
        'Designated retail shopkeeper handoff',
      ],
    },
    {
      icon: Store,
      label: t('stageShopkeeper'),
      tone: 'forest',
      badge: 'Retail Step',
      title: 'Retail Stock & Final Sale Lock',
      records: [
        'Retail inventory intake & CSV export',
        'Irreversible on-chain sale marking',
        'Consumer ALREADY SOLD alert against QR reuse',
      ],
    },
  ];

  const active = stages[activeIdx];
  const ActiveIcon = active.icon;

  return (
    <div className="bg-[#FFFDF8] rounded-3xl border border-cream p-6 sm:p-10 shadow-elevated space-y-8">
      <div className="text-center max-w-2xl mx-auto">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-saffron-deep mb-2">
          {t('chainLabel')}
        </p>
        <h2 className="font-display text-2xl sm:text-4xl font-semibold text-earth">
          Interactive Supply-Chain Explorer
        </h2>
        <p className="text-sm text-muted mt-2">
          Select any role below to see what real supply-chain data it records on the ledger.
        </p>
      </div>

      {/* Connected 5-stage selector strip */}
      <div className="flex items-center justify-between gap-2 overflow-x-auto pb-2 px-1">
        {stages.map((s, i) => {
          const Icon = s.icon;
          const isActive = activeIdx === i;
          return (
            <React.Fragment key={s.label}>
              <button
                type="button"
                onClick={() => setActiveIdx(i)}
                onMouseEnter={() => setActiveIdx(i)}
                aria-pressed={isActive}
                className={`flex flex-col items-center min-w-[94px] p-2 rounded-2xl transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-saffron ${
                  isActive ? 'bg-amber-50/90 -translate-y-1 shadow-soft' : 'hover:bg-parchment'
                }`}
              >
                <div
                  className={`w-14 h-14 rounded-2xl flex items-center justify-center transition-all duration-200 ${
                    isActive
                      ? s.tone === 'forest'
                        ? 'bg-gradient-forest text-amber-300 shadow-forest ring-2 ring-saffron ring-offset-2'
                        : 'bg-gradient-saffron text-white shadow-glow ring-2 ring-forest ring-offset-2'
                      : 'bg-parchment border border-cream text-earth/75'
                  }`}
                >
                  <Icon size={24} />
                </div>
                <span className={`mt-2.5 text-sm font-semibold ${isActive ? 'text-earth' : 'text-muted'}`}>
                  {s.label}
                </span>
                <span className="text-[11px] text-muted">{t('stepPrefix')} {i + 1}</span>
              </button>
              {i < stages.length - 1 && (
                <div
                  aria-hidden="true"
                  className={`flex-1 min-w-[24px] h-[2px] ${
                    i < activeIdx ? 'haldi-connector-flow' : 'bg-amber-200/80'
                  }`}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Live detail panel */}
      <div
        key={activeIdx}
        className="rounded-2xl bg-parchment border border-amber-200/70 p-6 sm:p-7 flex flex-col md:flex-row md:items-center gap-6 animate-fade-up"
      >
        <div
          className={`w-14 h-14 rounded-2xl flex items-center justify-center flex-shrink-0 shadow-soft ${
            active.tone === 'forest' ? 'bg-gradient-forest text-amber-300' : 'bg-gradient-saffron text-white'
          }`}
        >
          <ActiveIcon size={26} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-white border border-cream text-saffron-deep">
              {t('stepPrefix')} {activeIdx + 1} · {active.badge}
            </span>
          </div>
          <h3 className="font-display text-xl sm:text-2xl font-semibold text-earth">
            {active.title}
          </h3>
          <ul className="mt-3 grid sm:grid-cols-3 gap-2.5 text-sm text-earth/85">
            {active.records.map((item) => (
              <li key={item} className="bg-white rounded-xl border border-cream px-3.5 py-2.5 flex items-start gap-2">
                <ShieldCheck size={15} className="text-forest flex-shrink-0 mt-0.5" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

/* ---------- Home Page ("Sunlit Spice House meets Modern Ledger") ---------- */
function HomePage() {
  const { t } = useLanguage();

  return (
    <div className="min-h-screen bg-gradient-hero relative overflow-hidden">
      <div className="absolute inset-0 grain opacity-40 pointer-events-none" />

      {/* Sticky Frosted Navbar */}
      <nav className="sticky top-0 z-40 bg-parchment/85 backdrop-blur-md border-b border-cream/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="bg-gradient-saffron p-2 rounded-xl shadow-soft">
              <Leaf className="text-white" size={20} />
            </div>
            <div>
              <span className="font-display text-xl font-semibold text-earth block leading-none">{t('brand')}</span>
              <span className="text-[10px] uppercase tracking-[0.14em] text-muted">Sangli Turmeric Ledger</span>
            </div>
          </Link>
          <div className="flex items-center gap-3">
            <LanguageToggle />
            <Link
              to="/admin/login"
              className="text-sm font-semibold text-forest hover:text-saffron-deep transition-colors whitespace-nowrap"
            >
              {t('adminSignIn')}
            </Link>
          </div>
        </div>
      </nav>

      {/* Split Editorial Hero */}
      <section className="relative max-w-7xl mx-auto px-4 sm:px-6 pt-10 sm:pt-14 pb-16 sm:pb-20 grid lg:grid-cols-12 gap-10 lg:gap-12 items-center">
        <div className="lg:col-span-6 animate-fade-up">
          <span className="inline-flex items-center gap-2 bg-[#FFFDF8] border border-amber-200 rounded-full px-3.5 py-1.5 text-xs font-semibold text-forest shadow-soft">
            <ShieldCheck size={14} className="text-saffron-deep" /> {t('heroBadge')}
          </span>
          <h1 className="font-display text-4xl sm:text-5xl lg:text-6xl font-semibold text-earth mt-5 leading-[1.06] text-balance">
            {t('heroTitleBefore')}{' '}
            <span className="text-gradient-saffron">{t('heroTitleAccent')}</span>{' '}
            {t('heroTitleAfter')}
          </h1>
          <p className="mt-5 text-base sm:text-lg text-muted max-w-xl leading-relaxed">
            {t('heroSubtitle')}
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              to="/tracking"
              className="haldi-btn-saffron px-7 py-3.5 text-base rounded-2xl"
            >
              <Search size={18} /> {t('trackPacket')}
            </Link>
            <Link
              to="/stage/login"
              className="haldi-btn-primary px-7 py-3.5 text-base rounded-2xl"
            >
              {t('stageLogin')} <ArrowRight size={18} />
            </Link>
          </div>
          <a
            href="#sangli-heritage"
            onClick={(e) => {
              const target = document.getElementById('sangli-heritage');
              if (target) {
                e.preventDefault();
                const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
              }
            }}
            className="mt-5 text-xs text-muted hover:text-forest transition-colors inline-flex items-center gap-1.5 group"
          >
            <MapPin size={13} className="text-saffron-deep flex-shrink-0" />
            <span className="underline decoration-amber-300 underline-offset-4 group-hover:decoration-forest">
              Inspired by Sangli, Maharashtra · GI App. No. 496 (7 Nov 2018) ↓
            </span>
          </a>
        </div>

        {/* Framed Editorial Artwork + Glassmorphic Illustrative Preview Card */}
        <div className="lg:col-span-6 relative animate-fade-up" style={{ animationDelay: '120ms' }}>
          <div className="absolute -inset-6 bg-gradient-saffron opacity-20 blur-3xl rounded-full pointer-events-none" />
          <div className="relative rounded-[2rem] overflow-hidden border-2 border-amber-200/80 shadow-elevated bg-forest">
            <img
              src={heroTurmeric}
              alt="Editorial illustration of golden turmeric rhizomes in a woven basket with green botanical leaves"
              className="w-full h-auto block object-cover"
            />
            <div className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-earth/75 via-earth/25 to-transparent pointer-events-none" />
            <span className="absolute top-3.5 right-3.5 bg-earth/70 backdrop-blur-sm text-amber-100 text-[10px] font-medium px-2.5 py-1 rounded-full">
              Editorial illustration
            </span>
          </div>

          {/* Floating clearly-labeled Illustrative Preview badge — full 5-stage discrete status */}
          <div className="relative sm:absolute sm:-bottom-7 sm:left-5 sm:right-auto mt-4 sm:mt-0 sm:w-[330px] bg-[#FFFDF8]/95 backdrop-blur-md rounded-2xl shadow-elevated border border-amber-200/90 p-3.5 animate-float">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div>
                <p className="text-[10px] uppercase tracking-wider font-semibold text-saffron-deep">
                  {t('previewLabel')}
                </p>
                <p className="font-display text-lg font-semibold text-earth leading-tight">#TRM-2104-A</p>
              </div>
              <span className="bg-forest text-amber-200 text-[11px] font-semibold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 flex-shrink-0">
                <ShieldCheck size={11} /> {t('previewBadge')}
              </span>
            </div>
            <div className="divide-y divide-amber-100/90">
              {[
                { label: 'Farmer · Sangli', recorded: true },
                { label: 'Processor · Sangli', recorded: true },
                { label: 'Distributor · Pune', recorded: true },
                { label: 'Supplier · Mumbai', recorded: true },
                { label: 'Shopkeeper · Retail', recorded: false },
              ].map((s) => (
                <div key={s.label} className="flex items-center justify-between gap-2 py-1 text-[11px]">
                  <span className="flex items-center gap-1.5 text-earth font-medium">
                    {s.recorded ? (
                      <CheckCircle2 size={13} className="text-forest flex-shrink-0" />
                    ) : (
                      <Clock size={13} className="text-saffron-deep flex-shrink-0" />
                    )}
                    {s.label}
                  </span>
                  <span
                    className={`font-semibold text-[10px] px-2 py-0.5 rounded-full ${
                      s.recorded
                        ? 'bg-emerald-50 text-forest border border-emerald-200/70'
                        : 'bg-amber-50 text-saffron-deep border border-amber-200'
                    }`}
                  >
                    {s.recorded ? 'Recorded' : 'Pending'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Bento Action Portals */}
      <section className="relative max-w-7xl mx-auto px-4 sm:px-6 pt-6 pb-16 sm:pb-20">
        <div className="grid md:grid-cols-12 gap-5 items-stretch">
          <Link
            to="/tracking"
            className="md:col-span-5 group haldi-card-interactive p-6 sm:p-7 flex flex-col justify-between relative overflow-hidden"
          >
            <div>
              <div className="bg-gradient-saffron w-12 h-12 rounded-2xl flex items-center justify-center shadow-glow mb-4">
                <Search className="text-white" size={22} />
              </div>
              <h3 className="font-display text-2xl font-semibold text-earth mb-1.5">{t('portalTrackTitle')}</h3>
              <p className="text-sm text-muted leading-relaxed">{t('portalTrackDesc')}</p>
            </div>
            <span className="mt-5 inline-flex items-center gap-1.5 text-saffron-deep font-semibold text-sm group-hover:gap-2.5 transition-all">
              {t('portalTrackCta')} <ArrowRight size={15} />
            </span>
          </Link>

          <Link
            to="/stage/login"
            className="md:col-span-4 group bg-gradient-forest text-white rounded-[1.35rem] p-6 sm:p-7 shadow-forest hover:-translate-y-1 transition-all duration-200 flex flex-col justify-between relative overflow-hidden"
          >
            <img
              src={turmericPowder}
              alt=""
              aria-hidden="true"
              className="absolute -right-10 -bottom-10 w-44 h-44 object-cover rounded-full opacity-25 pointer-events-none"
            />
            <div className="relative">
              <div className="bg-white/15 backdrop-blur w-12 h-12 rounded-2xl flex items-center justify-center mb-4 border border-white/15">
                <Sprout className="text-amber-300" size={22} />
              </div>
              <h3 className="font-display text-2xl font-semibold mb-1.5">{t('portalStageTitle')}</h3>
              <p className="text-sm text-amber-50/85 leading-relaxed">{t('portalStageDesc')}</p>
            </div>
            <span className="relative mt-5 inline-flex items-center gap-1.5 text-amber-300 font-semibold text-sm group-hover:gap-2.5 transition-all">
              {t('portalStageCta')} <ArrowRight size={15} />
            </span>
          </Link>

          <Link
            to="/admin/login"
            className="md:col-span-3 group bg-earth text-white rounded-[1.35rem] p-6 sm:p-7 shadow-elevated hover:-translate-y-1 transition-all duration-200 flex flex-col justify-between"
          >
            <div>
              <div className="bg-white/10 w-12 h-12 rounded-2xl flex items-center justify-center mb-4 border border-white/10">
                <ShieldCheck className="text-amber-300" size={22} />
              </div>
              <h3 className="font-display text-2xl font-semibold mb-1.5">{t('portalAdminTitle')}</h3>
              <p className="text-sm text-amber-100/80 leading-relaxed">{t('portalAdminDesc')}</p>
            </div>
            <span className="mt-5 inline-flex items-center gap-1.5 text-amber-300 font-semibold text-sm group-hover:gap-2.5 transition-all">
              {t('portalAdminCta')} <ArrowRight size={15} />
            </span>
          </Link>
        </div>
      </section>

      {/* Full-Bleed Dark Forest Green Sangli Turmeric Heritage Section */}
      <section id="sangli-heritage" className="relative bg-gradient-forest text-white py-16 sm:py-20 scroll-mt-20" data-testid="sangli-heritage-section">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
          <div className="grid lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-6 space-y-4">
              <span className="inline-flex items-center gap-1.5 bg-white/10 border border-amber-300/30 text-amber-200 rounded-full px-3.5 py-1 text-xs font-semibold">
                <MapPin size={13} /> {t('sangliBadge')}
              </span>
              <h2 className="font-display text-3xl sm:text-4xl font-semibold text-white leading-tight">
                {t('sangliHeading')}
              </h2>
              <p className="text-sm sm:text-base text-amber-50/85 leading-relaxed">
                {t('sangliIntro')}
              </p>
            </div>

            <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <figure className="rounded-2xl overflow-hidden border border-white/15 bg-forest-deep shadow-elevated">
                <img
                  src={sangliFields}
                  alt="Editorial illustration of terraced Maharashtra-inspired golden-hour agricultural fields"
                  className="w-full h-44 object-cover block"
                />
                <figcaption className="px-3.5 py-2 text-[11px] text-amber-100/80">
                  Editorial illustration · Cultivated soil inspired by Sangli
                </figcaption>
              </figure>
              <figure className="rounded-2xl overflow-hidden border border-white/15 bg-forest-deep shadow-elevated">
                <img
                  src={storageCraft}
                  alt="Editorial illustration of traditional earthen Peve-inspired storage vessels and cured turmeric roots"
                  className="w-full h-44 object-cover block"
                />
                <figcaption className="px-3.5 py-2 text-[11px] text-amber-100/80">
                  Editorial illustration · Traditional Peve-inspired storage
                </figcaption>
              </figure>
            </div>
          </div>

          <div className="grid md:grid-cols-3 gap-5">
            <div className="bg-white/10 backdrop-blur rounded-2xl border border-white/15 p-6">
              <h3 className="font-display text-xl font-semibold text-amber-200 mb-2">
                {t('sangliPeveTitle')}
              </h3>
              <p className="text-sm text-amber-50/85 leading-relaxed">{t('sangliPeveBody')}</p>
            </div>
            <div className="bg-white/10 backdrop-blur rounded-2xl border border-white/15 p-6">
              <h3 className="font-display text-xl font-semibold text-amber-200 mb-2">
                {t('sangliWhyTitle')}
              </h3>
              <p className="text-sm text-amber-50/85 leading-relaxed">{t('sangliWhyBody')}</p>
            </div>
            <div className="bg-white/10 backdrop-blur rounded-2xl border border-white/15 p-6">
              <h3 className="font-display text-xl font-semibold text-amber-200 mb-2">
                {t('sangliHowTitle')}
              </h3>
              <p className="text-sm text-amber-50/85 leading-relaxed">{t('sangliHowBody')}</p>
            </div>
          </div>

          <div
            data-testid="gi-disclaimer"
            className="rounded-2xl bg-amber-950/60 border border-amber-400/35 px-5 py-4 text-xs sm:text-sm text-amber-100 flex items-start gap-3"
          >
            <Info size={18} className="flex-shrink-0 mt-0.5 text-amber-300" />
            <p className="leading-relaxed">{t('giDisclaimer')}</p>
          </div>
        </div>
      </section>

      {/* Interactive Supply-Chain Explorer */}
      <section className="relative max-w-7xl mx-auto px-4 sm:px-6 py-16 sm:py-20">
        <InteractiveChainExplorer t={t} />
      </section>

      {/* Roasted-Earth Footer */}
      <footer className="relative bg-earth text-amber-100/80 py-10 px-6 text-center text-sm">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="bg-gradient-saffron p-1.5 rounded-lg">
              <Leaf className="text-white" size={16} />
            </div>
            <span className="font-display text-lg font-semibold text-white">{t('brand')}</span>
          </div>
          <p className="text-xs sm:text-sm text-amber-100/75">
            {t('copyright')} · {t('footerTagline')}
          </p>
        </div>
      </footer>
    </div>
  );
}

/* ---------- Admin Login Page ---------- */
function AdminLoginPage() {
  const { login, register, isLoading, isAuthenticated } = useAuth();
  const [isAuthLoading, setIsAuthLoading] = useState(false);
  const navigate = useNavigate();

  const handleLogin = async (credentials) => {
    setIsAuthLoading(true);
    try { await login(credentials); navigate('/admin/panel', { replace: true }); }
    finally { setIsAuthLoading(false); }
  };
  const handleRegister = async (credentials) => {
    setIsAuthLoading(true);
    try { await register(credentials); navigate('/admin/panel', { replace: true }); }
    finally { setIsAuthLoading(false); }
  };

  if (isLoading) return <LoadingScreen accent="leaf" />;
  if (isAuthenticated) return <Navigate to="/admin/panel" replace />;

  return (
    <div className="min-h-screen bg-gradient-hero">
      <div className="max-w-md mx-auto pt-10 pb-12 px-4">
        <Link to="/" className="inline-flex items-center gap-2 text-forest font-semibold mb-6 hover:text-saffron transition-colors">
          <div className="bg-gradient-saffron p-1.5 rounded-lg shadow-sm">
            <Leaf className="text-white" size={16} />
          </div>
          HaldiChain
        </Link>
        <div className="bg-[#FFFDF8] rounded-3xl shadow-elevated border border-cream p-2">
          <AdminLogin onLogin={handleLogin} onRegister={handleRegister} isLoading={isAuthLoading} />
        </div>
      </div>
    </div>
  );
}

/* ---------- Admin Panel ---------- */
function AdminPanelPage() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard': return <Dashboard onNavigate={setActiveTab} />;
      case 'admin-panel': return <AdminPanel />;
      case 'roles': return <RoleManager />;
      case 'audit-logs': return <AuditLogViewer />;
      case 'reconciliation': return <ReconciliationPanel />;
      case 'tracking': return <TrackingPage />;
      default: return <Dashboard onNavigate={setActiveTab} />;
    }
  };
  return (
    <div className="min-h-screen bg-gradient-hero">
      <Header onToggleMobileMenu={() => setMobileMenuOpen((v) => !v)} />
      <div className="max-w-7xl mx-auto flex">
        <Sidebar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8">{renderContent()}</main>
      </div>
    </div>
  );
}

/* ---------- App root ---------- */
function App() {
  return (
    <ErrorBoundary>
      <LanguageProvider>
        <AuthProvider>
          <StageAuthProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/tracking" element={<TrackingPage />} />
                <Route path="/admin/login" element={<AdminLoginPage />} />
                <Route path="/admin/panel" element={<RequireAdminAuth><AdminPanelPage /></RequireAdminAuth>} />
                <Route path="/stage/login" element={<StageLoginPage />} />
                <Route path="/stage/dashboard" element={<RequireStageAuth><StageDashboardPage /></RequireStageAuth>} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
              <ChatbotWidget />
            </BrowserRouter>
          </StageAuthProvider>
        </AuthProvider>
      </LanguageProvider>
    </ErrorBoundary>
  );
}

export default App;
