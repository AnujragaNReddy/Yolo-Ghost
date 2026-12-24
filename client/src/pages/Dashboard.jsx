import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, Bot, CalendarClock, CircleAlert, CircleCheck, Cpu, Hand, ListTodo, Puzzle, Smartphone, Workflow } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import ApprovalCard from '../components/ApprovalCard.jsx';
import RunList from '../components/RunList.jsx';
import OllamaSetup from '../components/OllamaSetup.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useGhost } from '../context/GhostContext.jsx';
import { useSocketEvent } from '../context/SocketContext.jsx';
import './Dashboard.css';

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export default function Dashboard() {
  const { user } = useAuth();
  const { api, pending, status } = useGhost();
  const [stats, setStats] = useState(null);
  const [today, setToday] = useState(null);

  const load = useCallback(() => api.runStats().then(setStats).catch(() => {}), [api]);
  const loadToday = useCallback(() => api.today().then(setToday).catch(() => {}), [api]);
  useEffect(() => { loadToday(); }, [loadToday]);
  useSocketEvent('task:update', loadToday);
  useEffect(() => { load(); }, [load]);
  useSocketEvent('run:update', useCallback((r) => {
    if (!['queued', 'running'].includes(r.status)) load();
  }, [load]));

  const by = stats?.last24h || {};
  const tiles = [
    { label: 'Runs today', value: stats?.total24h ?? '–', icon: Activity, tone: 'accent' },
    { label: 'Finished', value: by.succeeded ?? 0, icon: CircleCheck, tone: 'ok' },
    { label: 'Failed or rejected', value: (by.failed ?? 0) + (by.rejected ?? 0), icon: CircleAlert, tone: 'err' },
    { label: 'Waiting for you', value: pending.length, icon: Hand, tone: 'warn' },
  ];
  const ollama = status?.ollama;

  return (
    <div className="page">
      <PageHeader title={`${greeting()}, ${user?.displayName?.split(' ')[0] || 'there'}`} subtitle="Here is what your agents have been doing." />

      {ollama && (!ollama.running || ollama.models.length === 0) && <OllamaSetup ollama={ollama} />}

      <div className="tiles">
        {tiles.map(({ label, value, icon: Icon, tone }) => (
          <div key={label} className={`tile card tone-${tone}`}>
            <Icon size={18} className="tile-icon" />
            <div className="tile-value">{value}</div>
            <div className="tile-label">{label}</div>
          </div>
        ))}
      </div>

      {pending.length > 0 && (
        <>
          <h2 className="section-title"><Hand size={14} /> Waiting for your approval</h2>
          <div className="grid">{pending.slice(0, 5).map((a) => <ApprovalCard key={a.id} approval={a} />)}</div>
          {pending.length > 5 && <p><Link to="/approvals">See all {pending.length} →</Link></p>}
        </>
      )}

      <div className="dash-cols">
        <div>
          <h2 className="section-title">Recent activity <span className="spacer" /><Link to="/runs" className="see-all">History →</Link></h2>
          <RunList limit={8} empty={<>Nothing has run yet. <Link to="/agents">Give an agent a task</Link> or <Link to="/workflows">build a workflow</Link>.</>} />
        </div>
        <div>
          <h2 className="section-title"><ListTodo size={14} /> Today <span className="spacer" /><Link to="/tasks" className="see-all">Tasks →</Link></h2>
          <div className="card today-card">
            {!today ? <div className="faint">Loading…</div> : [...today.overdue, ...today.today].length === 0 ? (
              <div className="faint">Nothing due today{today.upcoming.length ? ` · ${today.upcoming.length} coming up` : ''}. <Link to="/tasks">Add a task</Link></div>
            ) : [...today.overdue.map((t) => ({ ...t, late: true })), ...today.today].slice(0, 6).map((t) => (
              <div key={t.id} className="today-row">
                <CalendarClock size={14} className={t.late ? 'today-late' : 'faint'} />
                <span className="today-title">{t.title}</span>
                <span className={`faint today-when${t.late ? ' today-late' : ''}`}>{t.late ? 'overdue' : new Date(t.dueAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span>
              </div>
            ))}
          </div>
          <h2 className="section-title">Get going</h2>
          <div className="quick">
            <Link to="/agents" className="quick-card card">
              <Bot size={20} />
              <div><strong>Create an agent</strong><span>Give it instructions and tools, then hand it tasks.</span></div>
            </Link>
            <Link to="/workflows" className="quick-card card">
              <Workflow size={20} />
              <div><strong>Build a workflow</strong><span>Connect triggers, AI and actions on a canvas.</span></div>
            </Link>
            <Link to="/devices" className="quick-card card">
              <Smartphone size={20} />
              <div><strong>Pair your phone</strong><span>Notifications and shares start workflows; approve from anywhere.</span></div>
            </Link>
            <Link to="/skills" className="quick-card card">
              <Puzzle size={20} />
              <div><strong>Connect skills</strong><span>Email, developer tools, Android, and skills made by others.</span></div>
            </Link>
            <Link to="/settings" className="quick-card card">
              <Cpu size={20} />
              <div><strong>Choose a model & folders</strong><span>{ollama?.running ? `${ollama.models.length} local model(s) ready` : 'Set up local AI'}</span></div>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
