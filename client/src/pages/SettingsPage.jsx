import { useEffect, useState } from 'react';
import { Cpu, FolderOpen, Globe, Plus, RefreshCw, X } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import OllamaSetup from '../components/OllamaSetup.jsx';
import { useGhost } from '../context/GhostContext.jsx';

export default function SettingsPage() {
  const { api, status, refreshStatus, toast } = useGhost();
  const [s, setS] = useState(null);
  const [newRoot, setNewRoot] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.settings().then((d) => setS(d.settings)); }, [api]);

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
      <style>{`.root-row{padding:7px 10px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius)}`}</style>
    </div>
  );
}
