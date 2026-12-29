import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { adminApi, API } from '../config/api';

const AuthContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [admin, setAdmin] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  // Verify existing admin JWT strictly through isolated adminApi (never mutates global axios)
  useEffect(() => {
    let active = true;
    const checkAuth = async () => {
      const token = localStorage.getItem('adminToken');
      if (token) {
        try {
          const response = await adminApi.get('/api/auth/me');
          if (active) {
            setAdmin(response.data.admin);
            setIsAuthenticated(true);
          }
        } catch (error) {
          localStorage.removeItem('adminToken');
          if (active) {
            setAdmin(null);
            setIsAuthenticated(false);
          }
        }
      }
      if (active) setIsLoading(false);
    };

    checkAuth();
    return () => { active = false; };
  }, []);

  const login = useCallback(async (credentials) => {
    try {
      const response = await adminApi.post('/api/auth/login', credentials);
      const { token, admin: adminData } = response.data;

      localStorage.setItem('adminToken', token);
      setAdmin(adminData);
      setIsAuthenticated(true);

      return response.data;
    } catch (error) {
      throw new Error(error.message || 'Login failed');
    }
  }, []);

  const register = useCallback(async (credentials) => {
    try {
      const response = await adminApi.post('/api/auth/register', credentials);
      const { token, admin: adminData } = response.data;

      // Only adopt the new token during initial unauthenticated bootstrap
      if (!localStorage.getItem('adminToken') && token) {
        localStorage.setItem('adminToken', token);
        setAdmin(adminData);
        setIsAuthenticated(true);
      }

      return response.data;
    } catch (error) {
      throw new Error(error.message || 'Registration failed');
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await adminApi.post('/api/auth/logout');
    } catch (_) {
      // Stateless JWT logout proceeds locally even if backend is unreachable
    } finally {
      localStorage.removeItem('adminToken');
      setAdmin(null);
      setIsAuthenticated(false);
    }
  }, []);

  const checkBootstrapStatus = useCallback(async () => {
    const res = await API.getBootstrapStatus();
    return Boolean(res.data?.initialized);
  }, []);

  const value = {
    admin,
    isAuthenticated,
    isLoading,
    login,
    register,
    logout,
    checkBootstrapStatus,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};
