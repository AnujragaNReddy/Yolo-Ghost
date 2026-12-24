import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ghostApi } from '../api/client.js';
import { registerGroups } from '../components/Icon.jsx';
import { useAuth } from './AuthContext.jsx';
import { useSocket, useSocketEvent } from './SocketContext.jsx';

// App-wide live state: the API bound to the token, pending approvals, the
// node catalogue, Ollama status and toasts.

const GhostContext = createContext(null);

export function GhostProvider({ children }) {
  const { token } = useAuth();
  const { connected } = useSocket();
  const api = useMemo(() => ghostApi(token), [token]);
  const [pending, setPending] = useState([]);
  const [nodeGroups, setNodeGroups] = useState(null);
  const [status, setStatus] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [skills, setSkills] = useState(null);
  const [activeRuns, setActiveRuns] = useState(() => new Set());
  const toastId = useRef(0);

  const toast = useCallback((message, kind = 'info', ms = 4200) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
  }, []);

  const refreshStatus = useCallback(() => api.status().then(setStatus).catch(() => {}), [api]);

  // The node catalogue and skill list change when skills are switched on or off.
  const refreshCatalog = useCallback(() => Promise.all([
    api.nodeTypes().then((d) => {
      registerGroups(d.groups);
      setNodeGroups(d.groups);
    }),
    api.skills().then((d) => setSkills(d.skills)),
  ]).catch(() => {}), [api]);

  useEffect(() => {
    api.approvals('pending').then((d) => setPending(d.approvals)).catch(() => {});
    refreshCatalog();
    Promise.all([api.runs({ status: 'running' }), api.runs({ status: 'waiting_approval' }), api.runs({ status: 'queued' })])
      .then((all) => setActiveRuns(new Set(all.flatMap((d) => d.runs.map((r) => r.id)))))
      .catch(() => {});
    refreshStatus();
    const t = setInterval(refreshStatus, 30000);
    return () => clearInterval(t);
  }, [api, refreshStatus, refreshCatalog, connected]);

  useSocketEvent('approval:new', useCallback((a) => {
    setPending((p) => (p.some((x) => x.id === a.id) ? p : [...p, a]));
    toast(`Approval needed: ${a.summary}`, 'warn', 7000);
  }, [toast]));

  useSocketEvent('approval:update', useCallback((a) => {
    setPending((p) => p.filter((x) => x.id !== a.id));
  }, []));

  useSocketEvent('run:update', useCallback((r) => {
    const live = ['queued', 'running', 'waiting_approval'].includes(r.status);
    // Approvals of a run that ended are void.
    if (!live) setPending((p) => p.filter((x) => x.runId !== r.id));
    setActiveRuns((s) => {
      if (live === s.has(r.id)) return s;
      const n = new Set(s);
      if (live) n.add(r.id);
      else n.delete(r.id);
      return n;
    });
  }, []));

  useSocketEvent('task:reminder', useCallback((t) => toast(`⏰ ${t.title}`, 'warn', 10000), [toast]));

  const stopAll = useCallback(async () => {
    try {
      const { stopped } = await api.stopAll();
      toast(stopped ? `Stopped ${stopped} run(s).` : 'Nothing was running.', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  }, [api, toast]);

  useSocketEvent('device:paired', useCallback((d) => toast(`Phone paired: ${d.name}`, 'ok'), [toast]));

  const decide = useCallback(async (id, approved, note) => {
    try {
      await api.decide(id, approved, note);
      setPending((p) => p.filter((x) => x.id !== id));
    } catch (e) {
      toast(e.message, 'err');
      setPending((p) => p.filter((x) => x.id !== id));
    }
  }, [api, toast]);

  const nodeType = useCallback((type) => nodeGroups?.flatMap((g) => g.nodes).find((n) => n.type === type), [nodeGroups]);

  const value = { api, pending, decide, nodeGroups, nodeType, status, refreshStatus, toast, toasts, connected, skills, refreshCatalog, activeRuns, stopAll };
  return <GhostContext.Provider value={value}>{children}</GhostContext.Provider>;
}

export function useGhost() {
  const ctx = useContext(GhostContext);
  if (!ctx) throw new Error('useGhost must be used within GhostProvider');
  return ctx;
}
