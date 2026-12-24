import db from '../../db.js';
import { devicesOnline, toDevices } from '../events.js';

// Phone skill: messages to the user's own paired phone.

/** Queue a message for the phone; sent now if one is connected, else on its next connect. */
export async function sendToPhone(userId, title, message) {
  const now = Date.now();
  const { lastInsertRowid: id } = db
    .prepare('INSERT INTO phone_outbox (user_id, title, message, created_at) VALUES (?, ?, ?, ?)')
    .run(userId, title, message, now);
  const online = await devicesOnline(userId);
  if (online) toDevices(userId, 'phone:notify', { id: Number(id), title, message, at: now });
  return online;
}

export const phoneActions = [
  {
    name: 'phone.notify',
    label: 'Notify phone',
    icon: 'Smartphone',
    description: 'Show a notification on your own paired Android phone.',
    params: {
      title: { type: 'string', description: 'Notification title', required: true },
      message: { type: 'string', description: 'Notification text', required: true },
    },
    // Only ever goes to the user's own phone: harmless.
    effect: 'reversible',
    describe: (a) => `Notify phone: ${a.title}`,
    async run(a, ctx) {
      const title = String(a.title || 'Ghost').slice(0, 120);
      const message = String(a.message ?? '').slice(0, 2000);
      const online = await sendToPhone(ctx.userId, title, message);
      return { text: online ? `Sent to phone: ${title}` : `Queued for phone (not connected): ${title}`, delivered: online > 0 };
    },
  },
];
