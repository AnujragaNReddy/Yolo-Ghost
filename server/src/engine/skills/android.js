import fs from 'node:fs/promises';
import path from 'node:path';
import { safePath } from './files.js';
import { runCommand } from './dev.js';

// Android development skill: build, test, install and read logs, on top of
// the project's own Gradle wrapper and adb.

const isWin = process.platform === 'win32';
const tail = (s, n = 5000) => (s.length > n ? `…${s.slice(-n)}` : s);

function adb() {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  return home ? `"${path.join(home, 'platform-tools', isWin ? 'adb.exe' : 'adb')}"` : 'adb';
}

async function project(userId, folder) {
  const dir = await safePath(userId, folder);
  const wrapper = path.join(dir, isWin ? 'gradlew.bat' : 'gradlew');
  try {
    await fs.access(wrapper);
  } catch {
    throw new Error(`${dir} has no Gradle wrapper (${path.basename(wrapper)}). Point at the Android project's root folder.`);
  }
  return { dir, gradle: isWin ? 'gradlew.bat' : './gradlew' };
}

async function findApks(dir) {
  const out = [];
  async function walk(d, depth) {
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 8 && !['intermediates', 'tmp', 'generated'].includes(e.name)) await walk(p, depth + 1);
      else if (e.name.endsWith('.apk')) out.push(p);
    }
  }
  await walk(path.join(dir, 'app', 'build', 'outputs'), 0);
  return out;
}

function testSummary(output) {
  const failed = [...output.matchAll(/^(\S+) > (.+) FAILED$/gm)].map((m) => `${m[1]} > ${m[2]}`);
  const counts = output.match(/(\d+) tests? completed(?:, (\d+) failed)?/);
  return { failed, total: counts ? Number(counts[1]) : null, failures: counts?.[2] ? Number(counts[2]) : failed.length };
}

export const androidActions = [
  {
    name: 'android.build',
    label: 'Build APK',
    icon: 'Hammer',
    description: 'Build a debug APK of an Android project with its Gradle wrapper.',
    params: {
      folder: { type: 'string', description: 'Android project root folder', required: true },
      task: { type: 'string', description: 'Gradle task (default assembleDebug)' },
    },
    effect: 'reversible',
    describe: (a) => `Build ${a.task || 'assembleDebug'} in ${a.folder}`,
    async run(a, ctx) {
      const { dir, gradle } = await project(ctx.userId, a.folder);
      const task = /^[\w:-]+$/.test(a.task || '') ? a.task : 'assembleDebug';
      const { code, output } = await runCommand(`${gradle} ${task} --console=plain`, { cwd: dir, timeout: 1800, signal: ctx.signal });
      const apks = code === 0 ? await findApks(dir) : [];
      const errors = output.split('\n').filter((l) => /^e: |error:|FAILURE:|What went wrong/i.test(l)).slice(0, 30);
      return { ok: code === 0, exitCode: code, apks, errors, text: code === 0 ? `Build succeeded.\n${apks.join('\n')}` : `Build failed (exit ${code}).\n${errors.join('\n')}\n\n${tail(output, 4000)}` };
    },
  },
  {
    name: 'android.test',
    label: 'Run Android unit tests',
    icon: 'FlaskConical',
    description: 'Run the unit tests of an Android project (testDebugUnitTest) and report failures.',
    params: { folder: { type: 'string', description: 'Android project root folder', required: true } },
    effect: 'reversible',
    describe: (a) => `Run unit tests in ${a.folder}`,
    async run(a, ctx) {
      const { dir, gradle } = await project(ctx.userId, a.folder);
      const { code, output } = await runCommand(`${gradle} testDebugUnitTest --console=plain`, { cwd: dir, timeout: 1800, signal: ctx.signal });
      const s = testSummary(output);
      return { ok: code === 0, exitCode: code, ...s, text: code === 0 ? `All unit tests passed${s.total ? ` (${s.total})` : ''}.` : `Tests failed (exit ${code}). ${s.failures || ''} failing:\n${s.failed.join('\n')}\n\n${tail(output, 4000)}` };
    },
  },
  {
    name: 'android.devices',
    label: 'List Android devices',
    icon: 'Smartphone',
    description: 'List phones and emulators connected over adb.',
    params: {},
    effect: 'read',
    describe: () => 'List adb devices',
    async run(a, ctx) {
      const { output } = await runCommand(`${adb()} devices -l`, { timeout: 30, signal: ctx.signal });
      const devices = output.split('\n').slice(1).map((l) => l.trim()).filter((l) => l && !l.startsWith('*'));
      return { devices, text: devices.join('\n') || 'No devices connected.' };
    },
  },
  {
    name: 'android.install',
    label: 'Install APK on device',
    icon: 'MonitorSmartphone',
    description: 'Install an APK on a connected phone or emulator. Always asks first.',
    params: {
      apk: { type: 'string', description: 'Path to the .apk', required: true },
      device: { type: 'string', description: 'Device serial (blank = the only one connected)' },
    },
    effect: 'consequential',
    describe: (a) => `Install ${path.basename(String(a.apk || ''))} on ${a.device || 'the connected device'}`,
    async run(a, ctx) {
      const apk = await safePath(ctx.userId, a.apk);
      const serial = /^[\w.:-]+$/.test(a.device || '') ? ` -s ${a.device}` : '';
      const { code, output } = await runCommand(`${adb()}${serial} install -r "${apk}"`, { timeout: 300, signal: ctx.signal });
      return { ok: code === 0 && /Success/.test(output), text: tail(output, 2000) };
    },
  },
  {
    name: 'android.logcat',
    label: 'Read logcat',
    icon: 'ScrollText',
    description: 'Read recent device logs, optionally only lines containing some text (a tag, package or "Exception").',
    params: {
      filter: { type: 'string', description: 'Only lines containing this' },
      lines: { type: 'number', description: 'How many recent lines (default 300)' },
    },
    effect: 'read',
    describe: (a) => `Read logcat${a.filter ? ` for "${a.filter}"` : ''}`,
    async run(a, ctx) {
      const n = Math.min(5000, Number(a.lines) || 300);
      const { output } = await runCommand(`${adb()} logcat -d -t ${n}`, { timeout: 60, signal: ctx.signal });
      const lines = output.split('\n').filter((l) => !a.filter || l.toLowerCase().includes(String(a.filter).toLowerCase()));
      return { text: tail(lines.join('\n'), 8000) || 'No matching log lines.' };
    },
  },
];
