import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { deleteSecret, listSecrets, setSecret } from '../engine/safety.js';
import { h, str } from './_util.js';

// The vault. Values go in and are never sent back out: not to the web app,
// not to the phone, not to a model.
const router = Router();
router.use(requireAuth);

router.get('/', h((req) => ({ secrets: listSecrets(req.user.id) })));

router.put('/:name', h((req) => {
  setSecret(req.user.id, String(req.params.name), str(req.body?.value, 4000));
  return { secrets: listSecrets(req.user.id) };
}));

router.delete('/:name', h((req) => {
  deleteSecret(req.user.id, String(req.params.name));
  return { secrets: listSecrets(req.user.id) };
}));

export default router;
