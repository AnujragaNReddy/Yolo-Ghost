import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getSettings } from '../settings.js';
import { canRead, extOf, extractText } from '../docs.js';
import { backupFile, isSensitiveFile, moveFile, moveToTrash } from '../safety.js';

// Files skill. Every path is resolved inside one of the user's allowed
// folders; a path that escapes them (.., another drive, a link pointing
// outside) is refused. Changes are journaled so a run can be undone.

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

export const exists = (p) => fs.access(p).then(() => true, () => false);
const isDir = (p) => fs.stat(p).then((s) => s.isDirectory(), () => false);

/** "*.pdf", "report-*", "*" → RegExp (case-insensitive, name only). */
export function globToRegex(glob) {
  const g = String(glob || '*').trim() || '*';
  const body = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${body}$`, 'i');
}

const PARTIAL = /\.(crdownload|part|partial|download|tmp)$|^~\$|^\.~lock/i;

async function list(userId, { folder, pattern = '*', recursive = false }) {
  const dir = await safePath(userId, folder || getSettings(userId).fileRoots[0]);
  const re = globToRegex(pattern);
  const out = [];
  async function walk(d) {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      if (out.length >= 2000) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (pattern === '*' || re.test(e.name)) out.push({ path: p, name: e.name, folder: true });
        if (recursive) await walk(p);
      } else if (re.test(e.name)) {
        const st = await fs.stat(p).catch(() => null);
        out.push({ path: p, name: e.name, size: st?.size ?? 0, modified: st?.mtimeMs ?? 0 });
      }
    }
  }
  await walk(dir);
  return out;
}

const pick = (a, keys) => keys.map((k) => a[k]).find((v) => typeof v === 'string' && v.trim());
const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []).filter((x) => typeof x === 'string' && x.trim());

/**
 * Small models name arguments their own way ("folder" for a new folder,
 * "destination", "src"/"dst", a "files" list). Map the common variations onto ours.
 */
export function normaliseFileArgs(name, a = {}) {
  const out = { ...a };
  if (name === 'file.mkdir') {
    out.path = pick(a, ['path', 'folder', 'dir', 'directory', 'name', 'folder_path']);
  } else if (['file.read', 'file.write', 'file.summarize', 'file.extract'].includes(name)) {
    out.path = pick(a, ['path', 'file', 'filename', 'file_path', 'filepath']);
    if (name === 'file.write' && out.content == null) out.content = a.text ?? a.data ?? a.contents;
  } else if (['file.move', 'file.copy', 'file.delete', 'file.rename_smart'].includes(name)) {
    const files = [...asList(a.files), ...asList(a.paths), ...asList(a.sources)];
    if (!out.path) out.path = pick(a, ['file', 'source', 'src', 'from', 'file_path', 'source_path', 'old_path']);
    if (name === 'file.move' || name === 'file.copy') {
      out.to = pick(a, ['to', 'destination', 'dest', 'dst', 'target', 'target_folder', 'destination_folder', 'destination_path', 'new_path', 'to_folder', 'to_path']);
      // { folder: X, files: [...] } with no "to": the folder is where they go.
      if (!out.to && files.length && out.folder) {
        out.to = out.folder;
        delete out.folder;
      }
    }
    if (files.length) {
      out.files = files;
      if (!out.path && files.length === 1) {
        out.path = files[0];
        delete out.files;
      }
    } else delete out.files;
  } else if (['file.list', 'file.organize', 'file.duplicates'].includes(name)) {
    if (!out.folder) out.folder = pick(a, ['path', 'dir', 'directory']);
  }
  for (const k of ['recursive', 'append']) if (typeof out[k] === 'string') out[k] = out[k] === 'true';
  return out;
}

/** Sources for move/copy/delete: one path, a list of paths, or every match of a pattern in a folder. */
async function sources(userId, args) {
  if (Array.isArray(args.files) && args.files.length) return Promise.all(args.files.map((f) => safePath(userId, f)));
  if (args.path) return [await safePath(userId, args.path)];
  if (args.folder) return (await list(userId, { folder: args.folder, pattern: args.pattern })).filter((f) => !f.folder).map((f) => f.path);
  throw new Error('Give a path, or a folder and pattern.');
}

/** Throws a clear error when a move/copy/delete cannot work, before any approval. */
async function checkTransfer(userId, a, needsTo = true) {
  const list_ = await sources(userId, a);
  if (!list_.length) throw new Error('No files matched, so there is nothing to do.');
  for (const s of list_) if (!(await exists(s))) throw new Error(`File not found: ${s}`);
  if (needsTo) for (const s of list_) await destFor(userId, s, a.to, list_.length > 1);
}

async function destFor(userId, src, to, many = false) {
  if (!to) throw new Error('Say where to: give "to" (a folder or a file path).');
  const target = await safePath(userId, to);
  const dir = many || to.endsWith('/') || to.endsWith('\\') || !path.extname(target) || (await isDir(target));
  return dir ? path.join(target, path.basename(src)) : target;
}

/** "report.pdf" → "report (2).pdf" when the name is taken. */
async function freeName(p) {
  if (!(await exists(p))) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 2; i < 1000; i++) {
    const c = path.join(dir, `${name} (${i})${ext}`);
    if (!(await exists(c))) return c;
  }
  throw new Error(`Too many files called ${name}${ext}`);
}

async function moveJournaled(ctx, from, to) {
  const dest = await freeName(to);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const createdDir = !(await exists(path.dirname(dest)));
  await moveFile(from, dest);
  ctx.journal('move', { from, to: dest, createdDir });
  return dest;
}

async function mkdirJournaled(ctx, dir) {
  if (await exists(dir)) return;
  await fs.mkdir(dir, { recursive: true });
  ctx.journal('mkdir', { path: dir });
}

async function readForAI(userId, p, max = 200_000) {
  const file = await safePath(userId, p);
  if (isSensitiveFile(file)) throw new Error(`${path.basename(file)} looks like a password or key file. Ghost never reads those for AI.`);
  if (await isDir(file)) throw new Error(`${file} is a folder. Use List files.`);
  return { file, ...(await extractText(file, max)) };
}

// ---------------------------------------------------------------- organise

const CATEGORIES = {
  Images: 'jpg jpeg png gif webp heic heif bmp svg tif tiff raw cr2 nef ico avif',
  Videos: 'mp4 mkv mov avi webm wmv flv m4v 3gp mpeg mpg',
  Audio: 'mp3 wav flac aac ogg m4a wma opus amr mid midi',
  Documents: 'pdf doc docx txt md rtf odt pages epub tex',
  Spreadsheets: 'xls xlsx xlsm csv tsv ods numbers',
  Presentations: 'ppt pptx odp key',
  Archives: 'zip rar 7z tar gz bz2 xz tgz iso',
  Installers: 'exe msi apk aab dmg pkg deb rpm appx msix appimage',
  Code: 'js jsx ts tsx py java kt c cpp h cs go rs rb php html css scss json xml yml yaml sh bat ps1 sql ipynb',
  Fonts: 'ttf otf woff woff2',
};
const CATEGORY_OF = new Map(Object.entries(CATEGORIES).flatMap(([cat, exts]) => exts.split(' ').map((e) => [e, cat])));
const INVOICE = /\b(tax invoice|invoice\s*(no|number|#|date)|invoice|receipt|bill\s*(no|number|date)|amount due|total due|gstin|payment received|order total|grand total)\b/i;

export const categoryOf = (name) => CATEGORY_OF.get(extOf(name)) || 'Other';

async function organisePlan(userId, a) {
  const folder = await safePath(userId, a.folder);
  const smart = a.by !== 'type';
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const items = [];
  for (const e of entries) {
    if (!e.isFile() || e.name.startsWith('.') || PARTIAL.test(e.name)) continue;
    let category = categoryOf(e.name);
    if (smart && category === 'Documents' && canRead(e.name)) {
      const text = await extractText(path.join(folder, e.name), 6000).then((r) => r.text, () => '');
      if (INVOICE.test(text) || INVOICE.test(e.name)) category = 'Invoices';
    } else if (smart && category === 'Images' && /invoice|receipt|bill/i.test(e.name)) category = 'Invoices';
    items.push({ from: path.join(folder, e.name), to: path.join(folder, category, e.name), name: e.name, category });
  }
  const counts = {};
  for (const i of items) counts[i.category] = (counts[i.category] || 0) + 1;
  return {
    folder,
    items,
    summary: `Organize ${items.length} file(s) in ${path.basename(folder)}: ${Object.entries(counts).map(([c, n]) => `${n} → ${c}`).join(', ') || 'nothing to move'}`,
    lines: items.map((i) => `${i.name} → ${i.category}/`),
    empty: items.length ? null : 'Nothing to organize: the folder has no loose files.',
  };
}

// ---------------------------------------------------------------- duplicates

function hashFile(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function findDuplicates(userId, a) {
  const files = (await list(userId, { folder: a.folder, pattern: a.pattern || '*', recursive: a.recursive !== false }))
    .filter((f) => !f.folder && f.size > 0 && !PARTIAL.test(f.name));
  const bySize = new Map();
  for (const f of files) bySize.set(f.size, [...(bySize.get(f.size) || []), f]);
  const groups = [];
  for (const same of bySize.values()) {
    if (same.length < 2) continue;
    const byHash = new Map();
    for (const f of same) {
      const h = await hashFile(f.path).catch(() => null);
      if (h) byHash.set(h, [...(byHash.get(h) || []), f]);
    }
    for (const g of byHash.values()) if (g.length > 1) groups.push(g.sort((x, y) => x.modified - y.modified));
  }
  const wasted = groups.reduce((n, g) => n + g[0].size * (g.length - 1), 0);
  return { groups, wasted, scanned: files.length };
}

const mb = (n) => `${(n / 1048576).toFixed(n < 1048576 ? 2 : 1)} MB`;

// ---------------------------------------------------------------- smart rename

function safeName(s) {
  return String(s || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

async function renamePlan(userId, a, ctx) {
  const files = (await sources(userId, a)).slice(0, 15);
  const items = [];
  const skipped = [];
  for (const file of files) {
    if (!canRead(file) || isSensitiveFile(file)) {
      skipped.push(`${path.basename(file)} (cannot read its contents)`);
      continue;
    }
    const { text } = await extractText(file, 3500).catch(() => ({ text: '' }));
    if (!text.trim() || text.startsWith('(This PDF has no text')) {
      skipped.push(`${path.basename(file)} (no text inside)`);
      continue;
    }
    const answer = await ctx.ai(
      `Suggest a clear file name for this document, based on its contents.\n${a.style ? `Naming style wanted: ${a.style}\n` : ''}Rules: 3 to 8 words, no file extension, no slashes. If there is a date, start with it as YYYY-MM-DD. Include who it is from (company or person) and what it is (invoice, contract, notes, report...) when known.\nReply as JSON: {"name": "..."}\n\nCurrent name: ${path.basename(file)}\nContents:\n${text}`,
      { json: true }
    ).catch(() => null);
    const name = safeName(answer?.name);
    if (!name) {
      skipped.push(`${path.basename(file)} (no suggestion)`);
      continue;
    }
    const to = path.join(path.dirname(file), `${name}${path.extname(file).toLowerCase()}`);
    if (to.toLowerCase() !== file.toLowerCase()) items.push({ from: file, to });
  }
  return {
    items,
    skipped,
    summary: `Rename ${items.length} file(s) by their contents`,
    lines: [...items.map((i) => `${path.basename(i.from)} → ${path.basename(i.to)}`), ...skipped.map((s) => `skip: ${s}`)],
    empty: items.length ? null : `Nothing to rename.${skipped.length ? ` Skipped: ${skipped.join('; ')}` : ''}`,
  };
}

// ---------------------------------------------------------------- actions

const F = (name, def) => ({ ...def, name, normalise: (a) => normaliseFileArgs(name, a) });

export const fileActions = [
  F('file.list', {
    label: 'List files',
    icon: 'FolderSearch',
    description: 'List files in an allowed folder, optionally filtered by a name pattern like *.pdf.',
    params: {
      folder: { type: 'string', description: 'Folder path (absolute, or relative to the first allowed folder)' },
      pattern: { type: 'string', description: 'Name pattern, e.g. *.pdf. Default *' },
      recursive: { type: 'boolean', description: 'Include subfolders' },
    },
    effect: 'read',
    describe: (a) => `List ${a.pattern || '*'} in ${a.folder || 'the main folder'}`,
    async run(a, ctx) {
      const files = await list(ctx.userId, a);
      return { files, count: files.length, text: files.map((f) => f.path + (f.folder ? '/' : '')).join('\n') || '(no files)' };
    },
  }),
  F('file.read', {
    label: 'Read file',
    icon: 'FileText',
    description: 'Read a text, PDF or Word (.docx) file.',
    params: { path: { type: 'string', description: 'File path', required: true } },
    effect: 'read',
    describe: (a) => `Read ${a.path}`,
    async run(a, ctx) {
      const { file, text, truncated, length } = await readForAI(ctx.userId, a.path);
      return { path: file, text, truncated, size: length };
    },
  }),
  F('file.write', {
    label: 'Write file',
    icon: 'FilePen',
    description: 'Write text to a file (creates folders as needed). Set append to add to the end. A replaced file can be restored with Undo.',
    params: {
      path: { type: 'string', description: 'File path', required: true },
      content: { type: 'string', description: 'Text to write', required: true },
      append: { type: 'boolean', description: 'Add to the end instead of replacing' },
    },
    effect: 'reversible',
    describe: (a) => `${a.append ? 'Append to' : 'Write'} ${a.path} (${String(a.content ?? '').length} chars)`,
    async run(a, ctx) {
      const p = await safePath(ctx.userId, a.path);
      if (isSensitiveFile(p)) throw new Error(`Ghost does not write password or key files (${path.basename(p)}).`);
      await mkdirJournaled(ctx, path.dirname(p));
      if (await exists(p)) ctx.journal('overwrite', { path: p, backup: await backupFile(ctx.userId, p) });
      else ctx.journal('create', { path: p });
      const content = typeof a.content === 'string' ? a.content : JSON.stringify(a.content, null, 2);
      await (a.append ? fs.appendFile(p, content) : fs.writeFile(p, content));
      return { path: p, text: `Wrote ${p}` };
    },
  }),
  F('file.mkdir', {
    label: 'Create folder',
    icon: 'FolderPlus',
    description: 'Create a folder.',
    params: { path: { type: 'string', description: 'Folder path', required: true } },
    effect: 'reversible',
    describe: (a) => `Create folder ${a.path}`,
    async run(a, ctx) {
      const p = await safePath(ctx.userId, a.path);
      await mkdirJournaled(ctx, p);
      return { path: p, text: `Created ${p}` };
    },
  }),
  F('file.copy', {
    label: 'Copy files',
    icon: 'Copy',
    description: 'Copy a file, or every file matching a pattern in a folder, to a destination folder or path.',
    params: {
      path: { type: 'string', description: 'One file to copy' },
      folder: { type: 'string', description: 'Or: folder to copy matching files from' },
      pattern: { type: 'string', description: 'Pattern for folder, e.g. *.jpg' },
      to: { type: 'string', description: 'Destination folder or file path', required: true },
    },
    effect: 'reversible',
    check: (a, ctx) => checkTransfer(ctx.userId, a),
    describe: (a) => `Copy ${a.files ? `${a.files.length} files` : a.path || `${a.pattern || '*'} from ${a.folder}`} to ${a.to}`,
    async run(a, ctx) {
      const done = [];
      const src = await sources(ctx.userId, a);
      for (const s of src) {
        const d = await destFor(ctx.userId, s, a.to, src.length > 1);
        await mkdirJournaled(ctx, path.dirname(d));
        if (await exists(d)) ctx.journal('overwrite', { path: d, backup: await backupFile(ctx.userId, d) });
        else ctx.journal('create', { path: d });
        await fs.copyFile(s, d);
        done.push(d);
      }
      return { files: done, count: done.length, text: `Copied ${done.length} file(s)` };
    },
  }),
  F('file.move', {
    label: 'Move files',
    icon: 'FolderOutput',
    description: 'Move or rename a file, a list of files, or every file matching a pattern in a folder. Never overwrites: a taken name gets " (2)".',
    params: {
      path: { type: 'string', description: 'One file to move' },
      folder: { type: 'string', description: 'Or: folder to move matching files from' },
      pattern: { type: 'string', description: 'Pattern for folder, e.g. *.pdf' },
      to: { type: 'string', description: 'Destination folder or new file path', required: true },
    },
    effect: 'reversible',
    check: (a, ctx) => checkTransfer(ctx.userId, a),
    describe: (a) => `Move ${a.files ? a.files.map((f) => path.basename(f)).join(', ') : a.path || `${a.pattern || '*'} from ${a.folder}`} to ${a.to}`,
    async run(a, ctx) {
      const done = [];
      const src = await sources(ctx.userId, a);
      for (const s of src) done.push(await moveJournaled(ctx, s, await destFor(ctx.userId, s, a.to, src.length > 1)));
      return { files: done, count: done.length, text: `Moved ${done.length} file(s): ${done.map((d) => path.basename(d)).join(', ')}` };
    },
  }),
  F('file.delete', {
    label: 'Delete files',
    icon: 'Trash2',
    description: 'Delete a file, or every file matching a pattern in a folder. Always asks first. Files go to Ghost\'s trash for 30 days.',
    params: {
      path: { type: 'string', description: 'One file to delete' },
      folder: { type: 'string', description: 'Or: folder to delete matching files from' },
      pattern: { type: 'string', description: 'Pattern for folder, e.g. *.tmp' },
    },
    effect: 'consequential',
    check: (a, ctx) => checkTransfer(ctx.userId, a, false),
    describe: (a) => `Delete ${a.files ? a.files.map((f) => path.basename(f)).join(', ') : a.path || `${a.pattern || '*'} in ${a.folder}`}`,
    async plan(a, ctx) {
      const src = await sources(ctx.userId, a);
      return { items: src, summary: `Delete ${src.length} file(s) (kept in Ghost's trash for 30 days)`, lines: src.map((s) => s) };
    },
    async run(a, ctx, plan) {
      const done = [];
      for (const s of plan?.items || (await sources(ctx.userId, a))) {
        if (await isDir(s)) continue;
        ctx.journal('trash', { path: s, trash: await moveToTrash(ctx.userId, s) });
        done.push(s);
      }
      return { files: done, count: done.length, text: `Deleted ${done.length} file(s) (recoverable with Undo for 30 days)` };
    },
  }),
  F('file.organize', {
    label: 'Organize folder',
    icon: 'FolderTree',
    description: 'Sort the loose files of a folder into subfolders by category: Images, Documents, Invoices, Spreadsheets, Videos, Archives, Installers and more. Invoices are found by reading documents. One step, can be undone.',
    params: {
      folder: { type: 'string', description: 'Folder to organize, e.g. Downloads', required: true },
      by: { type: 'string', description: 'smart (reads documents to find invoices, default) or type (by extension only)', options: ['smart', 'type'] },
    },
    effect: 'reversible',
    describe: (a) => `Organize ${a.folder}`,
    plan: (a, ctx) => organisePlan(ctx.userId, a),
    async run(a, ctx, plan) {
      const p = plan || (await organisePlan(ctx.userId, a));
      const moved = [];
      for (const i of p.items) {
        if (!(await exists(i.from))) continue;
        await mkdirJournaled(ctx, path.dirname(i.to));
        moved.push({ ...i, to: await moveJournaled(ctx, i.from, i.to) });
      }
      const counts = {};
      for (const m of moved) counts[m.category] = (counts[m.category] || 0) + 1;
      return { moved, count: moved.length, counts, text: `Organized ${moved.length} file(s): ${Object.entries(counts).map(([c, n]) => `${c} ${n}`).join(', ') || 'nothing to move'}` };
    },
  }),
  F('file.rename_smart', {
    label: 'Rename by contents',
    icon: 'PenLine',
    description: 'Read documents (PDF, Word, text) and give them clear names like "2026-03-14 Airtel invoice". Up to 15 files at a time. Can be undone.',
    params: {
      path: { type: 'string', description: 'One file to rename' },
      folder: { type: 'string', description: 'Or: folder of files to rename' },
      pattern: { type: 'string', description: 'Pattern for folder, e.g. *.pdf' },
      style: { type: 'string', description: 'Optional naming style, e.g. "date - company - type"' },
    },
    effect: 'reversible',
    describe: (a) => `Rename ${a.path || `${a.pattern || '*'} in ${a.folder}`} by contents`,
    plan: (a, ctx) => renamePlan(ctx.userId, a, ctx),
    async run(a, ctx, plan) {
      const p = plan || (await renamePlan(ctx.userId, a, ctx));
      const done = [];
      for (const i of p.items) if (await exists(i.from)) done.push({ from: path.basename(i.from), to: path.basename(await moveJournaled(ctx, i.from, i.to)) });
      return { renamed: done, count: done.length, skipped: p.skipped, text: done.map((d) => `${d.from} → ${d.to}`).join('\n') || 'Nothing renamed' };
    },
  }),
  F('file.duplicates', {
    label: 'Find duplicates',
    icon: 'Files',
    description: 'Find files with identical contents (by fingerprint, not name). Give moveTo to move the extra copies there, keeping the oldest.',
    params: {
      folder: { type: 'string', description: 'Folder to scan', required: true },
      recursive: { type: 'boolean', description: 'Include subfolders (default yes)' },
      moveTo: { type: 'string', description: 'Optional folder to move extra copies into' },
    },
    effect: (a) => (a.moveTo ? 'reversible' : 'read'),
    describe: (a) => `Find duplicates in ${a.folder}${a.moveTo ? ` and move extras to ${a.moveTo}` : ''}`,
    async plan(a, ctx) {
      if (!a.moveTo) return null;
      const r = await findDuplicates(ctx.userId, a);
      const extras = r.groups.flatMap((g) => g.slice(1));
      return { ...r, extras, summary: `Move ${extras.length} duplicate copies (${mb(r.wasted)}) to ${a.moveTo}`, lines: r.groups.map((g) => `keep ${g[0].name}; move ${g.slice(1).map((f) => f.name).join(', ')}`), empty: extras.length ? null : `No duplicates among ${r.scanned} files.` };
    },
    async run(a, ctx, plan) {
      const r = plan || (await findDuplicates(ctx.userId, a));
      const lines = r.groups.map((g, i) => `${i + 1}. ${g.map((f) => f.path).join('\n   ')}`);
      let moved = [];
      if (a.moveTo) {
        const dest = await safePath(ctx.userId, a.moveTo);
        await mkdirJournaled(ctx, dest);
        for (const f of r.groups.flatMap((g) => g.slice(1))) if (await exists(f.path)) moved.push(await moveJournaled(ctx, f.path, path.join(dest, f.name)));
      }
      return {
        groups: r.groups.map((g) => g.map((f) => f.path)),
        count: r.groups.length,
        wasted: r.wasted,
        moved,
        text: r.groups.length
          ? `${r.groups.length} set(s) of duplicates among ${r.scanned} files, ${mb(r.wasted)} wasted.${moved.length ? ` Moved ${moved.length} extra copies.` : ''}\n${lines.join('\n')}`
          : `No duplicates among ${r.scanned} files.`,
      };
    },
  }),
  F('file.summarize', {
    label: 'Summarize document',
    icon: 'ScrollText',
    description: 'Summarize a text, PDF or Word document with the local model.',
    params: {
      path: { type: 'string', description: 'Document path', required: true },
      length: { type: 'string', description: 'short (3 bullets, default) or detailed', options: ['short', 'detailed'] },
    },
    effect: 'read',
    describe: (a) => `Summarize ${a.path}`,
    async run(a, ctx) {
      const { file, text, truncated } = await readForAI(ctx.userId, a.path, 24_000);
      const summary = await ctx.ai(
        `${a.length === 'detailed' ? 'Summarize this document in a short paragraph followed by the key points as bullets, with any dates, amounts and action items.' : 'Summarize this document in at most 3 short bullet points. Mention any deadline or amount.'}\n\nDocument (${path.basename(file)}${truncated ? ', first part only' : ''}):\n${text}`
      );
      return { path: file, text: summary };
    },
  }),
  F('file.extract', {
    label: 'Extract from document',
    icon: 'TableProperties',
    description: 'Pull named fields out of a document, e.g. "vendor, invoice number, date, total", or answer a question about it.',
    params: {
      path: { type: 'string', description: 'Document path', required: true },
      fields: { type: 'string', description: 'Comma-separated fields to extract, e.g. vendor, date, total' },
      question: { type: 'string', description: 'Or: a question about the document' },
    },
    effect: 'read',
    describe: (a) => `Extract ${a.fields || 'answer'} from ${a.path}`,
    async run(a, ctx) {
      const { file, text } = await readForAI(ctx.userId, a.path, 24_000);
      if (a.fields) {
        const fields = String(a.fields).split(',').map((f) => f.trim()).filter(Boolean);
        const data = await ctx.ai(
          `Extract these fields from the document: ${fields.join(', ')}.\nReply as one JSON object with exactly these keys: ${fields.map((f) => JSON.stringify(f)).join(', ')}. Use null when a field is not in the document. Do not guess.\n\nDocument (${path.basename(file)}):\n${text}`,
          { json: true }
        );
        return { path: file, data, text: fields.map((f) => `${f}: ${data?.[f] ?? '—'}`).join('\n') };
      }
      const answer = await ctx.ai(`Answer from this document only. If it is not there, say so.\nQuestion: ${a.question || 'What is this document about?'}\n\nDocument (${path.basename(file)}):\n${text}`);
      return { path: file, text: answer };
    },
  }),
];

// ---------------------------------------------------------------- undo

export const fileUndo = {
  async move({ from, to }) {
    if (!(await exists(to))) throw new Error(`${path.basename(to)} is no longer where Ghost put it`);
    if (await exists(from)) throw new Error(`${path.basename(from)} exists again at the original place`);
    await moveFile(to, from);
  },
  async create({ path: p }, ctx) {
    if (await exists(p)) await moveToTrash(ctx.userId, p);
  },
  async mkdir({ path: p }) {
    await fs.rmdir(p).catch(() => {}); // only if empty
  },
  async overwrite({ path: p, backup }) {
    await fs.copyFile(backup, p);
  },
  async trash({ path: p, trash }) {
    if (await exists(p)) throw new Error(`${path.basename(p)} exists again`);
    await moveFile(trash, p);
  },
};
