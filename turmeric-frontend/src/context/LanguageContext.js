import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import { SUPPORTED_LANGUAGES, translate } from '../i18n/translations';

const STORAGE_KEY = 'haldichainLang';
const VALID_CODES = new Set(SUPPORTED_LANGUAGES.map((l) => l.code));

function readInitialLang() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && VALID_CODES.has(saved)) return saved;
  } catch (_) {}
  return 'en';
}

// Safe English default so components rendered standalone (e.g. unit tests) never crash
const DEFAULT_CONTEXT = {
  lang: 'en',
  setLang: () => {},
  t: (key, fallback) => translate('en', key, fallback),
};

const LanguageContext = createContext(DEFAULT_CONTEXT);

export const LanguageProvider = ({ children, initialLang = null }) => {
  const [lang, setLangState] = useState(() =>
    initialLang && VALID_CODES.has(initialLang) ? initialLang : readInitialLang()
  );

  const setLang = useCallback((next) => {
    if (!VALID_CODES.has(next)) return;
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (_) {}
  }, []);

  const t = useCallback((key, fallback) => translate(lang, key, fallback), [lang]);

  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export const useLanguage = () => useContext(LanguageContext);
