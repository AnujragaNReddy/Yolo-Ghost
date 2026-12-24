import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ChevronRight, CirclePause, ExternalLink, Undo2, Workflow, Bot } from 'lucide-react';
import ApprovalCard from '../components/ApprovalCard.jsx';
import Icon, { GROUP_COLORS, groupOf } from '../components/Icon.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { duration, timeAgo, TRIGGER_LABELS } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';
import { useSocketEvent } from '../context/SocketContext.jsx';
import './RunDetail.css';

const ICON_BY_TYPE = {
  agent: 'Ghost', 'ai.prompt': 'Sparkles', 'logic.condition': 'GitBranch', 'logic.text': 'Type', 'logic.delay': 'Timer',
  'trigger.manual': 'Play', 'trigger.schedule': 'Clock', 'trigger.file': 'FolderInput', 'trigger.notification': 'BellRing', 'trigger.share': 'Share2', 'trigger.webchange': 'Radar',
};

function Value({ value }) {
  if (value == null) return <span className="faint">—</span>;
  if (typeof value === 'string') return <pre className="val">{value}</pre>;
  const { image, text, ...rest } = value;
  return (
    <>
      {image && <img className="shot" src={image} alt="Screenshot" />}
      {typeof text === 'string' && <pre className="val">{text}</pre>}
      {Object.keys(rest).length > 0 && <pre className="val json">{JSON.stringify(rest, null, 2)}</pre>}
    </>
  );
}

function Step({ step, children, depth = 0 }) {
  const { nodeType } = useGhost();
  const [open, setOpen] = useState(step.status === 'failed' || step.type === 'agent' || step.type === 'browser.screenshot');
  const color = GROUP_COLORS[groupOf(step.type)];
  const hasBody = step.input || step.output || step.error;
  useEffect(() => { if (step.status === 'failed') setOpen(true); }, [step.status]);
  return (
    <li className={`step s-${step.status}`} style={{ '--c': color }}>
      <div className="step-line" />
      <button className="step-head" onClick={() => hasBody && setOpen((o) => !o)} aria-expanded={open}>
        <span className="step-dot"><Icon name={ICON_BY_TYPE[step.type] || nodeType(step.type)?.icon} size={14} /></span>
        <span className="step-name">
          <span>{step.label}</span>
          <span className="faint mono step-type">{step.type}{step.nodeId ? ` · ${step.nodeId}` : ''}</span>
        </span>
        <StatusBadge status={step.status} compact={depth > 0} />
        <span className="faint mono step-dur">{duration(step.startedAt, step.endedAt)}</span>
        {hasBody ? (open ? <ChevronDown size={15} /> : <ChevronRight size={15} />) : <span style={{ width: 15 }} />}
      </button>
      {open && hasBody && (
        <div className="step-body">
          {step.error && <div className="step-error">{step.error}</div>}
          {step.input && Object.keys(step.input).length > 0 && (
            <div className="io"><div className="io-label">In</div><Value value={step.input} /></div>
          )}
          {step.output && <div className="io"><div className="io-label">Out</div><Value value={step.output} /></div>}
        </div>
      )}
      {children?.length > 0 && <ol className="steps nested">{children}</ol>}
    </li>
  );
}

export default function RunDetail() {
  const { id } = useParams();
  const runId = Number(id);
  const { api, toast } = useGhost();
  const [data, setData] = useState(null);
  const [, tick] = useState(0);

  const load = useCallback(() => api.run(runId).then(setData).catch((e) => toast(e.message, 'err')), [api, runId, toast]);
  useEffect(() => { setData(null); load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  useSocketEvent('run:update', useCallback((r) => {
    if (r.id === runId) setData((d) => (d ? { ...d, run: r } : d));
  }, [runId]));
  useSocketEvent('run:step', useCallback((s) => {
    if (s.runId !== runId) return;
    setData((d) => {
      if (!d) return d;
      const i = d.steps.findIndex((x) => x.id === s.id);
      const steps = i === -1 ? [...d.steps, s] : d.steps.map((x) => (x.id === s.id ? s : x));
      return { ...d, steps };
    });
  }, [runId]));
  const onApproval = useCallback((a) => {
    if (a.runId !== runId) return;
    setData((d) => {
      if (!d) return d;
      const i = d.approvals.findIndex((x) => x.id === a.id);
      return { ...d, approvals: i === -1 ? [...d.approvals, a] : d.approvals.map((x) => (x.id === a.id ? a : x)) };
    });
  }, [runId]);
  useSocketEvent('approval:new', onApproval);
  useSocketEvent('approval:update', onApproval);

  const tree = useMemo(() => {
    if (!data) return [];
    const kids = new Map();
    for (const s of data.steps) if (s.parentId) kids.set(s.parentId, [...(kids.get(s.parentId) || []), s]);
    const render = (s, depth) => <Step key={s.id} step={s} depth={depth}>{(kids.get(s.id) || []).map((k) => render(k, depth + 1))}</Step>;
    return data.steps.filter((s) => !s.parentId).map((s) => render(s, 0));
  }, [data]);

  if (!data) return <div className="page"><div className="loading-screen">Loading…</div></div>;
  const { run, approvals } = data;
  const active = ['queued', 'running', 'waiting_approval'].includes(run.status);
  const pending = approvals.filter((a) => a.status === 'pending' && active);
  const decided = approvals.filter((a) => a.status !== 'pending');
  const trigger = run.triggerData || {};

  async function cancel() {
    await api.cancelRun(run.id).catch((e) => toast(e.message, 'err'));
  }

  async function undo() {
    if (!window.confirm(`Undo the ${run.undoable} change(s) this run made? Moved files go back, new files go to Ghost's trash, replaced files are restored.`)) return;
    try {
      const r = await api.undoRun(run.id);
      toast(r.failed ? `Undid ${r.undone}; ${r.failed} could not be undone: ${r.results.filter((x) => !x.ok).map((x) => x.error).join('; ')}` : `Undid ${r.undone} change(s).`, r.failed ? 'warn' : 'ok', 8000);
      load();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  return (
    <div className="page run-detail">
      <Link to="/runs" className="back-link"><ArrowLeft size={14} /> History</Link>
      <header className="run-head">
        <span className="run-head-icon">{run.workflowId ? <Workflow size={20} /> : <Bot size={20} />}</span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1>{run.title}</h1>
          <div className="faint run-meta">
            Run #{run.id} · {TRIGGER_LABELS[run.triggerType] || run.triggerType} · started {timeAgo(run.startedAt || run.createdAt)} · {duration(run.startedAt, run.endedAt) || '—'}
            {run.workflowId && <> · <Link to={`/workflows/${run.workflowId}`}>open workflow <ExternalLink size={11} /></Link></>}
          </div>
        </div>
        <StatusBadge status={run.status} />
        {active && <button className="btn danger sm" onClick={cancel}><CirclePause size={14} /> Stop</button>}
        {!active && run.undoable > 0 && <button className="btn sm" onClick={undo} title="Reverse what this run changed"><Undo2 size={14} /> Undo {run.undoable} change{run.undoable === 1 ? '' : 's'}</button>}
      </header>

      {pending.length > 0 && <div className="grid" style={{ marginBottom: 16 }}>{pending.map((a) => <ApprovalCard key={a.id} approval={a} showRun={false} />)}</div>}

      {run.error && !active && <div className="run-banner err">{run.error}</div>}
      {run.result?.text && !active && (
        <div className="run-banner result">
          <div className="io-label">Result</div>
          <pre className="val">{run.result.text}</pre>
        </div>
      )}

      {(trigger.text || trigger.path || trigger.title || trigger.url) && (
        <div className="card card-pad trigger-card">
          <div className="io-label">What started it</div>
          {trigger.title && <div><strong>{trigger.appName || trigger.app}:</strong> {trigger.title}</div>}
          {trigger.text && <pre className="val">{trigger.text}</pre>}
          {trigger.url && !String(trigger.text || '').includes(trigger.url) && <a href={trigger.url} target="_blank" rel="noreferrer">{trigger.url}</a>}
          {trigger.path && trigger.path !== trigger.text && <code>{trigger.path}</code>}
        </div>
      )}

      <h2 className="section-title">Steps</h2>
      {tree.length ? <ol className="steps">{tree}</ol> : <div className="empty">{active ? 'Starting…' : 'No steps were recorded.'}</div>}

      {decided.length > 0 && (
        <>
          <h2 className="section-title">Approvals</h2>
          <div className="decided">
            {decided.map((a) => (
              <div key={a.id} className="decided-row">
                <StatusBadge status={a.status} />
                <span className="decided-sum">{a.summary}</span>
                <span className="faint">{a.decidedBy ? `by ${a.decidedBy}` : ''} {a.decidedAt ? timeAgo(a.decidedAt) : ''}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
