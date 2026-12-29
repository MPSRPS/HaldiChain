import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Filter,
  RefreshCw,
  ShoppingBag,
  Search,
  Download,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
} from 'lucide-react';
import { useStageAuth } from '../context/StageAuthContext';
import { API } from '../config/api';
import { createOperationKeyManager, isUnknownTxError, getExplorerTxUrl } from '../utils/idempotency';
import TransactionFeedback from './TransactionFeedback';

const PAGE_SIZE = 10;

/**
 * Safely escape a CSV cell and neutralize spreadsheet formula injection
 * (=, +, -, @, tab, CR prefixes are prefixed with a leading single quote).
 */
export function escapeCsvCell(value) {
  let str = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildPacketsCsv(packets, batchId) {
  const header = ['batch_id', 'packet_id', 'stage', 'sale_status', 'sold_at', 'sold_tx_hash'];
  const lines = [header.join(',')];
  for (const p of packets) {
    lines.push(
      [
        escapeCsvCell(batchId),
        escapeCsvCell(p.packet_id),
        escapeCsvCell(p.current_stage || 'shopkeeper'),
        escapeCsvCell(p.is_sold ? 'sold' : 'unsold'),
        escapeCsvCell(p.sold_at || ''),
        escapeCsvCell(p.sold_tx_hash || ''),
      ].join(',')
    );
  }
  return lines.join('\r\n');
}

function StatusPill({ isSold }) {
  if (isSold) {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-800 border border-red-200">
        Sold
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-green-100 text-green-800 border border-green-200">
      Unsold
    </span>
  );
}

const ShopkeeperPackets = ({ onBack }) => {
  const { stageUser } = useStageAuth();
  const shopkeeperId = useMemo(
    () => stageUser?.username || stageUser?.id || '',
    [stageUser?.username, stageUser?.id]
  );

  const [batches, setBatches] = useState([]);
  const [selectedBatch, setSelectedBatch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // all | unsold | sold
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);

  const [loadingBatches, setLoadingBatches] = useState(false);
  const [loadingPackets, setLoadingPackets] = useState(false);
  const [markingSold, setMarkingSold] = useState({});
  const [confirmPacketId, setConfirmPacketId] = useState(null);

  const [txFeedback, setTxFeedback] = useState(null);
  const [counts, setCounts] = useState({ total: 0, sold: 0, unsold: 0 });
  const [packets, setPackets] = useState([]);
  const [source, setSource] = useState(null);
  const opKeysRef = useRef(createOperationKeyManager());

  const loadBatches = async () => {
    setLoadingBatches(true);
    try {
      const res = await API.getAllBatches();
      setBatches(res.data?.batches || []);
    } catch (e) {
      setTxFeedback({ txState: null, message: e.message || 'Failed to load batches.' });
      setBatches([]);
    } finally {
      setLoadingBatches(false);
    }
  };

  const loadPackets = async ({ batchId, status } = {}) => {
    const b = batchId ?? selectedBatch;
    if (!b) return;
    setLoadingPackets(true);
    try {
      const res = await API.getShopkeeperBatchPackets(b, status ?? statusFilter);
      setPackets(res.data?.packets || []);
      setCounts(res.data?.counts || { total: 0, sold: 0, unsold: 0 });
      setSource(res.data?.source || null);
      setPage(1);
    } catch (e) {
      setTxFeedback({ txState: null, message: e.message || 'Failed to load packets.' });
      setPackets([]);
      setCounts({ total: 0, sold: 0, unsold: 0 });
      setSource(null);
    } finally {
      setLoadingPackets(false);
    }
  };

  useEffect(() => {
    loadBatches();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (selectedBatch) loadPackets({ batchId: selectedBatch, status: statusFilter });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBatch, statusFilter]);

  const filteredPackets = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return packets;
    return packets.filter((p) => String(p.packet_id || '').toLowerCase().includes(q));
  }, [packets, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredPackets.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedPackets = useMemo(
    () => filteredPackets.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredPackets, safePage]
  );

  const handleExportCsv = () => {
    if (!selectedBatch || filteredPackets.length === 0) return;
    const csv = buildPacketsCsv(filteredPackets, selectedBatch);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `haldichain-inventory-${selectedBatch}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const executeMarkSold = async (packet_id) => {
    setConfirmPacketId(null);
    if (!selectedBatch || !packet_id || markingSold[packet_id]) return;

    const opName = `mark-sold:${packet_id}`;
    const idempotencyKey = opKeysRef.current.getKey(opName, { packet_id, shopkeeper_id: shopkeeperId });
    setMarkingSold((m) => ({ ...m, [packet_id]: true }));
    setTxFeedback({ txState: 'SUBMITTED', message: `Submitting sale for packet ${packet_id}...` });

    try {
      const res = await API.markPacketSold(packet_id, shopkeeperId, { idempotencyKey });
      opKeysRef.current.markResolved(opName);
      setTxFeedback({
        txState: 'CONFIRMED',
        message: res.data?.message || `Packet ${packet_id} marked as sold.`,
        txHash: res.data?.txHash || null,
        blockNumber: res.data?.blockNumber ?? null,
        dbSynced: res.data?.dbSynced !== false,
        dbWarning: res.data?.warning || '',
      });

      setPackets((prev) =>
        prev.map((p) =>
          p.packet_id === packet_id
            ? {
                ...p,
                is_sold: true,
                sold_tx_hash: res.data?.txHash || p.sold_tx_hash,
                sold_at: res.data?.sold_at || p.sold_at,
              }
            : p
        )
      );
      if (res.data?.counts) setCounts(res.data.counts);
    } catch (e) {
      if (isUnknownTxError(e)) {
        opKeysRef.current.markUnknown(opName);
        setTxFeedback({
          txState: 'UNKNOWN',
          message: e.message || 'Sale transaction outcome is unknown.',
          txHash: e.txHash || null,
          idempotencyKeyPreserved: true,
        });
      } else {
        if (e.txState === 'NOT_SUBMITTED' || [400, 403, 404, 409].includes(e.status)) {
          opKeysRef.current.markResolved(opName);
        }
        setTxFeedback({
          txState: e.txState === 'REVERTED' ? 'REVERTED' : null,
          message: e.message || 'Failed to mark packet as sold.',
          txHash: e.txHash || null,
          blockNumber: e.blockNumber ?? null,
        });
      }
    } finally {
      setMarkingSold((m) => ({ ...m, [packet_id]: false }));
      await loadPackets({ batchId: selectedBatch, status: statusFilter });
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6">
      <div className="haldi-card p-6 lg:p-8 space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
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
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-cream-foreground">
              Retail Packets Inventory
            </h1>
            <p className="text-sm text-muted mt-0.5">
              Search packets, inspect on-chain sale receipts, export CSV, and mark sold (irreversible).
            </p>
          </div>

          <div className="flex items-center gap-2.5 bg-green-50 border border-green-200 px-4 py-2.5 rounded-xl self-start sm:self-auto">
            <ShoppingBag className="text-leaf" size={18} />
            <div className="leading-tight">
              <p className="text-xs text-muted">Shopkeeper</p>
              <p className="text-sm font-semibold text-leaf">{shopkeeperId || '—'}</p>
            </div>
          </div>
        </div>

        {txFeedback && (
          <TransactionFeedback
            txState={txFeedback.txState}
            message={txFeedback.message}
            txHash={txFeedback.txHash}
            blockNumber={txFeedback.blockNumber}
            dbSynced={txFeedback.dbSynced}
            dbWarning={txFeedback.dbWarning}
            idempotencyKeyPreserved={txFeedback.idempotencyKeyPreserved}
          />
        )}

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Controls */}
          <div className="lg:col-span-1 space-y-4">
            <div className="bg-white border border-cream rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-cream-foreground">Batch Selection</h2>
                <button
                  type="button"
                  onClick={loadBatches}
                  disabled={loadingBatches}
                  className="haldi-btn-secondary py-1 px-2.5 text-xs"
                >
                  <RefreshCw size={14} className={loadingBatches ? 'animate-spin' : ''} />
                  Refresh
                </button>
              </div>

              <div>
                <label htmlFor="shop-batch" className="block text-xs font-medium text-muted mb-1">
                  Select Batch ID
                </label>
                <select
                  id="shop-batch"
                  className="haldi-input"
                  value={selectedBatch}
                  onChange={(e) => setSelectedBatch(e.target.value)}
                  disabled={loadingBatches}
                >
                  <option value="">
                    {loadingBatches ? 'Loading...' : batches.length ? 'Select Batch' : 'No batches found'}
                  </option>
                  {batches.map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-2.5">
                  <p className="text-xs text-muted">Total</p>
                  <p className="font-display text-lg font-semibold">{counts.total}</p>
                </div>
                <div className="bg-green-50 border border-green-200 rounded-xl p-2.5">
                  <p className="text-xs text-green-800">Unsold</p>
                  <p className="font-display text-lg font-semibold text-green-800">{counts.unsold}</p>
                </div>
                <div className="bg-red-50 border border-red-200 rounded-xl p-2.5">
                  <p className="text-xs text-red-800">Sold</p>
                  <p className="font-display text-lg font-semibold text-red-800">{counts.sold}</p>
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-800 mb-2">
                  <Filter size={14} /> Sale Status
                </div>
                <div className="flex gap-1.5 flex-wrap">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'unsold', label: 'Unsold' },
                    { id: 'sold', label: 'Sold' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStatusFilter(f.id)}
                      className={statusFilter === f.id ? 'haldi-btn-primary py-1.5 px-3 text-xs' : 'haldi-btn-secondary py-1.5 px-3 text-xs'}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {source && (
                <p className="text-xs text-muted">
                  Data source: <strong>{source === 'indexed' ? 'Indexed' : 'Chain fallback'}</strong>
                </p>
              )}
            </div>
          </div>

          {/* Inventory table */}
          <div className="lg:col-span-3 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search size={15} className="text-muted absolute left-3 top-1/2 transform -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
                  placeholder="Search packet ID..."
                  aria-label="Search packets by ID"
                  className="haldi-input pl-9"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={!selectedBatch || filteredPackets.length === 0}
                  className="haldi-btn-secondary py-2 px-3.5 text-xs"
                >
                  <Download size={15} /> Export CSV
                </button>
                <button
                  type="button"
                  onClick={() => loadPackets({ batchId: selectedBatch, status: statusFilter })}
                  disabled={!selectedBatch || loadingPackets}
                  className="haldi-btn-secondary py-2 px-3.5 text-xs"
                >
                  <RefreshCw size={15} className={loadingPackets ? 'animate-spin' : ''} /> Refresh
                </button>
              </div>
            </div>

            {!selectedBatch ? (
              <div className="bg-white border border-cream rounded-2xl p-10 text-center text-sm text-muted">
                Select a batch from the left to load retail packet inventory.
              </div>
            ) : loadingPackets ? (
              <div className="space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="haldi-skeleton h-16 w-full" />
                ))}
              </div>
            ) : paginatedPackets.length === 0 ? (
              <div className="bg-white border border-cream rounded-2xl p-10 text-center text-sm text-muted">
                No packets found for this batch and filter.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-cream bg-white">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <thead className="bg-yellow-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Packet ID</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Stage</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Status</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Sold At</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700 uppercase">Sale Tx</th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-gray-700 uppercase">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {paginatedPackets.map((p) => {
                      const isSold = Boolean(p.is_sold);
                      const isBusy = Boolean(markingSold[p.packet_id]);
                      const explorerUrl = getExplorerTxUrl(p.sold_tx_hash);
                      return (
                        <tr key={p.packet_id} className="hover:bg-yellow-50">
                          <td className="px-4 py-3 font-mono text-xs font-semibold text-gray-900 break-all">
                            {p.packet_id}
                          </td>
                          <td className="px-4 py-3 text-xs capitalize text-gray-700 whitespace-nowrap">
                            {p.current_stage || 'shopkeeper'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <StatusPill isSold={isSold} />
                          </td>
                          <td className="px-4 py-3 text-xs text-gray-700 whitespace-nowrap">
                            {isSold && p.sold_at ? new Date(p.sold_at).toLocaleString() : '—'}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">
                            {isSold && p.sold_tx_hash ? (
                              explorerUrl ? (
                                <a
                                  href={explorerUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-leaf hover:underline inline-flex items-center gap-1"
                                >
                                  {p.sold_tx_hash.slice(0, 10)}… <ExternalLink size={12} />
                                </a>
                              ) : (
                                <span title={p.sold_tx_hash}>{p.sold_tx_hash.slice(0, 10)}…</span>
                              )
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            {isSold ? (
                              <button
                                type="button"
                                disabled
                                className="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-500 border border-gray-200 text-xs font-medium cursor-not-allowed"
                                title="This packet is permanently marked as sold."
                              >
                                Sold (locked)
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmPacketId(p.packet_id)}
                                disabled={isBusy || !shopkeeperId}
                                className="haldi-btn-danger py-1.5 px-3 text-xs"
                              >
                                {isBusy ? 'Marking…' : 'Mark Sold'}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination */}
            {filteredPackets.length > 0 && (
              <div className="flex items-center justify-between text-xs text-muted">
                <span>
                  Showing {paginatedPackets.length} of {filteredPackets.length} packet{filteredPackets.length !== 1 ? 's' : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    aria-label="Previous page"
                    className="haldi-btn-secondary py-1 px-2"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <span className="font-medium text-cream-foreground px-1">
                    Page {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    aria-label="Next page"
                    className="haldi-btn-secondary py-1 px-2"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Accessible Mark Sold Confirmation Modal */}
      {confirmPacketId && (
        <div
          className="fixed inset-0 z-50 bg-black bg-opacity-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-sold-title"
        >
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="bg-red-100 text-red-700 p-2.5 rounded-xl flex-shrink-0">
                <AlertTriangle size={22} />
              </div>
              <div>
                <h3 id="confirm-sold-title" className="font-display text-xl font-semibold text-cream-foreground">
                  Confirm Irreversible Sale
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  This blockchain transaction cannot be undone or reversed.
                </p>
              </div>
            </div>
            <p className="text-sm text-gray-700">
              Are you sure you want to permanently mark this packet as <strong>SOLD</strong>? Once
              recorded on-chain, future consumers scanning this QR code will see a &ldquo;Sold&rdquo;
              warning with the sale timestamp.
            </p>
            <p className="font-mono text-xs bg-yellow-50 border border-yellow-200 rounded-lg p-3 break-all text-gray-900">
              {confirmPacketId}
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmPacketId(null)}
                className="haldi-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeMarkSold(confirmPacketId)}
                className="haldi-btn-danger"
              >
                Confirm Mark Sold
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ShopkeeperPackets;
