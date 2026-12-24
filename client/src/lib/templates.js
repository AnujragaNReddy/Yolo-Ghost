// Starter workflows. Steps are laid out left to right.
const lay = (nodes) => nodes.map((n, i) => ({ ...n, position: n.position || { x: 60 + i * 290, y: 160 + (n.dy || 0) } }));
const N = (id, type, label, config = {}, extra = {}) => ({ id, type, data: { label, config }, ...extra });
const E = (source, target, sourceHandle = null) => ({ id: `${source}-${target}${sourceHandle ? `-${sourceHandle}` : ''}`, source, target, sourceHandle });

export const WORKFLOW_TEMPLATES = [
  {
    name: 'Save links shared from phone',
    description: 'Share a link to Ghost on Android → appended to links.md → confirmation on the phone.',
    graph: {
      nodes: lay([
        N('t', 'trigger.share', 'Shared from phone', { contains: 'http' }),
        N('w', 'file.write', 'Append to links.md', { path: 'links.md', content: '- {{trigger.url}} — {{trigger.subject}}\n', append: true }),
        N('n', 'phone.notify', 'Confirm', { title: 'Saved to Ghost', message: '{{trigger.url}}' }),
      ]),
      edges: [E('t', 'w'), E('w', 'n')],
    },
  },
  {
    name: 'Summarise new notes',
    description: 'A .txt or .md file lands in Inbox → AI summary saved beside it → phone ping.',
    graph: {
      nodes: lay([
        N('t', 'trigger.file', 'New note in Inbox', { folder: 'Inbox', pattern: '*.txt' }),
        N('r', 'file.read', 'Read it', { path: '{{trigger.path}}' }),
        N('ai', 'ai.prompt', 'Summarise', { prompt: 'Summarise this note in 3 short bullet points:\n\n{{nodes.r.text}}' }),
        N('w', 'file.write', 'Save summary', { path: 'Summaries/{{trigger.name}}.summary.md', content: '# {{trigger.name}}\n\n{{nodes.ai.text}}\n' }),
        N('n', 'phone.notify', 'Tell phone', { title: 'Summary ready', message: '{{trigger.name}}' }),
      ]),
      edges: [E('t', 'r'), E('r', 'ai'), E('ai', 'w'), E('w', 'n')],
    },
  },
  {
    name: 'Flag urgent notifications',
    description: 'Each phone notification is checked by AI; only urgent ones are repeated as a Ghost alert.',
    graph: {
      nodes: lay([
        N('t', 'trigger.notification', 'Any notification', { app: '', contains: '' }),
        N('ai', 'ai.prompt', 'Is it urgent?', { prompt: 'Notification from {{trigger.appName}}: "{{trigger.title}} — {{trigger.text}}".\nIs this urgent for the user (money, security, family emergency, deadlines today)? Answer only YES or NO.' }),
        N('if', 'logic.condition', 'Urgent?', { value: '{{nodes.ai.text}}', op: 'contains', compare: 'yes' }),
        N('n', 'phone.notify', 'Alert', { title: '⚠️ Urgent: {{trigger.appName}}', message: '{{trigger.title}} — {{trigger.text}}' }, { dy: -80 }),
      ]),
      edges: [E('t', 'ai'), E('ai', 'if'), E('if', 'n', 'true')],
    },
  },
  {
    name: 'Watch a web page',
    description: 'Every hour, open a page and ping the phone if it mentions a word.',
    graph: {
      nodes: lay([
        N('t', 'trigger.schedule', 'Every hour', { mode: 'every', minutes: 60 }),
        N('o', 'browser.open', 'Open page', { url: 'https://example.com' }),
        N('if', 'logic.condition', 'Mentions it?', { value: '{{nodes.o.text}}', op: 'contains', compare: 'in stock' }),
        N('n', 'phone.notify', 'Ping', { title: 'Page changed', message: '{{nodes.o.title}} mentions "in stock"' }, { dy: -80 }),
      ]),
      edges: [E('t', 'o'), E('o', 'if'), E('if', 'n', 'true')],
    },
  },
  {
    name: 'Tidy downloads daily',
    description: 'Every evening, PDFs and images in Downloads move into their own folders.',
    graph: {
      nodes: lay([
        N('t', 'trigger.schedule', 'Daily 21:00', { mode: 'daily', time: '21:00' }),
        N('pdf', 'file.move', 'PDFs → Documents', { folder: 'Downloads', pattern: '*.pdf', to: 'Documents/' }),
        N('img', 'file.move', 'Images → Pictures', { folder: 'Downloads', pattern: '*.jpg', to: 'Pictures/' }),
      ]),
      edges: [E('t', 'pdf'), E('pdf', 'img')],
    },
  },
];
