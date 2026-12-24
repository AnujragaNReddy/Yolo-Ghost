import { fileActions, fileUndo } from './files.js';
import { browserActions } from './browser.js';
import { phoneActions } from './phone.js';
import { taskActions, taskUndo } from './tasks.js';
import { emailActions, emailSettings, emailUndo, testEmail } from './email.js';
import { devActions, devUndo } from './dev.js';
import { androidActions } from './android.js';
import { imageActions } from './images.js';

// The skills that come with Ghost. Third-party skills use the same manifest
// shape (see docs/SKILLS.md); these just run in-process.

const lay = (nodes) => nodes.map((n, i) => ({ ...n, position: n.position || { x: 60 + i * 290, y: 160 + (n.dy || 0) } }));
const N = (id, type, label, config = {}, extra = {}) => ({ id, type, data: { label, config }, ...extra });
const E = (source, target, sourceHandle = null) => ({ id: `${source}-${target}${sourceHandle ? `-${sourceHandle}` : ''}`, source, target, sourceHandle });

export const BUILTIN_SKILLS = [
  {
    id: 'files',
    name: 'Files',
    version: '1.1.0',
    author: 'Ghost',
    icon: 'FolderOpen',
    color: '#38bdf8',
    description: 'Organize folders, rename documents by their contents, find duplicates, read PDFs and Word files, summarize and extract.',
    permissions: ['Read and change files inside your allowed folders'],
    actions: fileActions,
    undo: fileUndo,
    agentTemplates: [
      {
        name: 'File Organizer', emoji: '🗂️', tools: ['files'],
        description: 'Keeps folders tidy and documents well named.',
        instructions: 'You keep folders tidy. Look before you act: list a folder before changing it. To sort a whole folder use the Organize folder tool; to give documents clear names use Rename by contents. Never delete files unless the user asked.',
        example: 'Organize my entire Downloads folder by category, then rename the PDFs in Downloads/Documents by their contents.',
      },
      {
        name: 'Document Reader', emoji: '📄', tools: ['files', 'tasks'], approvalMode: 'read',
        description: 'Reads, summarizes and extracts from documents. Read-only.',
        instructions: 'You read documents and answer from them. Use Summarize document and Extract from document. Quote amounts and dates exactly. You may not change files.',
        example: 'Extract vendor, invoice number, date and total from every PDF in Downloads/Invoices.',
      },
    ],
    workflowTemplates: [
      {
        name: 'Organize Downloads every evening',
        description: 'Daily at 21:00: sort Downloads into Images, Documents, Invoices, Installers… and tell the phone. Undo is one click in Runs.',
        graph: {
          nodes: lay([
            N('t', 'trigger.schedule', 'Daily 21:00', { mode: 'daily', time: '21:00' }),
            N('o', 'file.organize', 'Organize Downloads', { folder: 'Downloads', by: 'smart' }),
            N('n', 'phone.notify', 'Tell phone', { title: 'Downloads tidied', message: '{{nodes.o.text}}' }),
          ]),
          edges: [E('t', 'o'), E('o', 'n')],
        },
      },
      {
        name: 'Read new invoices',
        description: 'A PDF lands in Invoices → vendor, number, date and total are extracted and added to invoices.csv.',
        graph: {
          nodes: lay([
            N('t', 'trigger.file', 'New PDF in Invoices', { folder: 'Downloads/Invoices', pattern: '*.pdf' }),
            N('x', 'file.extract', 'Extract fields', { path: '{{trigger.path}}', fields: 'vendor, invoice number, date, total' }),
            N('w', 'file.write', 'Add to invoices.csv', { path: 'invoices.csv', append: true, content: '"{{trigger.name}}","{{nodes.x.data.vendor}}","{{nodes.x.data.invoice number}}","{{nodes.x.data.date}}","{{nodes.x.data.total}}"\n' }),
          ]),
          edges: [E('t', 'x'), E('x', 'w')],
        },
      },
      {
        name: 'Summarise new notes',
        description: 'A .txt or .md file lands in Inbox → AI summary saved beside it → phone ping.',
        graph: {
          nodes: lay([
            N('t', 'trigger.file', 'New note in Inbox', { folder: 'Inbox', pattern: '*.txt' }),
            N('s', 'file.summarize', 'Summarize', { path: '{{trigger.path}}' }),
            N('w', 'file.write', 'Save summary', { path: 'Summaries/{{trigger.name}}.summary.md', content: '# {{trigger.name}}\n\n{{nodes.s.text}}\n' }),
            N('n', 'phone.notify', 'Tell phone', { title: 'Summary ready', message: '{{trigger.name}}' }),
          ]),
          edges: [E('t', 's'), E('s', 'w'), E('w', 'n')],
        },
      },
    ],
  },
  {
    id: 'images',
    name: 'Images',
    version: '1.0.0',
    author: 'Ghost',
    icon: 'Image',
    color: '#e879f9',
    description: 'Measure pictures, turn sideways ones upright and make them fit your screen as wallpapers. Originals are never changed.',
    permissions: ['Read pictures inside your allowed folders', 'Save new pictures next to them'],
    actions: imageActions,
    agentTemplates: [
      {
        name: 'Wallpaper Fixer', emoji: '🖼️', tools: ['images', 'files'],
        description: 'Makes pictures fit your laptop screen as wallpapers.',
        instructions: 'You make pictures fit the user\'s screen as wallpapers. You cannot see pictures, only their sizes. If the user says the pictures lie on their side, are sideways or rotated, and says which way, call Fit pictures to screen with turn left or turn right. If they want them turned but did not say which way, do not make files: ask them whether to turn left (counter-clockwise) or right (clockwise). Otherwise call Fit pictures to screen with mode auto. It finds the screen size itself and saves copies in a Fitted subfolder, keeping the originals. Finish by telling the user, per picture, what was done and where the new files are.',
        example: 'Make the pictures in my Pictures/Wallpapers folder fit my laptop screen.',
      },
    ],
    workflowTemplates: [
      {
        name: 'New wallpapers fit the screen',
        description: 'A picture lands in Wallpapers → a landscape copy that fits your screen is saved in Wallpapers/Fitted.',
        graph: {
          nodes: lay([
            N('t', 'trigger.file', 'New picture in Wallpapers', { folder: 'Pictures/Wallpapers', pattern: '*.jpg' }),
            N('f', 'image.fit', 'Fit to screen', { folder: '{{trigger.path}}', mode: 'auto', saveTo: 'Pictures/Wallpapers/Fitted' }),
          ]),
          edges: [E('t', 'f')],
        },
      },
    ],
  },
  {
    id: 'browser',
    name: 'Browser',
    version: '1.1.0',
    author: 'Ghost',
    icon: 'Globe',
    color: '#34d399',
    description: 'Search, read and compare web pages, fill forms, download reports and watch pages for changes. Pay / buy / send buttons always ask first.',
    permissions: ['Open web pages in Ghost\'s own browser profile', 'Save downloads into your allowed folders'],
    actions: browserActions,
    undo: fileUndo,
    agentTemplates: [
      {
        name: 'Shopping Researcher', emoji: '🛒', tools: ['browser', 'files'], maxSteps: 20,
        description: 'Finds products and prepares comparisons. Never buys.',
        instructions: 'You research products. Use Search the web to find listing pages, then Extract items from page with fields like name, price, key specs and link. Prefer well-known Indian stores and review sites. Combine results, keep only items that match the budget, and save a comparison table with Write file (markdown) or Extract items saveTo (.csv). You never buy or add to cart.',
        example: 'Find 10 laptops under ₹60,000 and prepare a comparison in laptops.md.',
      },
      {
        name: 'Web Researcher', emoji: '🔎', tools: ['browser', 'files'],
        description: 'Reads pages and reports back.',
        instructions: 'You research on the web. Search, open pages, read them, and answer with sources (page links). Save longer findings to a markdown file when asked.',
        example: 'Open example.com and tell me in one sentence what the page says.',
      },
    ],
    workflowTemplates: [
      {
        name: 'Alert when a page changes',
        description: 'Checks a page (or one part, like a price) every 30 minutes and pings the phone with what changed.',
        graph: {
          nodes: lay([
            N('t', 'trigger.webchange', 'Page changes', { url: 'https://example.com', selector: '', minutes: 30 }),
            N('n', 'phone.notify', 'Ping', { title: 'Page changed', message: '{{trigger.url}}\n+ {{trigger.addedText}}' }),
          ]),
          edges: [E('t', 'n')],
        },
      },
    ],
  },
  {
    id: 'tasks',
    name: 'Tasks & reminders',
    version: '1.0.0',
    author: 'Ghost',
    icon: 'ListTodo',
    color: '#fbbf24',
    description: 'A to-do list Ghost and you share: turn messages into tasks, phone reminders, track pending work, daily reports.',
    permissions: ['Read and change your Ghost task list', 'Send reminders to your phone'],
    actions: taskActions,
    undo: taskUndo,
    agentTemplates: [
      {
        name: 'Productivity Assistant', emoji: '✅', tools: ['tasks', 'files', 'phone'],
        description: 'Keeps your task list and reports on your day.',
        instructions: 'You manage the user\'s tasks. Add tasks with clear short titles and due times when given. Use Turn text into tasks for pasted messages. Use Daily report for summaries. Do not invent deadlines.',
        example: 'Add "send GST documents to CA" due Friday 5pm with a reminder, then show what is overdue.',
      },
    ],
    workflowTemplates: [
      {
        name: 'Evening task summary',
        description: 'Every day at 19:00: what got done, what is overdue and what is next — on your phone and saved to a file.',
        graph: {
          nodes: lay([
            N('t', 'trigger.schedule', 'Daily 19:00', { mode: 'daily', time: '19:00' }),
            N('r', 'task.daily_report', 'Daily report', { ai: true }),
            N('w', 'file.write', 'Save report', { path: 'Reports/daily-{{trigger.date}}.md', content: '{{nodes.r.text}}\n' }),
            N('n', 'phone.notify', 'Send to phone', { title: 'Your day', message: '{{nodes.r.text}}' }),
          ]),
          edges: [E('t', 'r'), E('r', 'w'), E('w', 'n')],
        },
      },
      {
        name: 'Messages → tasks',
        description: 'A WhatsApp or SMS notification that asks you to do something becomes a task with a reminder.',
        graph: {
          nodes: lay([
            N('t', 'trigger.notification', 'Chat notification', { app: 'whatsapp', contains: '' }),
            N('x', 'task.from_text', 'Find tasks', { text: '{{trigger.title}}: {{trigger.text}}', remind: true }),
          ]),
          edges: [E('t', 'x')],
        },
      },
    ],
  },
  {
    id: 'email',
    name: 'Email',
    version: '1.0.0',
    author: 'Ghost',
    icon: 'Mail',
    color: '#60a5fa',
    description: 'Categorize email, find what is important, extract deadlines, draft replies and follow-ups. Sending always asks first.',
    permissions: ['Read your mailbox (IMAP)', 'Save drafts', 'Send email — only after you approve each one'],
    settings: emailSettings,
    test: testEmail,
    actions: emailActions,
    undo: { ...emailUndo, ...taskUndo },
    agentTemplates: [
      {
        name: 'Email Assistant', emoji: '📬', tools: ['email', 'tasks'], maxSteps: 16,
        description: 'Triage, deadlines and draft replies. Saves drafts; never sends without you.',
        instructions: 'You help with email. Search before you answer. Read an email fully before replying to it. Write replies as drafts with Save email draft (use replyToUid). Keep a professional, warm tone and sign with the user\'s name if known. Only use Send email when the user explicitly asked to send.',
        example: 'Find emails about pending appraisals and draft a professional follow-up.',
      },
    ],
    workflowTemplates: [
      {
        name: 'Morning inbox triage',
        description: 'Weekdays at 08:30: sort new email, add deadlines as tasks and send the summary to your phone.',
        graph: {
          nodes: lay([
            N('t', 'trigger.schedule', 'Daily 08:30', { mode: 'daily', time: '08:30' }),
            N('x', 'email.triage', 'Triage inbox', { days: 1, unread: true, addTasks: true }),
            N('n', 'phone.notify', 'Send summary', { title: 'Inbox', message: '{{nodes.x.text}}' }),
          ]),
          edges: [E('t', 'x'), E('x', 'n')],
        },
      },
    ],
  },
  {
    id: 'dev',
    name: 'Developer',
    version: '1.0.0',
    author: 'Ghost',
    icon: 'SquareTerminal',
    color: '#c084fc',
    description: 'Write code, run tests and builds, find errors, suggest fixes and prepare git commits — inside your allowed folders.',
    permissions: ['Run commands in project folders (tests and builds freely, anything else after approval)', 'Commit with git (pushing always asks)'],
    actions: devActions,
    undo: devUndo,
    agentTemplates: [
      {
        name: 'Dev Assistant', emoji: '🧑‍💻', tools: ['dev', 'files'], maxSteps: 30, model: '',
        description: 'Creates, tests and fixes code. Suggested model: qwen2.5-coder.',
        instructions: 'You are a careful software engineer. First look at the project (Project structure, Read file, Search code). Make small changes with Write file. After changes run the tests with Run command and read the output; fix and re-run until they pass. Explain errors plainly. When done and tests pass, commit with a short message only if the user asked for a commit. Never push.',
        example: 'In Projects/demo, add a function that validates email addresses with tests, run the tests and fix any failures.',
      },
    ],
    workflowTemplates: [],
  },
  {
    id: 'android',
    name: 'Android development',
    version: '1.0.0',
    author: 'Ghost',
    icon: 'Smartphone',
    color: '#4ade80',
    description: 'Build, unit-test and install Android apps with the project\'s Gradle wrapper, and read logcat.',
    permissions: ['Run Gradle in your Android projects', 'Talk to connected devices over adb (installing asks first)'],
    actions: androidActions,
    undo: {},
    agentTemplates: [
      {
        name: 'Android Developer', emoji: '🤖', tools: ['android', 'dev', 'files'], maxSteps: 40,
        description: 'Builds Jetpack Compose features and tests them.',
        instructions: 'You build Android apps with Kotlin and Jetpack Compose. Follow the project\'s package and structure (look first). Put UI in @Composable functions, state in a ViewModel with StateFlow, and logic in plain classes you can unit-test. Write unit tests under app/src/test. After writing code run Run Android unit tests, read failures, fix, and re-run. Build with Build APK at the end.',
        example: 'Create a login module with Jetpack Compose (email + password, validation, loading and error states) in Projects/MyApp, with unit tests for the validation, and test it.',
      },
    ],
    workflowTemplates: [],
  },
  {
    id: 'phone',
    name: 'Phone',
    version: '1.0.0',
    author: 'Ghost',
    icon: 'Smartphone',
    color: '#f472b6',
    description: 'Notifications to your paired Android phone. Phone notifications and shares can also start workflows.',
    permissions: ['Send notifications to your own paired phone'],
    actions: phoneActions,
    undo: {},
    agentTemplates: [],
    workflowTemplates: [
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
    ],
  },
];
