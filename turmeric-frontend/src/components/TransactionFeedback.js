import React from 'react';
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  XCircle,
  RefreshCw,
  ExternalLink,
} from 'lucide-react';
import { getExplorerTxUrl } from '../utils/idempotency';

const STATE_CONFIG = {
  SUBMITTED: {
    label: 'Transaction Submitted',
    container: 'bg-blue-50 border-blue-200 text-blue-900',
    icon: RefreshCw,
    spin: true,
    role: 'status',
  },
  PENDING: {
    label: 'Transaction Pending Confirmation',
    container: 'bg-blue-50 border-blue-200 text-blue-900',
    icon: RefreshCw,
    spin: true,
    role: 'status',
  },
  CONFIRMED: {
    label: 'Transaction Confirmed On-Chain',
    container: 'bg-green-50 border-green-200 text-green-900',
    icon: CheckCircle2,
    spin: false,
    role: 'status',
  },
  REVERTED: {
    label: 'Transaction Reverted',
    container: 'bg-red-50 border-red-200 text-red-900',
    icon: XCircle,
    spin: false,
    role: 'alert',
  },
  UNKNOWN: {
    label: 'Transaction Outcome Unknown',
    container: 'bg-yellow-50 border-yellow-400 text-gray-900',
    icon: AlertTriangle,
    spin: false,
    role: 'alert',
  },
};

/**
 * Consistent blockchain transaction status feedback card.
 * Never shows success before a confirmed receipt exists.
 * Distinguishes confirmed chain writes whose MongoDB cache failed to sync (dbSynced === false).
 */
const TransactionFeedback = ({
  txState = null,
  message = '',
  txHash = null,
  blockNumber = null,
  dbSynced = true,
  dbWarning = '',
  network = null,
  idempotencyKeyPreserved = false,
  actions = null,
}) => {
  if (!txState && !message) return null;

  const normalizedState = txState ? String(txState).toUpperCase() : null;
  const config =
    (normalizedState && STATE_CONFIG[normalizedState]) ||
    {
      label: 'Notice',
      container: 'bg-red-50 border-red-200 text-red-800',
      icon: AlertCircle,
      spin: false,
      role: 'alert',
    };

  const Icon = config.icon;
  const explorerUrl = getExplorerTxUrl(txHash);
  const networkLabel =
    network || (process.env.REACT_APP_NETWORK_NAME || '').trim() || null;

  return (
    <div
      role={config.role}
      data-tx-state={normalizedState || 'ERROR'}
      className={`border rounded-xl p-4 space-y-2.5 ${config.container}`}
    >
      <div className="flex items-start gap-2.5">
        <Icon
          size={20}
          className={`flex-shrink-0 mt-0.5 ${config.spin ? 'animate-spin' : ''}`}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold">{config.label}</span>
            {networkLabel && (
              <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-white bg-opacity-70 border border-current">
                {networkLabel}
              </span>
            )}
          </div>
          {message && <p className="text-sm">{message}</p>}
        </div>
      </div>

      {/* On-chain receipt details tucked cleanly into a collapsible section for everyday users */}
      {(txHash || blockNumber != null) && (
        <details className="pl-7 text-xs">
          <summary className="cursor-pointer select-none font-medium underline opacity-85 hover:opacity-100">
            View verification proof
          </summary>
          <div className="mt-1.5 space-y-1">
            {txHash && (
              <p className="font-mono break-all">
                TxHash: {txHash}{' '}
                {explorerUrl && (
                  <a
                    href={explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline inline-flex items-center gap-1 ml-1 font-sans font-medium"
                  >
                    View on Explorer <ExternalLink size={12} />
                  </a>
                )}
              </p>
            )}
            {blockNumber != null && <p>Block #{blockNumber}</p>}
          </div>
        </details>
      )}

      {/* Separate DB sync warning when blockchain tx CONFIRMED but MongoDB cache failed */}
      {normalizedState === 'CONFIRMED' && dbSynced === false && (
        <div className="ml-7 p-3 rounded-lg bg-yellow-50 border border-yellow-300 text-gray-900 text-xs flex items-start gap-2">
          <AlertTriangle size={15} className="text-yellow-700 flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Database Synchronization Incomplete</p>
            <p className="mt-0.5">
              {dbWarning ||
                'Your blockchain transaction is CONFIRMED and immutable. Only the off-chain MongoDB stock cache did not finish updating. Do NOT resubmit — an admin can reconcile it from the chain.'}
            </p>
          </div>
        </div>
      )}

      {/* Idempotency lock guidance on UNKNOWN outcomes */}
      {normalizedState === 'UNKNOWN' && (
        <div className="ml-7 p-3 rounded-lg bg-white border border-yellow-300 text-gray-900 text-xs">
          <p className="font-semibold">Do not submit a duplicate transaction.</p>
          <p className="mt-0.5">
            {idempotencyKeyPreserved
              ? 'The original Idempotency-Key has been preserved so retrying this exact submission will never create a second transaction on-chain.'
              : 'Verify the transaction status on-chain before attempting a new submission.'}
          </p>
        </div>
      )}

      {actions && <div className="pl-7 pt-1">{actions}</div>}
    </div>
  );
};

export default TransactionFeedback;
