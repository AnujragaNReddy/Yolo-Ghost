import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const PORT = Number(process.env.PORT) || 4000;
// Ghost listens on the local network so the Android companion can reach it.
// Set HOST=127.0.0.1 to keep it on this computer only.
export const HOST = process.env.HOST || '0.0.0.0';
export const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';

export const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// Ghost can touch files and drive a browser, and it is reachable on the
// network, so it must never run on a guessable signing key. Without
// JWT_SECRET it makes one on first start and keeps it in the data folder.
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(DATA_DIR, 'secret.key');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const secret = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
}
export const JWT_SECRET = loadSecret();

export const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
export const DEFAULT_MODEL = process.env.OLLAMA_MODEL || 'llama3.1';

// Folders Ghost may touch until someone changes them in Settings.
export const DEFAULT_FILE_ROOTS = (process.env.GHOST_FILE_ROOTS || path.join(os.homedir(), 'GhostFiles'))
  .split(path.delimiter)
  .filter(Boolean);

export const CHROME_PATH = process.env.CHROME_PATH || '';
export const BROWSER_HEADLESS = process.env.GHOST_BROWSER_HEADLESS === 'true';

export const AVATAR_COLORS = [
  '#FF6B6B', '#F06595', '#CC5DE8', '#845EF7', '#5C7CFA',
  '#339AF0', '#22B8CF', '#20C997', '#51CF66', '#94D82D',
  '#FCC419', '#FF922B',
];

export function pickAvatarColor(seed) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/** This computer's addresses on the local network, for pairing a phone. */
export function lanUrls() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => `http://${a.address}:${PORT}`);
}
