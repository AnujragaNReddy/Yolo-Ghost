import { allSkills, enabledSkillIds } from './skills/index.js';

// What the visual builder offers. Fields are plain descriptions so the web
// app can draw each node's settings form without knowing the node.

const OPS = [
  { value: 'contains', label: 'contains' },
  { value: 'not_contains', label: 'does not contain' },
  { value: 'equals', label: 'equals' },
  { value: 'matches', label: 'matches regex' },
  { value: 'not_empty', label: 'is not empty' },
  { value: 'gt', label: 'is greater than' },
  { value: 'lt', label: 'is less than' },
];

const TRIGGERS = [
  {
    type: 'trigger.manual',
    label: 'Run manually',
    icon: 'Play',
    description: 'Starts when you press Run. Optional text you type is available as {{trigger.text}}.',
    fields: [],
    vars: ['trigger.text'],
  },
  {
    type: 'trigger.schedule',
    label: 'On a schedule',
    icon: 'Clock',
    description: 'Every few minutes, or once a day at a set time (while Ghost is running).',
    fields: [
      { key: 'mode', label: 'Repeat', kind: 'select', options: [{ value: 'every', label: 'Every N minutes' }, { value: 'daily', label: 'Daily at' }], default: 'every' },
      { key: 'minutes', label: 'Minutes', kind: 'number', default: 60, showIf: { mode: 'every' } },
      { key: 'time', label: 'Time (24h)', kind: 'text', placeholder: '09:00', default: '09:00', showIf: { mode: 'daily' } },
    ],
    vars: ['trigger.time', 'trigger.date'],
  },
  {
    type: 'trigger.file',
    label: 'New file in folder',
    icon: 'FolderInput',
    description: 'Starts when a file appears in a folder (must be inside an allowed folder).',
    fields: [
      { key: 'folder', label: 'Folder', kind: 'text', placeholder: 'C:\\Users\\you\\GhostFiles\\Inbox' },
      { key: 'pattern', label: 'Name pattern', kind: 'text', placeholder: '*.pdf', default: '*' },
    ],
    vars: ['trigger.path', 'trigger.name', 'trigger.folder', 'trigger.ext'],
  },
  {
    type: 'trigger.notification',
    label: 'Phone notification',
    icon: 'BellRing',
    description: 'Starts when the paired Android phone gets a matching notification.',
    fields: [
      { key: 'app', label: 'App contains', kind: 'text', placeholder: 'whatsapp (blank = any app)' },
      { key: 'contains', label: 'Text contains', kind: 'text', placeholder: 'blank = any text' },
    ],
    vars: ['trigger.app', 'trigger.appName', 'trigger.title', 'trigger.text'],
  },
  {
    type: 'trigger.webchange',
    label: 'Website changes',
    icon: 'Radar',
    description: 'Checks a web page (or one part of it, like a price) every few minutes and starts when it changes.',
    fields: [
      { key: 'url', label: 'Page', kind: 'text', placeholder: 'https://…' },
      { key: 'selector', label: 'Only this part (CSS selector, optional)', kind: 'text', placeholder: '.price' },
      { key: 'minutes', label: 'Check every (minutes, at least 5)', kind: 'number', default: 30 },
    ],
    vars: ['trigger.url', 'trigger.addedText', 'trigger.removedText', 'trigger.after', 'trigger.before'],
  },
  {
    type: 'trigger.share',
    label: 'Shared from phone',
    icon: 'Share2',
    description: 'Starts when you use "Share → Ghost" on the phone.',
    fields: [{ key: 'contains', label: 'Text contains', kind: 'text', placeholder: 'blank = anything' }],
    vars: ['trigger.text', 'trigger.url', 'trigger.subject'],
  },
];

const AI = [
  {
    type: 'ai.prompt',
    label: 'Ask AI',
    icon: 'Sparkles',
    description: 'Send a prompt to a local model and use its answer.',
    fields: [
      { key: 'prompt', label: 'Prompt', kind: 'textarea', placeholder: 'Summarise this in 3 bullet points:\n{{trigger.text}}' },
      { key: 'model', label: 'Model', kind: 'model' },
      { key: 'system', label: 'System note (optional)', kind: 'textarea' },
    ],
    outputs: ['text'],
  },
  {
    type: 'ai.agent',
    label: 'Run agent',
    icon: 'Ghost',
    description: 'Hand a task to one of your agents. It can use its tools until done.',
    fields: [
      { key: 'agentId', label: 'Agent', kind: 'agent' },
      { key: 'task', label: 'Task', kind: 'textarea', placeholder: 'Sort the files in {{trigger.folder}} into folders by type.' },
    ],
    outputs: ['text'],
  },
];

const LOGIC = [
  {
    type: 'logic.condition',
    label: 'If / else',
    icon: 'GitBranch',
    description: 'Continue down the Yes or No path.',
    fields: [
      { key: 'value', label: 'Value', kind: 'text', placeholder: '{{last.text}}' },
      { key: 'op', label: 'Check', kind: 'select', options: OPS, default: 'contains' },
      { key: 'compare', label: 'Compare with', kind: 'text', showIf: { op: ['contains', 'not_contains', 'equals', 'matches', 'gt', 'lt'] } },
    ],
    branches: ['true', 'false'],
  },
  {
    type: 'logic.text',
    label: 'Compose text',
    icon: 'Type',
    description: 'Build text from earlier results, for the next step.',
    fields: [{ key: 'text', label: 'Text', kind: 'textarea', placeholder: 'New file: {{trigger.name}}' }],
  },
  {
    type: 'logic.delay',
    label: 'Wait',
    icon: 'Timer',
    description: 'Pause before the next step (up to an hour).',
    fields: [{ key: 'seconds', label: 'Seconds', kind: 'number', default: 5 }],
  },
];

const EFFECT_NOTE = {
  read: 'Only reads — never changes anything.',
  reversible: 'Changes things that can be undone from the run page.',
  consequential: 'Always asks for approval before it runs, at every approval level.',
};

function fieldOf(key, p) {
  let kind = 'text';
  if (p.type === 'boolean') kind = 'boolean';
  else if (p.options) kind = 'select';
  else if (p.type === 'number') kind = 'number';
  else if (['content', 'message', 'body', 'text', 'prompt'].includes(key)) kind = 'textarea';
  return {
    key,
    label: key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
    kind,
    help: p.description,
    required: Boolean(p.required),
    ...(p.options ? { options: [{ value: '', label: '(default)' }, ...p.options.map((o) => ({ value: o, label: o }))] } : {}),
  };
}

const actionNode = (skill, a) => ({
  type: a.name,
  label: a.label,
  icon: a.icon || 'Zap',
  description: a.description,
  action: true,
  skill: skill.id,
  effect: typeof a.effect === 'string' ? a.effect : 'depends',
  effectNote: typeof a.effect === 'string' ? EFFECT_NOTE[a.effect] : 'Usually runs freely; asks first when it would buy, send, submit or overwrite.',
  riskyAlways: a.effect === 'consequential',
  fields: Object.entries(a.params || {}).map(([key, p]) => fieldOf(key, p)),
});

/** What the builder offers this person: triggers, AI, one group per enabled skill, logic. */
export function nodeGroups(userId = null) {
  const on = userId == null ? null : new Set(enabledSkillIds(userId));
  const skills = allSkills().filter((s) => !on || on.has(s.id));
  return [
    { id: 'trigger', label: 'Triggers', color: '#f59e0b', nodes: TRIGGERS },
    { id: 'ai', label: 'AI', color: '#a78bfa', nodes: AI },
    ...skills.map((s) => ({ id: s.id, label: s.name, color: s.color, icon: s.icon, nodes: s.actions.map((a) => actionNode(s, a)) })),
    { id: 'logic', label: 'Logic', color: '#94a3b8', nodes: LOGIC },
  ];
}

/** Every node type that exists (enabled or not), for checking saved workflows. */
export function nodeTypes() {
  return new Map(nodeGroups().flatMap((g) => g.nodes).map((n) => [n.type, n]));
}

export const isTrigger = (type) => String(type).startsWith('trigger.');

/** Problems that would stop a workflow from running. Empty array = fine. */
export function validateGraph(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const problems = [];
  const triggers = nodes.filter((n) => isTrigger(n.type));
  if (triggers.length === 0) problems.push('Add a trigger to start the workflow.');
  if (triggers.length > 1) problems.push('Use only one trigger per workflow.');
  const types = nodeTypes();
  for (const n of nodes) if (!types.has(n.type)) problems.push(`Unknown step type ${n.type} (is its skill installed?).`);
  const ids = new Set(nodes.map((n) => n.id));
  for (const e of edges) if (!ids.has(e.source) || !ids.has(e.target)) problems.push('A connection points to a missing step.');
  if (topoOrder(nodes, edges) === null) problems.push('Connections form a loop. Workflows must flow one way.');
  return [...new Set(problems)];
}

export function topoOrder(nodes, edges) {
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) if (indeg.has(e.target)) indeg.set(e.target, indeg.get(e.target) + 1);
  const queue = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const e of edges.filter((x) => x.source === id)) {
      if (!indeg.has(e.target)) continue;
      indeg.set(e.target, indeg.get(e.target) - 1);
      if (indeg.get(e.target) === 0) queue.push(e.target);
    }
  }
  return order.length === nodes.length ? order : null;
}
