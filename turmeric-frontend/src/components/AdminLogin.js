import React, { useState, useEffect } from 'react';
import { User, Lock, Eye, EyeOff } from 'lucide-react';
import { API } from '../config/api';

const AdminLogin = ({ onLogin, onRegister, isLoading, initialBootstrapped = null }) => {
  const [isLogin, setIsLogin] = useState(true);
  // Fail-closed: assume initialized (registration closed) until bootstrap-status explicitly says false
  const [isInitialized, setIsInitialized] = useState(
    initialBootstrapped !== null ? Boolean(initialBootstrapped) : true
  );
  const [checkingBootstrap, setCheckingBootstrap] = useState(initialBootstrapped === null);
  const [formData, setFormData] = useState({
    username: '',
    password: '',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (initialBootstrapped !== null) {
      const initialized = Boolean(initialBootstrapped);
      setIsInitialized(initialized);
      setCheckingBootstrap(false);
      if (initialized) setIsLogin(true);
      return;
    }
    let active = true;
    API.getBootstrapStatus()
      .then((res) => {
        if (!active) return;
        const initialized = Boolean(res.data?.initialized);
        setIsInitialized(initialized);
        if (initialized) setIsLogin(true);
      })
      .catch(() => {
        if (!active) return;
        // Fail closed when status check cannot be reached
        setIsInitialized(true);
        setIsLogin(true);
      })
      .finally(() => {
        if (active) setCheckingBootstrap(false);
      });
    return () => { active = false; };
  }, [initialBootstrapped]);

  const handleInputChange = (e) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value,
    });
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const username = formData.username.trim();
    const password = formData.password;

    if (!username || !password) {
      setError('Please fill in all fields.');
      return;
    }

    if (!isLogin) {
      if (isInitialized) {
        setError('Admin registration is closed.');
        setIsLogin(true);
        return;
      }
      if (username.length < 3) {
        setError('Username must be at least 3 characters.');
        return;
      }
      if (password.length < 8) {
        setError('Admin password must be at least 8 characters.');
        return;
      }
    }

    try {
      if (isLogin) {
        await onLogin({ username, password });
      } else {
        await onRegister({ username, password });
      }
    } catch (err) {
      setError(err.message || 'An error occurred');
    }
  };

  return (
    <div className="p-4 sm:p-6">
      <div className="bg-white rounded-2xl shadow-soft border border-cream p-6 sm:p-8 w-full max-w-md mx-auto">
        <div className="text-center mb-8">
          <div className="bg-gradient-leaf p-3.5 rounded-2xl w-16 h-16 mx-auto mb-4 flex items-center justify-center shadow-soft">
            <User className="text-white" size={28} />
          </div>
          <h2 className="font-display text-2xl sm:text-3xl font-semibold text-foreground mb-1">
            {isLogin ? 'Admin Login' : 'Initial Admin Setup'}
          </h2>
          <p className="text-sm text-muted">
            {isLogin
              ? 'Sign in to access admin panel'
              : 'Create the first administrator account'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label htmlFor="admin-username" className="block text-sm font-medium text-gray-700 mb-2">
              Username
            </label>
            <div className="relative">
              <User className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400" size={20} />
              <input
                id="admin-username"
                type="text"
                name="username"
                value={formData.username}
                onChange={handleInputChange}
                minLength={!isLogin ? 3 : 1}
                maxLength={50}
                autoComplete="username"
                className="w-full pl-10 pr-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 focus:border-transparent transition-all duration-200"
                placeholder="Enter username"
                required
              />
            </div>
          </div>

          <div>
            <label htmlFor="admin-password" className="block text-sm font-medium text-gray-700 mb-2">
              Password
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400" size={20} />
              <input
                id="admin-password"
                type={showPassword ? 'text' : 'password'}
                name="password"
                value={formData.password}
                onChange={handleInputChange}
                minLength={!isLogin ? 8 : 1}
                maxLength={128}
                autoComplete={isLogin ? 'current-password' : 'new-password'}
                className="w-full pl-10 pr-12 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-500 focus:border-transparent transition-all duration-200"
                placeholder={!isLogin ? 'Minimum 8 characters' : 'Enter password'}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
              </button>
            </div>
          </div>

          {error && (
            <div role="alert" className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="haldi-btn-primary w-full py-3"
          >
            {isLoading ? 'Processing...' : (isLogin ? 'Login' : 'Create Initial Admin')}
          </button>
        </form>

        {/* Hide self-registration entirely once at least one administrator exists */}
        {!checkingBootstrap && !isInitialized && (
          <div className="mt-6 text-center">
            <button
              type="button"
              onClick={() => { setIsLogin(!isLogin); setError(''); }}
              className="text-leaf hover:underline text-sm font-medium transition-colors duration-200"
            >
              {isLogin ? 'First-time setup? Create initial admin' : 'Already have an account? Login'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default AdminLogin;
