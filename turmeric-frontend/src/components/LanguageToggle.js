import React from 'react';
import { Globe } from 'lucide-react';
import { SUPPORTED_LANGUAGES } from '../i18n/translations';
import { useLanguage } from '../context/LanguageContext';

const LanguageToggle = ({ className = '' }) => {
  const { lang, setLang } = useLanguage();

  return (
    <div
      role="group"
      aria-label="Language switcher"
      className={`inline-flex items-center gap-0.5 rounded-full bg-cream border border-cream p-1 shadow-soft ${className}`}
    >
      <Globe size={14} className="text-leaf ml-2 mr-1 hidden sm:block" aria-hidden="true" />
      {SUPPORTED_LANGUAGES.map((item) => {
        const active = lang === item.code;
        return (
          <button
            key={item.code}
            type="button"
            onClick={() => setLang(item.code)}
            aria-pressed={active}
            aria-label={`Switch language to ${item.nativeName}`}
            data-lang-btn={item.code}
            className={`px-2.5 py-1 rounded-full text-xs font-semibold transition-all ${
              active
                ? 'bg-leaf text-white shadow-sm'
                : 'text-cream-foreground hover:bg-yellow-50'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
};

export default LanguageToggle;
