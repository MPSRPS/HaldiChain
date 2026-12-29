import React, { useState, useEffect } from 'react';
import {
  LayoutDashboard,
  Users,
  KeyRound,
  ScrollText,
  GitCompare,
  Search,
  X,
  Leaf,
  ChevronDown,
  Settings,
} from 'lucide-react';

export const ADMIN_NAV_ITEMS = [
  { id: 'dashboard', label: 'Overview', description: 'KPIs & charts', icon: LayoutDashboard, group: 'main' },
  { id: 'admin-panel', label: 'Stage Users', description: 'Team accounts', icon: Users, group: 'main' },
  { id: 'roles', label: 'On-Chain Roles', description: 'Permissions', icon: KeyRound, group: 'system' },
  { id: 'audit-logs', label: 'Audit Logs', description: 'Activity trail', icon: ScrollText, group: 'system' },
  { id: 'reconciliation', label: 'Reconciliation', description: 'Data sync check', icon: GitCompare, group: 'system' },
  { id: 'tracking', label: 'Track Packet', description: 'Check any packet', icon: Search, group: 'main' },
];

const SYSTEM_IDS = new Set(ADMIN_NAV_ITEMS.filter((i) => i.group === 'system').map((i) => i.id));

const Sidebar = ({ activeTab, setActiveTab, mobileOpen = false, onCloseMobile }) => {
  const [systemOpen, setSystemOpen] = useState(() => SYSTEM_IDS.has(activeTab));

  useEffect(() => {
    if (SYSTEM_IDS.has(activeTab)) setSystemOpen(true);
  }, [activeTab]);

  const handleSelect = (id) => {
    setActiveTab(id);
    if (onCloseMobile) onCloseMobile();
  };

  const renderItem = (item) => {
    const Icon = item.icon;
    const isActive = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => handleSelect(item.id)}
        aria-current={isActive ? 'page' : undefined}
        className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-left transition-all duration-150 ${
          isActive
            ? 'bg-gradient-saffron text-white shadow-glow'
            : 'text-amber-50/85 hover:bg-white/10 hover:text-white'
        }`}
      >
        <span
          className={`p-2 rounded-lg flex-shrink-0 transition-colors ${
            isActive ? 'bg-white/20 text-white' : 'bg-white/10 text-amber-300'
          }`}
        >
          <Icon size={17} />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold truncate">{item.label}</span>
          <span
            className={`block text-xs truncate ${
              isActive ? 'text-amber-100' : 'text-amber-100/60'
            }`}
          >
            {item.description}
          </span>
        </span>
      </button>
    );
  };

  const mainItems = ADMIN_NAV_ITEMS.filter((i) => i.group === 'main');
  const systemItems = ADMIN_NAV_ITEMS.filter((i) => i.group === 'system');

  const navContent = (
    <div className="flex flex-col h-full text-amber-50">
      <div className="flex items-center justify-between px-2 mb-6">
        <div className="flex items-center gap-2.5">
          <div className="bg-gradient-saffron p-2 rounded-xl shadow-glow">
            <Leaf className="text-white" size={18} />
          </div>
          <div>
            <p className="font-display text-lg font-semibold leading-tight text-white">
              HaldiChain
            </p>
            <p className="text-xs text-amber-200/75">Operations Console</p>
          </div>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="lg:hidden p-1.5 rounded-lg text-amber-100 hover:bg-white/10"
          >
            <X size={20} />
          </button>
        )}
      </div>

      <nav aria-label="Admin navigation" className="space-y-1.5 flex-1">
        {mainItems.map(renderItem)}

        {/* Collapsible System / Advanced tools so everyday workflows stay uncluttered */}
        <div className="pt-4 mt-4 border-t border-white/15">
          <button
            type="button"
            onClick={() => setSystemOpen((v) => !v)}
            aria-expanded={systemOpen}
            className="w-full flex items-center justify-between px-3 py-2 text-xs font-semibold uppercase tracking-wider text-amber-200/80 hover:text-white rounded-lg transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <Settings size={14} />
              System Tools
            </span>
            <ChevronDown
              size={14}
              className={`transition-transform duration-150 ${systemOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {systemOpen && (
            <div className="mt-1.5 space-y-1">
              {systemItems.map(renderItem)}
            </div>
          )}
        </div>
      </nav>

      <div className="mt-6 pt-4 border-t border-white/15 px-2 text-xs text-amber-100/70">
        <p className="font-medium text-amber-200">Verified Ledger</p>
        <p className="mt-0.5 leading-relaxed">Every supply-chain action is securely recorded and traceable.</p>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent Forest Green sidebar */}
      <aside className="hidden lg:block w-72 flex-shrink-0 p-5">
        <div className="bg-forest rounded-3xl border border-forest-deep shadow-forest p-5 sticky top-24">
          {navContent}
        </div>
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation drawer"
        >
          <div
            className="fixed inset-0 bg-earth/60 backdrop-blur-sm"
            onClick={onCloseMobile}
          />
          <aside className="relative z-10 w-72 max-w-full bg-forest h-full p-5 shadow-2xl overflow-y-auto animate-drawer-in">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
};

export default Sidebar;
