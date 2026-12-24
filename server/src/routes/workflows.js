import { Router } from 'express';
import db, { json } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { isTrigger, validateGraph } from '../engine/nodes.js';
import { publicRun, startRun, normLevel } from '../engine/runner.js';
import { refreshWatchers } from '../engine/triggers.js';
import { fail, h, str } from './_util.js';

const router = Router();
router.use(requireAuth);

const MODES = ['read', 'reversible', 'ask'];

function publicWorkflow(w, lastRun) {
  const graph = json(w.graph, { nodes: [], edges: [] });
  return {
    id: w.id,
    name: w.name,
    description: w.description,
    graph,
    enabled: !!w.enabled,
    approvalMode: w.approval_mode,
    trigger: graph.nodes.find((n) => isTrigger(n.type))?.type || null,
    stepCount: graph.nodes.length,
    problems: validateGraph(graph),
    lastFiredAt: w.last_fired_at || null,
    lastRun: lastRun ? publicRun(lastRun) : undefined,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
  };
}

function cleanGraph(g) {
  const nodes = (Array.isArray(g?.nodes) ? g.nodes : []).slice(0, 200).map((n) => ({
    id: str(n.id, 64),
    type: str(n.type, 64),
    position: { x: Number(n.position?.x) || 0, y: Number(n.position?.y) || 0 },
    data: { label: str(n.data?.label, 80), config: n.data?.config && typeof n.data.config === 'object' ? n.data.config : {} },
  }));
  const edges = (Array.isArray(g?.edges) ? g.edges : []).slice(0, 400).map((e) => ({
    id: str(e.id, 100),
    source: str(e.source, 64),
    target: str(e.target, 64),
    sourceHandle: e.sourceHandle ? str(e.sourceHandle, 16) : null,
  }));
  return { nodes, edges };
}

const own = (req) => {
  const w = db.prepare('SELECT * FROM workflows WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!w) throw fail(404, 'Workflow not found');
  return w;
};

const lastRunOf = db.prepare('SELECT * FROM runs WHERE workflow_id = ? ORDER BY id DESC LIMIT 1');

router.get('/', h((req) => ({
  workflows: db.prepare('SELECT * FROM workflows WHERE user_id = ? ORDER BY updated_at DESC').all(req.user.id).map((w) => publicWorkflow(w, lastRunOf.get(w.id))),
})));

router.post('/', h((req, res) => {
  const b = req.body || {};
  const name = str(b.name, 80).trim() || 'Untitled workflow';
  const graph = b.graph ? cleanGraph(b.graph) : {
    nodes: [{ id: 'trigger', type: 'trigger.manual', position: { x: 80, y: 160 }, data: { label: 'Run manually', config: {} } }],
    edges: [],
  };
  const r = db.prepare('INSERT INTO workflows (user_id, name, description, graph, approval_mode) VALUES (?, ?, ?, ?, ?)').run(
    req.user.id, name, str(b.description, 500), JSON.stringify(graph), MODES.includes(b.approvalMode) ? b.approvalMode : normLevel(b.approvalMode)
  );
  res.status(201);
  return { workflow: publicWorkflow(db.prepare('SELECT * FROM workflows WHERE id = ?').get(r.lastInsertRowid)) };
}));

router.get('/:id', h((req) => {
  const w = own(req);
  return { workflow: publicWorkflow(w, lastRunOf.get(w.id)) };
}));

router.put('/:id', h(async (req) => {
  const w = own(req);
  const b = req.body || {};
  const graph = b.graph ? cleanGraph(b.graph) : json(w.graph);
  const enabled = b.enabled === undefined ? !!w.enabled : !!b.enabled;
  if (enabled && validateGraph(graph).length) throw fail(400, `Fix this before switching it on: ${validateGraph(graph)[0]}`);
  db.prepare("UPDATE workflows SET name = ?, description = ?, graph = ?, enabled = ?, approval_mode = ?, updated_at = datetime('now') WHERE id = ?").run(
    str(b.name ?? w.name, 80).trim() || 'Untitled workflow',
    str(b.description ?? w.description, 500),
    JSON.stringify(graph),
    enabled ? 1 : 0,
    MODES.includes(b.approvalMode) ? b.approvalMode : b.approvalMode ? normLevel(b.approvalMode) : w.approval_mode,
    w.id
  );
  await refreshWatchers();
  return { workflow: publicWorkflow(db.prepare('SELECT * FROM workflows WHERE id = ?').get(w.id)) };
}));

router.delete('/:id', h(async (req) => {
  own(req);
  db.prepare('DELETE FROM workflows WHERE id = ?').run(Number(req.params.id));
  await refreshWatchers();
  return { ok: true };
}));

/** Run it now, whatever its trigger. */
router.post('/:id/run', h((req, res) => {
  const w = own(req);
  const problems = validateGraph(json(w.graph));
  if (problems.length) throw fail(400, problems[0]);
  const text = str(req.body?.text, 8000);
  const run = startRun({ userId: req.user.id, workflowId: w.id, title: w.name, triggerType: 'manual', triggerData: { text, ...(req.body?.data || {}) } });
  res.status(202);
  return { run: publicRun(run) };
}));

export default router;
