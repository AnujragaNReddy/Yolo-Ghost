import * as chrono from 'chrono-node';
import db from '../../db.js';
import { toUser } from '../events.js';
import { sendToPhone } from './phone.js';

// Tasks skill: a simple to-do list Ghost and you share, with reminders sent
// to the phone, tasks pulled out of messages, and a daily report.

const now = () => Date.now();
const PRIORITIES = ['low', 'normal', 'high'];

export function publicTask(t) {
  return {
    id: t.id,
    title: t.title,
    notes: t.notes,
    priority: t.priority,
    status: t.status,
    dueAt: t.due_at,
    remindAt: t.remind_at,
    remindedAt: t.reminded_at,
    source: t.source,
    runId: t.run_id,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    doneAt: t.done_at,
  };
}

/** "tomorrow 5pm", "next friday", "2026-12-31 18:00", a timestamp → ms, or null. */
export function parseWhen(value, ref = new Date()) {
  if (value == null || value === '' || value === false) return null;
  if (typeof value === 'number') return value;
  const s = String(value).trim();
  if (/^(none|null|no|-)$/i.test(s)) return null;
  const iso = Date.parse(s);
  if (!Number.isNaN(iso) && /\d{4}-\d{2}-\d{2}/.test(s)) return iso;
  const d = chrono.parseDate(s, ref, { forwardDate: true });
  if (!d) return null;
  // A date with no time means the end of the working day.
  const parsed = chrono.parse(s, ref, { forwardDate: true })[0];
  if (parsed && !parsed.start.isCertain('hour')) d.setHours(18, 0, 0, 0);
  return d.getTime();
}

export function addTask(userId, { title, notes = '', priority = 'normal', due, remind, source = 'manual', runId = null }) {
  const t = String(title || '').trim().slice(0, 300);
  if (!t) throw Object.assign(new Error('A task needs a title.'), { status: 400 });
  const dueAt = parseWhen(due);
  let remindAt = null;
  if (remind === true || remind === 'true' || remind === 'yes') remindAt = dueAt;
  else if (remind) remindAt = parseWhen(remind);
  const ts = now();
  const { lastInsertRowid } = db.prepare(
    'INSERT INTO tasks (user_id, title, notes, priority, due_at, remind_at, source, run_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(userId, t, String(notes || '').slice(0, 4000), PRIORITIES.includes(priority) ? priority : 'normal', dueAt, remindAt, String(source).slice(0, 40), runId, ts, ts);
  const task = publicTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(lastInsertRowid));
  toUser(userId, 'task:update', task);
  return task;
}

export function updateTask(userId, id, patch) {
  const cur = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(id, userId);
  if (!cur) throw Object.assign(new Error('Task not found'), { status: 404 });
  const f = {};
  if (patch.title != null) f.title = String(patch.title).trim().slice(0, 300) || cur.title;
  if (patch.notes != null) f.notes = String(patch.notes).slice(0, 4000);
  if (patch.priority && PRIORITIES.includes(patch.priority)) f.priority = patch.priority;
  if ('due' in patch) f.due_at = parseWhen(patch.due);
  if ('remind' in patch) {
    f.remind_at = patch.remind === true ? (f.due_at ?? cur.due_at) : parseWhen(patch.remind);
    f.reminded_at = null;
  }
  if (patch.status === 'done' || patch.status === 'open') {
    f.status = patch.status;
    f.done_at = patch.status === 'done' ? now() : null;
  }
  f.updated_at = now();
  const keys = Object.keys(f);
  db.prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => f[k]), id);
  const task = publicTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
  toUser(userId, 'task:update', task);
  return { before: publicTask(cur), task };
}

export function deleteTask(userId, id) {
  db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(id, userId);
  toUser(userId, 'task:delete', { id });
}

const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function listTasks(userId, { status = 'open', when = 'all' } = {}) {
  let rows = db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY (due_at IS NULL), due_at, id DESC').all(userId);
  if (status !== 'all') rows = rows.filter((t) => t.status === status);
  const sod = startOfDay();
  const eod = sod + 86400e3;
  if (when === 'today') rows = rows.filter((t) => t.due_at != null && t.due_at < eod);
  else if (when === 'overdue') rows = rows.filter((t) => t.due_at != null && t.due_at < now());
  else if (when === 'week') rows = rows.filter((t) => t.due_at != null && t.due_at < sod + 7 * 86400e3);
  return rows.map(publicTask);
}

const fmtWhen = (ms) => (ms ? new Date(ms).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
const line = (t) => `• ${t.title}${t.dueAt ? ` (due ${fmtWhen(t.dueAt)})` : ''}${t.priority === 'high' ? ' ❗' : ''} [#${t.id}]`;

function findTask(userId, a) {
  if (a.id) return db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(Number(a.id), userId);
  const q = String(a.title || '').toLowerCase().trim();
  if (!q) return null;
  const open = db.prepare("SELECT * FROM tasks WHERE user_id = ? AND status = 'open' ORDER BY id DESC").all(userId);
  return open.find((t) => t.title.toLowerCase() === q) || open.find((t) => t.title.toLowerCase().includes(q)) || null;
}

export function dailyReport(userId) {
  const sod = startOfDay();
  const all = db.prepare('SELECT * FROM tasks WHERE user_id = ?').all(userId).map(publicTask);
  const doneToday = all.filter((t) => t.status === 'done' && t.doneAt >= sod);
  const open = all.filter((t) => t.status === 'open');
  const overdue = open.filter((t) => t.dueAt && t.dueAt < now());
  const today = open.filter((t) => t.dueAt && t.dueAt >= now() && t.dueAt < sod + 86400e3);
  const upcoming = open.filter((t) => t.dueAt && t.dueAt >= sod + 86400e3 && t.dueAt < sod + 4 * 86400e3);
  const undated = open.filter((t) => !t.dueAt);
  const runs = db.prepare('SELECT status, COUNT(*) n FROM runs WHERE user_id = ? AND created_at >= ? GROUP BY status').all(userId, sod);
  const pending = db.prepare("SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND status = 'pending'").get(userId).n;
  return { doneToday, overdue, today, upcoming, undated, runs: Object.fromEntries(runs.map((r) => [r.status, r.n])), pendingApprovals: pending };
}

function reportText(r) {
  const sec = (title, items) => (items.length ? `${title}\n${items.map(line).join('\n')}` : '');
  const runs = Object.entries(r.runs).map(([s, n]) => `${n} ${s}`).join(', ');
  return [
    `Daily summary — ${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}`,
    sec(`✅ Done today (${r.doneToday.length})`, r.doneToday),
    sec(`⚠️ Overdue (${r.overdue.length})`, r.overdue),
    sec(`📌 Still due today (${r.today.length})`, r.today),
    sec(`📅 Next few days (${r.upcoming.length})`, r.upcoming),
    sec(`🗒️ No date (${r.undated.length})`, r.undated.slice(0, 10)),
    `👻 Ghost today: ${runs || 'no runs'}${r.pendingApprovals ? `; ${r.pendingApprovals} approval(s) waiting for you` : ''}`,
  ].filter(Boolean).join('\n\n');
}

/** Reminders that are due: send them and mark them sent. Called by the trigger clock. */
export async function sendDueReminders() {
  const due = db.prepare("SELECT * FROM tasks WHERE status = 'open' AND remind_at IS NOT NULL AND reminded_at IS NULL AND remind_at <= ?").all(now());
  for (const t of due) {
    db.prepare('UPDATE tasks SET reminded_at = ? WHERE id = ?').run(now(), t.id);
    const task = publicTask({ ...t, reminded_at: now() });
    toUser(t.user_id, 'task:reminder', task);
    toUser(t.user_id, 'task:update', task);
    await sendToPhone(t.user_id, '⏰ Reminder', `${t.title}${t.due_at ? ` — due ${fmtWhen(t.due_at)}` : ''}`).catch(() => {});
  }
  return due.length;
}

export const taskActions = [
  {
    name: 'task.add',
    label: 'Add task',
    icon: 'ListPlus',
    description: 'Add a task to the to-do list. Due and remind accept plain words like "tomorrow 5pm" or "next Monday".',
    params: {
      title: { type: 'string', description: 'What needs doing', required: true },
      due: { type: 'string', description: 'When it is due, e.g. "friday 3pm"' },
      remind: { type: 'string', description: 'When to remind on the phone, e.g. "tomorrow 9am", or "yes" for at the due time' },
      priority: { type: 'string', description: 'low, normal or high', options: PRIORITIES },
      notes: { type: 'string', description: 'Extra details' },
    },
    effect: 'reversible',
    describe: (a) => `Add task "${a.title}"${a.due ? ` due ${a.due}` : ''}`,
    async run(a, ctx) {
      const task = addTask(ctx.userId, { ...a, source: ctx.source || 'ghost', runId: ctx.runId });
      ctx.journal('task.add', { id: task.id });
      return { task, text: `Added task #${task.id}: ${task.title}${task.dueAt ? ` (due ${fmtWhen(task.dueAt)})` : ''}${task.remindAt ? `, reminder ${fmtWhen(task.remindAt)}` : ''}` };
    },
  },
  {
    name: 'task.list',
    label: 'List tasks',
    icon: 'ListTodo',
    description: 'List tasks: open, done or all; due today, overdue, this week or any time.',
    params: {
      status: { type: 'string', description: 'open (default), done or all', options: ['open', 'done', 'all'] },
      when: { type: 'string', description: 'all (default), today, overdue or week', options: ['all', 'today', 'overdue', 'week'] },
    },
    effect: 'read',
    describe: (a) => `List ${a.status || 'open'} tasks${a.when && a.when !== 'all' ? ` (${a.when})` : ''}`,
    async run(a, ctx) {
      const tasks = listTasks(ctx.userId, a);
      return { tasks, count: tasks.length, text: tasks.map(line).join('\n') || 'No tasks.' };
    },
  },
  {
    name: 'task.complete',
    label: 'Complete task',
    icon: 'ListChecks',
    description: 'Mark a task done, by id or by (part of) its title.',
    params: {
      id: { type: 'number', description: 'Task id' },
      title: { type: 'string', description: 'Or: words from its title' },
    },
    effect: 'reversible',
    describe: (a) => `Complete task ${a.id ? `#${a.id}` : `"${a.title}"`}`,
    async run(a, ctx) {
      const t = findTask(ctx.userId, a);
      if (!t) throw new Error(`No open task matches ${a.id ? `#${a.id}` : `"${a.title}"`}.`);
      updateTask(ctx.userId, t.id, { status: 'done' });
      ctx.journal('task.complete', { id: t.id });
      return { id: t.id, text: `Done: ${t.title}` };
    },
  },
  {
    name: 'task.from_text',
    label: 'Turn text into tasks',
    icon: 'Wand2',
    description: 'Read a message, note or email and add the tasks in it (with due dates when mentioned).',
    params: {
      text: { type: 'string', description: 'The message or note', required: true },
      remind: { type: 'boolean', description: 'Remind on the phone at each due time' },
    },
    effect: 'reversible',
    describe: (a) => `Find tasks in: ${String(a.text || '').slice(0, 60)}`,
    async run(a, ctx) {
      const answer = await ctx.ai(
        `Today is ${new Date().toString()}.\nFind the things the reader needs to do in this message. Ignore greetings, ads and things that are only information.\nReply as JSON: {"tasks": [{"title": "short imperative title", "due": "when, in words or ISO date, or null", "priority": "low|normal|high"}]}\nReply {"tasks": []} if there is nothing to do.\n\nMessage:\n${a.text}`,
        { json: true }
      );
      const found = (answer?.tasks || []).filter((t) => t?.title).slice(0, 10);
      const created = found.map((t) => {
        const task = addTask(ctx.userId, { title: t.title, due: t.due, priority: t.priority, remind: a.remind === true || a.remind === 'true' ? true : null, notes: String(a.text).slice(0, 1000), source: ctx.source || 'message', runId: ctx.runId });
        ctx.journal('task.add', { id: task.id });
        return task;
      });
      return { tasks: created, count: created.length, text: created.length ? `Added ${created.length} task(s):\n${created.map(line).join('\n')}` : 'No tasks found in that text.' };
    },
  },
  {
    name: 'task.daily_report',
    label: 'Daily report',
    icon: 'ClipboardList',
    description: 'Prepare a summary of the day: tasks done, overdue, due soon, and what Ghost did. Optionally with a short AI-written overview.',
    params: { ai: { type: 'boolean', description: 'Add a short AI-written overview' } },
    effect: 'read',
    describe: () => 'Prepare the daily report',
    async run(a, ctx) {
      const r = dailyReport(ctx.userId);
      let text = reportText(r);
      if (a.ai === true || a.ai === 'true') {
        const nowText = new Date().toLocaleString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
        const overview = await ctx.ai(`It is now ${nowText}. Write a friendly two-sentence overview of this day for its owner: what got done, and what matters most next. Overdue tasks are still open and need doing now; do not call them tomorrow's work. No lists.\n\n${text}`).catch(() => '');
        if (overview) text = `${overview}\n\n${text}`;
      }
      return { ...r, text };
    },
  },
];

export const taskUndo = {
  async 'task.add'({ id }, ctx) {
    deleteTask(ctx.userId, id);
  },
  async 'task.complete'({ id }, ctx) {
    updateTask(ctx.userId, id, { status: 'open' });
  },
};
