import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CircleAlert, LayoutTemplate, Play, Plus, Trash2, Workflow } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import Icon, { GROUP_COLORS } from '../components/Icon.jsx';
import Modal from '../components/Modal.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { timeAgo } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';
import './WorkflowsPage.css';

export default function WorkflowsPage() {
  const { api, nodeType, toast, skills } = useGhost();
  // Templates come from skills; only offer ones whose steps are all available.
  const templates = (skills || []).filter((sk) => sk.enabled).flatMap((sk) => sk.workflowTemplates.map((t) => ({ ...t, skill: sk })))
    .filter((t) => t.graph.nodes.every((n) => nodeType(n.type)));
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState(null);
  const [picking, setPicking] = useState(false);

  const load = () => api.workflows().then((d) => setWorkflows(d.workflows));
  useEffect(() => { load(); }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  async function create(template) {
    const { workflow } = await api.createWorkflow(template ? { name: template.name, description: template.description, graph: template.graph } : { name: 'Untitled workflow' });
    navigate(`/workflows/${workflow.id}`);
  }

  async function toggle(w) {
    try {
      const { workflow } = await api.updateWorkflow(w.id, { enabled: !w.enabled });
      setWorkflows((ws) => ws.map((x) => (x.id === w.id ? { ...x, ...workflow } : x)));
      toast(workflow.enabled ? `${w.name} is on` : `${w.name} is off`, 'ok', 2500);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function runNow(w) {
    try {
      const { run } = await api.runWorkflow(w.id, '');
      navigate(`/runs/${run.id}`);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function remove(w) {
    if (!window.confirm(`Delete "${w.name}"?`)) return;
    await api.deleteWorkflow(w.id);
    load();
  }

  return (
    <div className="page">
      <PageHeader
        title="Workflows"
        subtitle="Chains of steps that run on a trigger: a schedule, a new file, a phone notification or share."
        actions={
          <>
            <button className="btn" onClick={() => setPicking(true)}><LayoutTemplate size={15} /> From template</button>
            <button className="btn primary" onClick={() => create(null)}><Plus size={16} /> New workflow</button>
          </>
        }
      />
      {workflows && workflows.length === 0 && (
        <div className="empty">
          <Workflow size={34} />
          <p>No workflows yet.</p>
          <button className="btn primary" onClick={() => setPicking(true)}>Start from a template</button>
        </div>
      )}
      <div className="wf-list">
        {workflows?.map((w) => {
          const t = nodeType(w.trigger);
          return (
            <div key={w.id} className="wf-row card">
              <span className="wf-trigger" style={{ color: GROUP_COLORS.trigger }} title={t?.label}>
                <Icon name={t?.icon || 'Play'} size={18} />
              </span>
              <Link to={`/workflows/${w.id}`} className="wf-main">
                <span className="wf-name">{w.name}</span>
                <span className="wf-sub faint">
                  {t?.label || 'No trigger'} · {w.stepCount} steps
                  {w.lastFiredAt ? ` · last started ${timeAgo(w.lastFiredAt)}` : ''}
                </span>
                {w.problems.length > 0 && <span className="wf-problem"><CircleAlert size={12} /> {w.problems[0]}</span>}
              </Link>
              {w.lastRun && <Link to={`/runs/${w.lastRun.id}`}><StatusBadge status={w.lastRun.status} /></Link>}
              <label className="switch" title={w.trigger === 'trigger.manual' ? 'Manual workflows run only when you press Run' : w.enabled ? 'On: runs automatically' : 'Off'}>
                <input type="checkbox" checked={w.enabled} onChange={() => toggle(w)} disabled={w.trigger === 'trigger.manual'} />
                <span />
              </label>
              <button className="btn sm" onClick={() => runNow(w)} disabled={w.problems.length > 0}><Play size={13} /> Run</button>
              <button className="btn ghost sm icon" title="Delete" onClick={() => remove(w)}><Trash2 size={14} /></button>
            </div>
          );
        })}
      </div>
      {picking && (
        <Modal title="Start from a template" onClose={() => setPicking(false)} width={720}>
          <div className="tpl-grid">
            {templates.map((t) => (
              <button key={t.name} className="tpl card" onClick={() => create(t)}>
                <span className="tpl-steps">
                  {t.graph.nodes.map((n) => {
                    const nt = nodeType(n.type);
                    return <span key={n.id} className="tpl-step"><Icon name={nt?.icon} size={13} /></span>;
                  })}
                </span>
                <strong>{t.name}</strong>
                <span className="muted">{t.description}</span>
                <span className="faint tpl-skill"><Icon name={t.skill.icon} size={11} /> {t.skill.name}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
