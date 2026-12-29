import React, { useState } from 'react';
import {
  User,
  Lock,
  Eye,
  EyeOff,
  ArrowLeft,
  AlertCircle,
  Sprout,
  Factory,
  Truck,
  Package,
  Store,
} from 'lucide-react';

// Static Tailwind class maps — distinct visual personality per supply-chain role
const STAGE_STYLES = {
  farmer: {
    icon: Sprout,
    cardBg: 'bg-emerald-50 border-emerald-200 hover:border-forest',
    iconBg: 'bg-forest',
    iconText: 'text-amber-200',
    titleText: 'text-forest',
    descText: 'text-emerald-900/80',
    headerBg: 'bg-gradient-leaf',
    submitBtn: 'bg-gradient-leaf hover:opacity-95 focus:ring-emerald-300',
  },
  processing: {
    icon: Factory,
    cardBg: 'bg-amber-50 border-amber-200 hover:border-saffron',
    iconBg: 'bg-gradient-saffron',
    iconText: 'text-white',
    titleText: 'text-saffron-deep',
    descText: 'text-amber-900/80',
    headerBg: 'bg-gradient-saffron',
    submitBtn: 'bg-gradient-saffron hover:opacity-95 focus:ring-amber-300',
  },
  distributor: {
    icon: Truck,
    cardBg: 'bg-orange-50 border-orange-200 hover:border-orange-500',
    iconBg: 'bg-orange-700',
    iconText: 'text-amber-100',
    titleText: 'text-orange-950',
    descText: 'text-orange-900/80',
    headerBg: 'bg-orange-800',
    submitBtn: 'bg-orange-700 hover:bg-orange-800 focus:ring-orange-300',
  },
  supplier: {
    icon: Package,
    cardBg: 'bg-yellow-50 border-yellow-200 hover:border-amber-600',
    iconBg: 'bg-amber-700',
    iconText: 'text-yellow-100',
    titleText: 'text-earth',
    descText: 'text-amber-950/80',
    headerBg: 'bg-amber-700',
    submitBtn: 'bg-amber-700 hover:bg-amber-800 focus:ring-amber-300',
  },
  shopkeeper: {
    icon: Store,
    cardBg: 'bg-stone-50 border-stone-300 hover:border-earth',
    iconBg: 'bg-earth',
    iconText: 'text-amber-300',
    titleText: 'text-earth',
    descText: 'text-stone-700',
    headerBg: 'bg-earth',
    submitBtn: 'bg-earth hover:opacity-95 focus:ring-amber-300',
  },
};

const STAGES = [
  { id: 'farmer', name: 'Farmer', description: 'Harvest origin & locked GPS' },
  { id: 'processing', name: 'Processing', description: 'Lab quality & QR labels' },
  { id: 'distributor', name: 'Distributor', description: 'Box dispatch & handoffs' },
  { id: 'supplier', name: 'Supplier', description: 'Wholesale store supply' },
  { id: 'shopkeeper', name: 'Shopkeeper', description: 'Retail stock & sales' },
];

const StageLogin = ({ onLogin, onBack, isLoading, showBackButton = true, onStageChange }) => {
  const [selectedStage, setSelectedStage] = useState(null);
  const [formData, setFormData] = useState({ username: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');

  const handleInputChange = (e) => {
    setFormData((prev) => ({ ...prev, [e.target.name]: e.target.value }));
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!formData.username.trim() || !formData.password) {
      setError('Please fill in all fields.');
      return;
    }

    try {
      await onLogin({
        username: formData.username.trim(),
        password: formData.password,
        stage: selectedStage.id,
      });
    } catch (err) {
      setError(err.message || 'Login failed');
    }
  };

  const handleStageSelect = (stage) => {
    setSelectedStage(stage);
    if (onStageChange) onStageChange(stage ? stage.id : null);
    setFormData({ username: '', password: '' });
    setShowPassword(false);
    setError('');
  };

  if (!selectedStage) {
    return (
      <div className="p-6 sm:p-8">
        <div className="text-center mb-7">
          <div className="bg-gradient-forest p-4 rounded-2xl w-16 h-16 mx-auto mb-4 flex items-center justify-center shadow-forest">
            <Sprout className="text-amber-300" size={30} />
          </div>
          <h2 className="font-display text-3xl font-semibold text-earth mb-1.5">
            Select Your Stage
          </h2>
          <p className="text-sm text-muted">
            Choose your role in the supply chain to enter your workspace.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {STAGES.map((stage) => {
            const style = STAGE_STYLES[stage.id];
            const RoleIcon = style.icon;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => handleStageSelect(stage)}
                className={`${style.cardBg} p-4 sm:p-5 rounded-2xl border-2 transition-all duration-200 group text-left flex items-center gap-3.5 hover:-translate-y-0.5 hover:shadow-soft focus:outline-none focus:ring-2 focus:ring-saffron`}
              >
                <div className={`${style.iconBg} p-3 rounded-xl flex-shrink-0 transition-transform duration-200 group-hover:scale-105`}>
                  <RoleIcon className={style.iconText} size={22} />
                </div>
                <div className="min-w-0">
                  <h3 className={`font-display text-lg font-semibold ${style.titleText} leading-tight`}>
                    {stage.name}
                  </h3>
                  <p className={`${style.descText} text-xs mt-0.5`}>{stage.description}</p>
                </div>
              </button>
            );
          })}
        </div>

        {showBackButton && onBack && (
          <div className="mt-7 text-center">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-2 text-sm text-muted hover:text-forest transition-colors"
            >
              <ArrowLeft size={18} />
              Back to Admin Panel
            </button>
          </div>
        )}
      </div>
    );
  }

  const activeStyle = STAGE_STYLES[selectedStage.id] || STAGE_STYLES.farmer;
  const ActiveIcon = activeStyle.icon;

  return (
    <div className="p-6 sm:p-8 animate-fade-up">
      <div className="text-center mb-7">
        <div className={`${activeStyle.headerBg} p-4 rounded-2xl w-16 h-16 mx-auto mb-4 flex items-center justify-center shadow-soft`}>
          <ActiveIcon className="text-white" size={28} />
        </div>
        <h2 className="font-display text-2xl sm:text-3xl font-semibold text-earth mb-1">
          {selectedStage.name} Login
        </h2>
        <p className="text-sm text-muted">{selectedStage.description}</p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div>
          <label htmlFor="stage-username" className="block text-sm font-medium text-earth mb-1.5">
            Username
          </label>
          <div className="relative">
            <User className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" size={18} />
            <input
              id="stage-username"
              type="text"
              name="username"
              value={formData.username}
              onChange={handleInputChange}
              autoComplete="username"
              className="haldi-input pl-10 py-3"
              placeholder="Enter username"
              required
            />
          </div>
        </div>

        <div>
          <label htmlFor="stage-password" className="block text-sm font-medium text-earth mb-1.5">
            Password
          </label>
          <div className="relative">
            <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" size={18} />
            <input
              id="stage-password"
              type={showPassword ? 'text' : 'password'}
              name="password"
              value={formData.password}
              onChange={handleInputChange}
              autoComplete="current-password"
              className="haldi-input pl-10 pr-12 py-3"
              placeholder="Enter password"
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-earth"
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-start gap-2">
            <AlertCircle size={17} className="flex-shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={isLoading}
          className={`w-full py-3 rounded-xl font-semibold text-white shadow-soft transition-all focus:outline-none focus:ring-2 disabled:opacity-50 ${activeStyle.submitBtn}`}
        >
          {isLoading ? 'Signing in…' : `Login as ${selectedStage.name}`}
        </button>
      </form>

      <div className="mt-6 text-center">
        <button
          type="button"
          onClick={() => handleStageSelect(null)}
          className="inline-flex items-center gap-1.5 text-sm text-forest font-medium hover:text-saffron transition-colors"
        >
          <ArrowLeft size={16} />
          Choose a different stage
        </button>
      </div>
    </div>
  );
};

export default StageLogin;
