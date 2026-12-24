import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { addTask, dailyReport, deleteTask, listTasks, updateTask } from '../engine/skills/tasks.js';
import { h } from './_util.js';

const router = Router();
router.use(requireAuth);

router.get('/', h((req) => ({
  tasks: listTasks(req.user.id, { status: String(req.query.status || 'all'), when: String(req.query.when || 'all') }),
})));

router.get('/today', h((req) => dailyReport(req.user.id)));

router.post('/', h((req) => ({ task: addTask(req.user.id, { ...(req.body || {}), source: 'manual' }) })));

router.patch('/:id', h((req) => ({ task: updateTask(req.user.id, Number(req.params.id), req.body || {}).task })));

router.delete('/:id', h((req) => {
  deleteTask(req.user.id, Number(req.params.id));
  return { ok: true };
}));

export default router;
