import { Cpu, RefreshCw } from 'lucide-react';
import { useGhost } from '../context/GhostContext.jsx';

/** Shown until a local model is ready. */
export default function OllamaSetup({ ollama }) {
  const { refreshStatus } = useGhost();
  const noServer = !ollama.running;
  return (
    <div className="card card-pad setup-card">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <Cpu size={22} style={{ color: 'var(--warn)', flex: 'none', marginTop: 2 }} />
        <div style={{ flex: 1 }}>
          <h3 style={{ fontSize: 15 }}>{noServer ? 'Local AI is not running yet' : 'No AI model installed yet'}</h3>
          <p className="muted" style={{ margin: '4px 0 10px' }}>
            Ghost thinks with a model running on this computer through Ollama. Nothing is sent to the cloud.
          </p>
          <ol className="setup-steps">
            {noServer && <li>Install Ollama from <a href="https://ollama.com/download" target="_blank" rel="noreferrer">ollama.com/download</a> and open it.</li>}
            <li>In a terminal, download a model that can use tools: <code>ollama pull llama3.1</code> <span className="faint">(about 5 GB; <code>qwen2.5:3b</code> is a smaller choice)</span></li>
            <li>Come back and press Check again.</li>
          </ol>
        </div>
        <button className="btn sm" onClick={refreshStatus}><RefreshCw size={14} /> Check again</button>
      </div>
      <style>{`.setup-card{margin-bottom:18px;border-color:color-mix(in srgb,var(--warn) 35%,var(--border))}.setup-steps{margin:0;padding-left:18px;color:var(--muted);display:grid;gap:4px}.setup-steps code{background:var(--surface-3);padding:1px 6px;border-radius:5px;color:var(--text)}`}</style>
    </div>
  );
}
