import db, { json } from '../db.js';
import { BROWSER_HEADLESS, DEFAULT_FILE_ROOTS, DEFAULT_MODEL } from '../config.js';

const DEFAULTS = () => ({
  defaultModel: DEFAULT_MODEL,
  fileRoots: [...DEFAULT_FILE_ROOTS],
  browserHeadless: BROWSER_HEADLESS,
});

export function getSettings(userId) {
  const row = db.prepare('SELECT data FROM settings WHERE user_id = ?').get(userId);
  return { ...DEFAULTS(), ...json(row?.data, {}) };
}

export function saveSettings(userId, patch) {
  const next = { ...getSettings(userId), ...patch };
  db.prepare(
    'INSERT INTO settings (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data'
  ).run(userId, JSON.stringify(next));
  return next;
}
