import crypto from 'node:crypto';
import { Router } from 'express';
import db, { json } from '../db.js';
import { lanUrls } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { hashToken, requireDevice } from '../middleware/device.js';
import { toUser } from '../engine/events.js';
import { decideApproval, publicApproval } from '../engine/runner.js';
import { fireDeviceEvent } from '../engine/triggers.js';
import { fail, h, str } from './_util.js';

const publicDevice = (d, online = false) => ({ id: d.id, name: d.name, platform: d.platform, lastSeen: d.last_seen, createdAt: d.created_at, online });
const publicEvent = (e) => ({ id: e.id, deviceId: e.device_id, kind: e.kind, data: json(e.data, {}), createdAt: e.created_at });

// ------------------------------------------------ web app side

export const devicesRouter = Router();
devicesRouter.use(requireAuth);

devicesRouter.get('/', h(async (req) => {
  const io = req.app.get('io');
  const sockets = await io.in(`devices:${req.user.id}`).fetchSockets();
  const online = new Set(sockets.map((s) => s.data.deviceId));
  return {
    devices: db.prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY id DESC').all(req.user.id).map((d) => publicDevice(d, online.has(d.id))),
    serverUrls: lanUrls(),
  };
}));

/** A 6-digit code, valid 10 minutes, typed into the phone app once. */
devicesRouter.post('/pair-code', h((req) => {
  db.prepare('DELETE FROM pair_codes WHERE expires_at < ? OR user_id = ?').run(Date.now(), req.user.id);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const expiresAt = Date.now() + 10 * 60e3;
  db.prepare('INSERT OR REPLACE INTO pair_codes (code, user_id, expires_at) VALUES (?, ?, ?)').run(code, req.user.id, expiresAt);
  return { code, expiresAt, serverUrls: lanUrls() };
}));

devicesRouter.delete('/:id', h(async (req) => {
  const d = db.prepare('SELECT * FROM devices WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!d) throw fail(404, 'Device not found');
  db.prepare('DELETE FROM devices WHERE id = ?').run(d.id);
  const io = req.app.get('io');
  for (const s of await io.in(`device:${d.id}`).fetchSockets()) s.disconnect(true);
  return { ok: true };
}));

devicesRouter.get('/events', h((req) => ({
  events: db.prepare('SELECT * FROM device_events WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(req.user.id, Math.min(200, Number(req.query.limit) || 50)).map(publicEvent),
})));

// ------------------------------------------------ phone side

export const deviceApi = Router();

// Guessing a 6-digit code: a handful of tries per address, then wait.
const attempts = new Map();
function limited(ip) {
  const now = Date.now();
  const a = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60e3);
  attempts.set(ip, a);
  return a.length >= 8;
}

deviceApi.post('/pair', h((req, res) => {
  const ip = req.ip;
  if (limited(ip)) throw fail(429, 'Too many tries. Wait 10 minutes and make a new code.');
  const code = str(req.body?.code, 12).replace(/\D/g, '');
  const row = db.prepare('SELECT * FROM pair_codes WHERE code = ? AND expires_at > ?').get(code, Date.now());
  if (!row) {
    attempts.get(ip).push(Date.now());
    throw fail(401, 'That code is wrong or expired. Make a new one in Ghost → Devices.');
  }
  db.prepare('DELETE FROM pair_codes WHERE code = ?').run(code);
  const token = crypto.randomBytes(32).toString('base64url');
  const name = str(req.body?.name, 60).trim() || 'Android phone';
  const r = db.prepare('INSERT INTO devices (user_id, name, platform, token_hash, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    row.user_id, name, str(req.body?.platform || 'android', 20), hashToken(token), Date.now(), Date.now()
  );
  const user = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(row.user_id);
  toUser(row.user_id, 'device:paired', { id: Number(r.lastInsertRowid), name });
  res.status(201);
  return { token, deviceId: Number(r.lastInsertRowid), user: { username: user.username, displayName: user.display_name } };
}));

deviceApi.use(requireDevice);

deviceApi.get('/me', h((req) => {
  const user = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(req.user.id);
  return { device: publicDevice(req.device, true), user: { username: user.username, displayName: user.display_name } };
}));

function record(req, kind, data) {
  const r = db.prepare('INSERT INTO device_events (user_id, device_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?)').run(
    req.user.id, req.device.id, kind, JSON.stringify(data), Date.now()
  );
  db.prepare('DELETE FROM device_events WHERE user_id = ? AND id <= ?').run(req.user.id, Number(r.lastInsertRowid) - 1000);
  const event = publicEvent(db.prepare('SELECT * FROM device_events WHERE id = ?').get(r.lastInsertRowid));
  toUser(req.user.id, 'device:event', event);
  return event;
}

deviceApi.post('/notification', h((req) => {
  const b = req.body || {};
  const data = {
    app: str(b.app, 200),
    appName: str(b.appName, 100),
    title: str(b.title, 500),
    text: str(b.text, 4000),
    postedAt: Number(b.postedAt) || Date.now(),
  };
  // Ghost's own notifications (approvals, results) must never start workflows.
  if (data.app.startsWith('com.yolo.ghost')) return { ignored: true };
  record(req, 'notification', data);
  return { started: fireDeviceEvent(req.user.id, 'notification', data) };
}));

deviceApi.post('/share', h((req) => {
  const b = req.body || {};
  const text = str(b.text, 8000);
  const url = str(b.url, 2000) || (text.match(/https?:\/\/\S+/)?.[0] ?? '');
  const data = { text, url, subject: str(b.subject, 300), from: str(b.from, 200) };
  if (!data.text && !data.url) throw fail(400, 'Nothing to share.');
  record(req, 'share', data);
  const started = fireDeviceEvent(req.user.id, 'share', data);
  return { started, message: started.length ? `Started ${started.length} workflow(s)` : 'Saved. No workflow is set to start from shares.' };
}));

deviceApi.get('/approvals', h((req) => ({
  approvals: db
    .prepare("SELECT a.*, r.title AS run_title FROM approvals a JOIN runs r ON r.id = a.run_id WHERE a.user_id = ? AND a.status = 'pending' ORDER BY a.id")
    .all(req.user.id)
    .map(publicApproval),
})));

deviceApi.post('/approvals/:id', h((req) => ({
  approval: decideApproval(req.user.id, Number(req.params.id), req.body?.approved === true, `phone: ${req.device.name}`, str(req.body?.note, 500)),
})));

/** Messages queued while the phone was away. */
deviceApi.get('/outbox', h((req) => {
  const rows = db.prepare('SELECT * FROM phone_outbox WHERE user_id = ? AND delivered = 0 ORDER BY id LIMIT 50').all(req.user.id);
  if (rows.length) db.prepare(`UPDATE phone_outbox SET delivered = 1 WHERE id IN (${rows.map(() => '?').join(',')})`).run(...rows.map((r) => r.id));
  return { messages: rows.map((r) => ({ id: r.id, title: r.title, message: r.message, at: r.created_at })) };
}));

deviceApi.post('/outbox/:id/ack', h((req) => {
  db.prepare('UPDATE phone_outbox SET delivered = 1 WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
  return { ok: true };
}));
