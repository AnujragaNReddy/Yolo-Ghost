import { Router } from 'express';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { cancelRun, decideApproval, publicApproval, publicRun, publicStep, stopAllRuns, undoRun } from '../engine/runner.js';
import { fail, h, str } from './_util.js';

export const runsRouter = Router();
runsRouter.use(requireAuth);

runsRouter.get('/', h((req) => {
  const { status, workflowId, agentId } = req.query;
  const limit = Math.min(200, Number(req.query.limit) || 50);
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const where = ['user_id = ?', 'id < ?'];
  const args = [req.user.id, before];
  if (status) { where.push('status = ?'); args.push(String(status)); }
  if (workflowId) { where.push('workflow_id = ?'); args.push(Number(workflowId)); }
  if (agentId) { where.push('agent_id = ?'); args.push(Number(agentId)); }
  const rows = db.prepare(`SELECT * FROM runs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit);
  return { runs: rows.map(publicRun) };
}));

runsRouter.get('/stats', h((req) => {
  const since = Date.now() - 24 * 3600e3;
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM runs WHERE user_id = ? AND created_at >= ? GROUP BY status').all(req.user.id, since);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  const pending = db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE user_id = ? AND status = 'pending'").get(req.user.id).n;
  return { last24h: by, total24h: rows.reduce((s, r) => s + r.n, 0), pendingApprovals: pending };
}));

// The emergency stop.
runsRouter.post('/stop-all', h((req) => ({ stopped: stopAllRuns(req.user.id) })));

runsRouter.get('/:id', h((req) => {
  const run = db.prepare('SELECT * FROM runs WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!run) throw fail(404, 'Run not found');
  const steps = db.prepare('SELECT * FROM run_steps WHERE run_id = ? ORDER BY id').all(run.id).map(publicStep);
  const approvals = db.prepare('SELECT a.*, r.title AS run_title FROM approvals a JOIN runs r ON r.id = a.run_id WHERE a.run_id = ? ORDER BY a.id').all(run.id).map(publicApproval);
  return { run: publicRun(run), steps, approvals };
}));

runsRouter.post('/:id/cancel', h((req) => ({ run: cancelRun(req.user.id, Number(req.params.id)) })));

runsRouter.post('/:id/undo', h((req) => undoRun(req.user.id, Number(req.params.id))));

runsRouter.get('/:id/undo', h((req) => {
  const run = db.prepare('SELECT id FROM runs WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!run) throw fail(404, 'Run not found');
  const rows = db.prepare('SELECT kind, data, undone_at, undo_error FROM undo_log WHERE run_id = ? ORDER BY id').all(run.id);
  return { changes: rows.map((r) => ({ kind: r.kind, data: JSON.parse(r.data), undoneAt: r.undone_at, error: r.undo_error })) };
}));

runsRouter.delete('/', h((req) => {
  const r = db.prepare("DELETE FROM runs WHERE user_id = ? AND status NOT IN ('queued', 'running', 'waiting_approval')").run(req.user.id);
  return { deleted: r.changes };
}));

export const approvalsRouter = Router();
approvalsRouter.use(requireAuth);

approvalsRouter.get('/', h((req) => {
  const status = req.query.status ? String(req.query.status) : null;
  const rows = db
    .prepare(`SELECT a.*, r.title AS run_title FROM approvals a JOIN runs r ON r.id = a.run_id WHERE a.user_id = ? ${status ? 'AND a.status = ?' : ''} ORDER BY a.id DESC LIMIT 100`)
    .all(...[req.user.id, ...(status ? [status] : [])]);
  return { approvals: rows.map(publicApproval) };
}));

approvalsRouter.post('/:id', h((req) => ({
  approval: decideApproval(req.user.id, Number(req.params.id), req.body?.approved === true, 'web', str(req.body?.note, 500)),
})));
