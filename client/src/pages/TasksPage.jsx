import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, BellOff, CalendarClock, Check, Circle, ListTodo, Plus, Trash2 } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import { useGhost } from '../context/GhostContext.jsx';
import { useSocketEvent } from '../context/SocketContext.jsx';
import { timeAgo } from '../lib/format.js';
import './TasksPage.css';

const FILTERS = [
  { id: 'open', label: 'Open' },
  { id: 'done', label: 'Done' },
  { id: 'all', label: 'All' },
];

const SOURCE = { manual: 'you', ghost: 'Ghost', message: 'from a message', email: 'from email' };

function when(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86400e3);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `today ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  return d.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

function groupTasks(tasks) {
  const now = Date.now();
  const eod = new Date();
  eod.setHours(23, 59, 59, 999);
  const g = { overdue: [], today: [], upcoming: [], undated: [], done: [] };
  for (const t of tasks) {
    if (t.status === 'done') g.done.push(t);
    else if (!t.dueAt) g.undated.push(t);
    else if (t.dueAt < now) g.overdue.push(t);
    else if (t.dueAt <= eod.getTime()) g.today.push(t);
    else g.upcoming.push(t);
  }
  g.done.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  return g;
}

const SECTIONS = [
  ['overdue', 'Overdue'],
  ['today', 'Today'],
  ['upcoming', 'Coming up'],
  ['undated', 'No date'],
  ['done', 'Done'],
];

export default function TasksPage() {
  const { api, toast } = useGhost();
  const [tasks, setTasks] = useState(null);
  const [filter, setFilter] = useState('open');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [remind, setRemind] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.tasks({ status: 'all' }).then((d) => setTasks(d.tasks)).catch((e) => toast(e.message, 'err')), [api, toast]);
  useEffect(() => { load(); }, [load]);

  useSocketEvent('task:update', useCallback((t) => setTasks((list) => {
    if (!list) return list;
    const i = list.findIndex((x) => x.id === t.id);
    if (i === -1) return [t, ...list];
    const next = [...list];
    next[i] = t;
    return next;
  }), []));
  useSocketEvent('task:delete', useCallback(({ id }) => setTasks((list) => list?.filter((t) => t.id !== id)), []));

  const shown = useMemo(() => (tasks || []).filter((t) => filter === 'all' || t.status === filter), [tasks, filter]);
  const groups = useMemo(() => groupTasks(shown), [shown]);
  const openCount = (tasks || []).filter((t) => t.status === 'open').length;
  const overdueCount = (tasks || []).filter((t) => t.status === 'open' && t.dueAt && t.dueAt < Date.now()).length;

  async function add(e) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      const { task } = await api.addTask({ title, due: due || null, remind: due && remind ? true : null });
      setTasks((l) => (l?.some((x) => x.id === task.id) ? l : [task, ...(l || [])]));
      if (due && !task.dueAt) toast(`Could not understand "${due}" as a date; saved without one.`, 'warn');
      setTitle('');
      setDue('');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  const patch = async (t, body) => {
    try {
      const { task } = await api.updateTask(t.id, body);
      setTasks((l) => l.map((x) => (x.id === task.id ? task : x)));
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  const remove = async (t) => {
    await api.deleteTask(t.id).catch((e) => toast(e.message, 'err'));
    setTasks((l) => l.filter((x) => x.id !== t.id));
  };

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <PageHeader
        title="Tasks"
        subtitle={`${openCount} open${overdueCount ? ` · ${overdueCount} overdue` : ''}. Ghost adds tasks from messages and email, reminds you on the phone, and sums up your day.`}
      />

      <form className="card card-pad task-add" onSubmit={add}>
        <input className="input" placeholder="What needs doing?" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Task" />
        <input className="input task-due" placeholder="When? e.g. friday 5pm" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" />
        <label className="task-remind" title="Remind me on the phone at the due time">
          <input type="checkbox" checked={remind} onChange={(e) => setRemind(e.target.checked)} />
          <Bell size={14} /> Remind
        </label>
        <button className="btn primary" disabled={busy || !title.trim()}><Plus size={15} /> Add</button>
      </form>

      <div className="task-filters">
        {FILTERS.map((f) => (
          <button key={f.id} className={`btn sm ${filter === f.id ? 'primary' : 'ghost'}`} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
        <span className="spacer" />
        <Link className="btn ghost sm" to="/workflows">Set up the evening summary →</Link>
      </div>

      {tasks === null ? <div className="loading-screen">Loading…</div> : shown.length === 0 ? (
        <div className="empty"><ListTodo size={34} /><p>{filter === 'done' ? 'Nothing done yet.' : 'No tasks. Add one above, or let an agent add them from your messages.'}</p></div>
      ) : SECTIONS.filter(([k]) => groups[k].length).map(([k, label]) => (
        <section key={k} className="task-section">
          <h2 className={`section-title${k === 'overdue' ? ' task-overdue' : ''}`}>{label} <span className="faint">{groups[k].length}</span></h2>
          <div className="card task-list">
            {groups[k].map((t) => (
              <div key={t.id} className={`task-row${t.status === 'done' ? ' done' : ''}`}>
                <button className="task-check" title={t.status === 'done' ? 'Mark as not done' : 'Mark done'} onClick={() => patch(t, { status: t.status === 'done' ? 'open' : 'done' })}>
                  {t.status === 'done' ? <Check size={15} /> : <Circle size={15} />}
                </button>
                <div className="task-main">
                  <div className="task-title">
                    {t.priority === 'high' && <span className="badge err">high</span>}
                    {t.title}
                  </div>
                  <div className="task-meta faint">
                    {t.dueAt && <span className={k === 'overdue' ? 'task-late' : ''}><CalendarClock size={12} /> {when(t.dueAt)}</span>}
                    {t.remindAt && <span title={t.remindedAt ? 'Reminder sent' : 'Reminder set'}><Bell size={12} /> {t.remindedAt ? 'reminded' : when(t.remindAt)}</span>}
                    <span>{SOURCE[t.source] || t.source}</span>
                    {t.runId && <Link to={`/runs/${t.runId}`}>run #{t.runId}</Link>}
                    <span>{t.status === 'done' ? `done ${timeAgo(t.doneAt)}` : `added ${timeAgo(t.createdAt)}`}</span>
                  </div>
                  {t.notes && <div className="task-notes faint">{t.notes.slice(0, 200)}</div>}
                </div>
                {t.status === 'open' && t.dueAt && (
                  <button className="btn ghost sm icon" title={t.remindAt ? 'Remove reminder' : 'Remind at due time'} onClick={() => patch(t, { remind: t.remindAt ? null : true })}>
                    {t.remindAt ? <BellOff size={14} /> : <Bell size={14} />}
                  </button>
                )}
                <button className="btn ghost sm icon" title="Delete" onClick={() => remove(t)}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
