// {{path.to.value}} placeholders, filled from a run's context:
//   trigger.*      what started the run (shared text, notification, file...)
//   nodes.<id>.*   the output of an earlier step
//   last.*         the output of the step just before
// Lookups only; nothing is evaluated, so a shared text cannot run code.

const PLACEHOLDER = /\{\{\s*([\w.\-[\]]+)\s*\}\}/g;

export function lookup(ctx, path) {
  return path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .reduce((v, key) => (v == null ? undefined : v[key]), ctx);
}

const show = (v) => {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && typeof v.text === 'string') return v.text;
  return JSON.stringify(v);
};

/** Fills a string. A string that is exactly one placeholder keeps its value's type. */
export function fill(value, ctx) {
  if (typeof value !== 'string') return value;
  const whole = value.match(/^\{\{\s*([\w.\-[\]]+)\s*\}\}$/);
  if (whole) {
    const v = lookup(ctx, whole[1]);
    return v === undefined ? '' : v;
  }
  return value.replace(PLACEHOLDER, (_, p) => show(lookup(ctx, p)));
}

export function fillAll(config, ctx) {
  return Object.fromEntries(Object.entries(config || {}).map(([k, v]) => [k, fill(v, ctx)]));
}
