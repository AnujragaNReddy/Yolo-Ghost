// Empty by default: same origin as the page (proxied to the backend in dev).
export const API_BASE = import.meta.env.VITE_API_URL || '';

async function request(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${API_BASE}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const api = {
  register: (payload) => request('/auth/register', { method: 'POST', body: payload }),
  login: (payload) => request('/auth/login', { method: 'POST', body: payload }),
  me: (token) => request('/auth/me', { token }),
};

/** Calls bound to the signed-in user's token. */
export function ghostApi(token) {
  const r = (path, opts = {}) => request(path, { ...opts, token });
  return {
    status: () => r('/system/status'),
    nodeTypes: () => r('/system/node-types'),
    settings: () => r('/system/settings'),
    saveSettings: (body) => r('/system/settings', { method: 'PUT', body }),

    agents: () => r('/agents'),
    agent: (id) => r(`/agents/${id}`),
    createAgent: (body) => r('/agents', { method: 'POST', body }),
    updateAgent: (id, body) => r(`/agents/${id}`, { method: 'PUT', body }),
    deleteAgent: (id) => r(`/agents/${id}`, { method: 'DELETE' }),
    runAgent: (id, task) => r(`/agents/${id}/run`, { method: 'POST', body: { task } }),

    workflows: () => r('/workflows'),
    workflow: (id) => r(`/workflows/${id}`),
    createWorkflow: (body) => r('/workflows', { method: 'POST', body }),
    updateWorkflow: (id, body) => r(`/workflows/${id}`, { method: 'PUT', body }),
    deleteWorkflow: (id) => r(`/workflows/${id}`, { method: 'DELETE' }),
    runWorkflow: (id, text) => r(`/workflows/${id}/run`, { method: 'POST', body: { text } }),

    runs: (q = {}) => r(`/runs?${new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== ''))}`),
    run: (id) => r(`/runs/${id}`),
    runStats: () => r('/runs/stats'),
    cancelRun: (id) => r(`/runs/${id}/cancel`, { method: 'POST' }),
    clearRuns: () => r('/runs', { method: 'DELETE' }),

    approvals: (status) => r(`/approvals${status ? `?status=${status}` : ''}`),
    decide: (id, approved, note) => r(`/approvals/${id}`, { method: 'POST', body: { approved, note } }),

    devices: () => r('/devices'),
    pairCode: () => r('/devices/pair-code', { method: 'POST' }),
    removeDevice: (id) => r(`/devices/${id}`, { method: 'DELETE' }),
    deviceEvents: () => r('/devices/events'),

    stopAll: () => r('/runs/stop-all', { method: 'POST' }),
    undoRun: (id) => r(`/runs/${id}/undo`, { method: 'POST' }),
    undoChanges: (id) => r(`/runs/${id}/undo`),

    skills: () => r('/skills'),
    setSkillEnabled: (id, enabled) => r(`/skills/${id}/enabled`, { method: 'PUT', body: { enabled } }),
    saveSkillSettings: (id, body) => r(`/skills/${id}/settings`, { method: 'PUT', body }),
    testSkill: (id) => r(`/skills/${id}/test`, { method: 'POST' }),
    installSkill: (path) => r('/skills/install', { method: 'POST', body: { path } }),
    uninstallSkill: (id) => r(`/skills/${id}`, { method: 'DELETE' }),

    secrets: () => r('/secrets'),
    setSecret: (name, value) => r(`/secrets/${encodeURIComponent(name)}`, { method: 'PUT', body: { value } }),
    deleteSecret: (name) => r(`/secrets/${encodeURIComponent(name)}`, { method: 'DELETE' }),

    tasks: (q = {}) => r(`/tasks?${new URLSearchParams(q)}`),
    today: () => r('/tasks/today'),
    addTask: (body) => r('/tasks', { method: 'POST', body }),
    updateTask: (id, body) => r(`/tasks/${id}`, { method: 'PATCH', body }),
    deleteTask: (id) => r(`/tasks/${id}`, { method: 'DELETE' }),
  };
}
