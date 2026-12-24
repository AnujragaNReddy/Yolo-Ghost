import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import db from '../db.js';
import { DATA_DIR, JWT_SECRET } from '../config.js';

// The rules that make Ghost safe to hand real work to:
//   • passwords live in an encrypted vault and are typed by Ghost, never shown to AI
//   • anything sent to a model is scrubbed of secrets, keys, card numbers and codes
//   • key and password files are never read for AI
//   • deleting moves to Ghost's trash, and reversible actions write an undo journal

// ---------------------------------------------------------------- vault

const KEY = crypto.createHash('sha256').update(`ghost-vault:${JWT_SECRET}`).digest();

export function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function unseal(sealed) {
  const [v, iv, tag, enc] = String(sealed).split(':');
  if (v !== 'v1') throw new Error('Unknown vault format');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}

export const SECRET_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

export function listSecrets(userId) {
  return db.prepare('SELECT name, created_at FROM secrets WHERE user_id = ? ORDER BY name').all(userId)
    .map((r) => ({ name: r.name, createdAt: r.created_at }));
}

export function setSecret(userId, name, value) {
  if (!SECRET_NAME.test(name)) throw Object.assign(new Error('Use letters, digits and _ for the name, starting with a letter.'), { status: 400 });
  if (!value) throw Object.assign(new Error('The value is empty.'), { status: 400 });
  db.prepare('INSERT INTO secrets (user_id, name, value, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, name) DO UPDATE SET value = excluded.value')
    .run(userId, name, seal(value), Date.now());
  cache.delete(userId);
}

export function deleteSecret(userId, name) {
  db.prepare('DELETE FROM secrets WHERE user_id = ? AND name = ?').run(userId, name);
  cache.delete(userId);
}

const cache = new Map(); // userId -> Map(name -> value), cleared on change
function secretValues(userId) {
  if (!cache.has(userId)) {
    const m = new Map();
    for (const r of db.prepare('SELECT name, value FROM secrets WHERE user_id = ?').all(userId)) {
      try {
        m.set(r.name, unseal(r.value));
      } catch {
        /* a key change makes old entries unreadable: skip them */
      }
    }
    cache.set(userId, m);
  }
  return cache.get(userId);
}

const SECRET_REF = /\{\{\s*secret\.([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Replaces {{secret.NAME}} in every string of args with the real value, at the last moment. */
export function resolveSecrets(userId, value) {
  if (typeof value === 'string') {
    return value.replace(SECRET_REF, (_, name) => {
      const v = secretValues(userId).get(name);
      if (v == null) throw new Error(`No saved secret called "${name}". Add it under Settings → Secrets.`);
      return v;
    });
  }
  if (Array.isArray(value)) return value.map((v) => resolveSecrets(userId, v));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveSecrets(userId, v)]));
  return value;
}

export const secretNames = (userId) => [...secretValues(userId).keys()];

// ---------------------------------------------------------------- redaction

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, () => '[private key hidden]'],
  [/\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[0-9A-Za-z_-]{35}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, () => '[key hidden]'],
  [/\b(?:\d[ -]?){12,18}\d\b/g, (m) => (luhn(m.replace(/\D/g, '')) ? '[card number hidden]' : m)],
  [/\b(password|passwd|pwd|passcode|pin|cvv|cvc)(\s*(?:is|:|=)\s*)(\S+)/gi, (_, k, sep) => `${k}${sep}[hidden]`],
  [/\b(otp|one[- ]time (?:password|code|pin)|verification code|security code|login code)([^\d\n]{0,25})(\d{4,8})\b/gi, (_, k, mid) => `${k}${mid}[code hidden]`],
  [/\b(\d{4,8})(\s+is your\s+(?:otp|code|verification code|one[- ]time password))/gi, (_, __, rest) => `[code hidden]${rest}`],
];

/** Scrubs text before a model sees it: saved secrets, keys, card numbers, passwords, one-time codes. */
export function redact(userId, text) {
  let s = String(text ?? '');
  if (userId != null) {
    for (const [name, v] of secretValues(userId)) if (v && v.length >= 4) s = s.split(v).join(`[secret ${name}]`);
  }
  for (const [re, fn] of PATTERNS) s = s.replace(re, fn);
  return s;
}

/** Same, through every string of an object (for logs and tool results). Saved secrets only. */
export function redactSecretsDeep(userId, value) {
  const vals = [...secretValues(userId)].filter(([, v]) => v && v.length >= 4);
  if (!vals.length) return value;
  const walk = (v) => {
    if (typeof v === 'string') {
      let s = v;
      for (const [name, sv] of vals) s = s.split(sv).join(`[secret ${name}]`);
      return s;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

// ---------------------------------------------------------------- sensitive files

const SENSITIVE = /^(\.env(\..+)?|.*\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials.*\.json|.*secret.*|.*password.*|\.npmrc|\.netrc|\.git-credentials)$/i;

/** Files that hold keys or passwords. Ghost never hands their contents to AI. */
export const isSensitiveFile = (p) => SENSITIVE.test(path.basename(String(p)));

// ---------------------------------------------------------------- trash

const trashDir = (userId) => path.join(DATA_DIR, 'trash', `user-${userId}`);

async function moveFile(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.rename(from, to).catch(async (e) => {
    if (e.code !== 'EXDEV') throw e;
    await fs.cp(from, to, { recursive: true });
    await fs.rm(from, { recursive: true, force: true });
  });
}

/** Moves a file into Ghost's trash (kept 30 days) and returns where it went. */
export async function moveToTrash(userId, file) {
  const dest = path.join(trashDir(userId), `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${path.basename(file)}`);
  await moveFile(file, dest);
  return dest;
}

/** Keeps a copy of a file about to be replaced, so the change can be undone. */
export async function backupFile(userId, file) {
  const dest = path.join(trashDir(userId), 'versions', `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${path.basename(file)}`);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(file, dest);
  return dest;
}

export { moveFile };

export async function cleanTrash(days = 30) {
  const root = path.join(DATA_DIR, 'trash');
  const cutoff = Date.now() - days * 86400e3;
  const walk = async (dir) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(dir, e.name);
      const t = Number(e.name.split('-')[0]);
      if (t && t < cutoff) await fs.rm(p, { recursive: true, force: true }).catch(() => {});
      else if (e.isDirectory() && !t) await walk(p);
    }
  };
  await walk(root);
}

// ---------------------------------------------------------------- undo journal

export function journal(ctx, kind, data) {
  if (!ctx.runId) return;
  db.prepare('INSERT INTO undo_log (user_id, run_id, step_id, skill, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(ctx.userId, ctx.runId, ctx.stepId ?? null, ctx.skillId || 'core', kind, JSON.stringify(data), Date.now());
}
