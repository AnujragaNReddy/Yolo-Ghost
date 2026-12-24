import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ghostApi } from '../api/client.js';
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
  const toastId = useRef(0);

  const toast = useCallback((message, kind = 'info', ms = 4200) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
  }, []);

  const refreshStatus = useCallback(() => api.status().then(setStatus).catch(() => {}), [api]);

  useEffect(() => {
    api.approvals('pending').then((d) => setPending(d.approvals)).catch(() => {});
    api.nodeTypes().then((d) => setNodeGroups(d.groups)).catch(() => {});
    refreshStatus();
    const t = setInterval(refreshStatus, 30000);
    return () => clearInterval(t);
  }, [api, refreshStatus, connected]);

  useSocketEvent('approval:new', useCallback((a) => {
    setPending((p) => (p.some((x) => x.id === a.id) ? p : [...p, a]));
    toast(`Approval needed: ${a.summary}`, 'warn', 7000);
  }, [toast]));

  useSocketEvent('approval:update', useCallback((a) => {
    setPending((p) => p.filter((x) => x.id !== a.id));
  }, []));

  useSocketEvent('run:update', useCallback((r) => {
    // Approvals of a run that ended are void.
    if (!['queued', 'running', 'waiting_approval'].includes(r.status)) setPending((p) => p.filter((x) => x.runId !== r.id));
  }, []));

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

  const value = { api, pending, decide, nodeGroups, nodeType, status, refreshStatus, toast, toasts, connected };
  return <GhostContext.Provider value={value}>{children}</GhostContext.Provider>;
}

export function useGhost() {
  const ctx = useContext(GhostContext);
  if (!ctx) throw new Error('useGhost must be used within GhostProvider');
  return ctx;
}
