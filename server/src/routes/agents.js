import { Router } from 'express';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { allSkills, enabledSkillIds } from '../engine/skills/index.js';
import { LEVELS, normLevel, publicAgent, publicRun, startRun } from '../engine/runner.js';
import { fail, h, str } from './_util.js';

const router = Router();
router.use(requireAuth);


function clean(body, current = {}) {
  const b = { ...current, ...body };
  const name = str(b.name, 60).trim();
  if (!name) throw fail(400, 'Give the agent a name.');
  return {
    name,
    emoji: str(b.emoji || '👻', 8),
    description: str(b.description, 300),
    instructions: str(b.instructions, 8000),
    model: str(b.model, 100),
    tools: JSON.stringify((Array.isArray(b.tools) ? b.tools : []).filter((t) => allSkills().some((s) => s.id === t))),
    approval_mode: LEVELS.includes(b.approvalMode) ? b.approvalMode : normLevel(b.approvalMode),
    max_steps: Math.min(60, Math.max(1, Number(b.maxSteps) || 12)),
  };
}

const own = (req) => {
  const a = db.prepare('SELECT * FROM agents WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!a) throw fail(404, 'Agent not found');
  return a;
};

router.get('/', h((req) => ({
  agents: db.prepare('SELECT * FROM agents WHERE user_id = ? ORDER BY updated_at DESC').all(req.user.id).map(publicAgent),
  toolGroups: (() => {
    const on = new Set(enabledSkillIds(req.user.id));
    return allSkills().filter((s) => on.has(s.id)).map((s) => ({ id: s.id, label: s.name, description: s.description, icon: s.icon, color: s.color }));
  })(),
})));

router.post('/', h((req, res) => {
  const a = clean(req.body || {});
  const r = db
    .prepare('INSERT INTO agents (user_id, name, emoji, description, instructions, model, tools, approval_mode, max_steps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(req.user.id, a.name, a.emoji, a.description, a.instructions, a.model, a.tools, a.approval_mode, a.max_steps);
  res.status(201);
  return { agent: publicAgent(db.prepare('SELECT * FROM agents WHERE id = ?').get(r.lastInsertRowid)) };
}));

router.get('/:id', h((req) => ({ agent: publicAgent(own(req)) })));

router.put('/:id', h((req) => {
  const cur = publicAgent(own(req));
  const a = clean(req.body || {}, cur);
  db.prepare(
    "UPDATE agents SET name = ?, emoji = ?, description = ?, instructions = ?, model = ?, tools = ?, approval_mode = ?, max_steps = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(a.name, a.emoji, a.description, a.instructions, a.model, a.tools, a.approval_mode, a.max_steps, cur.id);
  return { agent: publicAgent(db.prepare('SELECT * FROM agents WHERE id = ?').get(cur.id)) };
}));

router.delete('/:id', h((req) => {
  own(req);
  db.prepare('DELETE FROM agents WHERE id = ?').run(Number(req.params.id));
  return { ok: true };
}));

/** Hand the agent a task right now. */
router.post('/:id/run', h((req, res) => {
  const a = own(req);
  const task = str(req.body?.task, 8000).trim();
  if (!task) throw fail(400, 'Describe the task.');
  const run = startRun({ userId: req.user.id, agentId: a.id, title: `${a.emoji} ${a.name}: ${task.slice(0, 60)}`, triggerType: 'agent', triggerData: { text: task }, task });
  res.status(202);
  return { run: publicRun(run) };
}));

export default router;
