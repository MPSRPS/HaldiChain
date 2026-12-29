import React from 'react';
import { Link } from 'react-router-dom';
import { Leaf, Home, Search, ArrowRight, ShieldCheck } from 'lucide-react';

const NotFoundPage = () => (
  <div className="min-h-screen bg-gradient-hero flex flex-col">
    <header className="max-w-7xl w-full mx-auto px-6 py-6 flex items-center justify-between">
      <Link to="/" className="inline-flex items-center gap-2 text-leaf font-semibold hover:opacity-80">
        <span className="bg-gradient-saffron p-2 rounded-xl shadow-soft">
          <Leaf className="text-white" size={18} />
        </span>
        <span className="font-display text-xl text-foreground">HaldiChain</span>
      </Link>
    </header>

    <main className="flex-1 flex items-center justify-center px-6 pb-16">
      <div className="haldi-card max-w-lg w-full p-8 sm:p-10 text-center space-y-6">
        <p className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-yellow-50 border border-yellow-200 text-foreground">
          404 · Page Not Found
        </p>
        <div>
          <h1 className="font-display text-4xl font-semibold text-foreground">
            We couldn&rsquo;t find that page
          </h1>
          <p className="text-sm text-muted mt-2">
            The link may be outdated or mistyped. Return to a valid HaldiChain portal below.
          </p>
        </div>

        <div className="flex flex-wrap gap-3 justify-center">
          <Link to="/" className="haldi-btn-primary">
            <Home size={16} /> Back to Home
          </Link>
          <Link to="/tracking" className="haldi-btn-saffron">
            <Search size={16} /> Track a Packet
          </Link>
        </div>

        <div className="pt-4 border-t border-cream flex flex-wrap justify-center gap-5 text-xs font-medium text-muted">
          <Link to="/stage/login" className="inline-flex items-center gap-1 hover:text-leaf">
            Stage Login <ArrowRight size={13} />
          </Link>
          <Link to="/admin/login" className="inline-flex items-center gap-1 hover:text-leaf">
            <ShieldCheck size={13} /> Admin Login
          </Link>
        </div>
      </div>
    </main>
  </div>
);

export default NotFoundPage;
