import { NavLink, Outlet, useMatch } from 'react-router-dom';
import { Bot, CirclePause, Cpu, History, LayoutDashboard, ListTodo, LogOut, OctagonX, Puzzle, Settings, ShieldCheck, Smartphone, Workflow } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useGhost } from '../context/GhostContext.jsx';
import ThemeSwitcher from './common/ThemeSwitcher.jsx';
import './Layout.css';

const NAV = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/agents', label: 'Agents', icon: Bot },
  { to: '/workflows', label: 'Workflows', icon: Workflow },
  { to: '/tasks', label: 'Tasks', icon: ListTodo },
  { to: '/runs', label: 'History', icon: History },
  { to: '/approvals', label: 'Approvals', icon: ShieldCheck, badge: 'pending' },
  { to: '/skills', label: 'Skills', icon: Puzzle },
  { to: '/devices', label: 'Phone', icon: Smartphone },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export default function Layout() {
  const { user, logout } = useAuth();
  const { pending, status, connected, toasts, activeRuns, stopAll } = useGhost();
  const paused = status?.settings?.automationsPaused;
  const ollama = status?.ollama;
  // The builder needs the room: the sidebar shrinks to icons there.
  const compact = Boolean(useMatch('/workflows/:id'));

  return (
    <div className={`shell${compact ? ' compact' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <img src="/ghost.svg" alt="" width="28" height="28" />
          <div>
            <div className="brand-name">Ghost</div>
            <div className="brand-sub">operates your digital world</div>
          </div>
        </div>
        <nav className="nav">
          {NAV.map(({ to, label, icon: Icon, end, badge }) => (
            <NavLink key={to} to={to} end={end} title={label} className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
              <Icon size={17} />
              <span>{label}</span>
              {badge === 'pending' && pending.length > 0 && <span className="nav-badge">{pending.length}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          {activeRuns.size > 0 && (
            <button className="btn danger stop-all" onClick={stopAll} title="Stop every running agent and workflow now">
              <OctagonX size={16} /> <span>Stop all ({activeRuns.size})</span>
            </button>
          )}
          {paused && (
            <div className="sys-line paused-line" title="Triggers are paused in Settings">
              <CirclePause size={14} /> <span>Automations paused</span>
            </div>
          )}
          <div className="sys-line" title={ollama?.running ? `Ollama ${ollama.version} · ${ollama.models.length} model(s)` : ollama?.error}>
            <Cpu size={14} />
            <span>Ollama</span>
            <span className="spacer" />
            <span className={`dot ${ollama?.running ? 'on' : ollama ? 'off' : ''}`} />
          </div>
          <div className="sys-line" title={connected ? 'Live updates connected' : 'Reconnecting…'}>
            <span className="live-glyph" />
            <span>Live</span>
            <span className="spacer" />
            <span className={`dot ${connected ? 'on' : 'off'}`} />
          </div>
          <div className="user-row">
            <span className="avatar" style={{ background: user?.avatarColor }}>{(user?.displayName || '?')[0].toUpperCase()}</span>
            <span className="user-name">{user?.displayName}</span>
            <ThemeSwitcher />
            <button className="btn ghost sm icon" title="Log out" onClick={logout}><LogOut size={15} /></button>
          </div>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>{t.message}</div>
        ))}
      </div>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, children }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      <span className="spacer" />
      {actions}
      {children}
    </header>
  );
}
