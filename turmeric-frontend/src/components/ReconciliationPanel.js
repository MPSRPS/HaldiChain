import React, { useState, useEffect, useCallback } from 'react';
import {
  GitCompare,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  AlertCircle,
  RotateCcw,
} from 'lucide-react';
import { API } from '../config/api';

function DiscrepancySection({ title, count, children }) {
  if (!count) return null;
  return (
    <div className="rounded-xl border border-yellow-200 bg-yellow-50 p-4 space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-semibold text-gray-900">{title}</h4>
        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-yellow-200 text-yellow-900">
          {count}
        </span>
      </div>
      <div className="text-xs text-gray-800 space-y-1.5">{children}</div>
    </div>
  );
}

const ReconciliationPanel = () => {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [rebuilding, setRebuilding] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [ackChecked, setAckChecked] = useState(false);
  const [error, setError] = useState('');
  const [rebuildNotice, setRebuildNotice] = useState('');

  // Read-only reconciliation on mount — NEVER automatically triggers rebuild
  const loadReport = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await API.getReconciliation();
      setReport(res.data);
    } catch (err) {
      setError(err.message || 'Failed to run reconciliation check.');
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleConfirmRebuild = async () => {
    if (!ackChecked) return;
    setShowConfirm(false);
    setAckChecked(false);
    setRebuilding(true);
    setError('');
    setRebuildNotice('');
    try {
      const res = await API.rebuildProjections();
      setRebuildNotice(
        res.data?.message || 'Off-chain projections rebuilt from authoritative blockchain state.'
      );
      if (res.data?.reconciliation) {
        setReport(res.data.reconciliation);
      } else {
        await loadReport();
      }
    } catch (err) {
      setError(err.message || 'Failed to rebuild projections.');
    } finally {
      setRebuilding(false);
    }
  };

  const d = report?.discrepancies || {};
  const totalDisc = report?.summary?.totalDiscrepancies ?? 0;

  return (
    <div className="space-y-6">
      <div className="haldi-card p-6 lg:p-8">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="flex items-start gap-3.5">
            <div className="bg-gradient-saffron p-3 rounded-2xl shadow-soft flex-shrink-0">
              <GitCompare className="text-white" size={24} />
            </div>
            <div>
              <h2 className="font-display text-2xl font-semibold text-cream-foreground">
                Chain vs. Database Reconciliation
              </h2>
              <p className="text-sm text-muted mt-0.5">
                Compare off-chain MongoDB projections against live authoritative smart-contract state.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={loadReport}
              disabled={loading || rebuilding}
              className="haldi-btn-secondary"
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
              Run Check
            </button>
            <button
              type="button"
              onClick={() => { setAckChecked(false); setShowConfirm(true); }}
              disabled={rebuilding}
              className="haldi-btn-saffron"
            >
              <RotateCcw size={16} className={rebuilding ? 'animate-spin' : ''} />
              Rebuild Projections
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="mb-5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        )}

        {rebuildNotice && (
          <div role="status" className="mb-5 p-4 rounded-xl bg-green-50 border border-green-200 text-green-800 text-sm flex items-center gap-2">
            <CheckCircle2 size={18} />
            <span>{rebuildNotice}</span>
          </div>
        )}

        {loading ? (
          <div className="space-y-3">
            <div className="haldi-skeleton h-20 w-full" />
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="haldi-skeleton h-24 w-full" />
              ))}
            </div>
          </div>
        ) : report ? (
          <div className="space-y-6">
            {/* Parity banner */}
            <div
              className={`p-5 rounded-2xl border flex items-start gap-3.5 ${
                report.inSync
                  ? 'bg-green-50 border-green-200 text-green-900'
                  : 'bg-yellow-50 border-yellow-300 text-gray-900'
              }`}
            >
              {report.inSync ? (
                <CheckCircle2 size={24} className="text-green-700 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle size={24} className="text-yellow-700 flex-shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <p className="font-semibold text-base">
                  {report.inSync
                    ? 'Database projections match authoritative blockchain state.'
                    : `Drift detected: ${totalDisc} discrepanc${totalDisc === 1 ? 'y' : 'ies'} found.`}
                </p>
                {report.error && <p className="text-sm text-red-700 mt-1">{report.error}</p>}
                <p className="text-xs text-muted mt-1">
                  {report.checkedAt ? `Checked ${new Date(report.checkedAt).toLocaleString()} · ` : ''}
                  {report.cursor ? `Cursor block #${report.cursor.lastBlock} (${report.cursor.status})` : 'No active sync cursor'}
                </p>
              </div>
            </div>

            {/* Summary KPIs */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-white border border-cream">
                <p className="text-xs text-muted uppercase">Batches On-Chain</p>
                <p className="font-display text-2xl font-semibold mt-1">{report.summary?.totalBatchesOnChain ?? 0}</p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-cream">
                <p className="text-xs text-muted uppercase">Packets On-Chain</p>
                <p className="font-display text-2xl font-semibold mt-1">{report.summary?.totalPacketsOnChain ?? 0}</p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-cream">
                <p className="text-xs text-muted uppercase">Indexed Events</p>
                <p className="font-display text-2xl font-semibold mt-1">{report.summary?.totalIndexedEvents ?? 0}</p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-cream">
                <p className="text-xs text-muted uppercase">Discrepancies</p>
                <p className={`font-display text-2xl font-semibold mt-1 ${totalDisc > 0 ? 'text-paprika' : 'text-leaf'}`}>
                  {totalDisc}
                </p>
              </div>
            </div>

            {/* Detailed discrepancies */}
            {!report.inSync && (
              <div className="space-y-3">
                <DiscrepancySection title="Missing Harvest Projections" count={d.missingHarvestProjections?.length || 0}>
                  <p className="font-mono break-all">{(d.missingHarvestProjections || []).join(', ')}</p>
                </DiscrepancySection>
                <DiscrepancySection title="Missing Packet Projections" count={d.missingPacketProjections?.length || 0}>
                  <p className="font-mono break-all">{(d.missingPacketProjections || []).join(', ')}</p>
                </DiscrepancySection>
                <DiscrepancySection title="Stale Batch Stock" count={d.staleBatchStock?.length || 0}>
                  {(d.staleBatchStock || []).map((s, i) => (
                    <div key={i} className="font-mono bg-white border border-yellow-200 rounded-lg p-2">
                      [{s.source}] Batch {s.batchId}: chain used={s.chain?.usedGm}g / avail={s.chain?.availableGm}g vs DB used={s.db?.usedGm}g / avail={s.db?.availableGm}g
                    </div>
                  ))}
                </DiscrepancySection>
                <DiscrepancySection title="Processing Mismatches" count={d.processingMismatches?.length || 0}>
                  {(d.processingMismatches || []).map((m, i) => (
                    <div key={i} className="font-mono bg-white border border-yellow-200 rounded-lg p-2">
                      Batch {m.batchId}: {JSON.stringify(m)}
                    </div>
                  ))}
                </DiscrepancySection>
                <DiscrepancySection title="Stage Mismatches" count={d.stageMismatches?.length || 0}>
                  {(d.stageMismatches || []).map((m, i) => (
                    <div key={i} className="font-mono bg-white border border-yellow-200 rounded-lg p-2">
                      {m.packetId}: chain="{m.chainStage}" vs DB="{m.dbStage}"
                    </div>
                  ))}
                </DiscrepancySection>
                <DiscrepancySection title="Sale Status Mismatches" count={d.saleStatusMismatches?.length || 0}>
                  {(d.saleStatusMismatches || []).map((m, i) => (
                    <div key={i} className="font-mono bg-white border border-yellow-200 rounded-lg p-2">
                      {m.packetId}: chain sold={String(m.chainSold)} vs DB sold={String(m.dbSold)}
                    </div>
                  ))}
                </DiscrepancySection>
                <DiscrepancySection title="Missing Transaction Metadata" count={d.missingTxMetadata?.length || 0}>
                  {(d.missingTxMetadata || []).map((m, i) => (
                    <div key={i} className="font-mono bg-white border border-yellow-200 rounded-lg p-2">
                      {m.type} {m.id}: missing {m.field}
                    </div>
                  ))}
                </DiscrepancySection>
                <DiscrepancySection title="Duplicate Indexed Events" count={d.duplicateEvents?.length || 0}>
                  {(d.duplicateEvents || []).map((m, i) => (
                    <div key={i} className="font-mono bg-white border border-yellow-200 rounded-lg p-2">
                      {m.eventName} {m.txHash}#{m.logIndex}
                    </div>
                  ))}
                </DiscrepancySection>
              </div>
            )}
          </div>
        ) : (
          <div className="text-center py-10 text-muted text-sm">
            No reconciliation report available. Click &ldquo;Run Check&rdquo; to retry.
          </div>
        )}
      </div>

      {/* Explicit Rebuild Confirmation Modal */}
      {showConfirm && (
        <div
          className="fixed inset-0 z-50 bg-black bg-opacity-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm projection rebuild"
        >
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-xl font-semibold text-cream-foreground">
              Rebuild Off-Chain Projections?
            </h3>
            <p className="text-sm text-gray-700">
              This will clear and reconstruct MongoDB indexed events, harvest summaries, and packet
              projections strictly from authoritative blockchain data.
            </p>
            <ul className="text-xs text-gray-700 list-disc pl-5 space-y-1">
              <li>Blockchain state and smart-contract records are <strong>never</strong> modified.</li>
              <li>Audit logs and user accounts are <strong>not</strong> affected.</li>
              <li>This operation is safe to repeat and is recorded in the audit log.</li>
            </ul>
            <label className="flex items-start gap-2.5 text-sm text-gray-800 bg-yellow-50 border border-yellow-200 p-3 rounded-xl cursor-pointer">
              <input
                type="checkbox"
                checked={ackChecked}
                onChange={(e) => setAckChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>I understand and explicitly confirm rebuilding off-chain projections (`confirm: true`).</span>
            </label>
            <div className="flex justify-end gap-2.5 pt-2">
              <button type="button" onClick={() => setShowConfirm(false)} className="haldi-btn-secondary">
                Cancel
              </button>
              <button
                type="button"
                disabled={!ackChecked}
                onClick={handleConfirmRebuild}
                className="haldi-btn-saffron"
              >
                Confirm Rebuild
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ReconciliationPanel;
