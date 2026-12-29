import React from 'react';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';

/**
 * Class-based React ErrorBoundary for unexpected render-phase exceptions ONLY.
 * Does NOT catch or mask async API errors, form validation, or normal component state.
 * Never exposes stack traces or sensitive runtime data to end users.
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
    this.handleReload = this.handleReload.bind(this);
    this.handleReset = this.handleReset.bind(this);
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    // Log strictly for developer debugging without displaying internal details in UI
    if (process.env.NODE_ENV !== 'test') {
      console.error('[HaldiChain ErrorBoundary]', error?.message, info?.componentStack);
    }
  }

  handleReload() {
    window.location.reload();
  }

  handleReset() {
    this.setState({ hasError: false });
    window.location.assign('/');
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-testid="error-boundary-fallback"
          className="min-h-screen bg-gradient-hero flex items-center justify-center p-6"
        >
          <div className="haldi-card max-w-md w-full p-8 text-center space-y-5">
            <div className="bg-red-100 text-paprika w-16 h-16 rounded-2xl flex items-center justify-center mx-auto">
              <AlertTriangle size={32} />
            </div>
            <div>
              <h1 className="font-display text-2xl font-semibold text-foreground">
                Something went wrong
              </h1>
              <p className="text-sm text-muted mt-2">
                An unexpected display error occurred. Your blockchain records and saved data were not affected.
              </p>
            </div>
            <div className="flex flex-wrap gap-3 justify-center pt-1">
              <button type="button" onClick={this.handleReload} className="haldi-btn-primary">
                <RefreshCw size={16} /> Reload Page
              </button>
              <button type="button" onClick={this.handleReset} className="haldi-btn-secondary">
                <Home size={16} /> Go Home
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
