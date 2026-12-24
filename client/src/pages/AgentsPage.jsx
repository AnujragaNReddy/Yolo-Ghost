import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, Globe, FolderOpen, Pencil, Play, Plus, Smartphone, Trash2 } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import Modal from '../components/Modal.jsx';
import { APPROVAL_MODES } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';
import './AgentsPage.css';

const TOOL_ICONS = { files: FolderOpen, browser: Globe, phone: Smartphone };

const TEMPLATES = [
  {
    name: 'File Organizer', emoji: '🗂️', tools: ['files'],
    description: 'Sorts, renames and tidies folders.',
    instructions: 'You keep folders tidy. Before moving anything, list the folder to see what is there. Group files into subfolders by type (Documents, Images, Videos, Archives, Other) unless told otherwise. Never delete files unless the task clearly says so.',
  },
  {
    name: 'Web Researcher', emoji: '🔎', tools: ['browser', 'files'],
    description: 'Looks things up and writes short notes.',
    instructions: 'You research on the web. Open pages and read them; do not guess facts. Prefer reliable sources. When asked to save notes, write a short Markdown file with the key points and the source links.',
  },
  {
    name: 'Phone Assistant', emoji: '📱', tools: ['phone', 'files'],
    description: 'Summarises and forwards what matters to your phone.',
    instructions: 'You help with things coming from the phone. Keep phone notifications short (under 200 characters). Save anything worth keeping to a file.',
  },
];

const blank = { name: '', emoji: '👻', description: '', instructions: '', model: '', tools: ['files'], approvalMode: 'risky', maxSteps: 12 };

function AgentEditor({ initial, onClose, onSaved }) {
  const { api, status, toast } = useGhost();
  const [a, setA] = useState(initial);
  const [toolGroups, setToolGroups] = useState([]);
  const [busy, setBusy] = useState(false);
  const models = status?.ollama?.models || [];
  useEffect(() => { api.agents().then((d) => setToolGroups(d.toolGroups)); }, [api]);
  const set = (k) => (e) => setA((x) => ({ ...x, [k]: e?.target ? (e.target.type === 'number' ? Number(e.target.value) : e.target.value) : e }));
  const toggleTool = (id) => setA((x) => ({ ...x, tools: x.tools.includes(id) ? x.tools.filter((t) => t !== id) : [...x.tools, id] }));

  async function save() {
    setBusy(true);
    try {
      const { agent } = a.id ? await api.updateAgent(a.id, a) : await api.createAgent(a);
      onSaved(agent);
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={a.id ? `Edit ${a.name}` : 'New agent'}
      onClose={onClose}
      width={680}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !a.name.trim()} onClick={save}>{a.id ? 'Save' : 'Create agent'}</button></>}
    >
      {!a.id && (
        <div className="templates">
          <span className="label">Start from</span>
          {TEMPLATES.map((t) => (
            <button key={t.name} className="btn sm" onClick={() => setA((x) => ({ ...x, ...t }))}>{t.emoji} {t.name}</button>
          ))}
        </div>
      )}
      <div className="agent-form-top">
        <div className="field emoji-field">
          <label htmlFor="ag-emoji">Icon</label>
          <input id="ag-emoji" className="input" value={a.emoji} maxLength={4} onChange={set('emoji')} />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="ag-name">Name</label>
          <input id="ag-name" className="input" value={a.name} onChange={set('name')} placeholder="e.g. Downloads Cleaner" autoFocus />
        </div>
      </div>
      <div className="field">
        <label htmlFor="ag-desc">What it's for</label>
        <input id="ag-desc" className="input" value={a.description} onChange={set('description')} placeholder="One line, shown on its card" />
      </div>
      <div className="field">
        <label htmlFor="ag-ins">Instructions</label>
        <textarea id="ag-ins" className="textarea" rows={5} value={a.instructions} onChange={set('instructions')} placeholder="How it should work, what to avoid, how to report back." />
      </div>
      <div className="field">
        <span className="label">Tools it may use</span>
        <div className="tool-picks">
          {toolGroups.map((g) => {
            const I = TOOL_ICONS[g.id] || Bot;
            const on = a.tools.includes(g.id);
            return (
              <button type="button" key={g.id} className={`tool-pick${on ? ' on' : ''}`} aria-pressed={on} onClick={() => toggleTool(g.id)}>
                <I size={18} />
                <strong>{g.label}</strong>
                <span>{g.description}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="row" style={{ alignItems: 'flex-start', gap: 14 }}>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="ag-model">Model</label>
          <select id="ag-model" className="select" value={a.model} onChange={set('model')}>
            <option value="">Default ({status?.settings?.defaultModel || 'from Settings'})</option>
            {models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
            {a.model && !models.some((m) => m.name === a.model) && <option value={a.model}>{a.model} (not installed)</option>}
          </select>
        </div>
        <div className="field" style={{ width: 130 }}>
          <label htmlFor="ag-steps">Max steps</label>
          <input id="ag-steps" className="input" type="number" min={1} max={40} value={a.maxSteps} onChange={set('maxSteps')} />
        </div>
      </div>
      <div className="field">
        <span className="label">Approvals</span>
        <div className="mode-picks">
          {APPROVAL_MODES.map((m) => (
            <label key={m.value} className={`mode-pick${a.approvalMode === m.value ? ' on' : ''}`}>
              <input type="radio" name="mode" value={m.value} checked={a.approvalMode === m.value} onChange={set('approvalMode')} />
              <strong>{m.label}</strong>
              <span>{m.help}</span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function TaskModal({ agent, onClose }) {
  const { api, toast } = useGhost();
  const navigate = useNavigate();
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const examples = {
    files: 'List what is in my main folder and sort the files into subfolders by type.',
    browser: 'Open news.ycombinator.com and tell me the top 5 stories.',
    phone: 'Send my phone a reminder to drink water.',
  };
  async function go() {
    setBusy(true);
    try {
      const { run } = await api.runAgent(agent.id, task);
      navigate(`/runs/${run.id}`);
    } catch (e) {
      toast(e.message, 'err');
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`${agent.emoji} Give ${agent.name} a task`}
      onClose={onClose}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !task.trim()} onClick={go}><Play size={14} /> Start</button></>}
    >
      <textarea
        className="textarea" rows={5} autoFocus value={task} onChange={(e) => setTask(e.target.value)}
        placeholder="Describe what you want done…"
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && task.trim()) go(); }}
      />
      <div className="examples">
        {agent.tools.map((t) => examples[t] && (
          <button key={t} className="btn sm ghost example" onClick={() => setTask(examples[t])}>{examples[t]}</button>
        ))}
      </div>
      <p className="faint" style={{ fontSize: 12.5, margin: '10px 0 0' }}>Ctrl+Enter to start. You'll watch it work, and approve anything risky.</p>
    </Modal>
  );
}

export default function AgentsPage() {
  const { api, toast } = useGhost();
  const [agents, setAgents] = useState(null);
  const [editing, setEditing] = useState(null);
  const [tasking, setTasking] = useState(null);

  const load = useCallback(() => api.agents().then((d) => setAgents(d.agents)), [api]);
  useEffect(() => { load(); }, [load]);

  async function remove(a) {
    if (!window.confirm(`Delete ${a.name}? Its past runs stay in History.`)) return;
    await api.deleteAgent(a.id).catch((e) => toast(e.message, 'err'));
    load();
  }

  return (
    <div className="page">
      <PageHeader
        title="Agents"
        subtitle="Assistants with instructions and tools. Hand them a task, or use them inside workflows."
        actions={<button className="btn primary" onClick={() => setEditing(blank)}><Plus size={16} /> New agent</button>}
      />
      {agents && agents.length === 0 && (
        <div className="empty">
          <Bot size={34} />
          <p>No agents yet. Start from a template:</p>
          <div className="row" style={{ justifyContent: 'center', flexWrap: 'wrap' }}>
            {TEMPLATES.map((t) => <button key={t.name} className="btn" onClick={() => setEditing({ ...blank, ...t })}>{t.emoji} {t.name}</button>)}
          </div>
        </div>
      )}
      <div className="agent-grid">
        {agents?.map((a) => (
          <div key={a.id} className="agent-card card">
            <div className="agent-head">
              <span className="agent-emoji">{a.emoji}</span>
              <div style={{ minWidth: 0 }}>
                <h3>{a.name}</h3>
                <p className="muted">{a.description || 'No description'}</p>
              </div>
            </div>
            <div className="agent-chips">
              {a.tools.map((t) => { const I = TOOL_ICONS[t] || Bot; return <span key={t} className="badge"><I size={11} /> {t}</span>; })}
              <span className={`badge ${a.approvalMode === 'trusted' ? 'err' : a.approvalMode === 'always' ? 'warn' : 'accent'}`}>
                {APPROVAL_MODES.find((m) => m.value === a.approvalMode)?.label}
              </span>
            </div>
            <div className="agent-foot">
              <span className="faint mono agent-model">{a.model || 'default model'}</span>
              <span className="spacer" />
              <button className="btn ghost sm icon" title="Edit" onClick={() => setEditing(a)}><Pencil size={14} /></button>
              <button className="btn ghost sm icon" title="Delete" onClick={() => remove(a)}><Trash2 size={14} /></button>
              <button className="btn primary sm" onClick={() => setTasking(a)}><Play size={13} /> Task</button>
            </div>
          </div>
        ))}
      </div>
      {editing && <AgentEditor initial={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {tasking && <TaskModal agent={tasking} onClose={() => setTasking(null)} />}
    </div>
  );
}
