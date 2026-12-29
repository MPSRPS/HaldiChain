import React, { useState, useEffect, useMemo } from 'react';
import { useStageAuth } from '../context/StageAuthContext';
import {
  Sprout,
  Factory,
  Truck,
  Package,
  Store,
  Shield,
  ArrowRight,
  ArrowLeft,
  Plus,
  BarChart3,
  QrCode,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import StageDataEntryForm from './StageDataEntryForm';
import ShopkeeperPackets from './ShopkeeperPackets';
import PacketQRModal from './PacketQRModal';
import { API } from '../config/api';

// Static HaldiChain-compatible stage theme map (safe under Tailwind 3.4 purging & v2 CDN)
const STAGE_CONFIG = {
  farmer: {
    name: 'Farmer',
    icon: Sprout,
    description: 'Record harvest origins, organic status, and verified farm location.',
    heroBanner: 'bg-gradient-forest',
    accentBg: 'bg-gradient-leaf',
    softBg: 'bg-emerald-50/70',
    softBorder: 'border-emerald-200',
    badgeBg: 'bg-emerald-100',
    badgeText: 'text-emerald-900',
    iconColor: 'text-forest',
    features: [
      'Register harvest batches',
      'Auto-capture farm GPS',
      'Record fertilizer & organic status',
      'Track available batch weight',
    ],
  },
  processing: {
    name: 'Processing',
    icon: Factory,
    description: 'Enter lab quality results, pack weight-checked pouches, and print QR labels.',
    heroBanner: 'bg-gradient-to-br from-amber-700 via-saffron-deep to-earth',
    accentBg: 'bg-gradient-saffron',
    softBg: 'bg-amber-50/80',
    softBorder: 'border-amber-200',
    badgeBg: 'bg-amber-100',
    badgeText: 'text-amber-900',
    iconColor: 'text-saffron-deep',
    features: [
      'Record moisture & curcumin %',
      'Pack within available weight',
      'Lock verified lab results',
      'Find & reprint QR labels',
    ],
  },
  distributor: {
    name: 'Distributor',
    icon: Truck,
    description: 'Receive packets from processing and dispatch them to suppliers.',
    heroBanner: 'bg-gradient-to-br from-orange-900 via-orange-800 to-earth',
    accentBg: 'bg-orange-700',
    softBg: 'bg-orange-50/80',
    softBorder: 'border-orange-200',
    badgeBg: 'bg-orange-100',
    badgeText: 'text-orange-900',
    iconColor: 'text-orange-700',
    features: [
      'Receive up to 100 packets',
      'Record box & dispatch codes',
      'Auto-capture dispatch GPS',
      'Assign next supplier',
    ],
  },
  supplier: {
    name: 'Supplier',
    icon: Package,
    description: 'Receive wholesale batches from distributors and assign retail shops.',
    heroBanner: 'bg-gradient-to-br from-amber-800 via-yellow-900 to-earth',
    accentBg: 'bg-amber-700',
    softBg: 'bg-yellow-50/80',
    softBorder: 'border-yellow-200',
    badgeBg: 'bg-yellow-100',
    badgeText: 'text-yellow-900',
    iconColor: 'text-amber-800',
    features: [
      'Receive up to 100 packets',
      'Verify box codes on arrival',
      'Auto-capture wholesale GPS',
      'Assign retail shopkeeper',
    ],
  },
  shopkeeper: {
    name: 'Shopkeeper',
    icon: Store,
    description: 'Receive retail inventory, track stock, and record final sales.',
    heroBanner: 'bg-gradient-to-br from-stone-900 via-earth to-forest',
    accentBg: 'bg-earth',
    softBg: 'bg-stone-50',
    softBorder: 'border-stone-300',
    badgeBg: 'bg-stone-200',
    badgeText: 'text-earth',
    iconColor: 'text-earth',
    features: [
      'Receive up to 100 packets',
      'Search & export inventory',
      'Mark packets sold safely',
      'View sale date & receipt',
    ],
  },
};

const PACKET_STAGE_BADGES = {
  processing: 'bg-blue-100 text-blue-800 border-blue-200',
  distributor: 'bg-purple-100 text-purple-800 border-purple-200',
  supplier: 'bg-yellow-100 text-yellow-800 border-yellow-200',
  shopkeeper: 'bg-green-100 text-green-800 border-green-200',
};

/* ── All-Stage QR Lookup & Reprint Panel (Processor stage) ───────── */
export function ProcessingQRLookup({ onBack }) {
  const [farmers, setFarmers] = useState([]);
  const [selectedFarmer, setSelectedFarmer] = useState('');
  const [batches, setBatches] = useState([]);
  const [selectedBatch, setSelectedBatch] = useState('');
  const [packets, setPackets] = useState([]);
  const [source, setSource] = useState(null);
  const [stageFilter, setStageFilter] = useState('all'); // all | processing | distributor | supplier | shopkeeper | sold
  const [loadingFarmers, setLoadingFarmers] = useState(false);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [loadingPackets, setLoadingPackets] = useState(false);
  const [error, setError] = useState('');
  const [fetchedOnce, setFetchedOnce] = useState(false);
  const [modalPacketIds, setModalPacketIds] = useState([]);

  useEffect(() => {
    setLoadingFarmers(true);
    API.getFarmers()
      .then((r) => setFarmers(r.data?.farmers || []))
      .catch((e) => setError(e.message || 'Failed to load farmers.'))
      .finally(() => setLoadingFarmers(false));
  }, []);

  useEffect(() => {
    if (!selectedFarmer) {
      setBatches([]);
      setSelectedBatch('');
      setPackets([]);
      setFetchedOnce(false);
      return;
    }
    setLoadingBatches(true);
    setError('');
    API.getBatchesForFarmer(selectedFarmer)
      .then((r) => {
        setBatches(r.data?.batches || []);
        setSelectedBatch('');
        setPackets([]);
        setFetchedOnce(false);
      })
      .catch((e) => {
        setBatches([]);
        setError(e.message || 'Failed to load batches.');
      })
      .finally(() => setLoadingBatches(false));
  }, [selectedFarmer]);

  const handleFetch = async () => {
    if (!selectedBatch) return;
    setLoadingPackets(true);
    setError('');
    setFetchedOnce(true);
    try {
      // Fetches existing packets across ALL stages — never mints new packet IDs
      const r = await API.getAllBatchPackets(selectedBatch);
      const list = Array.isArray(r.data?.packets)
        ? r.data.packets
        : (r.data?.packetIds || []).map((id) => ({
            packet_id: id,
            current_stage: 'unknown',
            is_sold: false,
          }));
      setPackets(list);
      setSource(r.data?.source || null);
      setStageFilter('all');
    } catch (e) {
      setPackets([]);
      setSource(null);
      setError(e.message || 'Failed to load packets for this batch.');
    } finally {
      setLoadingPackets(false);
    }
  };

  const filteredPackets = useMemo(() => {
    if (stageFilter === 'all') return packets;
    if (stageFilter === 'sold') return packets.filter((p) => Boolean(p.is_sold));
    return packets.filter((p) => p.current_stage === stageFilter);
  }, [packets, stageFilter]);

  const counts = useMemo(() => {
    const out = { all: packets.length, processing: 0, distributor: 0, supplier: 0, shopkeeper: 0, sold: 0 };
    for (const p of packets) {
      if (p.current_stage && out[p.current_stage] !== undefined) out[p.current_stage] += 1;
      if (p.is_sold) out.sold += 1;
    }
    return out;
  }, [packets]);

  return (
    <div className="max-w-4xl mx-auto">
      <div className="haldi-card p-6 lg:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-leaf mb-2"
              >
                <ArrowLeft size={16} /> Back to Dashboard
              </button>
            )}
            <h2 className="font-display text-2xl sm:text-3xl font-semibold text-cream-foreground">
              All-Stage Packet QR Codes
            </h2>
            <p className="text-sm text-muted mt-0.5">
              Retrieve and reprint existing QR labels for any packet in a batch, regardless of current stage or sale status.
            </p>
          </div>
          {source && (
            <span
              className={`px-3 py-1 rounded-full text-xs font-semibold border self-start ${
                source === 'indexed'
                  ? 'bg-green-50 text-green-800 border-green-200'
                  : 'bg-yellow-50 text-yellow-900 border-yellow-200'
              }`}
            >
              {source === 'indexed' ? 'Indexed' : 'Chain fallback'}
            </span>
          )}
        </div>

        {error && (
          <div role="alert" className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
            <AlertCircle size={18} className="flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div>
            <label htmlFor="qr-farmer" className="block text-sm font-medium text-gray-800 mb-1">
              Select Farmer
            </label>
            <select
              id="qr-farmer"
              value={selectedFarmer}
              onChange={(e) => setSelectedFarmer(e.target.value)}
              disabled={loadingFarmers}
              className="haldi-input"
            >
              <option value="">{loadingFarmers ? 'Loading farmers...' : 'Select Farmer'}</option>
              {farmers.map((f) => {
                const id = typeof f === 'string' ? f : String(f || '');
                return <option key={id} value={id}>{id}</option>;
              })}
            </select>
          </div>

          <div>
            <label htmlFor="qr-batch" className="block text-sm font-medium text-gray-800 mb-1">
              Select Batch
            </label>
            <select
              id="qr-batch"
              value={selectedBatch}
              onChange={(e) => { setSelectedBatch(e.target.value); setPackets([]); setFetchedOnce(false); setSource(null); }}
              disabled={!selectedFarmer || loadingBatches}
              className="haldi-input"
            >
              <option value="">
                {!selectedFarmer ? 'Select farmer first' : loadingBatches ? 'Loading...' : batches.length ? 'Select Batch' : 'No batches found'}
              </option>
              {batches.map((b) => (
                <option key={b.batchId} value={b.batchId}>{b.batchId}</option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={handleFetch}
            disabled={!selectedBatch || loadingPackets}
            className="haldi-btn-saffron py-2.5"
          >
            {loadingPackets ? <RefreshCw size={16} className="animate-spin" /> : <QrCode size={16} />}
            {loadingPackets ? 'Loading...' : 'Fetch All Packets'}
          </button>
        </div>

        {packets.length > 0 && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                {[
                  { id: 'all', label: `All (${counts.all})` },
                  { id: 'processing', label: `Processing (${counts.processing})` },
                  { id: 'distributor', label: `Distributor (${counts.distributor})` },
                  { id: 'supplier', label: `Supplier (${counts.supplier})` },
                  { id: 'shopkeeper', label: `Shopkeeper (${counts.shopkeeper})` },
                  { id: 'sold', label: `Sold (${counts.sold})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStageFilter(f.id)}
                    className={stageFilter === f.id ? 'haldi-btn-primary py-1.5 px-3 text-xs' : 'haldi-btn-secondary py-1.5 px-3 text-xs'}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={filteredPackets.length === 0}
                onClick={() => setModalPacketIds(filteredPackets.map((p) => p.packet_id))}
                className="haldi-btn-saffron py-2 px-4 text-xs"
              >
                <QrCode size={15} />
                Reprint Visible ({filteredPackets.length})
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-cream bg-white">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-yellow-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Packet ID</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Current Stage</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Sale Status</th>
                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-700 uppercase">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredPackets.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-muted text-sm">
                        No packets match the selected stage filter.
                      </td>
                    </tr>
                  ) : (
                    filteredPackets.map((p) => (
                      <tr key={p.packet_id} className="hover:bg-yellow-50">
                        <td className="px-4 py-3 font-mono text-xs text-gray-900 break-all">{p.packet_id}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border capitalize ${PACKET_STAGE_BADGES[p.current_stage] || 'bg-gray-100 text-gray-700 border-gray-200'}`}>
                            {p.current_stage || 'unknown'}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {p.is_sold ? (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-800 border border-red-200">
                              Sold
                            </span>
                          ) : (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-green-100 text-green-800 border border-green-200">
                              Unsold
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setModalPacketIds([p.packet_id])}
                            className="haldi-btn-secondary py-1.5 px-3 text-xs"
                          >
                            <QrCode size={14} /> Reprint QR
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {fetchedOnce && !loadingPackets && !error && packets.length === 0 && (
          <div className="rounded-xl border border-cream bg-white py-10 text-center text-sm text-muted">
            No packets have been minted yet for batch <strong className="font-mono">{selectedBatch}</strong>.
          </div>
        )}
      </div>

      {modalPacketIds.length > 0 && (
        <PacketQRModal
          packetIds={modalPacketIds}
          baseUrl={window.location.origin}
          onClose={() => setModalPacketIds([])}
        />
      )}
    </div>
  );
}

/* ── Main StageDashboard ─────────────────────────────────────────── */
const StageDashboard = () => {
  const { stageUser } = useStageAuth();
  const [activeView, setActiveView] = useState('dashboard');

  const stageKey = stageUser?.stage || 'farmer';
  const stageInfo = STAGE_CONFIG[stageKey] || STAGE_CONFIG.farmer;

  if (activeView === 'data-entry') {
    return <StageDataEntryForm onBack={() => setActiveView('dashboard')} />;
  }

  // Strictly enforce role-specific view access in UI as well as backend
  if (activeView === 'packets' && stageKey === 'shopkeeper') {
    return <ShopkeeperPackets onBack={() => setActiveView('dashboard')} />;
  }

  if (activeView === 'qr-lookup' && stageKey === 'processing') {
    return <ProcessingQRLookup onBack={() => setActiveView('dashboard')} />;
  }

  const StageIcon = stageInfo.icon || Sprout;

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fade-up">
      {/* Editorial Role Hero Banner */}
      <div className={`${stageInfo.heroBanner} rounded-3xl p-6 lg:p-9 text-white shadow-elevated relative overflow-hidden`}>
        <div className="absolute -right-12 -top-12 w-52 h-52 rounded-full bg-amber-400/15 blur-2xl pointer-events-none" />
        <div className="relative flex flex-col md:flex-row md:items-center md:justify-between gap-6">
          <div className="flex items-start sm:items-center gap-4">
            <div className="bg-white/15 backdrop-blur p-4 rounded-2xl border border-white/20 flex-shrink-0">
              <StageIcon className="text-amber-300" size={30} />
            </div>
            <div>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-amber-200 mb-1">
                <Shield size={12} /> {stageInfo.name} · Authenticated
              </span>
              <h2 className="font-display text-3xl sm:text-4xl font-semibold leading-tight">
                {stageInfo.name} Workspace
              </h2>
              <p className="text-sm text-white/80 mt-1 max-w-xl">{stageInfo.description}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 flex-shrink-0">
            <button
              type="button"
              onClick={() => setActiveView('data-entry')}
              className="haldi-btn-saffron py-3 px-6"
            >
              <Plus size={18} />
              Add New {stageInfo.name} Entry
            </button>

            {stageKey === 'processing' && (
              <button
                type="button"
                onClick={() => setActiveView('qr-lookup')}
                className="inline-flex items-center gap-2 bg-white/15 hover:bg-white/25 text-white font-semibold py-3 px-5 rounded-xl border border-white/25 transition"
              >
                <QrCode size={18} />
                All-Stage Packet QR Codes
              </button>
            )}

            {stageKey === 'shopkeeper' && (
              <button
                type="button"
                onClick={() => setActiveView('packets')}
                className="inline-flex items-center gap-2 bg-white/15 hover:bg-white/25 text-white font-semibold py-3 px-5 rounded-xl border border-white/25 transition"
              >
                <BarChart3 size={18} />
                Packets Inventory
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Welcome & Numbered Step Cards */}
      <div className="haldi-card p-6 lg:p-8 space-y-6">
        <div className={`rounded-2xl p-5 border ${stageInfo.softBorder} ${stageInfo.softBg}`}>
          <div className="flex flex-wrap items-center gap-2.5 mb-1">
            <h3 className="font-display text-2xl font-semibold text-earth">
              Welcome, {stageUser?.username}
            </h3>
            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${stageInfo.badgeBg} ${stageInfo.badgeText}`}>
              {stageInfo.name}
            </span>
          </div>
          <p className="text-sm text-gray-700">
            Your entries are securely linked to your account and protected against accidental double-submissions.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {stageInfo.features.map((feature, idx) => (
            <div
              key={feature}
              className="haldi-card-interactive bg-white p-5"
            >
              <div className="flex items-center justify-between mb-3">
                <div className={`${stageInfo.badgeBg} p-2.5 rounded-xl w-10 h-10 flex items-center justify-center`}>
                  <ArrowRight className={stageInfo.iconColor} size={18} />
                </div>
                <span className="font-display text-lg font-semibold text-muted/60">
                  0{idx + 1}
                </span>
              </div>
              <h4 className="text-sm font-semibold text-earth">{feature}</h4>
            </div>
          ))}
        </div>

        <div className="bg-white border border-cream rounded-2xl p-5">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted mb-3">Stage Account Details</h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            <div>
              <p className="text-xs text-muted">Username</p>
              <p className="font-semibold text-earth mt-0.5">{stageUser?.username || '—'}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Assigned Role</p>
              <p className="font-semibold text-earth mt-0.5">{stageInfo.name}</p>
            </div>
            <div>
              <p className="text-xs text-muted">Session Status</p>
              <p className="font-semibold text-forest mt-0.5 inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse-soft" />
                Active
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default StageDashboard;
