import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { canRead } from '../docs.js';
import { isSensitiveFile } from '../safety.js';
import { safePath } from './files.js';

// Developer skill: run project commands, look around a codebase and use git,
// all inside the allowed folders. Tests, builds and status commands run
// freely; anything else (installing, deleting, pushing) asks first.

const IGNORE = new Set(['node_modules', '.git', 'build', 'dist', '.gradle', '.idea', '.next', 'target', 'out', '__pycache__', '.venv', 'venv', 'coverage', '.dart_tool', 'Pods']);

const SAFE_COMMANDS = [
  /^(npm|pnpm|yarn|bun)\s+(test|t|run\s+(test|lint|build|typecheck|check)[\w:-]*|ls|outdated|--version|-v)\s*$/i,
  /^npx\s+(vitest|jest|eslint|tsc|prettier\s+--check|playwright\s+test)\b[^&|;<>`$]*$/i,
  /^node\s+(--test|--check|-v|--version)\b[^&|;<>`$]*$/i,
  /^(\.[\\/])?gradlew(\.bat)?(\s+(:?[\w-]+:)*(test|assemble|build|lint|check|clean|compile|tasks|dependencies|--offline|--console=plain|-q)[\w-]*)+\s*$/i,
  /^(python3?\s+-m\s+)?(pytest|unittest|pip\s+(list|show))\b[^&|;<>`$]*$/i,
  /^(go\s+(test|build|vet)|cargo\s+(test|build|check|clippy)|dotnet\s+(test|build)|mvn\s+(test|package|verify)|flutter\s+(test|analyze|build))\b[^&|;<>`$]*$/i,
  /^git\s+(status|diff|log|show|branch|remote\s+-v)\b[^&|;<>`$]*$/i,
  /^(ls|dir|pwd|cat|type|where|which|java\s+-version|node\s+-v)\b[^&|;<>`$]*$/i,
];
// Anything chained, piped or redirected could do more than it says.
const CHAINED = /(&&|\|\||[;|<>`]|\$\(|\brm\b|\bdel\b|\brmdir\b|\bformat\b|\bshutdown\b|\bcurl\b|\bwget\b|\bInvoke-WebRequest\b)/i;

export function commandEffect(command) {
  const c = String(command || '').trim();
  if (!c || CHAINED.test(c)) return 'consequential';
  return SAFE_COMMANDS.some((re) => re.test(c)) ? 'reversible' : 'consequential';
}

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(JWT_SECRET|GHOST_|AUTH_)/i.test(k)) delete env[k];
  return env;
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  else child.kill('SIGKILL');
}

/** Runs a shell command; resolves with { code, output } (output clipped at the end). */
export function runCommand(command, { cwd, timeout = 300, signal, onData } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, env: cleanEnv(), windowsHide: true });
    let out = '';
    const add = (d) => {
      out += d.toString();
      if (out.length > 400_000) out = out.slice(-200_000);
      onData?.(d.toString());
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => {
      killTree(child);
      out += `\n[Ghost stopped it after ${timeout}s]`;
    }, Math.min(1800, Math.max(5, timeout)) * 1000);
    const onAbort = () => {
      killTree(child);
      reject(Object.assign(new Error('Cancelled'), { cancelled: true }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, output: out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') });
    });
  });
}

const tail = (s, n = 6000) => (s.length > n ? `…${s.slice(-n)}` : s);

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 10 * 1024 * 1024, env: cleanEnv(), windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split('\n').slice(0, 4).join(' ')));
      else resolve(stdout);
    });
  });
}

async function repoRoot(userId, folder) {
  const dir = await safePath(userId, folder);
  const root = (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
  await safePath(userId, root); // the whole repo must be inside the allowed folders
  return root;
}

async function tree(dir, depth, prefix = '', out = []) {
  if (out.length > 400) return out;
  const entries = (await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((e) => !IGNORE.has(e.name) && !e.name.startsWith('.'))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of entries) {
    out.push(`${prefix}${e.name}${e.isDirectory() ? '/' : ''}`);
    if (e.isDirectory() && depth > 1) await tree(path.join(dir, e.name), depth - 1, `${prefix}  `, out);
  }
  return out;
}

async function grep(dir, query, max = 60) {
  const hits = [];
  const q = String(query).toLowerCase();
  async function walk(d) {
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (hits.length >= max) return;
      if (IGNORE.has(e.name) || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (canRead(p) && !isSensitiveFile(p) && !/\.(pdf|docx)$/i.test(p)) {
        const st = await fs.stat(p).catch(() => null);
        if (!st || st.size > 1_000_000) continue;
        const lines = (await fs.readFile(p, 'utf8').catch(() => '')).split('\n');
        lines.forEach((l, i) => {
          if (hits.length < max && l.toLowerCase().includes(q)) hits.push(`${path.relative(dir, p)}:${i + 1}: ${l.trim().slice(0, 160)}`);
        });
      }
    }
  }
  await walk(dir);
  return hits;
}

export const devActions = [
  {
    name: 'code.run',
    label: 'Run command',
    icon: 'SquareTerminal',
    description: 'Run a command in a project folder (tests, builds, scripts) and return its output and exit code. Tests, builds and git status run freely; other commands ask first.',
    params: {
      command: { type: 'string', description: 'Command, e.g. npm test or gradlew.bat testDebugUnitTest', required: true },
      cwd: { type: 'string', description: 'Project folder (inside the allowed folders)', required: true },
      timeout: { type: 'number', description: 'Seconds before Ghost stops it (default 300)' },
    },
    effect: (a) => commandEffect(a.command),
    check: async (a, ctx) => {
      await safePath(ctx.userId, a.cwd);
    },
    describe: (a) => `Run \`${a.command}\` in ${a.cwd}`,
    async run(a, ctx) {
      const cwd = await safePath(ctx.userId, a.cwd);
      const { code, output } = await runCommand(a.command, { cwd, timeout: Number(a.timeout) || 300, signal: ctx.signal });
      return { exitCode: code, ok: code === 0, output: tail(output, 20000), text: `Exit code ${code}${code === 0 ? ' (success)' : ' (failed)'}\n${tail(output)}` };
    },
  },
  {
    name: 'code.tree',
    label: 'Project structure',
    icon: 'FolderTree',
    description: 'Show the folders and files of a project (skips node_modules, build output and hidden folders).',
    params: {
      folder: { type: 'string', description: 'Project folder', required: true },
      depth: { type: 'number', description: 'How deep (default 3)' },
    },
    effect: 'read',
    describe: (a) => `Show structure of ${a.folder}`,
    async run(a, ctx) {
      const dir = await safePath(ctx.userId, a.folder);
      const lines = await tree(dir, Math.min(6, Number(a.depth) || 3));
      return { text: `${path.basename(dir)}/\n${lines.map((l) => `  ${l}`).join('\n')}` };
    },
  },
  {
    name: 'code.search',
    label: 'Search code',
    icon: 'FileSearch',
    description: 'Find lines containing some text in a project\'s source files.',
    params: {
      folder: { type: 'string', description: 'Project folder', required: true },
      query: { type: 'string', description: 'Text to find', required: true },
    },
    effect: 'read',
    describe: (a) => `Search "${a.query}" in ${a.folder}`,
    async run(a, ctx) {
      const dir = await safePath(ctx.userId, a.folder);
      const hits = await grep(dir, a.query);
      return { hits, count: hits.length, text: hits.join('\n') || 'No matches.' };
    },
  },
  {
    name: 'git.status',
    label: 'Git status',
    icon: 'GitBranch',
    description: 'Show the branch and changed files of a git repository.',
    params: { folder: { type: 'string', description: 'Folder inside the repository', required: true } },
    effect: 'read',
    describe: (a) => `Git status of ${a.folder}`,
    async run(a, ctx) {
      const root = await repoRoot(ctx.userId, a.folder);
      const out = await git(root, ['status', '--short', '--branch']);
      return { repo: root, text: out.trim() || 'Clean.' };
    },
  },
  {
    name: 'git.diff',
    label: 'Git diff',
    icon: 'GitCompare',
    description: 'Show uncommitted changes (or staged ones) of a git repository.',
    params: {
      folder: { type: 'string', description: 'Folder inside the repository', required: true },
      staged: { type: 'boolean', description: 'Only staged changes' },
    },
    effect: 'read',
    describe: (a) => `Git diff of ${a.folder}`,
    async run(a, ctx) {
      const root = await repoRoot(ctx.userId, a.folder);
      const out = await git(root, ['diff', ...(a.staged === true || a.staged === 'true' ? ['--staged'] : []), '--stat', '--patch']);
      return { repo: root, text: tail(out, 12000) || 'No changes.' };
    },
  },
  {
    name: 'git.commit',
    label: 'Git commit',
    icon: 'GitCommitHorizontal',
    description: 'Commit changes with a message (all changes, or the files given). Local only; can be undone. Never pushes.',
    params: {
      folder: { type: 'string', description: 'Folder inside the repository', required: true },
      message: { type: 'string', description: 'Commit message', required: true },
      files: { type: 'string', description: 'Optional comma-separated files to commit (default: all changes)' },
    },
    effect: 'reversible',
    describe: (a) => `Commit "${String(a.message || '').split('\n')[0]}" in ${a.folder}`,
    async plan(a, ctx) {
      const root = await repoRoot(ctx.userId, a.folder);
      const status = (await git(root, ['status', '--short'])).trim();
      if (!status) return { summary: 'Nothing to commit', lines: [], empty: 'Nothing to commit: the working tree is clean.' };
      return { root, summary: `Commit "${String(a.message).split('\n')[0]}"`, lines: status.split('\n').slice(0, 60) };
    },
    async run(a, ctx, plan) {
      const root = plan?.root || (await repoRoot(ctx.userId, a.folder));
      const prev = (await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim() || null;
      const files = String(a.files || '').split(',').map((f) => f.trim()).filter(Boolean);
      await git(root, ['add', ...(files.length ? ['--', ...files] : ['-A'])]);
      await git(root, ['commit', '-m', String(a.message)]);
      const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
      ctx.journal('git.commit', { repo: root, prev, head });
      const shown = await git(root, ['show', '--stat', '--oneline', 'HEAD']);
      return { repo: root, commit: head, text: tail(shown, 4000) };
    },
  },
  {
    name: 'git.push',
    label: 'Git push',
    icon: 'Upload',
    description: 'Push the current branch to its remote. Always asks first.',
    params: { folder: { type: 'string', description: 'Folder inside the repository', required: true } },
    effect: 'consequential',
    describe: (a) => `Push ${a.folder} to its remote`,
    async run(a, ctx) {
      const root = await repoRoot(ctx.userId, a.folder);
      const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      const out = await git(root, ['push', '-u', 'origin', branch]).catch((e) => e.message);
      return { repo: root, text: `Pushed ${branch}.\n${out}`.trim() };
    },
  },
];

export const devUndo = {
  async 'git.commit'({ repo, prev, head }) {
    const now = (await git(repo, ['rev-parse', 'HEAD'])).trim();
    if (now !== head) throw new Error('Newer commits were made since; undo it in git yourself.');
    if (prev) await git(repo, ['reset', '--soft', prev]);
    else await git(repo, ['update-ref', '-d', 'HEAD']);
  },
};
