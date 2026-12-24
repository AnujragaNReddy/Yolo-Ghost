import path from 'node:path';
import { chromium } from 'playwright-core';
import { CHROME_PATH, DATA_DIR } from '../../config.js';
import { getSettings } from '../settings.js';

// One browser per user, in its own Ghost profile (so sign-ins made there
// stick), opened on first use and closed after a few idle minutes.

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
      return await chromium.launchPersistentContext(dir, { ...opts, ...t });
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`Could not start Chrome or Edge. Install Chrome or set CHROME_PATH. (${last?.message?.split('\n')[0]})`);
}

async function page(userId) {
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
  if (s.page.isClosed()) s.page = s.context.pages().at(-1) || (await s.context.newPage());
  clearTimeout(s.timer);
  s.timer = setTimeout(() => closeBrowser(userId), IDLE_MS);
  return s.page;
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

function webUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) throw new Error('A URL is required.');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = `https://${u}`;
  const parsed = new URL(u);
  // file:// would walk around the allowed-folders rule; chrome:// pages are settings.
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`Only web addresses are allowed, not ${parsed.protocol}`);
  return parsed.href;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…(${s.length - n} more characters)` : s);

async function pageText(p, selector, max) {
  const text = selector
    ? await p.locator(selector).first().innerText({ timeout: 8000 })
    : await p.evaluate(() => document.body?.innerText || '');
  return clip(text.replace(/\n{3,}/g, '\n\n').trim(), max);
}

function target(p, a) {
  if (a.selector) return p.locator(a.selector).first();
  if (a.text) return p.getByText(a.text, { exact: false }).first();
  throw new Error('Give a CSS selector or the visible text to find.');
}

export const browserActions = [
  {
    name: 'browser.open',
    label: 'Open web page',
    category: 'browser',
    description: 'Open a web page and return its title and visible text.',
    params: { url: { type: 'string', description: 'Web address', required: true } },
    risky: () => false,
    describe: (a) => `Open ${a.url}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      await p.goto(webUrl(a.url), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await p.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
      return { url: p.url(), title: await p.title(), text: await pageText(p, null, 6000) };
    },
  },
  {
    name: 'browser.read',
    label: 'Read page',
    category: 'browser',
    description: 'Read visible text from the open page, or from one element by CSS selector. Also lists links.',
    params: {
      selector: { type: 'string', description: 'Optional CSS selector' },
      links: { type: 'boolean', description: 'Include up to 40 links' },
    },
    risky: () => false,
    describe: (a) => `Read ${a.selector || 'the page'}`,
    async run(a, ctx) {
      const p = await page(ctx.userId);
      const out = { url: p.url(), title: await p.title(), text: await pageText(p, a.selector, 20000) };
      if (a.links) {
        out.links = await p.$$eval('a[href]', (as) =>
          as.slice(0, 40).map((x) => ({ text: x.innerText.trim().slice(0, 80), href: x.href }))
        );
      }
      return out;
    },
  },
  {
    name: 'browser.fill',
    label: 'Type into field',
    category: 'browser',
    description: 'Type text into an input on the open page (does not submit).',
    params: {
      selector: { type: 'string', description: 'CSS selector of the field', required: true },
      value: { type: 'string', description: 'Text to type', required: true },
    },
    risky: () => false,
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
    category: 'browser',
    description: 'Click an element on the open page, found by CSS selector or visible text. Clicking can submit or buy, so it asks first.',
    params: {
      selector: { type: 'string', description: 'CSS selector' },
      text: { type: 'string', description: 'Or: visible text of the element' },
    },
    risky: () => true,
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
    category: 'browser',
    description: 'Press a key (e.g. Enter) on the open page, optionally in one field. Can submit forms, so it asks first.',
    params: {
      key: { type: 'string', description: 'Key name, e.g. Enter, Tab, ArrowDown', required: true },
      selector: { type: 'string', description: 'Optional CSS selector to focus first' },
    },
    risky: () => true,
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
    name: 'browser.screenshot',
    label: 'Screenshot',
    category: 'browser',
    description: 'Take a screenshot of the open page.',
    params: {},
    risky: () => false,
    describe: () => 'Screenshot the page',
    async run(a, ctx) {
      const p = await page(ctx.userId);
      const buf = await p.screenshot({ type: 'jpeg', quality: 60 });
      return { url: p.url(), image: `data:image/jpeg;base64,${buf.toString('base64')}`, text: `Screenshot of ${p.url()}` };
    },
  },
];
