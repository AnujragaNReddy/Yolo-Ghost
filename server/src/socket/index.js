import jwt from 'jsonwebtoken';
import db from '../db.js';
import { JWT_SECRET } from '../config.js';
import { verifyYoloToken, yoloAuthEnabled } from '../lib/yoloAuth.js';
import { resolveLocalUser } from '../lib/yoloUser.js';
import { deviceFromToken } from '../middleware/device.js';

// Two kinds of connection:
//   the web app  (auth.token = account token)  joins user:<id>
//   the phone    (auth.deviceToken)            joins devices:<id> and device:<deviceId>

async function userFromToken(token) {
  try {
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    return { id: payload.id, username: payload.username };
  } catch {
    // Not one of ours; it may be a Yolo-Auth token.
  }
  if (!yoloAuthEnabled()) throw new Error('Invalid auth token');
  const user = resolveLocalUser(await verifyYoloToken(token));
  return { id: user.id, username: user.username };
}

export function attachSocket(io) {
  io.use(async (socket, next) => {
    const { token, deviceToken } = socket.handshake.auth || {};
    try {
      if (deviceToken) {
        const device = deviceFromToken(deviceToken);
        if (!device) return next(new Error('Device not paired'));
        socket.data.userId = device.user_id;
        socket.data.deviceId = device.id;
        socket.data.deviceName = device.name;
        return next();
      }
      if (!token) return next(new Error('Missing auth token'));
      const user = await userFromToken(token);
      socket.data.userId = user.id;
      return next();
    } catch (e) {
      return next(new Error(e.message || 'Invalid auth token'));
    }
  });

  io.on('connection', (socket) => {
    const { userId, deviceId, deviceName } = socket.data;
    if (deviceId) {
      socket.join(`devices:${userId}`);
      socket.join(`device:${deviceId}`);
      db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), deviceId);
      io.to(`user:${userId}`).emit('device:presence', { id: deviceId, name: deviceName, online: true });
      socket.on('disconnect', () => {
        db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), deviceId);
        io.to(`user:${userId}`).emit('device:presence', { id: deviceId, name: deviceName, online: false });
      });
    } else {
      socket.join(`user:${userId}`);
    }
  });
}
