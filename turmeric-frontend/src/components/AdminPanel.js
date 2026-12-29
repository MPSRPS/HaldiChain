import React, { useState, useEffect } from 'react';
import {
  Plus,
  Users,
  Eye,
  EyeOff,
  Trash2,
  Shield,
  CheckCircle,
  XCircle,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { API } from '../config/api';

// Static class maps so styles never break under Tailwind build-time purging
const STAGE_META = {
  farmer: { name: 'Farmer', badgeBg: 'bg-green-100', badgeText: 'text-green-800', iconText: 'text-green-700' },
  processing: { name: 'Processing', badgeBg: 'bg-blue-100', badgeText: 'text-blue-800', iconText: 'text-blue-700' },
  distributor: { name: 'Distributor', badgeBg: 'bg-purple-100', badgeText: 'text-purple-800', iconText: 'text-purple-700' },
  supplier: { name: 'Supplier', badgeBg: 'bg-yellow-100', badgeText: 'text-yellow-800', iconText: 'text-yellow-700' },
  shopkeeper: { name: 'Shopkeeper', badgeBg: 'bg-red-100', badgeText: 'text-red-800', iconText: 'text-red-700' },
};

const STAGES = Object.entries(STAGE_META).map(([id, meta]) => ({ id, ...meta }));
const ETH_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

const AdminPanel = () => {
  const [stageUsers, setStageUsers] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [stageFilter, setStageFilter] = useState('all');
  const [formData, setFormData] = useState({
    username: '',
    password: '',
    stage: 'farmer',
    walletAddress: '',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    fetchStageUsers();
  }, []);

  const fetchStageUsers = async () => {
    setLoadingList(true);
    try {
      const response = await API.getStageUsers();
      setStageUsers(response.data?.stageUsers || []);
    } catch (err) {
      setError(err.message || 'Failed to load stage users.');
    } finally {
      setLoadingList(false);
    }
  };

  const handleInputChange = (e) => {
    setFormData((prev) => ({ ...prev, [e.target.name]: e.target.value }));
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    const username = formData.username.trim();
    const walletAddress = formData.walletAddress.trim();

    if (!username || username.length < 3) {
      setError('Username must be at least 3 characters.');
      return;
    }
    if (!formData.password || formData.password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (walletAddress && !ETH_ADDRESS_REGEX.test(walletAddress)) {
      setError('Optional wallet address must be a valid 42-character Ethereum address (0x...).');
      return;
    }

    const payload = {
      username,
      password: formData.password,
      stage: formData.stage,
      ...(walletAddress ? { walletAddress } : {}),
    };

    setLoading(true);
    try {
      const res = await API.createStageUser(payload);
      setSuccess(res.data?.message || 'Stage user created successfully!');
      setFormData({ username: '', password: '', stage: 'farmer', walletAddress: '' });
      setShowCreateForm(false);
      await fetchStageUsers();
    } catch (err) {
      setError(err.message || 'Failed to create stage user.');
    } finally {
      setLoading(false);
    }
  };

  const toggleUserStatus = async (userId, currentStatus) => {
    setError('');
    setSuccess('');
    try {
      await API.updateStageUserStatus(userId, !currentStatus);
      setSuccess(`Account ${currentStatus ? 'deactivated' : 'activated'} successfully.`);
      await fetchStageUsers();
    } catch (err) {
      setError(err.message || 'Failed to update user status.');
    }
  };

  const deleteUser = async (userId, username) => {
    if (!window.confirm(`Delete stage user "${username}"? This cannot be undone.`)) return;
    setError('');
    setSuccess('');
    try {
      await API.deleteStageUser(userId);
      setSuccess(`Stage user "${username}" deleted.`);
      await fetchStageUsers();
    } catch (err) {
      setError(err.message || 'Failed to delete user.');
    }
  };

  const filteredUsers =
    stageFilter === 'all' ? stageUsers : stageUsers.filter((u) => u.stage === stageFilter);

  return (
    <div className="space-y-6">
      <div className="haldi-card p-6 lg:p-8">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="flex items-start gap-3.5">
            <div className="bg-gradient-leaf p-3 rounded-2xl shadow-soft flex-shrink-0">
              <Shield className="text-white" size={24} />
            </div>
            <div>
              <h2 className="font-display text-2xl font-semibold text-cream-foreground">
                Stage User Management
              </h2>
              <p className="text-sm text-muted mt-0.5">
                Create and govern operator accounts for each stage of the turmeric supply chain.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={fetchStageUsers}
              disabled={loadingList}
              className="haldi-btn-secondary"
            >
              <RefreshCw size={16} className={loadingList ? 'animate-spin' : ''} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => { setError(''); setSuccess(''); setShowCreateForm(true); }}
              className="haldi-btn-primary"
            >
              <Plus size={18} />
              Create Stage User
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="mb-5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center gap-2">
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div role="status" className="mb-5 p-4 rounded-xl bg-green-50 border border-green-200 text-green-800 text-sm flex items-center gap-2">
            <CheckCircle size={18} />
            <span>{success}</span>
          </div>
        )}

        {/* Stage filter pills */}
        <div className="flex flex-wrap gap-2 mb-6">
          <button
            type="button"
            onClick={() => setStageFilter('all')}
            className={stageFilter === 'all' ? 'haldi-btn-saffron py-1.5 px-3 text-xs' : 'haldi-btn-secondary py-1.5 px-3 text-xs'}
          >
            All ({stageUsers.length})
          </button>
          {STAGES.map((s) => {
            const count = stageUsers.filter((u) => u.stage === s.id).length;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setStageFilter(s.id)}
                className={stageFilter === s.id ? 'haldi-btn-saffron py-1.5 px-3 text-xs' : 'haldi-btn-secondary py-1.5 px-3 text-xs'}
              >
                {s.name} ({count})
              </button>
            );
          })}
        </div>

        {/* Users List */}
        {loadingList ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="haldi-skeleton h-20 w-full" />
            ))}
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="text-center py-12 rounded-2xl border border-cream bg-white">
            <Users className="mx-auto text-gray-400" size={40} />
            <h3 className="text-base font-semibold text-gray-700 mt-3">
              No stage users {stageFilter !== 'all' ? `for "${stageFilter}"` : 'created yet'}
            </h3>
            <p className="text-sm text-muted mt-1">
              Click &ldquo;Create Stage User&rdquo; to provision an operator account.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredUsers.map((user) => {
              const meta = STAGE_META[user.stage] || {
                name: user.stage,
                badgeBg: 'bg-gray-100',
                badgeText: 'text-gray-700',
                iconText: 'text-gray-600',
              };
              return (
                <div
                  key={user._id}
                  className="bg-white rounded-2xl p-5 border border-cream flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-center gap-4 min-w-0">
                    <div className={`${meta.badgeBg} p-3 rounded-xl flex-shrink-0`}>
                      <Users className={meta.iconText} size={20} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base font-semibold text-cream-foreground truncate">
                          {user.username}
                        </h3>
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${meta.badgeBg} ${meta.badgeText}`}>
                          {meta.name}
                        </span>
                        {!user.isActive && (
                          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-800">
                            Inactive
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted mt-1">
                        Created: {user.createdAt ? new Date(user.createdAt).toLocaleDateString() : '—'}
                        {user.createdBy?.username ? ` · By ${user.createdBy.username}` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleUserStatus(user._id, user.isActive)}
                      className={
                        user.isActive
                          ? 'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-green-100 text-green-800 hover:bg-green-200 transition-colors'
                          : 'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors'
                      }
                    >
                      {user.isActive ? <CheckCircle size={14} /> : <XCircle size={14} />}
                      {user.isActive ? 'Active' : 'Activate'}
                    </button>

                    <button
                      type="button"
                      onClick={() => deleteUser(user._id, user.username)}
                      className="haldi-btn-danger py-2 px-3 text-xs"
                    >
                      <Trash2 size={14} />
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Stage User Modal */}
      {showCreateForm && (
        <div
          className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Create stage user"
        >
          <div className="bg-white rounded-2xl shadow-2xl p-6 lg:p-8 w-full max-w-md">
            <h2 className="font-display text-2xl font-semibold text-cream-foreground mb-1">
              Create Stage User
            </h2>
            <p className="text-xs text-muted mb-5">
              Custodial signer role is verified on-chain automatically before the account is created.
            </p>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="su-stage" className="block text-sm font-medium text-gray-800 mb-1">
                  Stage
                </label>
                <select
                  id="su-stage"
                  name="stage"
                  value={formData.stage}
                  onChange={handleInputChange}
                  className="haldi-input"
                  required
                >
                  {STAGES.map((stage) => (
                    <option key={stage.id} value={stage.id}>
                      {stage.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="su-username" className="block text-sm font-medium text-gray-800 mb-1">
                  Username
                </label>
                <input
                  id="su-username"
                  type="text"
                  name="username"
                  value={formData.username}
                  onChange={handleInputChange}
                  minLength={3}
                  maxLength={50}
                  className="haldi-input"
                  placeholder="Minimum 3 characters"
                  required
                />
              </div>

              <div>
                <label htmlFor="su-password" className="block text-sm font-medium text-gray-800 mb-1">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="su-password"
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    value={formData.password}
                    onChange={handleInputChange}
                    minLength={8}
                    maxLength={128}
                    autoComplete="new-password"
                    className="haldi-input pr-10"
                    placeholder="Minimum 8 characters"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="su-wallet" className="block text-sm font-medium text-gray-800 mb-1">
                  Wallet Address <span className="text-xs text-muted">(optional)</span>
                </label>
                <input
                  id="su-wallet"
                  type="text"
                  name="walletAddress"
                  value={formData.walletAddress}
                  onChange={handleInputChange}
                  className="haldi-input font-mono"
                  placeholder="0x... (leave blank for custodial signer)"
                  spellCheck={false}
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="submit"
                  disabled={loading}
                  className="haldi-btn-primary flex-1 py-2.5"
                >
                  {loading ? 'Creating...' : 'Create User'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="haldi-btn-secondary py-2.5"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminPanel;
