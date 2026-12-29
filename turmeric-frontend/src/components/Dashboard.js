import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Users,
  Sprout,
  Boxes,
  Factory,
  Package,
  ShoppingBag,
  PackageCheck,
  Scale,
  RefreshCw,
  AlertCircle,
  ExternalLink,
  Search,
  Activity,
  CheckCircle2,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
  Legend,
} from 'recharts';
import { API } from '../config/api';
import { getExplorerTxUrl } from '../utils/idempotency';

const SOLD_COLOR = '#173B27';
const UNSOLD_COLOR = '#D97706';

const EVENT_LABELS = {
  HarvestRecorded: { label: 'Harvest', badge: 'bg-emerald-50 text-forest border-emerald-200', dot: 'bg-forest' },
  BatchProcessingRecorded: { label: 'Processing', badge: 'bg-amber-50 text-saffron-deep border-amber-200', dot: 'bg-saffron' },
  PacketRegisteredPlain: { label: 'Packets Minted', badge: 'bg-orange-50 text-orange-900 border-orange-200', dot: 'bg-orange-600' },
  PacketStageUpdatedPlain: { label: 'Stage Transfer', badge: 'bg-yellow-50 text-earth border-yellow-300', dot: 'bg-amber-600' },
  PacketSold: { label: 'Packet Sold', badge: 'bg-red-50 text-red-900 border-red-200', dot: 'bg-red-600' },
};

const TOOLTIP_STYLE = {
  backgroundColor: '#FFFDF8',
  border: '1px solid #DFCCA8',
  borderRadius: '12px',
  boxShadow: '0 10px 25px -10px rgba(42,27,16,0.2)',
  color: '#2A1B10',
  fontSize: '12px',
};

function formatGrams(gm) {
  if (gm == null || !Number.isFinite(Number(gm))) return '—';
  const n = Number(gm);
  if (n >= 1000) return `${(n / 1000).toFixed(2)} kg`;
  return `${n} g`;
}

function HealthBadge({ label, check }) {
  const status = check?.status || 'unavailable';
  const isOk = Boolean(check?.ok);
  const isDegraded = !isOk && (status === 'syncing' || status === 'connecting' || status === 'lagging');

  const tone = isOk
    ? 'bg-green-50 border-green-200 text-green-800'
    : isDegraded
    ? 'bg-yellow-50 border-yellow-200 text-yellow-900'
    : 'bg-red-50 border-red-200 text-red-800';

  const Icon = isOk ? CheckCircle2 : isDegraded ? AlertTriangle : XCircle;

  return (
    <div className={`rounded-xl border px-3.5 py-2.5 flex items-center gap-2.5 ${tone}`}>
      <Icon size={16} className="flex-shrink-0" />
      <div className="min-w-0 leading-tight">
        <p className="text-xs font-semibold truncate">{label}</p>
        <p className="text-xs opacity-80 truncate">
          {status.replace(/_/g, ' ')}
          {check?.lagBlocks != null ? ` · lag ${check.lagBlocks}` : ''}
        </p>
      </div>
    </div>
  );
}

function KpiCard({ title, value, subtitle, icon: Icon, accent = 'leaf' }) {
  const iconBg = accent === 'saffron' ? 'bg-gradient-saffron' : 'bg-gradient-forest';
  const topBar = accent === 'saffron' ? 'bg-gradient-saffron' : 'bg-gradient-leaf';
  return (
    <div className="haldi-card-interactive overflow-hidden relative p-5 flex items-start justify-between gap-3">
      <div className={`absolute inset-x-0 top-0 h-1 ${topBar}`} />
      <div className="min-w-0 pt-0.5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{title}</p>
        <p className="font-display text-3xl sm:text-[2rem] leading-tight font-semibold text-earth mt-1.5">
          {value}
        </p>
        {subtitle && <p className="text-xs text-muted mt-1">{subtitle}</p>}
      </div>
      <div className={`${iconBg} p-2.5 rounded-xl shadow-soft flex-shrink-0 mt-0.5`}>
        <Icon className="text-amber-100" size={20} />
      </div>
    </div>
  );
}

const Dashboard = ({ onNavigate }) => {
  const [stats, setStats] = useState(null);
  const [activity, setActivity] = useState([]);
  const [activitySource, setActivitySource] = useState('indexed');
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [eventFilter, setEventFilter] = useState('all');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');

    const [statsRes, actRes, healthRes] = await Promise.allSettled([
      API.getStats(),
      API.getRecentActivity(25),
      API.getHealthReady(),
    ]);

    const errors = [];

    if (statsRes.status === 'fulfilled') {
      setStats(statsRes.value.data);
    } else {
      setStats(null);
      errors.push(statsRes.reason?.message || 'Failed to load dashboard statistics.');
    }

    if (actRes.status === 'fulfilled') {
      setActivity(actRes.value.data?.items || []);
      setActivitySource(actRes.value.data?.source || 'indexed');
    } else {
      setActivity([]);
      errors.push(actRes.reason?.message || 'Failed to load recent activity.');
    }

    // /api/health/ready legitimately returns HTTP 503 with structured { status, checks }
    if (healthRes.status === 'fulfilled') {
      setHealth(healthRes.value.data);
    } else if (healthRes.reason?.response?.data?.checks) {
      setHealth(healthRes.reason.response.data);
    } else {
      setHealth(null);
    }

    if (errors.length > 0) setError(errors.join(' '));
    setLoading(false);
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const totals = stats?.totals || {};
  const stageChartData = useMemo(() => {
    const pbs = stats?.packetsByStage || {};
    return [
      { stage: 'Processing', count: Number(pbs.processing || 0) },
      { stage: 'Distributor', count: Number(pbs.distributor || 0) },
      { stage: 'Supplier', count: Number(pbs.supplier || 0) },
      { stage: 'Shopkeeper', count: Number(pbs.shopkeeper || 0) },
    ];
  }, [stats]);

  const hasStagePackets = stageChartData.some((d) => d.count > 0);

  const salePieData = useMemo(() => {
    if (totals.soldPackets == null || totals.unsoldPackets == null) return [];
    const sold = Number(totals.soldPackets || 0);
    const unsold = Number(totals.unsoldPackets || 0);
    if (sold === 0 && unsold === 0) return [];
    return [
      { name: 'Sold', value: sold },
      { name: 'Unsold', value: unsold },
    ];
  }, [totals.soldPackets, totals.unsoldPackets]);

  const roleChartData = useMemo(() => {
    const roles = stats?.stageUsersByRole || {};
    return [
      { role: 'Farmer', users: Number(roles.farmer || 0) },
      { role: 'Processing', users: Number(roles.processing || 0) },
      { role: 'Distributor', users: Number(roles.distributor || 0) },
      { role: 'Supplier', users: Number(roles.supplier || 0) },
      { role: 'Shopkeeper', users: Number(roles.shopkeeper || 0) },
    ];
  }, [stats]);

  const hasRoleUsers = roleChartData.some((d) => d.users > 0);

  const filteredActivity = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return activity.filter((item) => {
      if (eventFilter !== 'all' && item.eventName !== eventFilter) return false;
      if (!q) return true;
      return (
        String(item.summary || '').toLowerCase().includes(q) ||
        String(item.actorId || '').toLowerCase().includes(q) ||
        String(item.batchId || '').toLowerCase().includes(q) ||
        String(item.packetId || '').toLowerCase().includes(q) ||
        String(item.txHash || '').toLowerCase().includes(q)
      );
    });
  }, [activity, searchTerm, eventFilter]);

  const healthChecks = health?.checks || {};

  return (
    <div className="space-y-6">
      {/* Header row */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-3xl font-semibold text-cream-foreground">
            Operations Overview
          </h2>
          <p className="text-sm text-muted mt-0.5">
            Overview of harvests, batches, packet sales, and recent activity.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {stats?.source && (
            <span
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                stats.source === 'indexed'
                  ? 'bg-green-50 text-green-800 border-green-200'
                  : 'bg-yellow-50 text-yellow-900 border-yellow-200'
              }`}
            >
              {stats.source === 'indexed'
                ? `Synced${stats.lastIndexedBlock != null ? ` · #${stats.lastIndexedBlock}` : ''}`
                : 'Live view'}
            </span>
          )}
          <button
            type="button"
            onClick={loadDashboard}
            disabled={loading}
            className="haldi-btn-secondary"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle size={18} className="flex-shrink-0" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={loadDashboard} className="haldi-btn-secondary py-1 px-3 text-xs">
            Retry
          </button>
        </div>
      )}

      {/* KPI Grid */}
      {loading && !stats ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="haldi-card p-5">
              <div className="haldi-skeleton h-4 w-24 mb-3" />
              <div className="haldi-skeleton h-8 w-20 mb-2" />
              <div className="haldi-skeleton h-3 w-32" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <KpiCard title="Total Farmers" value={totals.farmers ?? '—'} subtitle="Distinct harvest origins" icon={Sprout} accent="leaf" />
          <KpiCard title="Total Batches" value={totals.batches ?? '—'} subtitle="Registered on-chain" icon={Boxes} accent="saffron" />
          <KpiCard title="Processed" value={totals.processedBatches ?? '—'} subtitle="Lab metrics verified" icon={Factory} accent="leaf" />
          <KpiCard title="Total Packets" value={totals.packets ?? '—'} subtitle="Minted retail units" icon={Package} accent="saffron" />
          <KpiCard
            title="Sold Packets"
            value={totals.soldPackets != null ? totals.soldPackets : '—'}
            subtitle={totals.soldPackets == null ? 'Syncing sales...' : 'Completed retail sales'}
            icon={ShoppingBag}
            accent="leaf"
          />
          <KpiCard
            title="Unsold Packets"
            value={totals.unsoldPackets != null ? totals.unsoldPackets : '—'}
            subtitle={totals.unsoldPackets == null ? 'Syncing stock...' : 'Active in supply chain'}
            icon={PackageCheck}
            accent="saffron"
          />
          <KpiCard
            title="Remaining Stock"
            value={formatGrams(totals.remainingStockGm)}
            subtitle={totals.totalQuantityGm != null ? `of ${formatGrams(totals.totalQuantityGm)} harvested` : undefined}
            icon={Scale}
            accent="leaf"
          />
          <KpiCard
            title="Active Users"
            value={totals.activeStageUsers ?? '—'}
            subtitle={totals.stageUsers != null ? `of ${totals.stageUsers} total accounts` : undefined}
            icon={Users}
            accent="saffron"
          />
        </div>
      )}

      {/* System Health Readiness Strip (compact when healthy, auto-expanded when degraded/unavailable) */}
      <details
        key={health?.status === 'ready' ? 'ready' : 'attention'}
        open={health?.status !== 'ready'}
        className="haldi-card p-5 lg:p-6 group"
      >
        <summary className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 cursor-pointer list-none select-none">
          <div className="flex items-center gap-2">
            <Activity size={18} className="text-leaf" />
            <h3 className="font-display text-lg font-semibold text-cream-foreground">
              System Status
            </h3>
            <span className="text-xs text-muted">(click to {health?.status === 'ready' ? 'inspect technical details' : 'collapse'})</span>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-semibold border self-start sm:self-auto ${
              health?.status === 'ready'
                ? 'bg-green-100 text-green-800 border-green-200'
                : health
                ? 'bg-yellow-100 text-yellow-900 border-yellow-200'
                : 'bg-red-100 text-red-800 border-red-200'
            }`}
          >
            {health?.status === 'ready' ? 'All critical systems ready' : health ? 'Degraded / Not Ready' : 'Probe unavailable'}
          </span>
        </summary>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 mt-4">
          <HealthBadge label="Backend" check={healthChecks.initialized} />
          <HealthBadge label="MongoDB" check={healthChecks.database} />
          <HealthBadge label="Blockchain RPC" check={healthChecks.rpc} />
          <HealthBadge label="Smart Contract" check={healthChecks.contract} />
          <HealthBadge label="Event Indexer" check={healthChecks.indexer} />
        </div>
      </details>

      {/* Analytics Charts (Recharts) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="haldi-card p-5 lg:p-6 lg:col-span-2">
          <h3 className="font-display text-lg font-semibold text-cream-foreground mb-1">
            Packets by Supply-Chain Stage
          </h3>
          <p className="text-xs text-muted mb-4">Live count of packets currently held at each stage.</p>
          {hasStagePackets ? (
            <div style={{ width: '100%', height: 260 }}>
              <ResponsiveContainer>
                <BarChart data={stageChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                  <defs>
                    <linearGradient id="haldiStageGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#23573A" />
                      <stop offset="100%" stopColor="#173B27" />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E8DFD2" vertical={false} />
                  <XAxis dataKey="stage" tick={{ fontSize: 12, fill: '#5D5044' }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#5D5044' }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'rgba(217,119,6,0.08)' }} />
                  <Bar dataKey="count" name="Packets" fill="url(#haldiStageGrad)" radius={[10, 10, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-56 rounded-xl border border-cream bg-white flex items-center justify-center text-sm text-muted px-4 text-center">
              No indexed packet stage data available yet.
            </div>
          )}
        </section>

        <section className="haldi-card p-5 lg:p-6">
          <h3 className="font-display text-lg font-semibold text-cream-foreground mb-1">
            Sold vs. Unsold Packets
          </h3>
          <p className="text-xs text-muted mb-4">Completed retail sales versus remaining inventory.</p>
          {salePieData.length > 0 ? (
            <div style={{ width: '100%', height: 260 }}>
              <ResponsiveContainer>
                <PieChart>
                  <Pie
                    data={salePieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="48%"
                    innerRadius={52}
                    outerRadius={82}
                    paddingAngle={3}
                  >
                    <Cell fill={SOLD_COLOR} />
                    <Cell fill={UNSOLD_COLOR} />
                  </Pie>
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-56 rounded-xl border border-cream bg-white flex items-center justify-center text-sm text-muted px-4 text-center">
              No packet sale statistics available yet.
            </div>
          )}
        </section>
      </div>

      {/* Operational Users Chart + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="haldi-card p-5 lg:p-6 lg:col-span-2">
          <h3 className="font-display text-lg font-semibold text-cream-foreground mb-1">
            Stage Users by Role
          </h3>
          <p className="text-xs text-muted mb-4">Provisioned operator accounts across supply-chain roles.</p>
          {hasRoleUsers ? (
            <div style={{ width: '100%', height: 220 }}>
              <ResponsiveContainer>
                <BarChart data={roleChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                  <defs>
                    <linearGradient id="haldiRoleGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#F59E0B" />
                      <stop offset="100%" stopColor="#B45309" />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E8DFD2" vertical={false} />
                  <XAxis dataKey="role" tick={{ fontSize: 12, fill: '#5D5044' }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#5D5044' }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'rgba(23,59,39,0.06)' }} />
                  <Bar dataKey="users" name="Accounts" fill="url(#haldiRoleGrad)" radius={[10, 10, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-44 rounded-xl border border-cream bg-white flex items-center justify-center text-sm text-muted px-4 text-center">
              No stage users have been created yet.
            </div>
          )}
        </section>

        <section className="haldi-card p-5 lg:p-6 flex flex-col justify-between gap-4">
          <div>
            <h3 className="font-display text-lg font-semibold text-cream-foreground mb-1">
              Quick Actions
            </h3>
            <p className="text-xs text-muted mb-4">Jump directly to common governance tasks.</p>
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => onNavigate?.('admin-panel')}
                className="haldi-btn-primary w-full justify-start"
              >
                Manage Stage Users
              </button>
              <button
                type="button"
                onClick={() => onNavigate?.('roles')}
                className="haldi-btn-secondary w-full justify-start"
              >
                Inspect On-Chain Roles
              </button>
              <button
                type="button"
                onClick={() => onNavigate?.('audit-logs')}
                className="haldi-btn-secondary w-full justify-start"
              >
                Verify Audit Hash Chain
              </button>
              <button
                type="button"
                onClick={() => onNavigate?.('reconciliation')}
                className="haldi-btn-secondary w-full justify-start"
              >
                Run Chain Reconciliation
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Recent Blockchain Activity Timeline */}
      <section className="haldi-card p-5 lg:p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-5">
          <div>
            <h3 className="font-display text-xl font-semibold text-cream-foreground">
              Recent Blockchain Activity
            </h3>
            <p className="text-xs text-muted mt-0.5">
              {activitySource === 'indexed'
                ? 'Latest indexed smart-contract events in descending block order.'
                : 'Event indexer is not yet synced; feed updates automatically once indexed.'}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search size={15} className="text-muted absolute left-3 top-1/2 transform -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search actor, batch, packet..."
                aria-label="Search recent activity"
                className="haldi-input pl-9 sm:w-56"
              />
            </div>
            <select
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value)}
              aria-label="Filter activity by event type"
              className="haldi-input sm:w-44"
            >
              <option value="all">All events</option>
              <option value="HarvestRecorded">Harvests</option>
              <option value="BatchProcessingRecorded">Processing</option>
              <option value="PacketRegisteredPlain">Packets Minted</option>
              <option value="PacketStageUpdatedPlain">Stage Transfers</option>
              <option value="PacketSold">Packet Sales</option>
            </select>
          </div>
        </div>

        {loading && activity.length === 0 ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="haldi-skeleton h-14 w-full" />
            ))}
          </div>
        ) : filteredActivity.length === 0 ? (
          <div className="rounded-xl border border-cream bg-white py-10 text-center text-sm text-muted">
            No blockchain activity events match your current filter.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredActivity.map((item) => {
              const meta = EVENT_LABELS[item.eventName] || {
                label: item.eventName,
                badge: 'bg-stone-100 text-stone-800 border-stone-200',
                dot: 'bg-stone-500',
              };
              const explorerUrl = getExplorerTxUrl(item.txHash);
              return (
                <div
                  key={item.id || `${item.txHash}-${item.blockNumber}`}
                  className="rounded-2xl bg-white border border-cream p-4 hover:border-amber-200 transition-colors flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span className={`w-2.5 h-2.5 rounded-full mt-2 flex-shrink-0 ${meta.dot}`} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${meta.badge}`}>
                          {meta.label}
                        </span>
                        <p className="text-sm font-medium text-earth">{item.summary}</p>
                      </div>
                      <p className="text-xs text-muted mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                        {item.actorId && <span>Actor: <strong>{item.actorId}</strong></span>}
                        {item.batchId && <span>Batch: <strong className="font-mono">{item.batchId}</strong></span>}
                        {item.packetId && <span>Packet: <strong className="font-mono">{item.packetId}</strong></span>}
                        {item.blockNumber != null && <span>Block #{item.blockNumber}</span>}
                      </p>
                    </div>
                  </div>

                  <div className="text-left sm:text-right flex-shrink-0 text-xs text-muted space-y-0.5 pl-5 sm:pl-0">
                    <p>{item.timestamp ? new Date(item.timestamp).toLocaleString() : 'Timestamp unavailable'}</p>
                    {item.txHash && (
                      explorerUrl ? (
                        <a
                          href={explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-forest hover:underline inline-flex items-center gap-1"
                        >
                          {item.txHash.slice(0, 10)}… <ExternalLink size={12} />
                        </a>
                      ) : (
                        <p className="font-mono" title={item.txHash}>{item.txHash.slice(0, 10)}…</p>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};

export default Dashboard;
