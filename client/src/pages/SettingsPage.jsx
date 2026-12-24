import { useEffect, useState } from 'react';
import { Ban, CirclePause, Cpu, FolderOpen, Globe, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import OllamaSetup from '../components/OllamaSetup.jsx';
import { useGhost } from '../context/GhostContext.jsx';

export default function SettingsPage() {
  const { api, status, refreshStatus, toast } = useGhost();
  const [s, setS] = useState(null);
  const [newRoot, setNewRoot] = useState('');
  const [busy, setBusy] = useState(false);
  const [secrets, setSecrets] = useState([]);
  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [site, setSite] = useState('');
  useEffect(() => {
    api.settings().then((d) => setS(d.settings));
    api.secrets().then((d) => setSecrets(d.secrets)).catch(() => {});
  }, [api]);

  async function addSecret(e) {
    e.preventDefault();
    try {
      const d = await api.setSecret(secretName.trim(), secretValue);
      setSecrets(d.secrets);
      setSecretName('');
      setSecretValue('');
      toast('Saved in the vault', 'ok', 1800);
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function save(patch) {
    setBusy(true);
    try {
      const { settings } = await api.saveSettings(patch);
      setS(settings);
      refreshStatus();
      toast('Settings saved', 'ok', 1800);
      return true;
    } catch (e) {
      toast(e.message, 'err');
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!s) return <div className="page"><div className="loading-screen">Loading…</div></div>;
  const ollama = status?.ollama;
  const models = ollama?.models || [];

  return (
    <div className="page" style={{ maxWidth: 820 }}>
      <PageHeader title="Settings" subtitle="Where Ghost may work and how it thinks." />

      <h2 className="section-title"><Cpu size={14} /> Local AI</h2>
      {ollama && (!ollama.running || !models.length) ? <OllamaSetup ollama={ollama} /> : (
        <div className="card card-pad">
          <div className="row" style={{ marginBottom: 12 }}>
            <span className="badge ok">Ollama {ollama?.version} running</span>
            <span className="faint mono" style={{ fontSize: 12 }}>{ollama?.url}</span>
            <span className="spacer" />
            <button className="btn ghost sm" onClick={refreshStatus}><RefreshCw size={13} /> Refresh</button>
          </div>
          <div className="field" style={{ marginBottom: 6 }}>
            <label htmlFor="def-model">Default model</label>
            <select id="def-model" className="select" value={s.defaultModel} disabled={busy} onChange={(e) => save({ defaultModel: e.target.value })}>
              {!models.some((m) => m.name === s.defaultModel) && <option value={s.defaultModel}>{s.defaultModel} (not installed)</option>}
              {models.map((m) => <option key={m.name} value={m.name}>{m.name}{m.size ? ` · ${(m.size / 1e9).toFixed(1)} GB` : ''}</option>)}
            </select>
            <span className="help">Agents use tools, so pick a model that supports tool calling: llama3.1, llama3.2, qwen2.5, mistral-nemo.</span>
          </div>
        </div>
      )}

      <h2 className="section-title"><FolderOpen size={14} /> Folders Ghost may use</h2>
      <div className="card card-pad">
        <p className="muted" style={{ marginTop: 0 }}>File steps and agents can only see and change files inside these folders. Relative paths start in the first one.</p>
        <div className="grid" style={{ gap: 6, marginBottom: 12 }}>
          {s.fileRoots.map((r, i) => (
            <div key={r} className="row root-row">
              <FolderOpen size={15} className="faint" />
              <code style={{ flex: 1, wordBreak: 'break-all' }}>{r}</code>
              {i === 0 && <span className="badge accent">main</span>}
              <button className="btn ghost sm icon" title="Remove" disabled={busy || s.fileRoots.length === 1} onClick={() => save({ fileRoots: s.fileRoots.filter((x) => x !== r) })}><X size={14} /></button>
            </div>
          ))}
        </div>
        <form className="row" onSubmit={async (e) => { e.preventDefault(); if (newRoot.trim() && (await save({ fileRoots: [...s.fileRoots, newRoot.trim()] }))) setNewRoot(''); }}>
          <input className="input" placeholder="C:\Users\you\Documents\Ghost" value={newRoot} onChange={(e) => setNewRoot(e.target.value)} aria-label="Folder to allow" />
          <button className="btn" disabled={busy || !newRoot.trim()}><Plus size={15} /> Allow</button>
        </form>
      </div>

      <h2 className="section-title"><ShieldCheck size={14} /> Safety</h2>
      <div className="card card-pad safety-card">
        <strong>What Ghost never does on its own</strong>
        <ul className="safety-rules">
          <li>Send an email or message — each one waits for your approval.</li>
          <li>Pay, buy, place an order or confirm a booking — those clicks always ask, and card fields are never filled silently.</li>
          <li>Delete files — always asks, and deleted files stay in Ghost's trash for 30 days.</li>
          <li>Push code, install apps on a phone, or run commands other than tests and builds — always asks.</li>
          <li>Show passwords, keys, one-time codes or card numbers to an AI model — they are blanked out first.</li>
        </ul>
        <p className="faint" style={{ margin: '8px 0 0', fontSize: 12.5 }}>Everything that runs is logged step by step under History. Undoable changes can be reversed from the run page, and the red Stop all button appears whenever something is running.</p>
      </div>
      <div className="card card-pad" style={{ marginTop: 10 }}>
        <label className="row" style={{ gap: 12 }}>
          <span className="switch"><input type="checkbox" checked={Boolean(s.automationsPaused)} disabled={busy} onChange={(e) => save({ automationsPaused: e.target.checked })} /><span /></span>
          <span>
            <strong><CirclePause size={14} style={{ verticalAlign: -2 }} /> Pause all automations</strong>
            <div className="faint" style={{ fontSize: 12.5 }}>Schedules, folder watchers, phone triggers and page watchers stop starting runs until you switch this off. Manual runs still work.</div>
          </span>
        </label>
      </div>

      <h2 className="section-title"><KeyRound size={14} /> Secrets vault</h2>
      <div className="card card-pad">
        <p className="muted" style={{ marginTop: 0 }}>Passwords and keys Ghost may type into websites for you. Use <code>{'{{secret.NAME}}'}</code> in a step or tell an agent the name. Values are stored encrypted, never shown again, never sent to the phone, and never shown to AI.</p>
        {secrets.length > 0 && (
          <div className="grid" style={{ gap: 6, marginBottom: 12 }}>
            {secrets.map((x) => (
              <div key={x.name} className="row root-row">
                <KeyRound size={14} className="faint" />
                <code style={{ flex: 1 }}>{`{{secret.${x.name}}}`}</code>
                <span className="faint" style={{ fontSize: 12 }}>••••••••</span>
                <button className="btn ghost sm icon" title="Delete" onClick={async () => setSecrets((await api.deleteSecret(x.name)).secrets)}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        )}
        <form className="row" onSubmit={addSecret} style={{ flexWrap: 'wrap' }}>
          <input className="input" style={{ flex: '1 1 160px' }} placeholder="NAME, e.g. BANK_PORTAL" value={secretName} onChange={(e) => setSecretName(e.target.value.replace(/[^A-Za-z0-9_]/g, '_'))} aria-label="Secret name" />
          <input className="input" style={{ flex: '2 1 200px' }} type="password" autoComplete="new-password" placeholder="Value" value={secretValue} onChange={(e) => setSecretValue(e.target.value)} aria-label="Secret value" />
          <button className="btn" disabled={!secretName.trim() || !secretValue}><Plus size={15} /> Save</button>
        </form>
      </div>

      <h2 className="section-title"><Ban size={14} /> Sites Ghost must not open</h2>
      <div className="card card-pad">
        <p className="muted" style={{ marginTop: 0 }}>Agents and steps will refuse these sites and their subdomains — for example your bank or a site whose terms forbid automation.</p>
        {(s.blockedSites || []).length > 0 && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
            {s.blockedSites.map((b) => (
              <span key={b} className="badge">{b} <button className="chip-x" title="Remove" onClick={() => save({ blockedSites: s.blockedSites.filter((x) => x !== b) })}><X size={11} /></button></span>
            ))}
          </div>
        )}
        <form className="row" onSubmit={async (e) => { e.preventDefault(); if (site.trim() && (await save({ blockedSites: [...(s.blockedSites || []), site.trim()] }))) setSite(''); }}>
          <input className="input" placeholder="netbanking.example.com" value={site} onChange={(e) => setSite(e.target.value)} aria-label="Site to block" />
          <button className="btn" disabled={busy || !site.trim()}><Plus size={15} /> Block</button>
        </form>
      </div>

      <h2 className="section-title"><Globe size={14} /> Browser</h2>
      <div className="card card-pad">
        <label className="row" style={{ gap: 12 }}>
          <span className="switch"><input type="checkbox" checked={!s.browserHeadless} disabled={busy} onChange={(e) => save({ browserHeadless: !e.target.checked })} /><span /></span>
          <span>
            <strong>Show the browser window</strong>
            <div className="faint" style={{ fontSize: 12.5 }}>Watch Ghost click and type. Turn off to run it hidden. Ghost uses its own Chrome profile, so sign in to sites there once.</div>
          </span>
        </label>
      </div>
      <style>{`.root-row{padding:7px 10px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius)}
.safety-rules{margin:8px 0 0;padding-left:20px;display:grid;gap:4px;font-size:13.5px}
.chip-x{background:none;border:0;padding:0 0 0 4px;color:inherit;cursor:pointer;display:inline-flex}`}</style>
    </div>
  );
}
