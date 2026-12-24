import { createContext, useContext, useEffect, useState } from 'react';

export const THEMES = [
  { id: 'phantom', label: 'Phantom', description: 'Dark, violet glow', swatch: ['#8b7cf6', '#5eead4', '#0b0c11'] },
  { id: 'daylight', label: 'Daylight', description: 'Clean and light', swatch: ['#6d5ce8', '#0d9488', '#f5f5f8'] },
  { id: 'terminal', label: 'Terminal', description: 'Green on black, monospace', swatch: ['#4ade80', '#facc15', '#070a07'] },
];

const ThemeContext = createContext(null);
const STORAGE_KEY = 'ghost.theme';

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return THEMES.some((t) => t.id === saved) ? saved : 'phantom';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEY, theme);
  }, [theme]);

  return <ThemeContext.Provider value={{ theme, setTheme, themes: THEMES }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
