import { useState } from 'react';
import { ChevronDown, ChevronRight, FolderInput, PackageOpen, PlugZap, Shield, ShieldCheck, Trash2 } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import Icon from '../components/Icon.jsx';
import { useGhost } from '../context/GhostContext.jsx';
import { EFFECTS } from '../lib/format.js';
import './SkillsPage.css';

const visible = (field, values) => !field.showIf || Object.entries(field.showIf).every(([k, v]) => (Array.isArray(v) ? v.includes(values[k]) : values[k] === v));

function SkillSettings({ skill }) {
  const { api, toast, refreshCatalog } = useGhost();
  const [values, setValues] = useState(() => ({ ...skill.settings, ...Object.fromEntries(skill.settingsFields.filter((f) => f.kind === 'password').map((f) => [f.key, ''])) }));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const set = (k) => (e) => setValues((v) => ({ ...v, [k]: e.target.value }));

  async function save(test = false) {
    setBusy(true);
    setResult(null);
    try {
      await api.saveSkillSettings(skill.id, values);
      await refreshCatalog();
      setValues((v) => ({ ...v, ...Object.fromEntries(skill.settingsFields.filter((f) => f.kind === 'password').map((f) => [f.key, ''])) }));
      if (test) setResult({ ok: true, text: (await api.testSkill(skill.id)).message });
      else toast('Saved', 'ok', 1500);
    } catch (e) {
      setResult({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="skill-settings" onSubmit={(e) => { e.preventDefault(); save(false); }}>
      {skill.settingsFields.filter((f) => visible(f, values)).map((f) => (
        <div className="field" key={f.key}>
          <label htmlFor={`${skill.id}-${f.key}`}>{f.label}</label>
          {f.kind === 'select' ? (
            <select id={`${skill.id}-${f.key}`} className="select" value={values[f.key] ?? ''} onChange={set(f.key)}>
              {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <input
              id={`${skill.id}-${f.key}`}
              className="input"
              type={f.kind === 'password' ? 'password' : f.kind === 'number' ? 'number' : 'text'}
              autoComplete={f.kind === 'password' ? 'new-password' : 'off'}
              placeholder={f.kind === 'password' && skill.settings[f.key] ? 'Saved — type to replace' : f.placeholder || ''}
              value={values[f.key] ?? ''}
              onChange={set(f.key)}
            />
          )}
          {f.help && <span className="help">{f.help}</span>}
        </div>
      ))}
      <div className="row">
        <button className="btn" disabled={busy}>Save</button>
        {skill.canTest && <button type="button" className="btn ghost" disabled={busy} onClick={() => save(true)}><PlugZap size={14} /> Save &amp; test connection</button>}
      </div>
      {result && <p className={result.ok ? 'skill-ok' : 'error-text'}>{result.text}</p>}
    </form>
  );
}

function SkillCard({ skill }) {
  const { api, toast, refreshCatalog } = useGhost();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const nTemplates = skill.agentTemplates.length + skill.workflowTemplates.length;

  async function toggle(on) {
    setBusy(true);
    try {
      await api.setSkillEnabled(skill.id, on);
      await refreshCatalog();
      toast(`${skill.name} ${on ? 'switched on' : 'switched off'}`, 'ok', 1600);
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function uninstall() {
    if (!window.confirm(`Remove the ${skill.name} skill? Workflows that use it will stop working.`)) return;
    try {
      await api.uninstallSkill(skill.id);
      await refreshCatalog();
      toast(`${skill.name} removed`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  return (
    <div className={`card skill-card${skill.enabled ? '' : ' off'}`}>
      <div className="skill-head">
        <div className="skill-icon" style={{ color: skill.color, background: `color-mix(in srgb, ${skill.color} 15%, transparent)` }}>
          <Icon name={skill.icon} size={20} />
        </div>
        <div className="skill-title">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <strong>{skill.name}</strong>
            <span className="faint">v{skill.version}</span>
            {skill.builtin ? <span className="badge">Built in</span> : <span className="badge info" title="Runs in a locked-down process with only the permissions below"><Shield size={11} /> Sandboxed</span>}
            {!skill.builtin && <span className="badge accent">{skill.price}</span>}
          </div>
          <div className="faint skill-by">by {skill.publisher}</div>
        </div>
        <label className="switch" title={skill.enabled ? 'Switch off' : 'Switch on'}>
          <input type="checkbox" checked={skill.enabled} disabled={busy} onChange={(e) => toggle(e.target.checked)} />
          <span />
        </label>
      </div>
      <p className="skill-desc">{skill.description}</p>
      <ul className="skill-perms">
        {skill.permissions.map((p) => <li key={p}><ShieldCheck size={13} /> {p}</li>)}
      </ul>
      {skill.settingsFields.length > 0 && skill.enabled && <SkillSettings skill={skill} />}
      <button className="skill-more" onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {skill.actions.length} action{skill.actions.length === 1 ? '' : 's'}
        {nTemplates > 0 && <span className="faint"> · {nTemplates} template{nTemplates === 1 ? '' : 's'}</span>}
      </button>
      {open && (
        <ul className="skill-actions">
          {skill.actions.map((a) => {
            const fx = EFFECTS[a.effect] || EFFECTS.depends;
            return (
              <li key={a.name}>
                <span className={`badge ${fx.kind}`} title={fx.help}>{fx.label}</span>
                <div><strong>{a.label}</strong><div className="faint">{a.description}</div></div>
              </li>
            );
          })}
        </ul>
      )}
      {!skill.builtin && <button className="btn ghost sm skill-remove" onClick={uninstall}><Trash2 size={13} /> Remove</button>}
    </div>
  );
}

export default function SkillsPage() {
  const { api, skills, refreshCatalog, toast } = useGhost();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);

  async function install(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const { skill } = await api.installSkill(path.trim());
      await refreshCatalog();
      setPath('');
      toast(`Installed ${skill.name}. Check its permissions, then switch it on.`, 'ok', 6000);
    } catch (err) {
      toast(err.message, 'err', 8000);
    } finally {
      setBusy(false);
    }
  }

  const builtin = (skills || []).filter((s) => s.builtin);
  const installed = (skills || []).filter((s) => !s.builtin);

  return (
    <div className="page">
      <PageHeader title="Skills" subtitle="Everything Ghost can do comes from a skill. Switch skills on or off, connect accounts, and add skills made by others." />
      {!skills ? <div className="loading-screen">Loading…</div> : (
        <>
          <div className="skill-grid">{builtin.map((s) => <SkillCard key={s.id} skill={s} />)}</div>

          <h2 className="section-title"><PackageOpen size={14} /> Installed skills</h2>
          {installed.length > 0 && <div className="skill-grid">{installed.map((s) => <SkillCard key={s.id} skill={s} />)}</div>}
          <form className="card card-pad skill-install" onSubmit={install}>
            <div>
              <strong>Add a skill</strong>
              <p className="faint">Point at a skill folder (with skill.json and main.js). Installed skills start switched off and run in a sandbox: they only get the permissions they list. See docs/SKILLS.md to build your own.</p>
            </div>
            <div className="row">
              <input className="input" placeholder="D:\Code\Yolo-Ghost\skills\bizreport" value={path} onChange={(e) => setPath(e.target.value)} aria-label="Skill folder" />
              <button className="btn" disabled={busy || !path.trim()}><FolderInput size={15} /> Install</button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
