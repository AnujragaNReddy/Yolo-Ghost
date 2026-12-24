import { useRef } from 'react';
import { Braces, Copy, ShieldAlert, Trash2 } from 'lucide-react';
import Icon, { GROUP_COLORS, groupOf } from '../../components/Icon.jsx';

function visible(field, config) {
  if (!field.showIf) return true;
  return Object.entries(field.showIf).every(([k, want]) => {
    const v = config[k] ?? '';
    return Array.isArray(want) ? want.includes(v) : v === want;
  });
}

/** Settings form for the selected step, drawn from its field descriptions. */
export default function Inspector({ node, def, vars, models, agents, onChange, onDelete, onDuplicate }) {
  const focused = useRef(null); // { key, el }
  const config = node.data.config || {};
  const color = GROUP_COLORS[groupOf(node.data.ghostType)];

  const set = (key, value) => onChange({ config: { ...config, [key]: value } });

  function insertVar(token) {
    const f = focused.current;
    if (!f?.el) {
      navigator.clipboard?.writeText(token);
      return;
    }
    const el = f.el;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const next = el.value.slice(0, start) + token + el.value.slice(end);
    set(f.key, next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const track = (key) => ({ onFocus: (e) => { focused.current = { key, el: e.target }; } });

  return (
    <div className="inspector">
      <div className="insp-head">
        <span className="insp-icon" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}><Icon name={def?.icon} size={17} /></span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="insp-kind">{def?.label}</div>
          <div className="faint mono insp-id">id: {node.id}</div>
        </div>
        <button className="btn ghost sm icon" title="Duplicate" onClick={onDuplicate}><Copy size={14} /></button>
        <button className="btn ghost sm icon" title="Delete step" onClick={onDelete}><Trash2 size={14} /></button>
      </div>
      <p className="insp-desc muted">{def?.description}</p>
      {def?.riskyAlways && <p className="insp-risk"><ShieldAlert size={13} /> Asks for approval before it runs (unless the workflow is trusted).</p>}

      <div className="field">
        <label htmlFor="insp-label">Step name</label>
        <input id="insp-label" className="input" value={node.data.label || ''} placeholder={def?.label} onChange={(e) => onChange({ label: e.target.value })} />
      </div>

      {(def?.fields || []).filter((f) => visible(f, config)).map((f) => {
        const id = `insp-${f.key}`;
        const value = config[f.key] ?? f.default ?? '';
        let input;
        if (f.kind === 'textarea') {
          input = <textarea id={id} className="textarea mono-ish" rows={4} value={value} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value)} {...track(f.key)} />;
        } else if (f.kind === 'select') {
          input = (
            <select id={id} className="select" value={value} onChange={(e) => set(f.key, e.target.value)}>
              {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          );
        } else if (f.kind === 'boolean') {
          input = (
            <label className="row" style={{ gap: 8 }}>
              <span className="switch"><input id={id} type="checkbox" checked={Boolean(config[f.key])} onChange={(e) => set(f.key, e.target.checked)} /><span /></span>
              <span className="faint" style={{ fontSize: 12.5 }}>{f.help}</span>
            </label>
          );
        } else if (f.kind === 'model') {
          input = (
            <select id={id} className="select" value={value} onChange={(e) => set(f.key, e.target.value)}>
              <option value="">Default model</option>
              {models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
            </select>
          );
        } else if (f.kind === 'agent') {
          input = (
            <select id={id} className="select" value={value} onChange={(e) => set(f.key, e.target.value)}>
              <option value="">Choose an agent…</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>)}
            </select>
          );
        } else {
          input = (
            <input
              id={id} className="input" type={f.kind === 'number' ? 'number' : 'text'} value={value} placeholder={f.placeholder}
              onChange={(e) => set(f.key, f.kind === 'number' ? Number(e.target.value) : e.target.value)} {...track(f.key)}
            />
          );
        }
        return (
          <div className="field" key={f.key}>
            {f.kind !== 'boolean' && <label htmlFor={id}>{f.label}{f.required && <span className="req"> *</span>}</label>}
            {f.kind === 'boolean' && <span className="label">{f.label}</span>}
            {input}
            {f.help && f.kind !== 'boolean' && <span className="help">{f.help}</span>}
          </div>
        );
      })}

      {vars.length > 0 && groupOf(node.data.ghostType) !== 'trigger' && (
        <div className="vars">
          <div className="label"><Braces size={12} /> Insert a value from earlier</div>
          <div className="var-chips">
            {vars.map((v) => (
              <button key={v.token} className="var-chip" title={v.token} onMouseDown={(e) => e.preventDefault()} onClick={() => insertVar(v.token)}>
                <span className="mono">{v.token.replace(/[{}]/g, '')}</span>
                <span className="faint">{v.hint}</span>
              </button>
            ))}
          </div>
          <p className="faint" style={{ fontSize: 11.5, margin: '6px 0 0' }}>Click a field, then a value to insert it there.</p>
        </div>
      )}
    </div>
  );
}
