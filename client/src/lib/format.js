export function timeAgo(ms) {
  if (!ms) return '—';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d}d ago` : new Date(ms).toLocaleDateString();
}

export function duration(start, end) {
  if (!start) return '';
  const ms = (end || Date.now()) - start;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export const TRIGGER_LABELS = {
  manual: 'Manual',
  agent: 'Agent task',
  schedule: 'Schedule',
  file: 'New file',
  notification: 'Phone notification',
  share: 'Shared from phone',
  webchange: 'Website changed',
};

export const EFFECTS = {
  read: { label: 'Reads only', kind: 'ok', help: 'Never changes anything.' },
  reversible: { label: 'Undoable', kind: 'accent', help: 'Changes things that can be undone from the run page.' },
  consequential: { label: 'Always asks', kind: 'warn', help: 'Sends, pays, deletes or pushes — always waits for your approval.' },
  depends: { label: 'Asks when needed', kind: '', help: 'Runs freely, but asks first when it would buy, send, submit or overwrite.' },
};

// Approval levels. Consequential actions (sending, paying, deleting, pushing)
// ask at every level; there is no "never ask".
export const APPROVAL_MODES = [
  { value: 'read', label: 'Read-only', help: 'May look, read and report. Anything that changes something is refused.' },
  { value: 'reversible', label: 'Run undoable actions', help: 'Reading and undoable changes (moving, renaming, writing with backup, drafts) run on their own. Sending, paying, deleting and pushing ask you.' },
  { value: 'ask', label: 'Ask before every change', help: 'Reading runs on its own; every change waits for your approval.' },
];
