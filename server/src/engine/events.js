// Live updates to the web app (room user:<id>) and the phone (devices:<id>).
let io = null;

export function setIo(server) {
  io = server;
}

export function toUser(userId, event, payload) {
  io?.to(`user:${userId}`).emit(event, payload);
}

export function toDevices(userId, event, payload) {
  io?.to(`devices:${userId}`).emit(event, payload);
}

export async function devicesOnline(userId) {
  if (!io) return 0;
  return (await io.in(`devices:${userId}`).fetchSockets()).length;
}
