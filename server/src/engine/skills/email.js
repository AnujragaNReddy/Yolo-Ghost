import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { addTask } from './tasks.js';

// Email skill over IMAP/SMTP with an app password, so it works with Gmail,
// Outlook, Yahoo, Zoho or any mail server, and nothing goes through a cloud
// service. Reading and drafting are free; sending always asks first.

export const PRESETS = {
  gmail: { host: 'imap.gmail.com', port: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465, help: 'Turn on 2-Step Verification, then create an app password at myaccount.google.com/apppasswords.' },
  outlook: { host: 'outlook.office365.com', port: 993, smtpHost: 'smtp.office365.com', smtpPort: 587, help: 'Use an app password from account.microsoft.com → Security.' },
  yahoo: { host: 'imap.mail.yahoo.com', port: 993, smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465, help: 'Generate an app password in Yahoo Account Security.' },
  zoho: { host: 'imap.zoho.in', port: 993, smtpHost: 'smtp.zoho.in', smtpPort: 465, help: 'Create an app-specific password in Zoho Accounts.' },
};

export const emailSettings = [
  { key: 'provider', label: 'Provider', kind: 'select', options: [...Object.keys(PRESETS), 'custom'], default: 'gmail' },
  { key: 'user', label: 'Email address', kind: 'text', placeholder: 'you@gmail.com' },
  { key: 'password', label: 'App password', kind: 'password', help: 'Not your normal password: an app password. Stored encrypted; never shown to AI.' },
  { key: 'fromName', label: 'Your name (for drafts)', kind: 'text' },
  { key: 'host', label: 'IMAP server', kind: 'text', showIf: { provider: 'custom' } },
  { key: 'port', label: 'IMAP port', kind: 'number', default: 993, showIf: { provider: 'custom' } },
  { key: 'smtpHost', label: 'SMTP server', kind: 'text', showIf: { provider: 'custom' } },
  { key: 'smtpPort', label: 'SMTP port', kind: 'number', default: 465, showIf: { provider: 'custom' } },
];

function account(settings) {
  const s = settings || {};
  if (!s.user || !s.password) throw new Error('Email is not connected yet. Add your address and an app password under Skills → Email.');
  const preset = PRESETS[s.provider] || {};
  return {
    host: s.provider === 'custom' ? s.host : preset.host,
    port: Number(s.provider === 'custom' ? s.port : preset.port) || 993,
    smtpHost: s.provider === 'custom' ? s.smtpHost : preset.smtpHost,
    smtpPort: Number(s.provider === 'custom' ? s.smtpPort : preset.smtpPort) || 465,
    user: s.user,
    pass: s.password,
    fromName: s.fromName || '',
    gmail: s.provider === 'gmail',
  };
}

async function withImap(settings, fn) {
  const acc = account(settings);
  const client = new ImapFlow({ host: acc.host, port: acc.port, secure: acc.port === 993, auth: { user: acc.user, pass: acc.pass }, logger: false, socketTimeout: 60000 });
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (e) {
    const msg = e.authenticationFailed || /auth/i.test(e.responseText || e.message) ? 'The mail server refused the login. Check the address and app password.' : e.message;
    throw new Error(`Could not connect to ${acc.host}: ${msg}`);
  }
  try {
    return await fn(client, acc);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

async function specialBox(client, use, fallback) {
  const boxes = await client.list();
  return boxes.find((b) => b.specialUse === use)?.path || boxes.find((b) => b.path.toLowerCase().endsWith(fallback.toLowerCase()))?.path || fallback;
}

const addr = (list) => (list || []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');

async function summarise(msg, withBody, max = 1500) {
  let text = '';
  if (withBody && msg.source) {
    const parsed = await simpleParser(msg.source).catch(() => null);
    text = (parsed?.text || parsed?.html?.replace(/<[^>]+>/g, ' ') || '').replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  return {
    uid: msg.uid,
    from: addr(msg.envelope?.from),
    to: addr(msg.envelope?.to),
    subject: msg.envelope?.subject || '(no subject)',
    date: (msg.envelope?.date || msg.internalDate)?.toISOString?.() || null,
    messageId: msg.envelope?.messageId || null,
    unread: !msg.flags?.has('\\Seen'),
    ...(withBody ? { text: text.slice(0, max), truncated: text.length > max } : {}),
  };
}

async function searchBox(client, box, criteria, limit, withBody) {
  const lock = await client.getMailboxLock(box);
  try {
    const uids = (await client.search(criteria, { uid: true })) || [];
    const pickUids = uids.slice(-limit).reverse();
    if (!pickUids.length) return [];
    const out = [];
    for await (const m of client.fetch(pickUids, { uid: true, envelope: true, flags: true, internalDate: true, ...(withBody ? { source: { maxLength: 60000 } } : {}) }, { uid: true })) {
      out.push(await summarise(m, withBody, withBody === 'full' ? 12000 : 600));
    }
    return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  } finally {
    lock.release();
  }
}

function criteriaFor(a, acc) {
  const c = {};
  const days = Number(a.days) || 0;
  if (days) c.since = new Date(Date.now() - days * 86400e3);
  if (a.unread === true || a.unread === 'true') c.seen = false;
  if (a.from) c.from = String(a.from);
  if (a.query) {
    if (acc.gmail) c.gmraw = String(a.query);
    else c.or = [{ subject: String(a.query) }, { body: String(a.query) }, { from: String(a.query) }];
  }
  if (!Object.keys(c).length) c.all = true;
  return c;
}

const line = (m) => `[${m.uid}] ${m.date ? m.date.slice(0, 10) : ''} ${m.unread ? '● ' : ''}${m.from} — ${m.subject}`;

export const emailActions = [
  {
    name: 'email.search',
    label: 'Search email',
    icon: 'MailSearch',
    description: 'Search the inbox by words, sender, date range or unread. Returns sender, subject, date, a short preview and the uid to read it.',
    params: {
      query: { type: 'string', description: 'Words to look for (subject, body, sender)' },
      from: { type: 'string', description: 'Sender address or name' },
      days: { type: 'number', description: 'Only the last N days' },
      unread: { type: 'boolean', description: 'Only unread' },
      limit: { type: 'number', description: 'Max results (default 15)' },
    },
    effect: 'read',
    describe: (a) => `Search email${a.query ? ` for "${a.query}"` : ''}${a.from ? ` from ${a.from}` : ''}${a.days ? ` (last ${a.days} days)` : ''}`,
    async run(a, ctx) {
      const msgs = await withImap(ctx.settings, (client, acc) => searchBox(client, 'INBOX', criteriaFor(a, acc), Math.min(40, Number(a.limit) || 15), true));
      return { messages: msgs, count: msgs.length, text: msgs.map((m) => `${line(m)}\n   ${m.text?.slice(0, 200).replace(/\s+/g, ' ')}`).join('\n') || 'No matching email.' };
    },
  },
  {
    name: 'email.read',
    label: 'Read email',
    icon: 'MailOpen',
    description: 'Read one email by its uid (from Search email).',
    params: { uid: { type: 'number', description: 'Email uid', required: true } },
    effect: 'read',
    describe: (a) => `Read email ${a.uid}`,
    async run(a, ctx) {
      const [m] = await withImap(ctx.settings, (client) => searchBox(client, 'INBOX', { uid: String(Number(a.uid)) }, 1, 'full'));
      if (!m) throw new Error(`No email with uid ${a.uid} in the inbox.`);
      return { ...m, text: `From: ${m.from}\nTo: ${m.to}\nDate: ${m.date}\nSubject: ${m.subject}\n\n${m.text}` };
    },
  },
  {
    name: 'email.triage',
    label: 'Triage inbox',
    icon: 'Inbox',
    description: 'Sort recent email into categories, flag what is important or needs a reply, and pull out deadlines. Can add the deadlines as tasks.',
    params: {
      days: { type: 'number', description: 'Look at the last N days (default 2)' },
      unread: { type: 'boolean', description: 'Only unread (default yes)' },
      limit: { type: 'number', description: 'Max emails (default 20)' },
      addTasks: { type: 'boolean', description: 'Add found deadlines to the task list' },
    },
    effect: (a) => (a.addTasks === true || a.addTasks === 'true' ? 'reversible' : 'read'),
    describe: (a) => `Triage email from the last ${a.days || 2} days`,
    async run(a, ctx) {
      const msgs = await withImap(ctx.settings, (client, acc) => searchBox(client, 'INBOX', criteriaFor({ days: Number(a.days) || 2, unread: a.unread !== false && a.unread !== 'false' }, acc), Math.min(40, Number(a.limit) || 20), true));
      if (!msgs.length) return { items: [], text: 'No email to triage.' };
      const items = [];
      for (let i = 0; i < msgs.length; i += 6) {
        const batch = msgs.slice(i, i + 6);
        const answer = await ctx.ai(
          `Today is ${new Date().toDateString()}. Triage these emails for their owner.\nFor each, reply with: uid, category (one of: important, work, personal, finance, promotions, updates, social, spam), needsReply (true/false), deadline (a date/time in words if the email asks for something by a date, else null), summary (max 12 words).\nReply as JSON: {"emails": [ ... ]}\n\n${batch.map((m) => `uid ${m.uid}\nFrom: ${m.from}\nSubject: ${m.subject}\nDate: ${m.date}\n${m.text}`).join('\n\n---\n\n')}`,
          { json: true }
        ).catch(() => ({ emails: [] }));
        for (const r of answer?.emails || []) {
          const m = batch.find((x) => String(x.uid) === String(r.uid));
          if (m) items.push({ ...m, text: undefined, category: String(r.category || 'updates').toLowerCase(), needsReply: r.needsReply === true || r.needsReply === 'true', deadline: r.deadline && r.deadline !== 'null' ? String(r.deadline) : null, summary: r.summary || '' });
        }
      }
      const tasks = [];
      if (a.addTasks === true || a.addTasks === 'true') {
        for (const m of items.filter((x) => x.deadline)) {
          const task = addTask(ctx.userId, { title: `${m.summary || m.subject}`, due: m.deadline, notes: `Email from ${m.from}: ${m.subject}`, priority: m.category === 'important' ? 'high' : 'normal', source: 'email', runId: ctx.runId });
          ctx.journal('task.add', { id: task.id });
          tasks.push(task);
        }
      }
      const order = ['important', 'work', 'finance', 'personal', 'updates', 'social', 'promotions', 'spam'];
      const groups = order.map((c) => [c, items.filter((m) => m.category === c)]).filter(([, l]) => l.length);
      const text = [
        `${items.length} email(s): ${groups.map(([c, l]) => `${l.length} ${c}`).join(', ')}`,
        ...groups.map(([c, l]) => `${c.toUpperCase()}\n${l.map((m) => `${line(m)}${m.needsReply ? ' ↩ needs reply' : ''}${m.deadline ? ` ⏰ ${m.deadline}` : ''}\n   ${m.summary}`).join('\n')}`),
        tasks.length ? `Added ${tasks.length} task(s) for deadlines.` : '',
      ].filter(Boolean).join('\n\n');
      return { items, tasks, text };
    },
  },
  {
    name: 'email.followups',
    label: 'Find unanswered emails',
    icon: 'MailQuestion',
    description: 'List emails you sent that have had no reply after N days, to follow up on.',
    params: {
      days: { type: 'number', description: 'No reply for at least N days (default 3)' },
      within: { type: 'number', description: 'Look at sent mail from the last N days (default 21)' },
    },
    effect: 'read',
    describe: (a) => `Find sent emails with no reply after ${a.days || 3} days`,
    async run(a, ctx) {
      const wait = (Number(a.days) || 3) * 86400e3;
      const list = await withImap(ctx.settings, async (client) => {
        const sentBox = await specialBox(client, '\\Sent', 'Sent');
        const sent = (await searchBox(client, sentBox, { since: new Date(Date.now() - (Number(a.within) || 21) * 86400e3) }, 30, false))
          .filter((m) => m.messageId && Date.now() - Date.parse(m.date) >= wait);
        const lock = await client.getMailboxLock('INBOX');
        const waiting = [];
        try {
          for (const m of sent) {
            const replies = await client.search({ header: { 'in-reply-to': m.messageId } }, { uid: true }).catch(() => []);
            if (!replies?.length) waiting.push(m);
          }
        } finally {
          lock.release();
        }
        return waiting;
      });
      return { messages: list, count: list.length, text: list.length ? `${list.length} sent email(s) with no reply:\n${list.map((m) => `${m.date?.slice(0, 10)} to ${m.to} — ${m.subject} (messageId ${m.messageId})`).join('\n')}` : 'Every recent sent email has a reply.' };
    },
  },
  {
    name: 'email.draft',
    label: 'Save email draft',
    icon: 'MailPlus',
    description: 'Write an email and save it in your Drafts folder (not sent). Give replyToUid to reply to an inbox email.',
    params: {
      to: { type: 'string', description: 'Recipient address(es)' },
      subject: { type: 'string', description: 'Subject' },
      body: { type: 'string', description: 'Email text', required: true },
      replyToUid: { type: 'number', description: 'Optional: uid of the inbox email to reply to' },
    },
    effect: 'reversible',
    describe: (a) => `Save draft${a.to ? ` to ${a.to}` : ''}: ${a.subject || '(reply)'}`,
    async run(a, ctx) {
      return withImap(ctx.settings, async (client, acc) => {
        let to = a.to;
        let subject = a.subject;
        const headers = {};
        if (a.replyToUid) {
          const [orig] = await searchBox(client, 'INBOX', { uid: String(Number(a.replyToUid)) }, 1, false);
          if (!orig) throw new Error(`No inbox email with uid ${a.replyToUid}.`);
          to = to || orig.from;
          subject = subject || (/^re:/i.test(orig.subject) ? orig.subject : `Re: ${orig.subject}`);
          if (orig.messageId) Object.assign(headers, { inReplyTo: orig.messageId, references: orig.messageId });
        }
        if (!to) throw new Error('Who is it to? Give "to" or replyToUid.');
        const raw = await new MailComposer({ from: acc.fromName ? `${acc.fromName} <${acc.user}>` : acc.user, to, subject: subject || '', text: String(a.body), ...headers }).compile().build();
        const box = await specialBox(client, '\\Drafts', 'Drafts');
        const res = await client.append(box, raw, ['\\Draft', '\\Seen']);
        ctx.journal('email.draft', { box, uid: res?.uid ?? null, subject });
        return { to, subject, box, text: `Draft saved in ${box}: "${subject}" to ${to}. Open your mail app to review and send it.` };
      });
    },
  },
  {
    name: 'email.send',
    label: 'Send email',
    icon: 'Send',
    description: 'Send an email. Always asks the user first, whatever the approval level.',
    params: {
      to: { type: 'string', description: 'Recipient address(es)', required: true },
      subject: { type: 'string', description: 'Subject', required: true },
      body: { type: 'string', description: 'Email text', required: true },
    },
    effect: 'consequential',
    describe: (a) => `Send email to ${a.to}: ${a.subject}`,
    plan: (a) => ({ summary: `Send email to ${a.to}: "${a.subject}"`, lines: String(a.body || '').split('\n').slice(0, 40) }),
    async run(a, ctx) {
      const acc = account(ctx.settings);
      const transport = nodemailer.createTransport({ host: acc.smtpHost, port: acc.smtpPort, secure: acc.smtpPort === 465, auth: { user: acc.user, pass: acc.pass } });
      const info = await transport.sendMail({ from: acc.fromName ? `${acc.fromName} <${acc.user}>` : acc.user, to: a.to, subject: a.subject, text: String(a.body) });
      return { messageId: info.messageId, text: `Sent to ${a.to}: ${a.subject}` };
    },
  },
];

export const emailUndo = {
  async 'email.draft'({ box, uid }, ctx) {
    if (!uid) throw new Error('This mail server did not say where the draft went; delete it in your mail app.');
    await withImap(ctx.settings, async (client) => {
      const lock = await client.getMailboxLock(box);
      try {
        await client.messageDelete(String(uid), { uid: true });
      } finally {
        lock.release();
      }
    });
  },
};

export async function testEmail(settings) {
  return withImap(settings, async (client, acc) => {
    const st = await client.status('INBOX', { messages: true, unseen: true });
    return `Connected to ${acc.host} as ${acc.user}: ${st.messages} emails in the inbox, ${st.unseen} unread.`;
  });
}
