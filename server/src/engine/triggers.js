import fs from 'node:fs';
import path from 'node:path';
import db, { json } from '../db.js';
import { globToRegex, safePath } from './skills/files.js';
import { checkPage } from './skills/browser.js';
import { sendDueReminders } from './skills/tasks.js';
import { isTrigger } from './nodes.js';
import { startRun } from './runner.js';
import { getSettings } from './settings.js';

// What starts workflows without anyone pressing Run: the clock, new files,
// and the phone (notifications and shares).

function triggerOf(wf) {
  const graph = json(wf.graph, { nodes: [] });
  return (graph.nodes || []).find((n) => isTrigger(n.type)) || null;
}

function enabledWith(type, userId = null) {
  const rows = userId
    ? db.prepare('SELECT * FROM workflows WHERE enabled = 1 AND user_id = ?').all(userId)
    : db.prepare('SELECT * FROM workflows WHERE enabled = 1').all();
  return rows.map((wf) => ({ wf, trigger: triggerOf(wf) })).filter((x) => x.trigger?.type === type);
}

function fire(wf, triggerType, triggerData) {
  // "Pause automations" in Settings stops every trigger until switched back.
  if (getSettings(wf.user_id).automationsPaused) return { id: null, paused: true };
  db.prepare('UPDATE workflows SET last_fired_at = ? WHERE id = ?').run(Date.now(), wf.id);
  return startRun({ userId: wf.user_id, workflowId: wf.id, title: wf.name, triggerType, triggerData });
}

const has = (hay, needle) => !needle || String(hay || '').toLowerCase().includes(String(needle).toLowerCase());

/** The phone sent a notification or a share: start every workflow it matches. */
export function fireDeviceEvent(userId, kind, data) {
  const started = [];
  for (const { wf, trigger } of enabledWith(`trigger.${kind}`, userId)) {
    const c = trigger.data?.config || {};
    if (kind === 'notification') {
      if (!has(`${data.app} ${data.appName}`, c.app)) continue;
      if (!has(`${data.title}\n${data.text}`, c.contains)) continue;
    } else if (kind === 'share') {
      if (!has(`${data.subject}\n${data.text}\n${data.url}`, c.contains)) continue;
    }
    const r = fire(wf, kind, data);
    if (r.id) started.push(r.id);
  }
  return started;
}

// ---------------------------------------------------------------- schedule

const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function scheduleDue(config, lastFiredAt, at = new Date()) {
  const t = at.getTime();
  if ((config.mode || 'every') === 'every') {
    const every = Math.max(1, Number(config.minutes) || 60) * 60e3;
    return !lastFiredAt || t - lastFiredAt >= every;
  }
  const [h, m] = String(config.time || '09:00').split(':').map(Number);
  const target = new Date(at);
  target.setHours(h || 0, m || 0, 0, 0);
  // Fire within 30 minutes of the time, once that day (not hours late after a restart).
  const inWindow = t >= target.getTime() && t - target.getTime() < 30 * 60e3;
  const firedToday = lastFiredAt && localDay(new Date(lastFiredAt)) === localDay(at);
  return inWindow && !firedToday;
}

function tick() {
  for (const { wf, trigger } of enabledWith('trigger.schedule')) {
    const config = trigger.data?.config || {};
    // An "every N minutes" workflow waits one interval after being switched on.
    const last = wf.last_fired_at || (config.mode === 'daily' ? 0 : Date.parse(`${String(wf.updated_at).replace(" ", "T")}Z`) || 0);
    if (scheduleDue(config, last)) fire(wf, 'schedule', { time: new Date().toISOString(), date: localDay(new Date()) });
  }
  sendDueReminders().catch((e) => console.warn(`[ghost] Reminders: ${e.message}`));
  checkWebPages();
}

// ---------------------------------------------------------------- web pages

const lastChecked = new Map(); // workflowId -> time
let checking = false;

async function checkWebPages() {
  if (checking) return;
  checking = true;
  try {
    for (const { wf, trigger } of enabledWith('trigger.webchange')) {
      const c = trigger.data?.config || {};
      if (!c.url || getSettings(wf.user_id).automationsPaused) continue;
      const every = Math.max(5, Number(c.minutes) || 30) * 60e3;
      if (Date.now() - (lastChecked.get(wf.id) || 0) < every) continue;
      lastChecked.set(wf.id, Date.now());
      try {
        const r = await checkPage(wf.user_id, c.url, c.selector || '');
        if (r.changed) fire(wf, 'webchange', { ...r, addedText: r.added.join('\n'), removedText: r.removed.join('\n'), text: r.added.join('\n') });
      } catch (e) {
        console.warn(`[ghost] Could not check ${c.url} for "${wf.name}": ${e.message}`);
      }
    }
  } finally {
    checking = false;
  }
}

// ---------------------------------------------------------------- folders

const watchers = new Map(); // workflowId -> { watcher, key }
const recent = new Map(); // path -> time (debounce duplicate events)

function settle(file, cb, tries = 0) {
  // Wait until the file stops growing (a download or copy in progress).
  fs.stat(file, (err, a) => {
    if (err || !a.isFile()) return;
    setTimeout(() => fs.stat(file, (err2, b) => {
      if (err2) return;
      if (b.size === a.size || tries > 10) cb(b);
      else settle(file, cb, tries + 1);
    }), 1200);
  });
}

export async function refreshWatchers() {
  const wanted = new Map();
  for (const { wf, trigger } of enabledWith('trigger.file')) {
    const c = trigger.data?.config || {};
    if (!c.folder) continue;
    try {
      const folder = await safePath(wf.user_id, c.folder);
      wanted.set(wf.id, { wf, folder, pattern: c.pattern || '*', key: `${folder}|${c.pattern}` });
    } catch (e) {
      console.warn(`[ghost] Not watching "${c.folder}" for "${wf.name}": ${e.message}`);
    }
  }
  for (const [id, w] of watchers) {
    if (wanted.get(id)?.key !== w.key) {
      w.watcher.close();
      watchers.delete(id);
    }
  }
  for (const [id, { wf, folder, pattern, key }] of wanted) {
    if (watchers.has(id)) continue;
    try {
      fs.mkdirSync(folder, { recursive: true });
      const re = globToRegex(pattern);
      const watcher = fs.watch(folder, { recursive: true }, (event, name) => {
        if (!name) return;
        const file = path.join(folder, name.toString());
        if (!re.test(path.basename(file))) return;
        const seen = recent.get(file);
        if (seen && Date.now() - seen < 5000) return;
        recent.set(file, Date.now());
        settle(file, () => {
          const current = db.prepare('SELECT * FROM workflows WHERE id = ? AND enabled = 1').get(id);
          if (!current) return;
          fire(current, 'file', { path: file, name: path.basename(file), folder: path.dirname(file), ext: path.extname(file).slice(1).toLowerCase(), text: file });
        });
      });
      watcher.on('error', (e) => console.warn(`[ghost] Folder watch stopped for "${wf.name}": ${e.message}`));
      watchers.set(id, { watcher, key });
    } catch (e) {
      console.warn(`[ghost] Cannot watch ${folder}: ${e.message}`);
    }
  }
  if (recent.size > 2000) recent.clear();
}

let timer = null;
export function startTriggers() {
  timer = setInterval(tick, 20_000);
  tick();
  refreshWatchers();
}

export function stopTriggers() {
  clearInterval(timer);
  for (const w of watchers.values()) w.watcher.close();
  watchers.clear();
}
