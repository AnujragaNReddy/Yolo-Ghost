import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import db from '../../db.js';
import { CHROME_PATH, DATA_DIR } from '../../config.js';
import { getSettings } from '../settings.js';
import { backupFile } from '../safety.js';
import { exists, safePath } from './files.js';

// Browser skill. One browser per user, in its own Ghost profile (so sign-ins
// made there stick), opened on first use and closed after a few idle minutes.
// Clicks and keys that could buy, pay, send or submit always ask first.

const IDLE_MS = 10 * 60e3;
const sessions = new Map(); // userId -> { context, page, timer, headless }

async function launch(userId, headless) {
  const opts = {
    headless,
    viewport: { width: 1280, height: 800 },
    args: ['--no-first-run', '--no-default-browser-check'],
  };
  const dir = path.join(DATA_DIR, 'browser', `user-${userId}`);
  const tries = CHROME_PATH ? [{ executablePath: CHROME_PATH }] : [{ channel: 'chrome' }, { channel: 'msedge' }];
  let last;
  for (const t of tries) {
    try {
      return await chromium.launchPersistentContext(dir, { ...opts, ...t, acceptDownloads: true });
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`Could not start Chrome or Edge. Install Chrome or set CHROME_PATH. (${last?.message?.split('\n')[0]})`);
}

async function session(userId) {
  const headless = Boolean(getSettings(userId).browserHeadless);
  let s = sessions.get(userId);
  if (s && s.headless !== headless) {
    await closeBrowser(userId);
    s = null;
  }
  if (!s) {
    const context = await launch(userId, headless);
    s = { context, page: context.pages()[0] || (await context.newPage()), headless };
    context.on('close', () => sessions.delete(userId));
    sessions.set(userId, s);
  }
  clearTimeout(s.timer);
  s.timer = setTimeout(() => closeBrowser(userId), IDLE_MS);
  return s;
}

async function page(userId) {
  const s = await session(userId);
  if (s.page.isClosed()) s.page = s.context.pages().at(-1) || (await s.context.newPage());
  return s.page;
}

/** A separate tab for background work (watching, searching) so an agent's page is left alone. */
async function withTempPage(userId, fn) {
  const s = await session(userId);
  const p = await s.context.newPage();
  try {
    return await fn(p);
  } finally {
    await p.close().catch(() => {});
  }
}

export async function closeBrowser(userId) {
  const s = sessions.get(userId);
  sessions.delete(userId);
  if (s) {
    clearTimeout(s.timer);
    await s.context.close().catch(() => {});
  }
}

export async function closeAllBrowsers() {
  await Promise.all([...sessions.keys()].map(closeBrowser));
}

function webUrl(raw, userId) {
  let u = String(raw || '').trim();
  if (!u) throw new Error('A URL is required.');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = `https://${u}`;
  const parsed = new URL(u);
  // file:// would walk around the allowed-folders rule; chrome:// pages are settings.
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`Only web addresses are allowed, not ${parsed.protocol}`);
  const blocked = (getSettings(userId).blockedSites || []).map((b) => String(b).toLowerCase().replace(/^\*?\.?/, ''));
  const host = parsed.hostname.toLowerCase();
  if (blocked.some((b) => b && (host === b || host.endsWith(`.${b}`)))) throw new Error(`${host} is on your list of sites Ghost must not open.`);
  return parsed.href;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…(${s.length - n} more characters)` : s);

async function pageText(p, selector, max) {
  const text = selector
    ? await p.locator(selector).first().innerText({ timeout: 8000 })
    : await p.evaluate(() => document.body?.innerText || '');
  return clip(text.replace(/\n{3,}/g, '\n\n').trim(), max);
}

async function goto(p, url, userId) {
  await p.goto(webUrl(url, userId), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await p.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
}

function target(p, a) {
  if (a.selector) return p.locator(a.selector).first();
  if (a.text) return p.getByText(a.text, { exact: false }).first();
  throw new Error('Give a CSS selector or the visible text to find.');
}

// ---------------------------------------------------------------- what a click would do

const MONEY_OR_SEND = /\b(pay|payment|pay now|buy|buy now|purchase|place (your )?order|order now|checkout|check out|proceed to (pay|payment|checkout|buy)|confirm (order|payment|purchase|booking)|subscribe|donate|send|send money|transfer|submit|delete|remove|unsubscribe|book now|reserve|post|publish|tweet|reply|apply now|sign up|register|accept|agree)\b/i;
const MONEY_PAGE = /(checkout|payment|\/pay\b|billing|\/cart\b|\/basket\b|upi|wallet|bank)/i;

async function inspect(p, a) {
  return target(p, a).evaluate((el) => {
    const t = (s) => String(s || '').trim().toLowerCase().slice(0, 200);
    const form = el.closest('form');
    return {
      text: t(el.innerText || el.value || el.getAttribute('aria-label') || el.title || el.alt),
      type: t(el.type),
      tag: el.tagName.toLowerCase(),
      name: t(`${el.name || ''} ${el.id || ''} ${el.getAttribute('placeholder') || ''}`),
      autocomplete: t(el.autocomplete),
      role: t(el.getAttribute('role')),
      inForm: Boolean(form),
      formText: form ? t(form.getAttribute('action')) : '',
    };
  }, null, { timeout: 5000 });
}

async function clickEffect(a, ctx) {
  try {
    const p = await page(ctx.userId);
    if (MONEY_PAGE.test(p.url())) return 'consequential';
    const el = await inspect(p, a);
    if (MONEY_OR_SEND.test(`${el.text} ${a.text || ''}`)) return 'consequential';
    if (el.type === 'submit' || (el.tag === 'button' && el.inForm && el.type !== 'button')) return 'consequential';
    return 'reversible';
  } catch {
    return 'consequential'; // cannot tell what it is: ask
  }
}

const CARD_FIELD = /(cc-|card|cvv|cvc|expiry|exp-date|upi|account.?number|ifsc|iban)/i;
async function fillEffect(a, ctx) {
  try {
    const el = await inspect(await page(ctx.userId), a);
    return CARD_FIELD.test(`${el.autocomplete} ${el.name}`) ? 'consequential' : 'reversible';
  } catch {
    return 'reversible';
  }
}

async function pressEffect(a, ctx) {
  if (!/^(enter|numpadenter)$/i.test(String(a.key || ''))) return 'reversible';
  try {
    const p = await page(ctx.userId);
    const el = a.selector
      ? await inspect(p, a)
      : await p.evaluate(() => {
        const el = document.activeElement;
        const t = (s) => String(s || '').toLowerCase();
        return el ? { type: t(el.type), name: t(`${el.name} ${el.id} ${el.getAttribute('placeholder')}`), role: t(el.getAttribute('role')) } : {};
      });
    const isSearch = el.type === 'search' || el.role === 'searchbox' || el.role === 'combobox' || /\b(q|query|search|keyword|find)\b/.test(el.name || '');
    return isSearch ? 'reversible' : 'consequential';
  } catch {
    return 'consequential';
  }
}

// ---------------------------------------------------------------- search & extract

async function search(userId, query, limit = 8) {
  return withTempPage(userId, async (p) => {
    const tries = [
      {
        url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
        read: () => p.$$eval('.result', (rs) => rs.map((r) => ({
          title: r.querySelector('.result__a')?.innerText?.trim(),
          url: r.querySelector('.result__a')?.href,
          snippet: r.querySelector('.result__snippet')?.innerText?.trim() || '',
        }))),
      },
      {
        url: `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
        read: () => p.$$eval('li.b_algo', (rs) => rs.map((r) => ({
          title: r.querySelector('h2 a')?.innerText?.trim(),
          url: r.querySelector('h2 a')?.href,
          snippet: r.querySelector('.b_caption p, p')?.innerText?.trim() || '',
        }))),
      },
    ];
    for (const t of tries) {
      try {
        await goto(p, t.url, userId);
        const results = (await t.read()).filter((r) => r.title && r.url).map((r) => {
          // DuckDuckGo wraps links in a redirect.
          try {
            const u = new URL(r.url);
            const real = u.searchParams.get('uddg');
            return real ? { ...r, url: real } : r;
          } catch {
            return r;
          }
        });
        if (results.length) return results.slice(0, limit);
      } catch {
        /* try the next engine */
      }
    }
    throw new Error('Search did not return results (the search sites may be blocking automated browsers).');
  });
}

function toTable(items) {
  if (!items.length) return '(nothing found)';
  const cols = [...new Set(items.flatMap((i) => Object.keys(i)))].slice(0, 8);
  const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 80);
  return [`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...items.map((i) => `| ${cols.map((c) => cell(i[c])).join(' | ')} |`)].join('\n');
}

function toCsv(items) {
  const cols = [...new Set(items.flatMap((i) => Object.keys(i)))];
  const q = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...items.map((i) => cols.map((c) => q(i[c])).join(','))].join('\n');
}

async function saveItems(ctx, to, items, title) {
  const p = await safePath(ctx.userId, to);
  await fs.mkdir(path.dirname(p), { recursive: true });
  if (await exists(p)) ctx.journal('overwrite', { path: p, backup: await backupFile(ctx.userId, p) });
  else ctx.journal('create', { path: p });
  const body = path.extname(p).toLowerCase() === '.csv' ? toCsv(items) : `# ${title}\n\n${toTable(items)}\n`;
  await fs.writeFile(p, body);
  return p;
}

// ---------------------------------------------------------------- watching

export async function checkPage(userId, url, selector) {
  const key = `${url}|${selector || ''}`;
  const text = await withTempPage(userId, async (p) => {
    await goto(p, url, userId);
    return pageText(p, selector, 30000);
  });
  const now = Date.now();
  const prev = db.prepare('SELECT * FROM page_snapshots WHERE user_id = ? AND key = ?').get(userId, key);
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const changed = Boolean(prev) && norm(prev.text) !== norm(text);
  db.prepare('INSERT INTO page_snapshots (user_id, key, text, checked_at, changed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET text = excluded.text, checked_at = excluded.checked_at, changed_at = COALESCE(excluded.changed_at, page_snapshots.changed_at)')
    .run(userId, key, text, now, changed ? now : null);
  let added = [];
  let removed = [];
  if (changed) {
    const before = new Set(prev.text.split('\n').map((l) => l.trim()).filter(Boolean));
    const after = new Set(text.split('\n').map((l) => l.trim()).filter(Boolean));
    added = [...after].filter((l) => !before.has(l)).slice(0, 20);
    removed = [...before].filter((l) => !after.has(l)).slice(0, 20);
  }
  return { url, changed, first: !prev, before: prev?.text?.slice(0, 4000) ?? '', after: text.slice(0, 4000), added, removed };
}

// ---------------------------------------------------------------- actions

export const browserActions = [
  {
    name: 'browser.open',
    label: 'Open web page',
    icon: 'Globe',
    description: 'Open a web page and return its title and visible text.',
    params: { url: { type: 'string', description: 'Web address', required: true } },
    effect: 'read',
    describe: (a) => `Open ${a.url}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      await goto(p, a.url, ctx.userId);
      return { url: p.url(), title: await p.title(), text: await pageText(p, null, 6000) };
    },
  },
  {
    name: 'browser.search',
    label: 'Search the web',
    icon: 'Search',
    description: 'Search the web and return the top results (title, link, snippet).',
    params: {
      query: { type: 'string', description: 'What to search for', required: true },
      limit: { type: 'number', description: 'How many results (default 8)' },
    },
    effect: 'read',
    describe: (a) => `Search the web for "${a.query}"`,
    async run(a, ctx) {
      const results = await search(ctx.userId, a.query, Math.min(20, Number(a.limit) || 8));
      return { results, count: results.length, text: results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n') };
    },
  },
  {
    name: 'browser.read',
    label: 'Read page',
    icon: 'ScanText',
    description: 'Read visible text from the open page, or from one element by CSS selector. Also lists links.',
    params: {
      selector: { type: 'string', description: 'Optional CSS selector' },
      links: { type: 'boolean', description: 'Include up to 40 links' },
    },
    effect: 'read',
    describe: (a) => `Read ${a.selector || 'the page'}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      const out = { url: p.url(), title: await p.title(), text: await pageText(p, a.selector, 20000) };
      if (a.links === true || a.links === 'true') {
        out.links = await p.$$eval('a[href]', (as) => as.slice(0, 40).map((x) => ({ text: x.innerText.trim().slice(0, 80), href: x.href })));
      }
      return out;
    },
  },
  {
    name: 'browser.extract',
    label: 'Extract items from page',
    icon: 'ListChecks',
    description: 'Open a page (or use the open one) and pull out a list of items with the fields you name, e.g. laptops with name, price, RAM, link. Can save them as a .csv or .md table.',
    params: {
      url: { type: 'string', description: 'Page to open (blank = the open page)' },
      what: { type: 'string', description: 'What to extract, e.g. "laptops"', required: true },
      fields: { type: 'string', description: 'Comma-separated fields, e.g. name, price, ram, storage, link' },
      saveTo: { type: 'string', description: 'Optional file to save into (.csv or .md)' },
    },
    effect: (a) => (a.saveTo ? 'reversible' : 'read'),
    describe: (a) => `Extract ${a.what} from ${a.url || 'the open page'}${a.saveTo ? ` into ${a.saveTo}` : ''}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      if (a.url) await goto(p, a.url, ctx.userId);
      const text = await pageText(p, null, 16000);
      const fields = String(a.fields || '').split(',').map((f) => f.trim()).filter(Boolean);
      const answer = await ctx.ai(
        `From this web page, extract every ${a.what}.\nReply as JSON: {"items": [ { ${(fields.length ? fields : ['name', 'details']).map((f) => `"${f}": ...`).join(', ')} } ]}\nOnly use what is on the page; use null for missing values. Keep prices as written.\n\nPage: ${p.url()}\n${text}`,
        { json: true }
      );
      const items = (Array.isArray(answer) ? answer : answer?.items || []).filter((i) => i && typeof i === 'object').slice(0, 50);
      const out = { url: p.url(), items, count: items.length, text: `${items.length} ${a.what} from ${p.url()}\n\n${toTable(items)}` };
      if (a.saveTo && items.length) out.saved = await saveItems(ctx, a.saveTo, items, `${a.what} — ${p.url()}`);
      return out;
    },
  },
  {
    name: 'browser.fill',
    label: 'Type into field',
    icon: 'TextCursorInput',
    description: 'Type text into an input on the open page (does not submit). For a saved password write {{secret.NAME}}; Ghost types it without showing it to anyone.',
    params: {
      selector: { type: 'string', description: 'CSS selector of the field', required: true },
      value: { type: 'string', description: 'Text to type', required: true },
    },
    effect: fillEffect,
    describe: (a) => `Type into ${a.selector}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      await p.locator(a.selector).first().fill(String(a.value ?? ''), { timeout: 10000 });
      return { text: `Filled ${a.selector}` };
    },
  },
  {
    name: 'browser.click',
    label: 'Click',
    icon: 'MousePointerClick',
    description: 'Click an element on the open page, found by CSS selector or visible text. Buttons that pay, buy, order, send or submit always ask the user first.',
    params: {
      selector: { type: 'string', description: 'CSS selector' },
      text: { type: 'string', description: 'Or: visible text of the element' },
    },
    effect: clickEffect,
    describe: (a) => `Click ${a.selector || `"${a.text}"`}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      await target(p, a).click({ timeout: 10000 });
      await p.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
      return { url: p.url(), title: await p.title(), text: `Clicked. Now on: ${await p.title()}` };
    },
  },
  {
    name: 'browser.press',
    label: 'Press key',
    icon: 'Keyboard',
    description: 'Press a key (e.g. Enter) on the open page, optionally in one field. Enter in a search box runs freely; Enter in other forms asks first.',
    params: {
      key: { type: 'string', description: 'Key name, e.g. Enter, Tab, ArrowDown', required: true },
      selector: { type: 'string', description: 'Optional CSS selector to focus first' },
    },
    effect: pressEffect,
    describe: (a) => `Press ${a.key}${a.selector ? ` in ${a.selector}` : ''}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      if (a.selector) await p.locator(a.selector).first().press(a.key, { timeout: 10000 });
      else await p.keyboard.press(a.key);
      await p.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
      return { url: p.url(), title: await p.title(), text: `Pressed ${a.key}` };
    },
  },
  {
    name: 'browser.download',
    label: 'Download file',
    icon: 'Download',
    description: 'Download a file into an allowed folder: from a direct link (url), or by clicking a link or button on the open page (selector or text).',
    params: {
      url: { type: 'string', description: 'Direct link to the file' },
      selector: { type: 'string', description: 'Or: CSS selector of the download link/button' },
      text: { type: 'string', description: 'Or: visible text of the download link/button' },
      to: { type: 'string', description: 'Folder to save into', required: true },
    },
    effect: async (a, ctx) => (a.url ? 'reversible' : clickEffect(a, ctx)),
    describe: (a) => `Download ${a.url || a.selector || `"${a.text}"`} into ${a.to}`,
    async run(a, ctx) {
      const dir = await safePath(ctx.userId, a.to);
      await fs.mkdir(dir, { recursive: true });
      let name;
      let save;
      if (a.url) {
        const s = await session(ctx.userId);
        const res = await s.context.request.get(webUrl(a.url, ctx.userId), { timeout: 120000 });
        if (!res.ok()) throw new Error(`Download failed: HTTP ${res.status()}`);
        const cd = res.headers()['content-disposition'] || '';
        name = decodeURIComponent((cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1] || path.basename(new URL(res.url()).pathname) || 'download');
        const body = await res.body();
        save = (dest) => fs.writeFile(dest, body);
      } else {
        const p = await page(ctx.userId);
        const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), target(p, a).click({ timeout: 10000 })]);
        name = dl.suggestedFilename();
        save = (dest) => dl.saveAs(dest);
      }
      name = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || 'download';
      let dest = path.join(dir, name);
      for (let i = 2; await exists(dest); i++) dest = path.join(dir, `${path.parse(name).name} (${i})${path.extname(name)}`);
      await save(dest);
      ctx.journal('create', { path: dest });
      const size = (await fs.stat(dest)).size;
      return { path: dest, size, text: `Downloaded ${path.basename(dest)} (${Math.round(size / 1024)} KB)` };
    },
  },
  {
    name: 'browser.watch',
    label: 'Check page for changes',
    icon: 'Radar',
    description: 'Look at a page (or one part of it) and compare with the last time it was checked. Use with a schedule and "If" on {{last.changed}}.',
    params: {
      url: { type: 'string', description: 'Page to check', required: true },
      selector: { type: 'string', description: 'Optional CSS selector of the part to watch, e.g. .price' },
    },
    effect: 'read',
    describe: (a) => `Check ${a.url} for changes`,
    async run(a, ctx) {
      const r = await checkPage(ctx.userId, a.url, a.selector);
      return {
        ...r,
        text: r.first
          ? `First check of ${a.url}; Ghost will compare with this next time.`
          : r.changed
            ? `${a.url} changed.\nAdded:\n${r.added.join('\n') || '-'}\nRemoved:\n${r.removed.join('\n') || '-'}`
            : `No change on ${a.url}.`,
      };
    },
  },
  {
    name: 'browser.screenshot',
    label: 'Screenshot',
    icon: 'Camera',
    description: 'Take a screenshot of the open page.',
    params: {},
    effect: 'read',
    describe: () => 'Screenshot the page',
    async run(a, ctx) {
      const p = await page(ctx.userId);
      const buf = await p.screenshot({ type: 'jpeg', quality: 60 });
      return { url: p.url(), image: `data:image/jpeg;base64,${buf.toString('base64')}`, text: `Screenshot of ${p.url()}` };
    },
  },
];
