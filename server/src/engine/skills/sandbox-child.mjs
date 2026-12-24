// Runs one third-party skill inside a Node process started with --permission.
// It imports nothing from Ghost: the skill talks to Ghost only through the
// `ghost` object, whose calls go over IPC and are checked by the host.

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , dir, main] = process.argv;
const pending = new Map();
let seq = 0;

let mod;
try {
  mod = await import(pathToFileURL(path.join(dir, main)).href);
} catch (e) {
  process.stderr.write(`Could not load the skill: ${e.message}\n`);
  process.exit(1);
}

function api(callId, method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    process.send({ type: 'api', id, callId, method, params });
  });
}

function ghostFor(callId) {
  const call = (method) => (...params) => api(callId, method, params);
  return Object.freeze({
    ai: call('ai'),
    files: Object.freeze({ list: call('files.list'), read: call('files.read'), write: call('files.write') }),
    tasks: Object.freeze({ list: call('tasks.list'), add: call('tasks.add') }),
    notify: call('notify'),
    settings: call('settings'),
  });
}

process.on('message', async (m) => {
  if (m?.type === 'api-result') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error));
    else p.resolve(m.result);
    return;
  }
  if (m?.type === 'call') {
    try {
      const fn = (mod.actions || mod.default?.actions || {})[m.action];
      if (typeof fn !== 'function') throw new Error(`This skill has no code for ${m.action}`);
      const result = await fn(m.args || {}, ghostFor(m.id));
      process.send({ type: 'result', id: m.id, result: result ?? {} });
    } catch (e) {
      process.send({ type: 'result', id: m.id, error: String(e?.message || e) });
    }
  }
});
