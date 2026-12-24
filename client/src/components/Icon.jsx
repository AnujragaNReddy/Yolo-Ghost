import { icons, Zap } from 'lucide-react';

// Icons by lucide name. Skills (including third-party ones) name their own
// icons, so every lucide icon is available.
export default function Icon({ name, size = 16, ...rest }) {
  const C = icons[name] || Zap;
  return <C size={size} {...rest} />;
}

// Colours and groups come from the server's skill catalogue (registerGroups);
// these are the fallbacks before it has loaded.
export const GROUP_COLORS = {
  trigger: '#f59e0b',
  ai: '#a78bfa',
  files: '#38bdf8',
  images: '#e879f9',
  browser: '#34d399',
  phone: '#f472b6',
  tasks: '#fbbf24',
  email: '#60a5fa',
  dev: '#c084fc',
  android: '#4ade80',
  logic: '#94a3b8',
};

const typeGroup = new Map();

/** Learn which skill each node type belongs to, and the skills' colours. */
export function registerGroups(groups = []) {
  for (const g of groups) {
    if (g.color) GROUP_COLORS[g.id] = g.color;
    for (const n of g.nodes || []) typeGroup.set(n.type, g.id);
  }
}

const PREFIX = { trigger: 'trigger', ai: 'ai', agent: 'ai', file: 'files', browser: 'browser', phone: 'phone', task: 'tasks', email: 'email', code: 'dev', git: 'dev', android: 'android', image: 'images' };

export function groupOf(type) {
  const t = String(type || '');
  if (typeGroup.has(t)) return typeGroup.get(t);
  const p = t.split('.')[0];
  return PREFIX[p] || (GROUP_COLORS[p] ? p : 'logic');
}
