import React, { useState, useEffect, useCallback } from 'react';
import {
  ScrollText,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  AlertCircle,
  Info,
} from 'lucide-react';
import { API } from '../config/api';
import { getExplorerTxUrl } from '../utils/idempotency';

const OUTCOME_BADGES = {
  SUCCESS: 'bg-green-100 text-green-800 border border-green-200',
  FAILURE: 'bg-red-100 text-red-800 border border-red-200',
  UNKNOWN: 'bg-yellow-100 text-yellow-800 border border-yellow-200',
};

const AuditLogViewer = () => {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 1 });
  const [filters, setFilters] = useState({
    actorId: '',
    action: '',
    outcome: '',
    from: '',
    to: '',
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState(null);

  const loadLogs = useCallback(async (page = 1, activeFilters = filters) => {
    setLoading(true);
    setError('');
    try {
      const params = { page, limit: 15 };
      if (activeFilters.actorId.trim()) params.actorId = activeFilters.actorId.trim();
      if (activeFilters.action.trim()) params.action = activeFilters.action.trim();
      if (activeFilters.outcome) params.outcome = activeFilters.outcome;
      if (activeFilters.from) params.from = activeFilters.from;
      if (activeFilters.to) params.to = activeFilters.to;

      const res = await API.getAuditLogs(params);
      setItems(res.data?.items || []);
      setPagination(res.data?.pagination || { page, limit: 15, total: 0, totalPages: 1 });
    } catch (err) {
      setError(err.message || 'Failed to load audit logs.');
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadLogs(1, filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleApplyFilters = (e) => {
    e.preventDefault();
    loadLogs(1, filters);
  };

  const handleReset = () => {
    const empty = { actorId: '', action: '', outcome: '', from: '', to: '' };
    setFilters(empty);
    loadLogs(1, empty);
  };

  const handleVerify = async () => {
    setVerifying(true);
    setError('');
    try {
      const res = await API.verifyAuditLogs();
      setVerification(res.data);
    } catch (err) {
      setError(err.message || 'Failed to verify hash chain.');
      setVerification(null);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="haldi-card p-6 lg:p-8">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="flex items-start gap-3.5">
            <div className="bg-gradient-leaf p-3 rounded-2xl shadow-soft flex-shrink-0">
              <ScrollText className="text-white" size={24} />
            </div>
            <div>
              <h2 className="font-display text-2xl font-semibold text-cream-foreground">
                Audit Logs
              </h2>
              <p className="text-sm text-muted mt-0.5">
                Append-only, SHA-256 hash-chained operational and security history.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleVerify}
              disabled={verifying}
              className="haldi-btn-saffron"
            >
              {verifying ? <RefreshCw size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
              Verify Hash Chain
            </button>
            <button
              type="button"
              onClick={() => loadLogs(pagination.page, filters)}
              disabled={loading}
              className="haldi-btn-secondary"
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>
          </div>
        </div>

        {/* Honest tamper-evidence disclosure */}
        <div className="mb-6 p-3.5 rounded-xl bg-yellow-50 border border-yellow-200 text-xs text-gray-800 flex items-start gap-2.5">
          <Info size={16} className="text-saffron flex-shrink-0 mt-0.5" />
          <p>
            <strong>Tamper-Evidence Scope:</strong> Hash-chain verification detects modified, deleted,
            or out-of-order audit records at the application layer. It is not an independent guarantee
            against privileged database administrators with direct write access to MongoDB.
          </p>
        </div>

        {/* Verification banner */}
        {verification && (
          <div
            role="status"
            className={`mb-6 p-4 rounded-xl border flex items-start gap-3 ${
              verification.valid
                ? 'bg-green-50 border-green-200 text-green-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {verification.valid ? (
              <ShieldCheck size={20} className="text-green-700 flex-shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert size={20} className="text-red-700 flex-shrink-0 mt-0.5" />
            )}
            <div className="text-sm min-w-0">
              <p className="font-semibold">
                {verification.valid
                  ? `Hash chain intact — ${verification.totalChecked} record(s) verified.`
                  : `Hash chain integrity failure detected at sequence #${verification.brokenAtSequence ?? '?'}.`}
              </p>
              {verification.valid && verification.headHash && (
                <p className="text-xs font-mono mt-1 break-all text-green-800">
                  Head #{verification.headSequence}: {verification.headHash}
                </p>
              )}
              {!verification.valid && verification.reason && (
                <p className="text-xs mt-1">{verification.reason}</p>
              )}
            </div>
          </div>
        )}

        {/* Filters */}
        <form onSubmit={handleApplyFilters} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 mb-6">
          <div>
            <label htmlFor="audit-actor" className="block text-xs font-medium text-muted mb-1">Actor ID</label>
            <input
              id="audit-actor"
              type="text"
              value={filters.actorId}
              onChange={(e) => setFilters((f) => ({ ...f, actorId: e.target.value }))}
              placeholder="e.g. farmer1"
              className="haldi-input"
            />
          </div>
          <div>
            <label htmlFor="audit-action" className="block text-xs font-medium text-muted mb-1">Action</label>
            <input
              id="audit-action"
              type="text"
              value={filters.action}
              onChange={(e) => setFilters((f) => ({ ...f, action: e.target.value }))}
              placeholder="e.g. HARVEST_RECORDED"
              className="haldi-input"
            />
          </div>
          <div>
            <label htmlFor="audit-outcome" className="block text-xs font-medium text-muted mb-1">Outcome</label>
            <select
              id="audit-outcome"
              value={filters.outcome}
              onChange={(e) => setFilters((f) => ({ ...f, outcome: e.target.value }))}
              className="haldi-input"
            >
              <option value="">All</option>
              <option value="SUCCESS">Success</option>
              <option value="FAILURE">Failure</option>
              <option value="UNKNOWN">Unknown</option>
            </select>
          </div>
          <div>
            <label htmlFor="audit-from" className="block text-xs font-medium text-muted mb-1">From Date</label>
            <input
              id="audit-from"
              type="date"
              value={filters.from}
              onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))}
              className="haldi-input"
            />
          </div>
          <div>
            <label htmlFor="audit-to" className="block text-xs font-medium text-muted mb-1">To Date</label>
            <input
              id="audit-to"
              type="date"
              value={filters.to}
              onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))}
              className="haldi-input"
            />
          </div>
          <div className="flex items-end gap-2">
            <button type="submit" className="haldi-btn-primary flex-1 py-2.5">Filter</button>
            <button type="button" onClick={handleReset} className="haldi-btn-secondary py-2.5">Reset</button>
          </div>
        </form>

        {error && (
          <div role="alert" className="mb-5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        )}

        {/* Table */}
        <div className="overflow-x-auto rounded-xl border border-cream bg-white">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-yellow-50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Seq</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Time</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Actor</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Action</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Resource</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Outcome</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">TxHash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={7} className="px-4 py-3">
                      <div className="haldi-skeleton h-5 w-full" />
                    </td>
                  </tr>
                ))
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-muted">
                    No audit records match the current filters.
                  </td>
                </tr>
              ) : (
                items.map((log) => {
                  const explorerUrl = getExplorerTxUrl(log.txHash);
                  return (
                    <tr key={`${log.sequence}-${log.entryHash || ''}`} className="hover:bg-yellow-50">
                      <td className="px-4 py-3 font-mono text-xs text-muted whitespace-nowrap">#{log.sequence}</td>
                      <td className="px-4 py-3 text-xs text-gray-700 whitespace-nowrap">
                        {log.timestamp ? new Date(log.timestamp).toLocaleString() : '—'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="font-medium text-cream-foreground">{log.actorId}</span>
                        <span className="block text-xs text-muted">{log.actorRole}</span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-gray-800 whitespace-nowrap">{log.action}</td>
                      <td className="px-4 py-3 text-xs text-gray-700 max-w-xs truncate">
                        <span className="text-muted">{log.resourceType}:</span>{' '}
                        <span className="font-mono">{log.resourceId || '—'}</span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${OUTCOME_BADGES[log.outcome] || 'bg-gray-100 text-gray-700'}`}>
                          {log.outcome}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">
                        {log.txHash ? (
                          explorerUrl ? (
                            <a href={explorerUrl} target="_blank" rel="noreferrer" className="text-leaf hover:underline inline-flex items-center gap-1">
                              {log.txHash.slice(0, 10)}… <ExternalLink size={12} />
                            </a>
                          ) : (
                            <span title={log.txHash}>{log.txHash.slice(0, 10)}…</span>
                          )
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="mt-4 flex items-center justify-between text-xs text-muted">
          <span>
            Showing {items.length} of {pagination.total} record{pagination.total !== 1 ? 's' : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || pagination.page <= 1}
              onClick={() => loadLogs(pagination.page - 1, filters)}
              className="haldi-btn-secondary py-1.5 px-2.5"
              aria-label="Previous page"
            >
              <ChevronLeft size={16} />
            </button>
            <span className="font-medium text-cream-foreground px-2">
              Page {pagination.page} / {pagination.totalPages || 1}
            </span>
            <button
              type="button"
              disabled={loading || pagination.page >= (pagination.totalPages || 1)}
              onClick={() => loadLogs(pagination.page + 1, filters)}
              className="haldi-btn-secondary py-1.5 px-2.5"
              aria-label="Next page"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AuditLogViewer;
