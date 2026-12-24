import crypto from 'node:crypto';
import db from '../db.js';

export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

export function deviceFromToken(token) {
  if (!token) return null;
  return db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(hashToken(token)) || null;
}

/** For the phone's requests: header "Authorization: Device <token>". */
export function requireDevice(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Device ') ? header.slice(7) : null;
  const device = deviceFromToken(token);
  if (!device) return res.status(401).json({ error: 'This phone is not paired, or was removed. Pair it again.' });
  db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), device.id);
  req.device = device;
  req.user = { id: device.user_id };
  next();
}
