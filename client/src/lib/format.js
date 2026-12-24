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
};

export const APPROVAL_MODES = [
  { value: 'risky', label: 'Ask for risky steps', help: 'Reading is free. Moving, deleting, overwriting, clicking and pressing keys wait for you.' },
  { value: 'always', label: 'Ask for every action', help: 'Every file, browser and phone action waits for you.' },
  { value: 'trusted', label: 'Trusted — never ask', help: 'Runs everything without stopping. Use only for workflows you know well.' },
];
