import { fork } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../../config.js';
import { extractText } from '../docs.js';
import { backupFile, isSensitiveFile } from '../safety.js';
import { exists, globToRegex, safePath } from './files.js';
import { addTask, listTasks } from './tasks.js';
import { sendToPhone } from './phone.js';

// Skills made by other developers. Each one lives in DATA_DIR/skills/<id>/
// with a skill.json manifest and a main.js, and runs in its own Node process
// under the permission model: it can read only its own folder, has no network
// unless it declares "network", and cannot start processes or write files.
// Everything else goes through the Ghost API below, which checks the skill's
// declared permissions and the action's declared effect, and journals changes
// so they can be undone.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(__dirname, 'sandbox-child.mjs');
export const SKILLS_DIR = path.join(DATA_DIR, 'skills');

export const PERMISSIONS = {
  ai: 'Ask the local AI model',
  'files.read': 'Read files in your allowed folders',
  'files.write': 'Create and change files in your allowed folders (can be undone)',
  'tasks.read': 'Read your task list',
  'tasks.write': 'Add tasks',
  notify: 'Send notifications to your phone',
  network: 'Connect to the internet',
};

const ID = /^[a-z][a-z0-9]{1,30}$/;
const RESERVED = new Set(['files', 'file', 'browser', 'phone', 'tasks', 'task', 'email', 'dev', 'code', 'git', 'android', 'ai', 'logic', 'trigger', 'core']);

let loaded = [];
export const externalSkills = () => loaded;

/** Checks a manifest; returns a list of problems (empty = fine). */
export function validateManifest(m) {
  const p = [];
  if (!m || typeof m !== 'object') return ['skill.json is not a JSON object'];
  if (!ID.test(m.id || '')) p.push('id must be 2–31 lowercase letters/digits, starting with a letter');
  if (RESERVED.has(m.id)) p.push(`id "${m.id}" is reserved`);
  if (!m.name) p.push('name is required');
  if (!/^\d+\.\d+\.\d+/.test(m.version || '')) p.push('version must look like 1.0.0');
  for (const perm of m.permissions || []) if (!PERMISSIONS[perm]) p.push(`unknown permission "${perm}"`);
  if (!Array.isArray(m.actions) || !m.actions.length) p.push('at least one action is required');
  for (const a of m.actions || []) {
    if (!String(a.name || '').startsWith(`${m.id}.`) || !/^[a-z0-9]+\.[a-z0-9_]+$/.test(a.name)) p.push(`action "${a.name}" must be named ${m.id}.something`);
    if (!['read', 'reversible', 'consequential'].includes(a.effect)) p.push(`action "${a.name}" needs effect read, reversible or consequential`);
    if (!a.description) p.push(`action "${a.name}" needs a description`);
  }
  return p;
}

// ---------------------------------------------------------------- processes

const procs = new Map(); // skillId -> { child, calls, timer }
const IDLE = 5 * 60e3;

function start(skill) {
  const allowRead = [skill.dir, CHILD];
  const child = fork(CHILD, [skill.dir, skill.main], {
    execArgv: ['--permission', ...allowRead.map((p) => `--allow-fs-read=${p}`), ...(skill.permissionsList.includes('network') ? ['--allow-net'] : [])],
    env: { NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  const p = { child, calls: new Map(), timer: null, stderr: '' };
  child.stderr.on('data', (d) => {
    p.stderr = (p.stderr + d).slice(-4000);
  });
  child.stdout.on('data', () => {});
  child.on('message', (m) => onMessage(skill, p, m));
  child.on('exit', (code) => {
    procs.delete(skill.id);
    for (const c of p.calls.values()) c.reject(new Error(`The ${skill.name} skill stopped (exit ${code}). ${p.stderr.split('\n').filter(Boolean).slice(-2).join(' ')}`));
  });
  procs.set(skill.id, p);
  return p;
}

function proc(skill) {
  const p = procs.get(skill.id) || start(skill);
  clearTimeout(p.timer);
  p.timer = setTimeout(() => p.child.kill(), IDLE);
  return p;
}

let seq = 0;
function call(skill, action, args, ctx) {
  const p = proc(skill);
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      p.calls.delete(id);
      p.child.kill();
      reject(new Error(`${action.name} took longer than 10 minutes.`));
    }, 10 * 60e3);
    const done = (fn) => (v) => {
      clearTimeout(timer);
      p.calls.delete(id);
      ctx.signal?.removeEventListener('abort', onAbort);
      fn(v);
    };
    const onAbort = () => {
      p.child.kill();
      done(reject)(Object.assign(new Error('Cancelled'), { cancelled: true }));
    };
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
    p.calls.set(id, { resolve: done(resolve), reject: done(reject), ctx, action });
    p.child.send({ type: 'call', id, action: action.name, args });
  });
}

async function onMessage(skill, p, m) {
  if (m?.type === 'result') {
    const c = p.calls.get(m.id);
    if (!c) return;
    if (m.error) c.reject(new Error(String(m.error).slice(0, 500)));
    else c.resolve(m.result && typeof m.result === 'object' ? m.result : { text: String(m.result ?? '') });
  } else if (m?.type === 'api') {
    const c = p.calls.get(m.callId);
    const reply = (body) => p.child.connected && p.child.send({ type: 'api-result', id: m.id, ...body });
    if (!c) return reply({ error: 'This call has ended.' });
    try {
      reply({ result: await hostApi(skill, c.action, c.ctx, m.method, m.params || []) });
    } catch (e) {
      reply({ error: e.message });
    }
  }
}

// ---------------------------------------------------------------- the Ghost API skills get

function need(skill, perm) {
  if (!skill.permissionsList.includes(perm)) throw new Error(`The ${skill.name} skill did not ask for the "${perm}" permission.`);
}
function mayChange(action) {
  if (action.effect === 'read') throw new Error(`${action.name} is declared read-only, so it cannot change anything.`);
}

async function hostApi(skill, action, ctx, method, params) {
  switch (method) {
    case 'ai': {
      need(skill, 'ai');
      const [prompt, opts] = params;
      return ctx.ai(String(prompt).slice(0, 60_000), { json: Boolean(opts?.json) });
    }
    case 'files.list': {
      need(skill, 'files.read');
      const dir = await safePath(ctx.userId, params[0]);
      const re = globToRegex(params[1] || '*');
      const entries = await fs.readdir(dir, { withFileTypes: true });
      return entries.filter((e) => re.test(e.name)).slice(0, 2000).map((e) => ({ name: e.name, path: path.join(dir, e.name), folder: e.isDirectory() }));
    }
    case 'files.read': {
      need(skill, 'files.read');
      const file = await safePath(ctx.userId, params[0]);
      if (isSensitiveFile(file)) throw new Error(`${path.basename(file)} looks like a password or key file; skills cannot read it.`);
      return (await extractText(file, 2_000_000)).text;
    }
    case 'files.write': {
      need(skill, 'files.write');
      mayChange(action);
      const [p, content, opts] = params;
      const file = await safePath(ctx.userId, p);
      if (isSensitiveFile(file)) throw new Error('Skills cannot write password or key files.');
      await fs.mkdir(path.dirname(file), { recursive: true });
      if (await exists(file)) ctx.journal('overwrite', { path: file, backup: await backupFile(ctx.userId, file) });
      else ctx.journal('create', { path: file });
      await (opts?.append ? fs.appendFile(file, String(content)) : fs.writeFile(file, String(content)));
      return file;
    }
    case 'tasks.list':
      need(skill, 'tasks.read');
      return listTasks(ctx.userId, params[0] || {});
    case 'tasks.add': {
      need(skill, 'tasks.write');
      mayChange(action);
      const task = addTask(ctx.userId, { ...(params[0] || {}), source: skill.id, runId: ctx.runId });
      ctx.journal('task.add', { id: task.id });
      return task;
    }
    case 'notify':
      need(skill, 'notify');
      mayChange(action);
      return (await sendToPhone(ctx.userId, String(params[0] || skill.name).slice(0, 120), String(params[1] || '').slice(0, 2000))) > 0;
    case 'settings':
      return Object.fromEntries(Object.entries(ctx.settings || {}).filter(([k]) => !(skill.settings || []).some((f) => f.key === k && f.kind === 'password')));
    default:
      throw new Error(`Unknown Ghost API call: ${method}`);
  }
}

// ---------------------------------------------------------------- loading & installing

function fromManifest(dir, m) {
  const skill = {
    ...m,
    external: true,
    dir,
    main: m.main || 'main.js',
    permissionsList: m.permissions || [],
    permissions: (m.permissions || []).map((p) => PERMISSIONS[p] || p),
    icon: m.icon || 'Puzzle',
    color: m.color || '#94a3b8',
    agentTemplates: m.agentTemplates || [],
    workflowTemplates: m.workflowTemplates || [],
    settings: (m.settings || []).filter((f) => f.kind !== 'password'), // secrets belong in the vault
  };
  skill.actions = m.actions.map((a) => ({
    name: a.name,
    label: a.label || a.name,
    icon: a.icon || skill.icon,
    description: a.description,
    params: a.params || {},
    effect: a.effect,
    skill: skill.id,
    describe: (args) => `${a.label || a.name}${Object.values(args || {}).filter((v) => typeof v === 'string' && v).slice(0, 2).map((v) => ` · ${v.slice(0, 60)}`).join('')}`,
    run: (args, ctx) => call(skill, a, args, ctx),
  }));
  return skill;
}

export async function loadExternalSkills() {
  await fs.mkdir(SKILLS_DIR, { recursive: true });
  const next = [];
  for (const e of await fs.readdir(SKILLS_DIR, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(SKILLS_DIR, e.name);
    try {
      const m = JSON.parse(await fs.readFile(path.join(dir, 'skill.json'), 'utf8'));
      const problems = validateManifest(m);
      if (problems.length) throw new Error(problems.join('; '));
      if (m.id !== e.name) throw new Error(`folder name must equal the skill id "${m.id}"`);
      next.push(fromManifest(dir, m));
    } catch (err) {
      console.warn(`[ghost] Skipping skill in ${dir}: ${err.message}`);
    }
  }
  for (const [id, p] of procs) if (!next.some((s) => s.id === id)) p.child.kill();
  loaded = next;
  return loaded;
}

/** Copies a skill folder into Ghost's skills folder. */
export async function installSkill(fromDir) {
  const src = path.resolve(String(fromDir || ''));
  const m = JSON.parse(await fs.readFile(path.join(src, 'skill.json'), 'utf8').catch(() => {
    throw Object.assign(new Error(`No skill.json in ${src}`), { status: 400 });
  }));
  const problems = validateManifest(m);
  if (problems.length) throw Object.assign(new Error(`This skill is not valid: ${problems.join('; ')}`), { status: 400 });
  if (!fsSync.existsSync(path.join(src, m.main || 'main.js'))) throw Object.assign(new Error(`Missing ${m.main || 'main.js'}`), { status: 400 });
  const dest = path.join(SKILLS_DIR, m.id);
  procs.get(m.id)?.child.kill();
  await fs.rm(dest, { recursive: true, force: true });
  await fs.cp(src, dest, { recursive: true, filter: (p) => !/node_modules|\.git/.test(path.relative(src, p)) });
  await loadExternalSkills();
  return m.id;
}

export async function uninstallSkill(id) {
  if (!ID.test(id)) throw Object.assign(new Error('Bad skill id'), { status: 400 });
  procs.get(id)?.child.kill();
  await fs.rm(path.join(SKILLS_DIR, id), { recursive: true, force: true });
  await loadExternalSkills();
}

export function stopSkillProcesses() {
  for (const p of procs.values()) p.child.kill();
}
