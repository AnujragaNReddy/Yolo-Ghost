import { useCallback, useEffect, useState } from 'react';
import { BellRing, KeyRound, Share2, Smartphone, Trash2, Wifi } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import { timeAgo } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';
import { useSocketEvent } from '../context/SocketContext.jsx';
import './DevicesPage.css';

export default function DevicesPage() {
  const { api, toast } = useGhost();
  const [devices, setDevices] = useState([]);
  const [urls, setUrls] = useState([]);
  const [code, setCode] = useState(null);
  const [events, setEvents] = useState([]);
  const [, tick] = useState(0);

  const load = useCallback(() => {
    api.devices().then((d) => { setDevices(d.devices); setUrls(d.serverUrls); });
    api.deviceEvents().then((d) => setEvents(d.events));
  }, [api]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);

  useSocketEvent('device:paired', useCallback(() => { setCode(null); load(); }, [load]));
  useSocketEvent('device:presence', useCallback((p) => setDevices((ds) => ds.map((d) => (d.id === p.id ? { ...d, online: p.online, lastSeen: Date.now() } : d))), []));
  useSocketEvent('device:event', useCallback((e) => setEvents((es) => [e, ...es].slice(0, 50)), []));

  async function makeCode() {
    const d = await api.pairCode();
    setCode(d);
    setUrls(d.serverUrls);
  }

  async function remove(d) {
    if (!window.confirm(`Remove ${d.name}? It will stop sending notifications and can no longer approve.`)) return;
    await api.removeDevice(d.id).catch((e) => toast(e.message, 'err'));
    load();
  }

  const left = code ? Math.max(0, Math.round((code.expiresAt - Date.now()) / 1000)) : 0;

  return (
    <div className="page">
      <PageHeader title="Phone" subtitle="The Ghost Android app forwards notifications and shares here, shows Ghost's messages, and lets you approve from anywhere on your Wi-Fi." />
      <div className="dev-cols">
        <div className="card card-pad pair-card">
          <h3><KeyRound size={16} /> Pair a phone</h3>
          <ol className="pair-steps muted">
            <li>Install the Ghost app on your Android phone (<code>android/</code> folder in this project).</li>
            <li>Connect the phone to the same Wi-Fi as this computer.</li>
            <li>In the app, enter this computer's address and the code.</li>
          </ol>
          <div className="pair-label">Address</div>
          {urls.length ? urls.map((u) => <div key={u} className="pair-url mono">{u}</div>) : <div className="faint">No network address found. Is this computer on Wi-Fi?</div>}
          <div className="pair-label">Code</div>
          {code && left > 0 ? (
            <div className="pair-code-row">
              <span className="pair-code mono">{code.code.slice(0, 3)} {code.code.slice(3)}</span>
              <span className="faint">expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
            </div>
          ) : (
            <button className="btn primary" onClick={makeCode}>Show a pairing code</button>
          )}
          <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>
            If the phone can't connect, allow Node.js through Windows Firewall on private networks.
          </p>
        </div>
        <div>
          <h2 className="section-title" style={{ marginTop: 0 }}>Paired phones</h2>
          {devices.length === 0 ? <div className="empty">No phone paired yet.</div> : (
            <div className="grid">
              {devices.map((d) => (
                <div key={d.id} className="card dev-row">
                  <Smartphone size={20} />
                  <div style={{ flex: 1 }}>
                    <strong>{d.name}</strong>
                    <div className="faint" style={{ fontSize: 12 }}>{d.online ? 'Connected now' : `Last seen ${timeAgo(d.lastSeen)}`} · paired {timeAgo(d.createdAt)}</div>
                  </div>
                  <span className={`badge ${d.online ? 'ok' : ''}`}><Wifi size={11} /> {d.online ? 'Online' : 'Offline'}</span>
                  <button className="btn ghost sm icon" title="Remove" onClick={() => remove(d)}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
          )}
          <h2 className="section-title">From the phone</h2>
          {events.length === 0 ? <div className="empty">Notifications and shares from the phone will appear here.</div> : (
            <div className="events card">
              {events.map((e) => (
                <div key={e.id} className="event-row">
                  {e.kind === 'share' ? <Share2 size={15} className="ev-share" /> : <BellRing size={15} className="ev-notif" />}
                  <div className="event-main">
                    <div className="event-title">{e.kind === 'share' ? (e.data.subject || 'Shared') : `${e.data.appName || e.data.app}: ${e.data.title}`}</div>
                    <div className="faint event-text">{e.data.text || e.data.url}</div>
                  </div>
                  <span className="faint event-time">{timeAgo(e.createdAt)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
