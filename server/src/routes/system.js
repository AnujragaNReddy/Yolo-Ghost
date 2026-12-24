import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { lanUrls, OLLAMA_URL } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { status as ollamaStatus } from '../engine/ollama.js';
import { nodeGroups } from '../engine/nodes.js';
import { getSettings, saveSettings } from '../engine/settings.js';
import { closeBrowser } from '../engine/skills/browser.js';
import { activeRunCount } from '../engine/runner.js';
import { h, fail } from './_util.js';

const router = Router();
router.use(requireAuth);

router.get('/status', h(async (req) => ({
  ollama: await ollamaStatus(),
  settings: getSettings(req.user.id),
  serverUrls: lanUrls(),
  activeRuns: activeRunCount(),
})));

router.get('/node-types', h((req) => ({ groups: nodeGroups(req.user.id) })));

router.get('/settings', h((req) => ({ settings: getSettings(req.user.id), ollamaUrl: OLLAMA_URL })));

router.put('/settings', h(async (req) => {
  const b = req.body || {};
  const patch = {};
  if (typeof b.defaultModel === 'string') patch.defaultModel = b.defaultModel.trim().slice(0, 100);
  if (typeof b.browserHeadless === 'boolean') patch.browserHeadless = b.browserHeadless;
  if (typeof b.automationsPaused === 'boolean') patch.automationsPaused = b.automationsPaused;
  if (Array.isArray(b.blockedSites)) {
    patch.blockedSites = [...new Set(b.blockedSites.map((x) => String(x).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean))].slice(0, 200);
  }
  if (Array.isArray(b.fileRoots)) {
    const roots = [...new Set(b.fileRoots.map((r) => String(r).trim()).filter(Boolean))].slice(0, 20);
    for (const r of roots) {
      if (!path.isAbsolute(r)) throw fail(400, `Use a full folder path: ${r}`);
      const resolved = path.resolve(r);
      // A whole drive or the home folder root is too broad to hand to an AI.
      if (path.parse(resolved).root === resolved) throw fail(400, `A whole drive is too broad: ${r}. Pick a folder.`);
    }
    for (const r of roots) await fs.mkdir(r, { recursive: true });
    patch.fileRoots = roots.map((r) => path.resolve(r));
  }
  const settings = saveSettings(req.user.id, patch);
  if ('browserHeadless' in patch) await closeBrowser(req.user.id);
  const { refreshWatchers } = await import('../engine/triggers.js');
  await refreshWatchers();
  return { settings };
}));

export default router;
