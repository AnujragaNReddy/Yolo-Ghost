import { useEffect, useRef, useState } from 'react';
import { Check, Palette } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';

export default function ThemeSwitcher({ up = true }) {
  const { theme, setTheme, themes } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  return (
    <div className="theme-switcher" ref={ref}>
      <button className="btn ghost sm icon" title="Theme" onClick={() => setOpen((v) => !v)}><Palette size={15} /></button>
      {open && (
        <div className="theme-panel" style={up ? undefined : { bottom: 'auto', top: 38, left: 'auto', right: 0 }}>
          <div className="theme-panel-title">Theme</div>
          {themes.map((t) => (
            <button key={t.id} className="theme-option" onClick={() => setTheme(t.id)}>
              <span className="theme-swatch">{t.swatch.map((c) => <span key={c} style={{ background: c }} />)}</span>
              <span className="theme-option-text">
                <span className="theme-option-label">{t.label}</span>
                <span className="theme-option-desc">{t.description}</span>
              </span>
              {theme === t.id && <Check size={15} className="theme-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
