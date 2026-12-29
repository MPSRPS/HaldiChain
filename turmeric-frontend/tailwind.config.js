/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './src/**/*.{js,jsx,ts,tsx}',
    './public/index.html',
  ],
  theme: {
    extend: {
      colors: {
        background: 'hsl(var(--background) / <alpha-value>)',
        foreground: 'hsl(var(--foreground) / <alpha-value>)',
        parchment: '#FAF5EA',
        forest: '#173B27',
        'forest-deep': '#102A1B',
        earth: '#2A1B10',
        saffron: 'hsl(var(--saffron) / <alpha-value>)',
        'saffron-deep': '#B45309',
        'saffron-glow': 'hsl(var(--saffron-glow) / <alpha-value>)',
        leaf: 'hsl(var(--leaf) / <alpha-value>)',
        'leaf-light': 'hsl(var(--leaf-light) / <alpha-value>)',
        paprika: 'hsl(var(--paprika) / <alpha-value>)',
        cream: 'hsl(var(--cream) / <alpha-value>)',
        'cream-foreground': 'hsl(var(--foreground) / <alpha-value>)',
        border: 'hsl(var(--border) / <alpha-value>)',
        muted: 'hsl(var(--muted) / <alpha-value>)',
      },
      fontFamily: {
        display: ['Fraunces', 'ui-serif', 'Georgia', 'serif'],
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        soft: '0 1px 2px rgba(42, 27, 16, 0.05), 0 10px 28px -14px rgba(42, 27, 16, 0.16)',
        elevated: '0 14px 36px -14px rgba(42, 27, 16, 0.24), 0 3px 8px rgba(42, 27, 16, 0.07)',
        glow: '0 20px 52px -18px rgba(217, 119, 6, 0.58)',
        forest: '0 18px 40px -16px rgba(23, 59, 39, 0.45)',
      },
    },
  },
  plugins: [],
};
