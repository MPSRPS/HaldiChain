import React from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  MapPin,
  Package,
  FlaskConical,
  Layers,
  ExternalLink,
  CheckCircle2,
  Sprout,
  Factory,
  Truck,
  Store,
  ShoppingBag,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { getExplorerTxUrl } from '../utils/idempotency';

const PASSPORT_STAGES = [
  { key: 'harvest', labelKey: 'stageFarmer', icon: Sprout },
  { key: 'processing', labelKey: 'stageProcessor', icon: Factory },
  { key: 'distributor', labelKey: 'stageDistributor', icon: Truck },
  { key: 'supplier', labelKey: 'stageSupplier', icon: Store },
  { key: 'shopkeeper', labelKey: 'stageShopkeeper', icon: ShoppingBag },
];

function displayOrMissing(val, missingText) {
  if (val === null || val === undefined || String(val).trim() === '') return missingText;
  return String(val);
}

function formatPercentOrMissing(val, missingText) {
  if (val === null || val === undefined || val === '') return missingText;
  const n = Number(val);
  return Number.isFinite(n) ? `${n.toFixed(2)}%` : missingText;
}

/**
 * Consumer-facing Turmeric Passport styled as a tactile provenance booklet.
 * Strict honesty rules preserved:
 *  - Shows ONLY actual existing records (never fabricates values).
 *  - Displays translated "Not recorded" when information is missing.
 *  - Separates recorded operator claims from blockchain verification status.
 *  - Never falsely labels products GI-certified, lab-tested, organic, or authentic.
 */
const TurmericPassport = ({ journeyData, isSold, verifiedOnChain }) => {
  const { t } = useLanguage();
  const missing = t('notRecorded', 'Not recorded');

  const packetId = journeyData?.packet?.unique_packet_id || journeyData?.packet?.packet_id || '';
  const batchId = journeyData?.packet?.batch_id || journeyData?.harvest?.batch_id || '';
  const variety = journeyData?.harvest?.product_name || journeyData?.harvest?.variety || '';
  const harvestGps = journeyData?.harvest?.gps_coordinates || '';
  const harvestDate = journeyData?.harvest?.harvest_date || '';
  const organicClaim = journeyData?.harvest?.organic_status || '';

  const processing = journeyData?.processing || null;
  const hasMoisture = processing?.moisture_content !== null && processing?.moisture_content !== undefined && processing?.moisture_content !== '';
  const hasCurcumin = processing?.curcumin_content !== null && processing?.curcumin_content !== undefined && processing?.curcumin_content !== '';
  const heavyMetals = processing?.heavy_metals || '';

  const recordedStageCount = PASSPORT_STAGES.filter((s) => Boolean(journeyData?.[s.key])).length;

  const txHash =
    journeyData?.sale?.sold_tx_hash ||
    journeyData?.packet?.sold_tx_hash ||
    journeyData?.harvest?.tx_hash ||
    journeyData?.harvest?.txHash ||
    null;
  const explorerUrl = txHash ? getExplorerTxUrl(txHash) : null;

  return (
    <section
      data-testid="turmeric-passport"
      className="haldi-passport overflow-hidden animate-fade-up"
    >
      {/* Passport booklet top forest bar */}
      <div className="bg-gradient-forest px-5 sm:px-7 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-white">
        <div>
          <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-amber-300">
            <Package size={14} /> {t('passportTitle')}
          </span>
          <p className="text-xs text-white/75 mt-0.5">{t('passportSubtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="px-3 py-1 rounded-full text-xs font-semibold bg-white/10 text-amber-100 border border-white/20">
            {t('passportRecordedTag')}
          </span>
          <span
            className={`px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1 border ${
              verifiedOnChain
                ? 'bg-emerald-500/20 text-emerald-100 border-emerald-300/40'
                : 'bg-amber-500/20 text-amber-100 border-amber-300/40'
            }`}
          >
            {verifiedOnChain ? <ShieldCheck size={12} /> : <AlertTriangle size={12} />}
            {verifiedOnChain ? t('verifiedLive') : t('notVerifiedChain')}
          </span>
        </div>
      </div>

      <div className="p-5 sm:p-7 space-y-5">
        {/* 5-stage stamped progress ribbon */}
        <div className="flex items-center justify-between gap-1.5 overflow-x-auto pb-1">
          {PASSPORT_STAGES.map((stage, idx) => {
            const done = Boolean(journeyData?.[stage.key]);
            const Icon = stage.icon;
            return (
              <React.Fragment key={stage.key}>
                <div className="flex flex-col items-center min-w-[74px]">
                  <div
                    className={`w-10 h-10 rounded-full flex items-center justify-center border-2 transition ${
                      done
                        ? 'bg-forest text-amber-200 border-saffron shadow-sm'
                        : 'bg-white text-gray-400 border-cream'
                    }`}
                  >
                    {done ? <CheckCircle2 size={17} /> : <Icon size={16} />}
                  </div>
                  <span className={`text-[11px] mt-1.5 font-medium ${done ? 'text-earth' : 'text-muted'}`}>
                    {t(stage.labelKey)}
                  </span>
                </div>
                {idx < PASSPORT_STAGES.length - 1 && (
                  <div
                    className={`flex-1 min-w-[16px] h-0.5 mb-5 ${
                      done && Boolean(journeyData?.[PASSPORT_STAGES[idx + 1].key])
                        ? 'bg-saffron'
                        : 'bg-cream'
                    }`}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Core passport grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-sm">
          <div className="bg-white/90 rounded-2xl border border-cream p-4">
            <p className="text-[11px] text-muted uppercase tracking-wider font-semibold">{t('passportPacketId')}</p>
            <p className="font-mono font-semibold text-earth mt-1 break-all">
              {displayOrMissing(packetId, missing)}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl border border-cream p-4">
            <p className="text-[11px] text-muted uppercase tracking-wider font-semibold">{t('passportBatchId')}</p>
            <p className="font-mono font-semibold text-earth mt-1 break-all">
              {displayOrMissing(batchId, missing)}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl border border-cream p-4">
            <p className="text-[11px] text-muted uppercase tracking-wider font-semibold">{t('passportVariety')}</p>
            <p className="font-display text-lg font-semibold text-earth mt-0.5 leading-snug">
              {displayOrMissing(variety, missing)}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl border border-cream p-4">
            <p className="text-[11px] text-muted uppercase tracking-wider font-semibold inline-flex items-center gap-1">
              <MapPin size={12} className="text-saffron" /> {t('passportHarvestOrigin')}
            </p>
            <p className="font-mono font-semibold text-earth mt-1 text-xs">
              {displayOrMissing(harvestGps, missing)}
            </p>
            <p className="text-xs text-muted mt-0.5">
              {displayOrMissing(harvestDate, missing)}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl border border-cream p-4">
            <p className="text-[11px] text-muted uppercase tracking-wider font-semibold">{t('passportCurrentStatus')}</p>
            <p className={`font-display text-lg font-semibold mt-0.5 ${isSold ? 'text-red-700' : 'text-forest'}`}>
              {isSold ? t('statusSold') : t('statusUnsold')}
            </p>
            <p className="text-xs text-muted mt-0.5">
              {t('passportOrganicClaim')}: {displayOrMissing(organicClaim, missing)}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl border border-cream p-4">
            <p className="text-[11px] text-muted uppercase tracking-wider font-semibold inline-flex items-center gap-1">
              <Layers size={12} className="text-saffron-deep" /> {t('passportStagesRecorded')}
            </p>
            <p className="font-display text-lg font-semibold text-earth mt-0.5">
              {recordedStageCount} <span className="text-xs font-sans font-normal text-muted">{t('passportOfTotal')}</span>
            </p>
          </div>
        </div>

        {/* Quality Snapshot */}
        <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 sm:p-5">
          <p className="text-xs font-semibold text-saffron-deep uppercase tracking-wider inline-flex items-center gap-1.5 mb-3">
            <FlaskConical size={14} /> {t('passportQuality')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            <div>
              <p className="text-xs text-muted">{t('passportMoisture')}</p>
              <p className="font-display text-2xl font-semibold text-earth mt-0.5">
                {hasMoisture ? formatPercentOrMissing(processing.moisture_content, missing) : missing}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted">{t('passportCurcumin')}</p>
              <p className="font-display text-2xl font-semibold text-earth mt-0.5">
                {hasCurcumin ? formatPercentOrMissing(processing.curcumin_content, missing) : missing}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted">{t('passportHeavyMetals')}</p>
              <p className="font-display text-2xl font-semibold text-earth mt-0.5">
                {displayOrMissing(heavyMetals, missing)}
              </p>
            </div>
          </div>
        </div>

        {txHash && (
          <div className="text-xs text-muted flex flex-wrap items-center gap-2 bg-white/80 rounded-xl px-4 py-2.5 border border-cream">
            <span className="font-semibold text-earth">{t('passportTxRef')}:</span>
            <span className="font-mono break-all">{txHash}</span>
            {explorerUrl && (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="text-forest font-semibold hover:underline inline-flex items-center gap-1"
              >
                Explorer <ExternalLink size={12} />
              </a>
            )}
          </div>
        )}

        <p className="pt-3 border-t border-cream text-xs text-muted leading-relaxed">
          {t('passportGiNote')}
        </p>
      </div>
    </section>
  );
};

export default TurmericPassport;
