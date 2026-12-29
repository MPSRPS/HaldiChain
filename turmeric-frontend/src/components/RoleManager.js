import React, { useState } from 'react';
import {
  KeyRound,
  Search,
  ShieldCheck,
  ShieldOff,
  AlertCircle,
  CheckCircle,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { API } from '../config/api';
import { getExplorerTxUrl, isUnknownTxError } from '../utils/idempotency';

const CONTRACT_ROLES = [
  { id: 'FARMER_ROLE', label: 'Farmer', description: 'Can record harvest batches on-chain' },
  { id: 'PROCESSOR_ROLE', label: 'Processor', description: 'Can record lab metrics & mint packets' },
  { id: 'DISTRIBUTOR_ROLE', label: 'Distributor', description: 'Can receive packets from processing' },
  { id: 'SUPPLIER_ROLE', label: 'Supplier', description: 'Can receive packets from distributor' },
  { id: 'SHOPKEEPER_ROLE', label: 'Shopkeeper', description: 'Can receive retail stock & mark sold' },
];

const ETH_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

const RoleManager = () => {
  const [role, setRole] = useState('FARMER_ROLE');
  const [account, setAccount] = useState('');
  const [checkResult, setCheckResult] = useState(null); // { role, account, hasRole }
  const [confirmAction, setConfirmAction] = useState(null); // 'grant' | 'revoke' | null
  const [loadingCheck, setLoadingCheck] = useState(false);
  const [loadingMutation, setLoadingMutation] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(null); // { message, txHash, blockNumber }
  const [unknownTx, setUnknownTx] = useState(null);

  const trimmedAccount = account.trim();
  const isValidAddress = ETH_ADDRESS_REGEX.test(trimmedAccount);

  const handleCheck = async (e) => {
    if (e) e.preventDefault();
    setError('');
    setSuccess(null);
    setUnknownTx(null);
    if (!isValidAddress) {
      setError('Enter a valid 42-character Ethereum address (0x...).');
      return;
    }
    setLoadingCheck(true);
    try {
      const res = await API.hasRole(role, trimmedAccount);
      setCheckResult({ role, account: trimmedAccount, hasRole: Boolean(res.data?.hasRole) });
    } catch (err) {
      setCheckResult(null);
      setError(err.message || 'Failed to inspect on-chain role.');
    } finally {
      setLoadingCheck(false);
    }
  };

  const executeMutation = async (action) => {
    setConfirmAction(null);
    setError('');
    setSuccess(null);
    setUnknownTx(null);
    if (!isValidAddress) {
      setError('Enter a valid Ethereum address (0x...).');
      return;
    }

    setLoadingMutation(true);
    try {
      const res =
        action === 'grant'
          ? await API.grantRole(role, trimmedAccount)
          : await API.revokeRole(role, trimmedAccount);

      setSuccess({
        message: res.data?.message || (action === 'grant' ? 'Role granted.' : 'Role revoked.'),
        txHash: res.data?.txHash || null,
        blockNumber: res.data?.blockNumber ?? null,
      });
      setCheckResult({ role, account: trimmedAccount, hasRole: action === 'grant' });
    } catch (err) {
      if (isUnknownTxError(err)) {
        setUnknownTx({ txHash: err.txHash || null, message: err.message });
      }
      setError(err.message || `Failed to ${action} role.`);
    } finally {
      setLoadingMutation(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="haldi-card p-6 lg:p-8">
        <div className="flex items-start gap-3.5 mb-6">
          <div className="bg-gradient-leaf p-3 rounded-2xl shadow-soft flex-shrink-0">
            <KeyRound className="text-white" size={24} />
          </div>
          <div>
            <h2 className="font-display text-2xl font-semibold text-cream-foreground">
              On-Chain Role Management
            </h2>
            <p className="text-sm text-muted mt-0.5">
              Inspect, grant, and revoke Solidity AccessControl roles on the deployed TurmericSupplyChain contract.
            </p>
          </div>
        </div>

        <form onSubmit={handleCheck} className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-4">
            <label htmlFor="role-select" className="block text-sm font-medium text-gray-800 mb-1.5">
              Contract Role
            </label>
            <select
              id="role-select"
              value={role}
              onChange={(e) => { setRole(e.target.value); setCheckResult(null); setError(''); }}
              className="haldi-input"
            >
              {CONTRACT_ROLES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} ({r.id})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-5">
            <label htmlFor="role-account" className="block text-sm font-medium text-gray-800 mb-1.5">
              Wallet Address
            </label>
            <input
              id="role-account"
              type="text"
              value={account}
              onChange={(e) => { setAccount(e.target.value); setCheckResult(null); setError(''); }}
              placeholder="0x..."
              className="haldi-input font-mono"
              spellCheck={false}
            />
          </div>

          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={loadingCheck || loadingMutation}
              className="haldi-btn-secondary w-full py-2.5"
            >
              {loadingCheck ? <RefreshCw size={16} className="animate-spin" /> : <Search size={16} />}
              Check Role
            </button>
          </div>
        </form>

        {error && (
          <div role="alert" className="mt-5 p-4 rounded-xl border border-red-200 bg-red-50 text-red-800 text-sm flex items-start gap-2.5">
            <AlertCircle size={18} className="flex-shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-medium">{error}</p>
              {unknownTx?.txHash && (
                <p className="text-xs font-mono mt-1 break-all">
                  TxHash (UNKNOWN status): {unknownTx.txHash}
                </p>
              )}
            </div>
          </div>
        )}

        {success && (
          <div role="status" className="mt-5 p-4 rounded-xl border border-green-200 bg-green-50 text-green-800 text-sm space-y-1.5">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle size={18} />
              <span>{success.message}</span>
            </div>
            {success.txHash && (
              <p className="text-xs font-mono break-all pl-6">
                Tx: {success.txHash}
                {success.blockNumber != null ? ` (block #${success.blockNumber})` : ''}
                {getExplorerTxUrl(success.txHash) && (
                  <>
                    {' '}
                    <a
                      href={getExplorerTxUrl(success.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="underline inline-flex items-center gap-1"
                    >
                      Explorer <ExternalLink size={12} />
                    </a>
                  </>
                )}
              </p>
            )}
          </div>
        )}

        {checkResult && (
          <div className="mt-6 p-5 rounded-2xl border border-cream bg-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <div
                className={`p-2.5 rounded-xl flex-shrink-0 ${
                  checkResult.hasRole ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'
                }`}
              >
                {checkResult.hasRole ? <ShieldCheck size={22} /> : <ShieldOff size={22} />}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-cream-foreground">
                  {checkResult.hasRole ? 'Role Granted' : 'Role Not Assigned'}
                </p>
                <p className="text-xs font-mono text-muted break-all mt-0.5">{checkResult.account}</p>
                <p className="text-xs text-muted mt-1">{checkResult.role}</p>
              </div>
            </div>

            <div className="flex gap-2.5 flex-shrink-0">
              <button
                type="button"
                disabled={loadingMutation || checkResult.hasRole}
                onClick={() => setConfirmAction('grant')}
                className="haldi-btn-primary"
              >
                Grant Role
              </button>
              <button
                type="button"
                disabled={loadingMutation || !checkResult.hasRole}
                onClick={() => setConfirmAction('revoke')}
                className="haldi-btn-danger"
              >
                Revoke Role
              </button>
            </div>
          </div>
        )}

        {/* Role reference table */}
        <div className="mt-8">
          <h3 className="text-sm font-semibold text-cream-foreground mb-3">Contract Roles Reference</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {CONTRACT_ROLES.map((r) => (
              <div key={r.id} className="p-4 rounded-xl bg-white border border-cream">
                <p className="text-sm font-semibold text-leaf">{r.label}</p>
                <p className="text-xs font-mono text-muted mt-0.5">{r.id}</p>
                <p className="text-xs text-gray-600 mt-1.5">{r.description}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Confirmation Dialog */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-50 bg-black bg-opacity-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm role change"
        >
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-xl font-semibold text-cream-foreground">
              {confirmAction === 'grant' ? 'Confirm Role Grant' : 'Confirm Role Revocation'}
            </h3>
            <p className="text-sm text-gray-700">
              You are about to submit an on-chain transaction to{' '}
              <strong>{confirmAction === 'grant' ? 'grant' : 'revoke'}</strong>{' '}
              <span className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">{role}</span>{' '}
              {confirmAction === 'grant' ? 'to' : 'from'}:
            </p>
            <p className="text-xs font-mono bg-yellow-50 border border-yellow-200 rounded-lg p-3 break-all text-gray-800">
              {trimmedAccount}
            </p>
            <p className="text-xs text-muted">
              This executes a real smart contract transaction and is recorded in the admin audit log.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button type="button" onClick={() => setConfirmAction(null)} className="haldi-btn-secondary">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeMutation(confirmAction)}
                className={confirmAction === 'grant' ? 'haldi-btn-primary' : 'haldi-btn-danger'}
              >
                {confirmAction === 'grant' ? 'Confirm Grant' : 'Confirm Revoke'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RoleManager;
