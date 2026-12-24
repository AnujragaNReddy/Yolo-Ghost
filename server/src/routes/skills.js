import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { getSkill, publicSkill, publicSkills, saveSkillSettings, setEnabled, skillSettings } from '../engine/skills/index.js';
import { installSkill, PERMISSIONS, uninstallSkill } from '../engine/skills/external.js';
import { fail, h, str } from './_util.js';

const router = Router();
router.use(requireAuth);

// Installing code is only allowed from this computer, not from another device on the network.
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

const own = (req) => {
  const s = getSkill(String(req.params.id));
  if (!s) throw fail(404, 'Skill not found');
  return s;
};

router.get('/', h((req) => ({ skills: publicSkills(req.user.id), permissions: PERMISSIONS })));

router.put('/:id/enabled', h((req) => {
  const s = own(req);
  setEnabled(req.user.id, s.id, req.body?.enabled === true);
  return { skill: publicSkill(s, req.user.id) };
}));

router.put('/:id/settings', h((req) => {
  const s = own(req);
  saveSkillSettings(req.user.id, s.id, req.body || {});
  return { skill: publicSkill(s, req.user.id) };
}));

router.post('/:id/test', h(async (req) => {
  const s = own(req);
  if (!s.test) throw fail(400, 'This skill has no connection test.');
  return { message: await s.test(skillSettings(req.user.id, s.id)) };
}));

router.post('/install', h(async (req) => {
  if (!isLocal(req)) throw fail(403, 'Skills can only be installed from the computer Ghost runs on.');
  const id = await installSkill(str(req.body?.path, 1000));
  return { skill: publicSkill(getSkill(id), req.user.id) };
}));

router.delete('/:id', h(async (req) => {
  const s = own(req);
  if (!s.external) throw fail(400, 'Built-in skills can be switched off but not removed.');
  if (!isLocal(req)) throw fail(403, 'Skills can only be removed from the computer Ghost runs on.');
  await uninstallSkill(s.id);
  return { ok: true };
}));

export default router;
