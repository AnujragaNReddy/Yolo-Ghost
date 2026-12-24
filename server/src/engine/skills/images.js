import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { exists, globToRegex, safePath } from './files.js';
import { runChat, status as ollamaStatus } from '../ollama.js';
import { getSettings } from '../settings.js';

// Images: measure pictures and make them fit a screen (wallpapers), without
// ever touching the originals — results are new files in a separate folder.

const IMAGE_EXT = /\.(jpe?g|png|webp|avif|tiff?|gif|bmp|heic)$/i;
const OUT_EXT = { '.png': 'png', '.webp': 'webp' };

let screenCache = null;
// Real pixel size of each display (ignores Windows scaling).
export function screens() {
  if (screenCache) return Promise.resolve(screenCache);
  if (process.platform !== 'win32') return Promise.resolve([]);
  const ps = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -Namespace W -Name D -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'; [void][W.D]::SetProcessDPIAware(); [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { '{0} {1} {2}' -f $_.Bounds.Width, $_.Bounds.Height, $_.Primary }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 15000, windowsHide: true }, (err, out) => {
      if (err) return resolve([]);
      screenCache = String(out).trim().split(/\r?\n/).map((l) => l.trim().split(' ')).filter((p) => p.length === 3)
        .map(([w, h, p], i) => ({ name: `Display ${i + 1}`, width: +w, height: +h, primary: p === 'True' }))
        .sort((a, b) => b.primary - a.primary);
      setTimeout(() => { screenCache = null; }, 60_000).unref();
      resolve(screenCache);
    });
  });
}

// ------------------------------------------------------------ which way up
// Text models can't see. A small local vision model can, and it answers
// "where is the ground?" well (better than "is this upright?", which it
// answers "upright" for everything).

// Opt-in only: small vision models (tested: qwen2.5vl:3b) answer "left" for
// almost everything, which would turn good pictures sideways. A model is used
// only when the user picks one in settings (visionModel).
export async function visionModel(userId) {
  const set = getSettings(userId).visionModel;
  if (!set) return null;
  const { models = [] } = await ollamaStatus();
  return models.some((m) => m.name === set) ? set : null;
}

const TURN_FOR_GROUND = { bottom: 0, left: -90, right: 90, top: 180 };
const TURN_WORDS = { 0: 'upright', [-90]: 'lying on its side, turned left', 90: 'lying on its side, turned right', 180: 'upside down, turned around' };

async function groundEdge(file, model, signal) {
  const img = await sharp(await sharp(file, { failOn: 'none' }).rotate().toBuffer()).resize(448, 448, { fit: 'inside' }).jpeg({ quality: 85 }).toBuffer();
  const r = await runChat({
    model, signal,
    messages: [{
      role: 'user',
      content: 'Where is the ground, road or floor in this picture: along the top edge, the bottom edge, the left edge or the right edge? Answer with one word: top, bottom, left or right.',
      images: [img.toString('base64')],
    }],
  });
  return (String(r.content).toLowerCase().match(/\b(top|bottom|left|right)\b/) || [])[1] || null;
}

/** Degrees to turn a picture clockwise so it stands upright (0, 90, -90, 180), or null if unknown. */
export async function uprightTurn(file, model, signal) {
  const edge = await groundEdge(file, model, signal);
  return edge ? TURN_FOR_GROUND[edge] : null;
}

const MANUAL_TURN = { none: 0, left: -90, right: 90, '180': 180, upside: 180 };
const normTurn = (t) => {
  const v = String(t ?? 'none').toLowerCase().trim();
  if (!v) return 'none';
  if (/^(auto|detect|smart)$/.test(v)) return 'auto';
  if (/^(none|no|false|off|0)$/.test(v)) return 'none';
  if (/counter|anti|^left|-90|270/.test(v)) return 'left';
  if (/clock|^right|^90/.test(v)) return 'right';
  if (/180|upside|flip/.test(v)) return '180';
  return 'auto';
};

const ratioText = (w, h) => {
  const r = w / h;
  const known = [[16 / 9, '16:9'], [16 / 10, '16:10'], [4 / 3, '4:3'], [3 / 2, '3:2'], [21 / 9, '21:9'], [1, '1:1'], [9 / 16, '9:16'], [9 / 19.5, '9:19.5'], [3 / 4, '3:4'], [2 / 3, '2:3']];
  const k = known.find(([v]) => Math.abs(v - r) / v < 0.03);
  return k ? k[1] : r.toFixed(2);
};
const shape = (w, h) => (w > h * 1.05 ? 'landscape' : h > w * 1.05 ? 'portrait' : 'square');

async function imagesIn(userId, a) {
  const target = await safePath(userId, a.path || a.folder || '.');
  const st = await fs.stat(target).catch(() => null);
  if (!st) throw new Error(`Not found: ${a.path || a.folder}`);
  if (st.isFile()) return { folder: path.dirname(target), files: [target] };
  const re = globToRegex(a.pattern || '*');
  const names = (await fs.readdir(target, { withFileTypes: true }))
    .filter((d) => d.isFile() && IMAGE_EXT.test(d.name) && re.test(d.name)).map((d) => d.name).sort();
  return { folder: target, files: names.map((n) => path.join(target, n)) };
}

async function measure(file) {
  const m = await sharp(file, { failOn: 'none' }).metadata();
  const rotated = m.orientation >= 5; // EXIF says the picture is turned on its side
  const width = rotated ? m.height : m.width;
  const height = rotated ? m.width : m.height;
  return { file, name: path.basename(file), width, height, shape: shape(width, height), ratio: ratioText(width, height) };
}

async function targetSize(a) {
  const w = Number(a.width), h = Number(a.height);
  if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h), from: 'given' };
  const s = (await screens())[0];
  if (s) return { width: s.width, height: s.height, from: 'your main screen' };
  return { width: 1920, height: 1080, from: 'default' };
}

// What to do with one picture for a W×H screen.
function decide(img, W, H, mode) {
  const diff = Math.abs(img.width / img.height - W / H) / (W / H);
  const big = img.width >= W * 0.98 && img.height >= H * 0.98;
  if (diff < 0.02 && big && mode !== 'force') return { action: 'skip', why: 'already fits' };
  let m = mode === 'auto' || !mode || mode === 'force' ? (diff < 0.2 ? 'fill' : 'blur') : mode;
  const why = {
    fill: diff < 0.02 ? 'resized' : 'cropped to fill',
    blur: `${img.shape} picture centered on a blurred background`,
    fit: `${img.shape} picture centered with bars`,
  }[m];
  if (!why) throw new Error(`Unknown mode "${mode}". Use auto, blur, fill or fit.`);
  const upscale = Math.max(W / img.width, H / img.height);
  return { action: m, why, soft: m === 'fill' && upscale > 1.5 };
}

async function render(file, W, H, mode, out, bg, angle = 0) {
  let buf = await sharp(file, { failOn: 'none' }).rotate().toBuffer();
  if (angle) buf = await sharp(buf).rotate(angle).toBuffer();
  const base = () => sharp(buf);
  let img;
  if (mode === 'fill') {
    img = base().resize(W, H, { fit: 'cover', position: sharp.strategy.attention });
  } else if (mode === 'fit') {
    img = base().resize(W, H, { fit: 'contain', background: bg || '#000000' }).flatten({ background: bg || '#000000' });
  } else {
    const back = await base().resize(Math.round(W / 4), Math.round(H / 4), { fit: 'cover' }).blur(12)
      .modulate({ brightness: 0.75, saturation: 1.1 }).resize(W, H).toBuffer();
    const front = await base().resize(W, H, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
    img = sharp(back).composite([{
      input: front.data,
      left: Math.round((W - front.info.width) / 2),
      top: Math.round((H - front.info.height) / 2),
    }]);
  }
  const fmt = OUT_EXT[path.extname(out).toLowerCase()] || 'jpeg';
  if (fmt === 'jpeg') img = img.jpeg({ quality: 92, mozjpeg: true });
  else img = img[fmt]();
  await img.toFile(out);
}

function outName(file, outDir) {
  const { name, ext } = path.parse(file);
  const e = OUT_EXT[ext.toLowerCase()] ? ext : '.jpg';
  return path.join(outDir, `${name}${e}`);
}

const normalise = (a = {}) => {
  const b = { ...a };
  b.folder = b.folder || b.dir || b.directory || b.path_folder;
  if (!b.path && b.file) b.path = b.file;
  // Size only from an explicit "1920x1080": models invent width/height numbers.
  delete b.width;
  delete b.height;
  const m = String(b.size || '').match(/(\d{3,5})\s*[x×*]\s*(\d{3,5})/);
  if (m) [b.width, b.height] = [m[1], m[2]];
  b.turn = normTurn(b.turn ?? b.rotate ?? b.rotation);
  if (typeof b.mode === 'string') b.mode = b.mode.toLowerCase().trim();
  if (b.mode && !['auto', 'blur', 'fill', 'fit', 'force'].includes(b.mode)) {
    b.mode = /crop|cover|fill|stretch/.test(b.mode) ? 'fill' : /bar|contain|letter|pad/.test(b.mode) ? 'fit' : /blur|landscape/.test(b.mode) ? 'blur' : 'auto';
  }
  return b;
};

// How much to turn each picture: given by the user, or worked out by the
// vision model for pictures whose shape doesn't match the screen.
async function turnFor(img, turn, screenShape, ctx, notes) {
  // Only pictures whose shape doesn't match the screen can be lying on their side.
  if (img.shape === screenShape || img.shape === 'square' || screenShape === 'square') return 0;
  if (turn !== 'auto') return MANUAL_TURN[turn] ?? 0;
  if (notes.model === undefined) notes.model = await visionModel(ctx.userId).catch(() => null);
  if (!notes.model) { notes.noVision = true; return 0; }
  const t = await uprightTurn(img.file, notes.model, ctx.signal).catch((e) => { notes.failed = e.message; return null; });
  return t ?? 0;
}

const turned = (img, angle) => (Math.abs(angle) === 90 ? { ...img, width: img.height, height: img.width, shape: shape(img.height, img.width), ratio: ratioText(img.height, img.width) } : img);

async function fitPlan(a, ctx) {
  const userId = ctx.userId;
  const { folder, files } = await imagesIn(userId, a);
  if (!files.length) return { summary: 'No pictures found', lines: [], items: [], empty: true };
  const { width: W, height: H, from } = await targetSize(a);
  const outDir = a.saveTo ? await safePath(userId, a.saveTo) : path.join(folder, 'Fitted');
  const items = [];
  const lines = [];
  const notes = {};
  for (const f of files) {
    const orig = await measure(f).catch((e) => ({ name: path.basename(f), error: e.message }));
    if (orig.error) { lines.push(`${orig.name}: can't read (${orig.error})`); continue; }
    const angle = await turnFor(orig, normTurn(a.turn), shape(W, H), ctx, notes);
    const img = turned(orig, angle);
    const d = decide(img, W, H, angle ? (a.mode === 'auto' || !a.mode ? 'force' : a.mode) : a.mode);
    const steps = [angle ? `${TURN_WORDS[angle]} → turned upright` : '', d.action === 'skip' ? 'skipped, already fits' : angle && d.action === 'fill' && d.why === 'resized' ? 'resized' : d.why].filter(Boolean);
    lines.push(`${orig.name} (${orig.width}×${orig.height}) → ${steps.join(', ')}${d.soft ? ' — will look soft, the picture is small' : ''}`);
    if (d.action !== 'skip') items.push({ file: f, mode: d.action, angle, out: outName(f, outDir), why: d.why });
  }
  if (notes.noVision) lines.push('Note: Ghost cannot see which way up a picture is. If pictures lie on their side, say "turn left" or "turn right".');
  if (notes.failed) lines.push(`Note: checking which way up failed: ${notes.failed}`);
  const nTurned = items.filter((i) => i.angle).length;
  return {
    summary: `Make ${items.length} picture(s) fit ${W}×${H} (${from})${nTurned ? `, turning ${nTurned} upright first` : ''}; copies go to ${outDir}, originals stay as they are`,
    lines, items, width: W, height: H, outDir, empty: items.length === 0,
  };
}

export const imageActions = [
  {
    name: 'image.screen',
    label: 'Screen size',
    icon: 'Monitor',
    description: 'Get the real pixel size of each display, e.g. 1920×1080. Use it to know what size wallpapers should be.',
    params: {},
    effect: 'read',
    describe: () => 'Get the screen size',
    async run() {
      const list = await screens();
      if (!list.length) return { screens: [], text: 'Could not detect the screen size; assume 1920×1080.' };
      return { screens: list, text: list.map((s) => `${s.name}${s.primary ? ' (main)' : ''}: ${s.width}×${s.height}, ${ratioText(s.width, s.height)}`).join('\n') };
    },
  },
  {
    name: 'image.info',
    label: 'Picture sizes',
    icon: 'Images',
    description: 'List the pictures in a folder with their size in pixels, shape (landscape / portrait / square) and aspect ratio.',
    params: {
      folder: { type: 'string', description: 'Folder (or one picture) to look at', required: true },
      pattern: { type: 'string', description: 'Name pattern, e.g. *.jpg. Default *' },
    },
    effect: 'read',
    normalise,
    describe: (a) => `Measure pictures in ${a.folder || a.path}`,
    async run(a, ctx) {
      const { files } = await imagesIn(ctx.userId, a);
      const out = [];
      for (const f of files) out.push(await measure(f).catch((e) => ({ name: path.basename(f), error: e.message })));
      const text = out.map((i) => (i.error ? `${i.name}: can't read` : `${i.name}: ${i.width}×${i.height} ${i.shape} (${i.ratio})`)).join('\n') || '(no pictures)';
      return { images: out.map(({ file, ...r }) => r), count: out.length, text };
    },
  },
  {
    name: 'image.fit',
    label: 'Fit pictures to screen',
    icon: 'Proportions',
    description: 'Make pictures fit a screen as wallpapers, e.g. turn portrait phone pictures into landscape 1920×1080 ones. Can first turn pictures that lie on their side (turn left / right / 180, as the user says). Saves new copies (default: a "Fitted" subfolder) and never changes the originals. The size is that of the main screen, found automatically. Modes: auto (default: crop when the shape is close, otherwise blur), blur (whole picture centered on a blurred copy of itself — best for portrait pictures), fill (crop to fill), fit (whole picture with black bars).',
    params: {
      folder: { type: 'string', description: 'Folder with the pictures (or path for one picture)', required: true },
      pattern: { type: 'string', description: 'Name pattern, e.g. *.jpg. Default *' },
      size: { type: 'string', description: 'Leave empty to use the screen size (best). Only when the user names a size, e.g. 2560x1440' },
      mode: { type: 'string', description: 'auto, blur, fill or fit. Default auto', options: ['auto', 'blur', 'fill', 'fit'] },
      turn: { type: 'string', description: 'Turn the pictures first: none (default), left (90° counter-clockwise), right (90° clockwise) or 180. Use it when the user says the pictures lie on their side or are upside down.', options: ['none', 'left', 'right', '180'] },
      saveTo: { type: 'string', description: 'Folder for the results. Default: <folder>/Fitted' },
    },
    effect: 'reversible',
    normalise,
    describe: (a) => `Fit pictures in ${a.folder || a.path} to the screen`,
    async check(a, ctx) {
      await imagesIn(ctx.userId, a);
      if (a.saveTo) await safePath(ctx.userId, a.saveTo);
    },
    plan: (a, ctx) => fitPlan(a, ctx),
    async run(a, ctx, plan) {
      plan = plan || (await fitPlan(a, ctx));
      if (plan.empty) return { made: [], text: `Nothing to do:\n${plan.lines.join('\n')}` };
      if (!(await exists(plan.outDir))) {
        await fs.mkdir(plan.outDir, { recursive: true });
        ctx.journal('mkdir', { path: plan.outDir });
      }
      const made = [];
      for (const it of plan.items) {
        if (ctx.signal?.aborted) break;
        let out = it.out;
        const existed = await exists(out);
        if (existed) {
          const { dir, name, ext } = path.parse(out);
          for (let i = 2; await exists(out); i++) out = path.join(dir, `${name} (${i})${ext}`);
        }
        await render(it.file, plan.width, plan.height, it.mode, out, null, it.angle);
        ctx.journal('create', { path: out });
        made.push({ from: path.basename(it.file), to: out, mode: it.mode, turned: it.angle });
      }
      return {
        made, folder: plan.outDir, size: `${plan.width}×${plan.height}`,
        text: `Made ${made.length} wallpaper(s) at ${plan.width}×${plan.height} in ${plan.outDir}:\n${plan.lines.join('\n')}`,
      };
    },
  },
];
