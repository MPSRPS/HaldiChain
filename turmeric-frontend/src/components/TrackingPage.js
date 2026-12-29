import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  Package,
  MapPin,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Sprout,
  Factory,
  Truck,
  Store,
  ShoppingBag,
  RefreshCw,
  ChevronDown,
  ShieldCheck,
  ShieldAlert,
  ExternalLink,
  Camera,
} from 'lucide-react';
import { API } from '../config/api';
import { buildExternalMapUrl } from '../utils/gps';
import { useLanguage } from '../context/LanguageContext';
import LanguageToggle from './LanguageToggle';
import TurmericPassport from './TurmericPassport';
import QrScannerModal from './QrScannerModal';
import JourneyMap from './JourneyMap';

// Static HaldiChain-compatible stage theme map (zero broken Tailwind v2 classes)
const stageConfigs = [
  {
    key: 'packet',
    title: 'Packet Info',
    fullTitle: 'Packet Information',
    icon: Package,
    headerBg: 'bg-gradient-leaf',
    lightBg: 'bg-green-50',
    textColor: 'text-leaf',
    borderColor: 'border-green-300',
  },
  {
    key: 'harvest',
    title: 'Harvest',
    fullTitle: 'Harvest Details',
    icon: Sprout,
    headerBg: 'bg-gradient-leaf',
    lightBg: 'bg-green-50',
    textColor: 'text-green-800',
    borderColor: 'border-green-300',
  },
  {
    key: 'processing',
    title: 'Processing',
    fullTitle: 'Processing & Quality',
    icon: Factory,
    headerBg: 'bg-gradient-saffron',
    lightBg: 'bg-yellow-50',
    textColor: 'text-yellow-900',
    borderColor: 'border-yellow-300',
  },
  {
    key: 'distributor',
    title: 'Distribution',
    fullTitle: 'Distribution Logistics',
    icon: Truck,
    headerBg: 'bg-gradient-leaf',
    lightBg: 'bg-purple-50',
    textColor: 'text-purple-800',
    borderColor: 'border-purple-300',
  },
  {
    key: 'supplier',
    title: 'Supplier',
    fullTitle: 'Wholesale Supplier',
    icon: Store,
    headerBg: 'bg-gradient-saffron',
    lightBg: 'bg-yellow-50',
    textColor: 'text-yellow-900',
    borderColor: 'border-yellow-300',
  },
  {
    key: 'shopkeeper',
    title: 'Retail',
    fullTitle: 'Retail Store',
    icon: ShoppingBag,
    headerBg: 'bg-gradient-leaf',
    lightBg: 'bg-blue-50',
    textColor: 'text-blue-800',
    borderColor: 'border-blue-300',
  },
];

// Hide raw internal basis-point duplicates from consumer-facing cards
const HIDDEN_KEYS = new Set([
  'moisture_content_bps',
  'curcumin_content_bps',
  'exists',
]);

function formatDetailValue(key, val) {
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (key === 'moisture_content' || key === 'curcumin_content') {
    const n = Number(val);
    return Number.isFinite(n) ? `${n.toFixed(2)}%` : String(val);
  }
  if (key === 'quantity_gm') {
    const n = Number(val);
    return Number.isFinite(n) ? `${n} g` : String(val);
  }
  if (key === 'sold_at' && val) {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString();
  }
  return String(val);
}

function readPacketIdFromUrl() {
  try {
    const fromSearch = new URLSearchParams(window.location.search).get('packetId');
    if (fromSearch) return fromSearch.trim();
    if (window.location.hash) {
      const hash = window.location.hash.replace(/^#/, '');
      const qIndex = hash.indexOf('?');
      if (qIndex !== -1) {
        return (new URLSearchParams(hash.slice(qIndex + 1)).get('packetId') || '').trim();
      }
    }
  } catch (_) {}
  return '';
}

const TrackingPage = () => {
  const { t } = useLanguage();
  const [packetId, setPacketId] = useState('');
  const [journeyData, setJourneyData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorState, setErrorState] = useState(null); // { type: 'validation' | 'not_found' | 'network', message }
  const [selectedStage, setSelectedStage] = useState(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const activeReqRef = useRef(0);

  const performTrack = useCallback(async (idToTrack) => {
    const cleaned = String(idToTrack || '').trim();
    if (!cleaned) {
      setErrorState({ type: 'validation', message: t('validationEmpty') });
      setJourneyData(null);
      return;
    }

    const reqId = ++activeReqRef.current;
    setLoading(true);
    setErrorState(null);
    setJourneyData(null);
    setSelectedStage(null);

    try {
      const res = await API.getJourney(cleaned);
      if (activeReqRef.current !== reqId) return;
      setJourneyData(res.data);
      const firstStage = stageConfigs.find((config) => res.data?.[config.key]);
      if (firstStage) setSelectedStage(firstStage.key);
    } catch (err) {
      if (activeReqRef.current !== reqId) return;
      if (err?.status === 404 || err?.response?.status === 404) {
        setErrorState({
          type: 'not_found',
          message: `No packet with ID "${cleaned}" was found on the blockchain.`,
        });
      } else {
        setErrorState({
          type: 'network',
          message: err?.message || 'Unable to verify tracking information right now. Please retry.',
        });
      }
      setJourneyData(null);
    } finally {
      if (activeReqRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [t]);

  const handleQrDetected = useCallback((scannedPacketId) => {
    setScannerOpen(false);
    setPacketId(scannedPacketId);
    performTrack(scannedPacketId);
  }, [performTrack]);

  // Auto-load packetId from ?packetId=... or hash query parameter on mount
  useEffect(() => {
    const initial = readPacketIdFromUrl();
    if (initial) {
      setPacketId(initial);
      performTrack(initial);
    }
    return () => {
      activeReqRef.current += 1;
    };
  }, [performTrack]);

  const handleTrack = (e) => {
    if (e) e.preventDefault();
    performTrack(packetId);
  };

  const renderDetails = (obj) => (
    <div className="divide-y divide-gray-200">
      {Object.entries(obj).map(([key, val]) => {
        if (HIDDEN_KEYS.has(key)) return null;
        // Preserve legitimate boolean false and numeric 0 values!
        if (val === null || val === undefined || val === '' || typeof val === 'object') return null;
        const isGps =
          key.toLowerCase().includes('gps') ||
          key.toLowerCase().includes('coordinates') ||
          key.toLowerCase().includes('location');
        const link = isGps ? buildExternalMapUrl(String(val)) : null;

        return (
          <div key={key} className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-1 py-3">
            <span className="text-xs font-semibold text-muted uppercase tracking-wider">
              {key.replace(/_/g, ' ')}
            </span>
            {isGps && link ? (
              <a
                href={link}
                target="_blank"
                rel="noreferrer"
                className="text-leaf hover:underline font-mono text-sm inline-flex items-center gap-1"
              >
                <MapPin className="w-4 h-4" />
                <span>{String(val)}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : (
              <span className="text-cream-foreground font-semibold text-sm sm:text-right break-words">
                {formatDetailValue(key, val)}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );

  const timeline = useMemo(() => {
    if (!journeyData) return [];
    return stageConfigs.map((s) => ({
      ...s,
      done: Boolean(journeyData[s.key]),
    }));
  }, [journeyData]);

  const isSold = Boolean(journeyData?.sale?.is_sold ?? journeyData?.packet?.is_sold);
  const soldAt = journeyData?.sale?.sold_at ?? journeyData?.packet?.sold_at ?? null;
  const soldBy = journeyData?.sale?.shopkeeper_id ?? journeyData?.packet?.sold_by ?? null;
  const verifiedOnChain = journeyData?.verifiedOnChain === true;

  return (
    <div className="min-h-screen bg-gradient-hero flex flex-col">
      {/* Full-width Forest-to-Earth Editorial Header Banner */}
      <div className="bg-gradient-forest text-white relative overflow-hidden pb-16 pt-6 px-4 sm:px-6">
        <div className="absolute -right-20 -top-20 w-72 h-72 rounded-full bg-saffron/20 blur-3xl pointer-events-none" />
        <div className="absolute -left-16 bottom-0 w-64 h-64 rounded-full bg-emerald-400/10 blur-3xl pointer-events-none" />

        <div className="relative max-w-6xl w-full mx-auto">
          <div className="flex items-center justify-between gap-3 mb-8">
            <a
              href="/"
              className="text-sm font-medium text-amber-200 hover:text-white transition-colors"
            >
              ← {t('backHome')}
            </a>
            <LanguageToggle />
          </div>

          <div className="text-center max-w-3xl mx-auto">
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs font-semibold bg-white/10 border border-white/20 text-amber-200 backdrop-blur mb-4">
              <ShieldCheck size={14} /> {t('trackingBadge')}
            </span>
            <h1 className="font-display text-3xl sm:text-5xl font-semibold text-white leading-tight">
              {t('trackingTitle')}
            </h1>
            <p className="text-white/80 text-base sm:text-lg mt-2.5">
              {t('trackingSubtitle')}
            </p>
          </div>
        </div>
      </div>

      <div className="flex-1 px-4 sm:px-6 pb-8">
        {/* Floating Search & Scan QR Command Card */}
        <div className="max-w-3xl w-full mx-auto -mt-10 relative z-10 mb-8">
          <form onSubmit={handleTrack} className="bg-[#FFFDF8] rounded-3xl border border-amber-200/80 shadow-elevated p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={packetId}
                onChange={(e) => setPacketId(e.target.value)}
                placeholder={t('packetIdPlaceholder')}
                aria-label="Packet ID"
                className="haldi-input flex-1 text-base py-3"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  data-testid="open-qr-scanner-btn"
                  className="haldi-btn-secondary px-4 py-3 text-sm whitespace-nowrap"
                >
                  <Camera size={18} />
                  {t('scanQrButton')}
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="haldi-btn-saffron px-7 py-3 text-base whitespace-nowrap flex-1 sm:flex-initial"
                >
                  {loading ? <RefreshCw size={18} className="animate-spin" /> : <Search size={18} />}
                  {loading ? t('checking') : t('trackButton')}
                </button>
              </div>
            </div>

            {errorState && errorState.type === 'validation' && (
              <div role="alert" className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
                <AlertCircle size={18} className="flex-shrink-0" />
                <span>{errorState.message}</span>
              </div>
            )}
          </form>
        </div>

        {/* Loading State (no artificial delay or fake animations) */}
        {loading && (
          <div role="status" className="max-w-3xl w-full mx-auto haldi-card p-8 space-y-4">
            <div className="flex items-center gap-3 text-forest font-semibold">
              <RefreshCw size={20} className="animate-spin text-saffron" />
              <span>{t('queryingPrefix')} {packetId.trim()}…</span>
            </div>
            <div className="haldi-skeleton h-16 w-full" />
            <div className="haldi-skeleton h-32 w-full" />
          </div>
        )}

        {/* 404 Not Found State */}
        {!loading && errorState?.type === 'not_found' && (
          <div
            role="alert"
            data-testid="tracking-not-found"
            className="max-w-3xl w-full mx-auto haldi-card p-10 text-center space-y-3 border-red-200 animate-fade-up"
          >
            <div className="bg-red-100 text-red-700 w-16 h-16 rounded-2xl flex items-center justify-center mx-auto ring-4 ring-red-50">
              <ShieldAlert size={32} />
            </div>
            <h2 className="font-display text-2xl font-semibold text-earth">
              {t('notFoundTitle')}
            </h2>
            <p className="text-sm text-gray-700 max-w-md mx-auto">
              {errorState.message} {t('notFoundHint')}
            </p>
          </div>
        )}

        {/* Network / API Error State */}
        {!loading && errorState?.type === 'network' && (
          <div
            role="alert"
            data-testid="tracking-error"
            className="max-w-3xl w-full mx-auto haldi-card p-8 text-center space-y-4 animate-fade-up"
          >
            <AlertCircle size={32} className="mx-auto text-paprika" />
            <div>
              <h2 className="font-display text-xl font-semibold text-earth">
                {t('networkErrorTitle')}
              </h2>
              <p className="text-sm text-muted mt-1">{errorState.message}</p>
            </div>
            <button type="button" onClick={() => performTrack(packetId)} className="haldi-btn-secondary">
              <RefreshCw size={16} /> {t('retry')}
            </button>
          </div>
        )}

        {/* Verified Results */}
        {journeyData && !loading && (
          <div className="max-w-6xl w-full mx-auto space-y-6 animate-fade-up">
            {/* Authenticity & Sale Status Banner — ALWAYS top-most, strictly before TurmericPassport */}
            {isSold ? (
              <div
                role="alert"
                data-testid="tracking-sold-banner"
                className="rounded-3xl border-2 border-red-400 bg-gradient-to-r from-red-50 via-red-50 to-orange-50 p-5 sm:p-6 flex items-start gap-4 shadow-elevated"
              >
                <div className="bg-red-700 text-white p-3.5 rounded-2xl flex-shrink-0 shadow-soft ring-4 ring-red-200/80">
                  <AlertTriangle size={24} />
                </div>
                <div className="space-y-1">
                  <h2 className="font-display text-2xl sm:text-3xl font-semibold text-red-950">
                    {t('soldTitle')}
                  </h2>
                  <p className="text-sm text-red-900">
                    {t('soldBody')}
                  </p>
                  <p className="text-xs text-red-950 font-medium pt-1">
                    {soldAt ? `${t('soldOn')} ${new Date(soldAt).toLocaleString()}` : t('saleTimestampUnavailable')}
                    {soldBy ? ` · ${t('retailSeller')} ${soldBy}` : ''}
                  </p>
                  <p className="text-xs text-red-900">
                    {t('verificationStatusLabel')}{' '}
                    <strong>{verifiedOnChain ? t('verifiedLive') : t('notVerifiedChain')}</strong>
                  </p>
                </div>
              </div>
            ) : (
              <div
                role="status"
                data-testid="tracking-unsold-banner"
                className={`rounded-3xl border-2 p-5 sm:p-6 flex items-start gap-4 shadow-elevated ${
                  verifiedOnChain
                    ? 'border-emerald-400 bg-gradient-to-r from-emerald-50 via-emerald-50 to-amber-50/40'
                    : 'border-amber-400 bg-amber-50'
                }`}
              >
                <div
                  className={`${
                    verifiedOnChain
                      ? 'bg-forest text-amber-200 ring-4 ring-emerald-200/80'
                      : 'bg-saffron-deep text-white ring-4 ring-amber-200/80'
                  } p-3.5 rounded-2xl flex-shrink-0 shadow-soft`}
                >
                  {verifiedOnChain ? <CheckCircle2 size={24} /> : <AlertTriangle size={24} />}
                </div>
                <div className="space-y-1">
                  <h2 className="font-display text-2xl sm:text-3xl font-semibold text-earth">
                    {verifiedOnChain ? t('unsoldTitle') : t('unverifiedTitle')}
                  </h2>
                  <p className="text-sm text-gray-800">
                    {verifiedOnChain ? t('unsoldBody') : t('unverifiedBody')}
                  </p>
                </div>
              </div>
            )}

            {/* Turmeric Passport summary (above timeline, strictly below sale/status warnings) */}
            <TurmericPassport
              journeyData={journeyData}
              isSold={isSold}
              verifiedOnChain={verifiedOnChain}
            />

            {/* Supply Chain Timeline */}
            <section className="haldi-card p-6">
              <h2 className="font-display text-2xl font-semibold text-earth mb-5">
                {t('timelineHeading')}
              </h2>
              <div className="flex items-center justify-between overflow-x-auto pb-2 gap-1">
                {timeline.map((stage, idx) => {
                  const Icon = stage.icon;
                  const isActive = selectedStage === stage.key;
                  return (
                    <React.Fragment key={stage.key}>
                      <button
                        type="button"
                        disabled={!stage.done}
                        onClick={() => stage.done && setSelectedStage(stage.key)}
                        className={`flex flex-col items-center min-w-[92px] p-1 rounded-xl transition ${
                          stage.done ? 'cursor-pointer hover:-translate-y-0.5' : 'cursor-not-allowed opacity-55'
                        }`}
                      >
                        <div
                          className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-2 transition ${
                            stage.done
                              ? `${stage.headerBg} text-white ${isActive ? 'shadow-elevated ring-2 ring-saffron ring-offset-2' : 'shadow-soft'}`
                              : 'bg-stone-200 text-stone-500'
                          }`}
                        >
                          <Icon size={24} />
                        </div>
                        <span
                          className={`text-xs font-semibold text-center ${
                            stage.done ? (isActive ? stage.textColor : 'text-earth') : 'text-stone-500'
                          }`}
                        >
                          {stage.title}
                        </span>
                      </button>
                      {idx < timeline.length - 1 && (
                        <div className="flex-1 min-w-[20px] h-1 rounded-full overflow-hidden bg-stone-200">
                          <div
                            className={`h-full transition-all ${
                              stage.done && timeline[idx + 1].done ? 'bg-forest' : 'bg-stone-200'
                            }`}
                          />
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            </section>

            {/* Recorded Custody Chain + Map side-by-side on desktop */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-7 space-y-6">
                <JourneyMap journeyData={journeyData} />

                {(journeyData.distributor || journeyData.supplier || journeyData.shopkeeper) && (
                  <section className="haldi-card p-6">
                    <h2 className="font-display text-xl font-semibold text-earth mb-3">
                      {t('custodyHeading')}
                    </h2>
                    <div className="space-y-2.5 text-sm">
                      {journeyData.distributor?.distributor_id && (
                        <div className="flex flex-wrap items-center gap-2 p-3 bg-white border border-cream rounded-xl">
                          <Truck className="w-4 h-4 text-forest" />
                          <span className="font-semibold text-earth">Distributor:</span>
                          <span className="font-mono text-xs">{journeyData.distributor.distributor_id}</span>
                          {journeyData.distributor.supplier_id && (
                            <span className="text-muted text-xs">→ Supplier: {journeyData.distributor.supplier_id}</span>
                          )}
                        </div>
                      )}
                      {journeyData.supplier?.supplier_id && (
                        <div className="flex flex-wrap items-center gap-2 p-3 bg-white border border-cream rounded-xl">
                          <Store className="w-4 h-4 text-saffron-deep" />
                          <span className="font-semibold text-earth">Supplier:</span>
                          <span className="font-mono text-xs">{journeyData.supplier.supplier_id}</span>
                          {journeyData.supplier.shopkeeper_id && (
                            <span className="text-muted text-xs">→ Shopkeeper: {journeyData.supplier.shopkeeper_id}</span>
                          )}
                        </div>
                      )}
                      {journeyData.shopkeeper?.shopkeeper_id && (
                        <div className="flex flex-wrap items-center gap-2 p-3 bg-white border border-cream rounded-xl">
                          <ShoppingBag className="w-4 h-4 text-forest" />
                          <span className="font-semibold text-earth">Retail Shopkeeper:</span>
                          <span className="font-mono text-xs">{journeyData.shopkeeper.shopkeeper_id}</span>
                        </div>
                      )}
                    </div>
                  </section>
                )}
              </div>

              {/* Stage Detail Accordions */}
              <section className="lg:col-span-5 space-y-3">
                {stageConfigs.map((config, index) => {
                  if (!journeyData[config.key]) return null;
                  const Icon = config.icon;
                  const isSelected = selectedStage === config.key;
                  return (
                    <div
                      key={config.key}
                      className="haldi-card overflow-hidden"
                    >
                      <button
                        type="button"
                        aria-expanded={isSelected}
                        onClick={() => setSelectedStage(isSelected ? null : config.key)}
                        className={`w-full ${config.headerBg} px-5 py-4 flex items-center gap-3 text-left`}
                      >
                        <span className="bg-white p-2 rounded-xl text-earth flex-shrink-0">
                          <Icon size={18} />
                        </span>
                        <span className="flex-1 font-display text-base sm:text-lg font-semibold text-white leading-tight">
                          {config.fullTitle}
                        </span>
                        <span className="bg-white/95 px-2.5 py-0.5 rounded-full text-[11px] font-bold text-earth whitespace-nowrap">
                          Stage {index + 1}
                        </span>
                        <ChevronDown
                          size={18}
                          className={`text-white transition-transform flex-shrink-0 ${isSelected ? 'rotate-180' : ''}`}
                        />
                      </button>
                      {isSelected && (
                        <div className={`${config.lightBg} px-5 py-4 border-t ${config.borderColor}`}>
                          {renderDetails(journeyData[config.key])}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            </div>
          </div>
        )}

        {/* Ready / Empty State */}
        {!journeyData && !loading && !errorState && (
          <div className="max-w-3xl w-full mx-auto haldi-card p-12 text-center animate-fade-up">
            <div className="bg-amber-50 border border-amber-200 w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4">
              <Package className="text-saffron-deep" size={30} />
            </div>
            <h2 className="font-display text-2xl font-semibold text-earth mb-1">
              {t('readyToTrack')}
            </h2>
            <p className="text-sm text-muted">
              {t('readyToTrackDesc')}
            </p>
          </div>
        )}
      </div>

      {scannerOpen && (
        <QrScannerModal
          onDetected={handleQrDetected}
          onClose={() => setScannerOpen(false)}
        />
      )}

      <footer className="bg-earth text-amber-100/80 py-6 px-4 text-center text-xs mt-auto">
        {t('copyright')} · {t('footerTagline')}
      </footer>
    </div>
  );
};

export default TrackingPage;
