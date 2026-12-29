import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { stageApi } from '../config/api';

const StageAuthContext = createContext();

export const useStageAuth = () => {
  const context = useContext(StageAuthContext);
  if (!context) {
    throw new Error('useStageAuth must be used within a StageAuthProvider');
  }
  return context;
};

export const StageAuthProvider = ({ children }) => {
  const [stageUser, setStageUser] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  // Verify existing stage JWT strictly through isolated stageApi (never mutates global axios)
  useEffect(() => {
    let active = true;
    const checkAuth = async () => {
      const token = localStorage.getItem('stageToken');
      if (token) {
        try {
          const response = await stageApi.get('/api/stage/me');
          if (active) {
            setStageUser(response.data.stageUser);
            setIsAuthenticated(true);
          }
        } catch (error) {
          localStorage.removeItem('stageToken');
          if (active) {
            setStageUser(null);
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
      const response = await stageApi.post('/api/stage/login', credentials);
      const { token, stageUser: stageUserData } = response.data;

      localStorage.setItem('stageToken', token);
      setStageUser(stageUserData);
      setIsAuthenticated(true);

      return response.data;
    } catch (error) {
      throw new Error(error.message || 'Login failed');
    }
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem('stageToken');
    setStageUser(null);
    setIsAuthenticated(false);
  }, []);

  const value = {
    stageUser,
    isAuthenticated,
    isLoading,
    login,
    logout,
  };

  return (
    <StageAuthContext.Provider value={value}>
      {children}
    </StageAuthContext.Provider>
  );
};
