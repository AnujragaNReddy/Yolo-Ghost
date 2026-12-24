import fs from 'node:fs/promises';
import path from 'node:path';
import { getSettings } from '../settings.js';

// Every path is resolved inside one of the user's allowed folders. A path
// that escapes them (.., another drive, a link pointing outside) is refused.

const MAX_READ = 200_000;

async function realOrParent(p) {
  // The target may not exist yet (write, move): check its nearest real parent.
  let cur = p;
  for (;;) {
    try {
      return path.join(await fs.realpath(cur), path.relative(cur, p));
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return p;
      cur = up;
    }
  }
}

export async function safePath(userId, input) {
  const roots = getSettings(userId).fileRoots.map((r) => path.resolve(r));
  if (!roots.length) throw new Error('No folders are allowed yet. Add one in Settings.');
  const raw = String(input || '').trim();
  if (!raw) throw new Error('A path is required.');
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(roots[0], raw);
  const real = await realOrParent(abs);
  const inside = (root, p) => {
    const rel = path.relative(root, p);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  for (const root of roots) {
    const realRoot = await realOrParent(root);
    if (inside(root, abs) && inside(realRoot, real)) return abs;
  }
  throw new Error(`"${raw}" is outside the folders Ghost may use (${roots.join(', ')}).`);
}

const exists = (p) => fs.access(p).then(() => true, () => false);

/** "*.pdf", "report-*", "*" → RegExp (case-insensitive, name only). */
export function globToRegex(glob) {
  const g = String(glob || '*').trim() || '*';
  const body = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${body}$`, 'i');
}

async function list(userId, { folder, pattern = '*', recursive = false }) {
  const dir = await safePath(userId, folder || '.');
  const re = globToRegex(pattern);
  const out = [];
  async function walk(d) {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory() && recursive) await walk(full);
      if (!re.test(e.name)) continue;
      const st = await fs.stat(full).catch(() => null);
      if (!st) continue;
      out.push({ path: full, name: e.name, folder: e.isDirectory(), size: st.size, modified: st.mtime.toISOString() });
      if (out.length >= 500) return;
    }
  }
  await walk(dir);
  return out;
}

/** Sources for move/copy/delete: one path, or every match of a pattern in a folder. */
async function sources(userId, args) {
  if (args.path) return [await safePath(userId, args.path)];
  if (args.folder) return (await list(userId, { folder: args.folder, pattern: args.pattern })).filter((f) => !f.folder).map((f) => f.path);
  throw new Error('Give a path, or a folder and pattern.');
}

async function destFor(userId, src, to) {
  const target = await safePath(userId, to);
  const isDir = to.endsWith('/') || to.endsWith('\\') || (await fs.stat(target).then((s) => s.isDirectory(), () => false));
  return isDir ? path.join(target, path.basename(src)) : target;
}

export const fileActions = [
  {
    name: 'file.list',
    label: 'List files',
    category: 'files',
    description: 'List files in an allowed folder, optionally filtered by a name pattern like *.pdf.',
    params: {
      folder: { type: 'string', description: 'Folder path (absolute, or relative to the first allowed folder)' },
      pattern: { type: 'string', description: 'Name pattern, e.g. *.pdf. Default *' },
      recursive: { type: 'boolean', description: 'Include subfolders' },
    },
    risky: () => false,
    describe: (a) => `List ${a.pattern || '*'} in ${a.folder || 'the main folder'}`,
    async run(a, ctx) {
      const files = await list(ctx.userId, a);
      return { files, count: files.length, text: files.map((f) => f.path).join('\n') || '(no files)' };
    },
  },
  {
    name: 'file.read',
    label: 'Read file',
    category: 'files',
    description: 'Read a text file.',
    params: { path: { type: 'string', description: 'File path', required: true } },
    risky: () => false,
    describe: (a) => `Read ${a.path}`,
    async run(a, ctx) {
      const p = await safePath(ctx.userId, a.path);
      const buf = await fs.readFile(p);
      const text = buf.subarray(0, MAX_READ).toString('utf8');
      return { path: p, text, truncated: buf.length > MAX_READ, size: buf.length };
    },
  },
  {
    name: 'file.write',
    label: 'Write file',
    category: 'files',
    description: 'Write text to a file (creates folders as needed). Set append to add to the end.',
    params: {
      path: { type: 'string', description: 'File path', required: true },
      content: { type: 'string', description: 'Text to write', required: true },
      append: { type: 'boolean', description: 'Add to the end instead of replacing' },
    },
    // A new file is harmless; replacing one is not.
    risky: async (a, ctx) => !a.append && (await exists(await safePath(ctx.userId, a.path))),
    describe: (a) => `${a.append ? 'Append to' : 'Write'} ${a.path} (${String(a.content ?? '').length} chars)`,
    async run(a, ctx) {
      const p = await safePath(ctx.userId, a.path);
      await fs.mkdir(path.dirname(p), { recursive: true });
      const content = typeof a.content === 'string' ? a.content : JSON.stringify(a.content, null, 2);
      await (a.append ? fs.appendFile(p, content) : fs.writeFile(p, content));
      return { path: p, text: `Wrote ${p}` };
    },
  },
  {
    name: 'file.mkdir',
    label: 'Create folder',
    category: 'files',
    description: 'Create a folder.',
    params: { path: { type: 'string', description: 'Folder path', required: true } },
    risky: () => false,
    describe: (a) => `Create folder ${a.path}`,
    async run(a, ctx) {
      const p = await safePath(ctx.userId, a.path);
      await fs.mkdir(p, { recursive: true });
      return { path: p, text: `Created ${p}` };
    },
  },
  {
    name: 'file.copy',
    label: 'Copy files',
    category: 'files',
    description: 'Copy a file, or every file matching a pattern in a folder, to a destination folder or path.',
    params: {
      path: { type: 'string', description: 'One file to copy' },
      folder: { type: 'string', description: 'Or: folder to copy matching files from' },
      pattern: { type: 'string', description: 'Pattern for folder, e.g. *.jpg' },
      to: { type: 'string', description: 'Destination folder (end with /) or file path', required: true },
    },
    risky: async (a, ctx) => {
      for (const s of await sources(ctx.userId, a)) if (await exists(await destFor(ctx.userId, s, a.to))) return true;
      return false;
    },
    describe: (a) => `Copy ${a.path || `${a.pattern || '*'} from ${a.folder}`} to ${a.to}`,
    async run(a, ctx) {
      const done = [];
      for (const s of await sources(ctx.userId, a)) {
        const d = await destFor(ctx.userId, s, a.to);
        await fs.mkdir(path.dirname(d), { recursive: true });
        await fs.copyFile(s, d);
        done.push(d);
      }
      return { files: done, count: done.length, text: `Copied ${done.length} file(s)` };
    },
  },
  {
    name: 'file.move',
    label: 'Move files',
    category: 'files',
    description: 'Move or rename a file, or move every file matching a pattern in a folder.',
    params: {
      path: { type: 'string', description: 'One file to move' },
      folder: { type: 'string', description: 'Or: folder to move matching files from' },
      pattern: { type: 'string', description: 'Pattern for folder, e.g. *.pdf' },
      to: { type: 'string', description: 'Destination folder (end with /) or new file path', required: true },
    },
    risky: () => true,
    describe: (a) => `Move ${a.path || `${a.pattern || '*'} from ${a.folder}`} to ${a.to}`,
    async run(a, ctx) {
      const done = [];
      for (const s of await sources(ctx.userId, a)) {
        const d = await destFor(ctx.userId, s, a.to);
        await fs.mkdir(path.dirname(d), { recursive: true });
        await fs.rename(s, d).catch(async (e) => {
          if (e.code !== 'EXDEV') throw e;
          await fs.copyFile(s, d);
          await fs.unlink(s);
        });
        done.push(d);
      }
      return { files: done, count: done.length, text: `Moved ${done.length} file(s)` };
    },
  },
  {
    name: 'file.delete',
    label: 'Delete files',
    category: 'files',
    description: 'Delete a file, or every file matching a pattern in a folder. Folders are never deleted.',
    params: {
      path: { type: 'string', description: 'One file to delete' },
      folder: { type: 'string', description: 'Or: folder to delete matching files from' },
      pattern: { type: 'string', description: 'Pattern for folder, e.g. *.tmp' },
    },
    risky: () => true,
    describe: (a) => `Delete ${a.path || `${a.pattern || '*'} in ${a.folder}`}`,
    async run(a, ctx) {
      const done = [];
      for (const s of await sources(ctx.userId, a)) {
        if ((await fs.stat(s)).isDirectory()) continue;
        await fs.unlink(s);
        done.push(s);
      }
      return { files: done, count: done.length, text: `Deleted ${done.length} file(s)` };
    },
  },
];
