import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import {
  ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, MarkerType, addEdge, useEdgesState, useNodesState, useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ArrowLeft, CircleAlert, ExternalLink, LoaderCircle, MousePointerClick, Play, Save, X } from 'lucide-react';
import StepNode from './StepNode.jsx';
import Inspector from './Inspector.jsx';
import Icon, { GROUP_COLORS, groupOf } from '../../components/Icon.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { APPROVAL_MODES } from '../../lib/format.js';
import { useGhost } from '../../context/GhostContext.jsx';
import { useSocketEvent } from '../../context/SocketContext.jsx';
import { useTheme } from '../../context/ThemeContext.jsx';
import './builder.css';

const nodeTypes = { step: StepNode };
const isTrigger = (t) => String(t).startsWith('trigger.');

function toFlow(graph, nodeType) {
  return {
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      type: 'step',
      position: n.position || { x: 0, y: 0 },
      data: { ghostType: n.type, label: n.data?.label || '', config: n.data?.config || {}, def: nodeType(n.type) },
    })),
    edges: graph.edges.map((e) => decorateEdge(e)),
  };
}

function decorateEdge(e) {
  const branch = e.sourceHandle;
  return {
    ...e,
    id: e.id || `${e.source}-${e.target}-${branch || ''}`,
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    label: branch === 'true' ? 'Yes' : branch === 'false' ? 'No' : undefined,
    className: branch ? `edge-${branch}` : undefined,
  };
}

function toGraph(nodes, edges) {
  return {
    nodes: nodes.map((n) => ({ id: n.id, type: n.data.ghostType, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, data: { label: n.data.label, config: n.data.config } })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle || null })),
  };
}

function newId(type, nodes) {
  const base = type.split('.').pop().replace(/[^a-z]/gi, '').toLowerCase() || 'step';
  let i = 1;
  while (nodes.some((n) => n.id === `${base}${i}`)) i++;
  return `${base}${i}`;
}

function Palette({ groups, onAdd, hasTrigger }) {
  const [q, setQ] = useState('');
  return (
    <aside className="palette">
      <input className="input palette-search" placeholder="Find a step…" value={q} onChange={(e) => setQ(e.target.value)} />
      {groups.map((g) => {
        const items = g.nodes.filter((n) => !q || `${n.label} ${n.description}`.toLowerCase().includes(q.toLowerCase()));
        if (!items.length) return null;
        return (
          <div key={g.id} className="palette-group">
            <div className="palette-title" style={{ color: GROUP_COLORS[g.id] }}>{g.label}</div>
            {items.map((n) => {
              const disabled = g.id === 'trigger' && hasTrigger;
              return (
                <button
                  key={n.type}
                  className="palette-item"
                  draggable={!disabled}
                  disabled={disabled}
                  title={disabled ? 'A workflow has one trigger. Delete the current one to swap it.' : n.description}
                  onDragStart={(e) => { e.dataTransfer.setData('application/ghost-node', n.type); e.dataTransfer.effectAllowed = 'move'; }}
                  onClick={() => onAdd(n.type)}
                >
                  <span className="palette-icon" style={{ color: GROUP_COLORS[g.id] }}><Icon name={n.icon} size={14} /></span>
                  {n.label}
                </button>
              );
            })}
          </div>
        );
      })}
    </aside>
  );
}

function Builder() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { api, nodeGroups, nodeType, status, toast } = useGhost();
  const { theme } = useTheme();
  const rf = useReactFlow();
  const wrapper = useRef(null);

  const [wf, setWf] = useState(null);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [agents, setAgents] = useState([]);
  const [run, setRun] = useState(null);
  const [askText, setAskText] = useState(null); // string while the "run with text" box is open

  // Load once the catalogue is known.
  useEffect(() => {
    if (!nodeGroups) return;
    let live = true;
    Promise.all([api.workflow(id), api.agents()]).then(([{ workflow }, { agents: list }]) => {
      if (!live) return;
      const flow = toFlow(workflow.graph, nodeType);
      setWf(workflow);
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setAgents(list);
      setSaved(JSON.stringify({ g: workflow.graph, name: workflow.name, mode: workflow.approvalMode }));
      setTimeout(() => rf.fitView({ padding: 0.2, maxZoom: 1, minZoom: 0.7 }), 50);
    }).catch((e) => { toast(e.message, 'err'); navigate('/workflows'); });
    return () => { live = false; };
  }, [id, nodeGroups]); // eslint-disable-line react-hooks/exhaustive-deps

  const graph = useMemo(() => toGraph(nodes, edges), [nodes, edges]);
  const current = wf ? JSON.stringify({ g: graph, name: wf.name, mode: wf.approvalMode }) : '';
  const dirty = Boolean(wf) && current !== saved;
  const hasTrigger = nodes.some((n) => isTrigger(n.data.ghostType));
  const triggerNode = nodes.find((n) => isTrigger(n.data.ghostType));

  // Leaving with unsaved changes asks first.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (window.confirm('You have unsaved changes. Leave without saving?')) blocker.proceed();
      else blocker.reset();
    }
  }, [blocker]);
  useEffect(() => {
    const onBefore = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [dirty]);

  const problems = useMemo(() => {
    const p = [];
    if (!hasTrigger) p.push('Add a trigger (first group in the list).');
    const reachable = new Set(triggerNode ? [triggerNode.id] : []);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of edges) if (reachable.has(e.source) && !reachable.has(e.target)) { reachable.add(e.target); grew = true; }
    }
    const loose = nodes.filter((n) => !reachable.has(n.id));
    if (hasTrigger && loose.length) p.push(`${loose.length} step(s) not connected to the trigger will not run.`);
    for (const n of nodes) {
      for (const f of n.data.def?.fields || []) {
        if (f.required && !n.data.config?.[f.key] && f.kind !== 'boolean' && !(f.key === 'path' && (n.data.config?.folder))) {
          p.push(`"${n.data.label || n.data.def?.label}" needs ${f.label.toLowerCase()}.`);
          break;
        }
      }
      if (n.data.ghostType === 'ai.agent' && !n.data.config?.agentId) p.push(`"${n.data.label || 'Run agent'}" needs an agent.`);
    }
    return p;
  }, [nodes, edges, hasTrigger, triggerNode]);

  const addNode = useCallback((type, position) => {
    const def = nodeType(type);
    if (!def) return;
    if (isTrigger(type) && nodes.some((n) => isTrigger(n.data.ghostType))) return toast('A workflow has one trigger.', 'warn');
    const config = Object.fromEntries((def.fields || []).filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
    let pos = position;
    if (!pos) {
      // Click-to-add: to the right of the selected step, or the right-most one.
      const anchor = nodes.find((n) => n.id === selectedId) || [...nodes].sort((a, b) => b.position.x - a.position.x)[0];
      pos = anchor ? { x: anchor.position.x + 290, y: anchor.position.y } : { x: 80, y: 160 };
      // Never on top of another step: move down until the spot is free.
      const taken = (p) => nodes.some((n) => Math.abs(n.position.x - p.x) < 230 && Math.abs(n.position.y - p.y) < 110);
      for (let i = 0; i < 20 && taken(pos); i++) pos = { x: pos.x, y: pos.y + 130 };
    }
    const node = { id: newId(type, nodes), type: 'step', position: pos, data: { ghostType: type, label: '', config, def }, selected: true };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), node]);
    // Auto-connect from the selected step when adding by click.
    const from = !position && nodes.find((n) => n.id === selectedId);
    if (from && !isTrigger(type) && !from.data.def?.branches) setEdges((es) => addEdge(decorateEdge({ source: from.id, target: node.id }), es));
    setSelectedId(node.id);
  }, [nodes, selectedId, nodeType, setNodes, setEdges, toast]);

  const onDrop = useCallback((e) => {
    e.preventDefault();
    const type = e.dataTransfer.getData('application/ghost-node');
    if (!type) return;
    const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNode(type, { x: p.x - 110, y: p.y - 40 });
  }, [rf, addNode]);

  const onConnect = useCallback((c) => {
    if (c.source === c.target) return;
    setEdges((es) => addEdge(decorateEdge({ ...c, id: `${c.source}-${c.target}-${c.sourceHandle || ''}` }), es.filter((e) => !(e.source === c.source && e.target === c.target && (e.sourceHandle || null) === (c.sourceHandle || null)))));
  }, [setEdges]);

  const selected = nodes.find((n) => n.id === selectedId);

  function updateSelected(patch) {
    setNodes((ns) => ns.map((n) => (n.id === selectedId ? { ...n, data: { ...n.data, ...patch } } : n)));
  }

  function deleteSelected() {
    setNodes((ns) => ns.filter((n) => n.id !== selectedId));
    setEdges((es) => es.filter((e) => e.source !== selectedId && e.target !== selectedId));
    setSelectedId(null);
  }

  function duplicateSelected() {
    if (!selected || isTrigger(selected.data.ghostType)) return;
    const node = { ...selected, id: newId(selected.data.ghostType, nodes), position: { x: selected.position.x + 30, y: selected.position.y + 110 }, selected: true, data: { ...selected.data, config: { ...selected.data.config } } };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), node]);
    setSelectedId(node.id);
  }

  // Values a step can use: the trigger's, and those of every step before it.
  const vars = useMemo(() => {
    if (!selected) return [];
    const before = new Set();
    const stack = [selected.id];
    while (stack.length) {
      const cur = stack.pop();
      for (const e of edges) if (e.target === cur && !before.has(e.source)) { before.add(e.source); stack.push(e.source); }
    }
    const out = [];
    const trig = nodes.find((n) => before.has(n.id) && isTrigger(n.data.ghostType));
    for (const v of trig?.data.def?.vars || []) out.push({ token: `{{${v}}}`, hint: 'trigger' });
    for (const n of nodes) {
      if (!before.has(n.id) || isTrigger(n.data.ghostType)) continue;
      out.push({ token: `{{nodes.${n.id}.text}}`, hint: n.data.label || n.data.def?.label });
      if (n.data.ghostType === 'file.list') out.push({ token: `{{nodes.${n.id}.count}}`, hint: 'file count' });
      if (n.data.ghostType === 'browser.open') out.push({ token: `{{nodes.${n.id}.title}}`, hint: 'page title' }, { token: `{{nodes.${n.id}.url}}`, hint: 'page address' });
    }
    if (before.size > 1) out.push({ token: '{{last.text}}', hint: 'step just before' });
    return out;
  }, [selected, nodes, edges]);

  async function save({ quiet = false } = {}) {
    setSaving(true);
    try {
      const { workflow } = await api.updateWorkflow(wf.id, { name: wf.name, graph, approvalMode: wf.approvalMode });
      setWf((w) => ({ ...w, ...workflow }));
      setSaved(JSON.stringify({ g: graph, name: workflow.name, mode: workflow.approvalMode }));
      if (!quiet) toast('Saved', 'ok', 1800);
      return true;
    } catch (e) {
      toast(e.message, 'err');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled() {
    if (dirty && !(await save({ quiet: true }))) return;
    try {
      const { workflow } = await api.updateWorkflow(wf.id, { enabled: !wf.enabled });
      setWf((w) => ({ ...w, enabled: workflow.enabled }));
      toast(workflow.enabled ? 'On — it will start by itself' : 'Off', 'ok', 2200);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function startRun(text = '') {
    setAskText(null);
    if (dirty && !(await save({ quiet: true }))) return;
    try {
      const { run: r } = await api.runWorkflow(wf.id, text);
      setRun(r);
      setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, runStatus: undefined } })));
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  // Light up steps as the run reaches them.
  useSocketEvent('run:step', useCallback((s) => {
    if (!run || s.runId !== run.id || !s.nodeId || s.parentId) return;
    setNodes((ns) => ns.map((n) => (n.id === s.nodeId ? { ...n, data: { ...n.data, runStatus: s.status } } : n)));
  }, [run, setNodes]));
  useSocketEvent('run:update', useCallback((r) => {
    if (run && r.id === run.id) setRun(r);
  }, [run]));

  // Ctrl+S saves.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirty && !saving) save(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!wf || !nodeGroups) return <div className="loading-screen"><LoaderCircle className="spin" /></div>;

  const runActive = run && ['queued', 'running', 'waiting_approval'].includes(run.status);
  const models = status?.ollama?.models || [];
  const manual = triggerNode?.data.ghostType === 'trigger.manual';

  return (
    <div className="builder">
      <header className="builder-bar">
        <Link to="/workflows" className="btn ghost sm icon" title="Back to workflows"><ArrowLeft size={16} /></Link>
        <input className="wf-title-input" value={wf.name} onChange={(e) => setWf((w) => ({ ...w, name: e.target.value }))} aria-label="Workflow name" />
        {dirty && <span className="badge">Unsaved</span>}
        <span className="spacer" />
        {problems.length > 0 && (
          <span className="badge warn problems" title={problems.join('\n')}><CircleAlert size={12} /> {problems.length} to fix</span>
        )}
        <select className="select mode-select" value={wf.approvalMode} onChange={(e) => setWf((w) => ({ ...w, approvalMode: e.target.value }))} title={APPROVAL_MODES.find((m) => m.value === wf.approvalMode)?.help}>
          {APPROVAL_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        {!manual && (
          <label className="row enabled-toggle" title="Start automatically when the trigger happens">
            <span className="switch"><input type="checkbox" checked={wf.enabled} onChange={toggleEnabled} /><span /></span>
            <span className="muted">{wf.enabled ? 'On' : 'Off'}</span>
          </label>
        )}
        <button className="btn" onClick={() => save()} disabled={!dirty || saving}><Save size={15} /> Save</button>
        <div className="run-wrap">
          <button className="btn primary" disabled={runActive || !hasTrigger} onClick={() => (manual ? setAskText('') : startRun())}>
            {runActive ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />} Run now
          </button>
          {askText !== null && (
            <div className="ask-pop card">
              <label className="label" htmlFor="ask-text">Text for {'{{trigger.text}}'} (optional)</label>
              <textarea id="ask-text" className="textarea" rows={3} autoFocus value={askText} onChange={(e) => setAskText(e.target.value)} />
              <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
                <button className="btn ghost sm" onClick={() => setAskText(null)}>Cancel</button>
                <button className="btn primary sm" onClick={() => startRun(askText)}><Play size={13} /> Run</button>
              </div>
            </div>
          )}
        </div>
      </header>
      <div className="builder-body">
        <Palette groups={nodeGroups} onAdd={(t) => addNode(t)} hasTrigger={hasTrigger} />
        <div className="canvas" ref={wrapper} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }} onDrop={onDrop}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onSelectionChange={({ nodes: sel }) => setSelectedId(sel.length === 1 ? sel[0].id : null)}
            onNodesDelete={(del) => del.some((n) => n.id === selectedId) && setSelectedId(null)}
            deleteKeyCode={['Backspace', 'Delete']}
            forceColorMode={theme === 'daylight' ? 'light' : 'dark'}
            defaultEdgeOptions={{ markerEnd: { type: MarkerType.ArrowClosed } }}
            snapToGrid
            snapGrid={[10, 10]}
            minZoom={0.3}
            maxZoom={1.6}
          >
            <Background gap={22} size={1.4} color="var(--canvas-dot)" />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeColor={(n) => GROUP_COLORS[groupOf(n.data?.ghostType)]} maskColor="color-mix(in srgb, var(--bg) 70%, transparent)" />
          </ReactFlow>
          {nodes.length <= 1 && (
            <div className="canvas-hint">
              <MousePointerClick size={16} /> Click or drag steps from the left. Connect them by dragging from a step's right dot to the next step.
            </div>
          )}
          {run && (
            <div className={`run-strip s-${run.status}`}>
              <StatusBadge status={run.status} />
              <span>Run #{run.id}{run.error ? ` — ${run.error}` : ''}</span>
              <span className="spacer" />
              <Link to={`/runs/${run.id}`} className="btn sm">Details <ExternalLink size={13} /></Link>
              {!runActive && <button className="btn ghost sm icon" onClick={() => { setRun(null); setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, runStatus: undefined } }))); }} aria-label="Dismiss"><X size={14} /></button>}
            </div>
          )}
        </div>
        <aside className="side">
          {selected ? (
            <Inspector
              key={selected.id}
              node={selected}
              def={selected.data.def}
              vars={vars}
              models={models}
              agents={agents}
              onChange={updateSelected}
              onDelete={deleteSelected}
              onDuplicate={duplicateSelected}
            />
          ) : (
            <div className="side-empty">
              <h3>{wf.name}</h3>
              <textarea className="textarea" rows={3} placeholder="Describe what this workflow does (optional)" value={wf.description || ''} onChange={(e) => setWf((w) => ({ ...w, description: e.target.value }))} onBlur={() => api.updateWorkflow(wf.id, { description: wf.description }).catch(() => {})} />
              <p className="muted">Select a step to change its settings.</p>
              {problems.length > 0 && (
                <ul className="problem-list">{problems.map((p) => <li key={p}><CircleAlert size={13} /> {p}</li>)}</ul>
              )}
              <div className="legend">
                {Object.entries(GROUP_COLORS).map(([g, c]) => <span key={g}><i style={{ background: c }} />{g}</span>)}
              </div>
              <p className="faint" style={{ fontSize: 12 }}>Delete removes the selected step or connection. Ctrl+S saves.</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export default function WorkflowBuilder() {
  return (
    <ReactFlowProvider>
      <Builder />
    </ReactFlowProvider>
  );
}
