import React from 'react';
import { Link } from 'react-router-dom';
import { Leaf, Shield, LogOut, User, Menu } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const Header = ({ onToggleMobileMenu }) => {
  const { admin, logout, isAuthenticated } = useAuth();

  return (
    <header className="bg-parchment/90 backdrop-blur-md border-b border-cream sticky top-0 z-40 shadow-sm">
      <div className="max-w-7xl mx-auto px-4 lg:px-6 py-3.5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {onToggleMobileMenu && (
              <button
                type="button"
                onClick={onToggleMobileMenu}
                aria-label="Open navigation menu"
                className="lg:hidden p-2 rounded-xl border border-cream bg-white text-earth hover:bg-amber-50 transition-colors"
              >
                <Menu size={20} />
              </button>
            )}
            <Link to="/" className="flex items-center gap-2.5 min-w-0">
              <div className="bg-gradient-forest p-2 rounded-xl shadow-soft flex-shrink-0">
                <Leaf className="text-amber-300" size={22} />
              </div>
              <div className="min-w-0">
                <h1 className="font-display text-xl font-semibold text-earth leading-tight truncate">
                  HaldiChain Admin
                </h1>
                <p className="text-xs text-muted truncate">
                  Supply-chain governance &amp; provenance ledger
                </p>
              </div>
            </Link>
          </div>

          <div className="flex items-center gap-3 flex-shrink-0">
            {isAuthenticated && admin ? (
              <>
                <div className="hidden sm:flex items-center gap-2.5 bg-white px-3.5 py-2 rounded-xl border border-emerald-200 shadow-sm">
                  <User className="text-forest" size={16} />
                  <div className="text-left leading-tight">
                    <p className="text-[11px] uppercase tracking-wider text-muted">Administrator</p>
                    <p className="text-sm font-semibold text-forest">{admin.username}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={logout}
                  className="haldi-btn-danger"
                >
                  <LogOut size={16} />
                  <span className="hidden sm:inline">Logout</span>
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2 bg-emerald-50 px-3.5 py-2 rounded-xl border border-emerald-200">
                <Shield className="text-forest" size={16} />
                <span className="text-sm font-semibold text-forest">Verified</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};

export default Header;
