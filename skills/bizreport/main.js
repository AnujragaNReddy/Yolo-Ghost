// Business reporting — an example Ghost skill.
//
// A skill exports `actions`: one async function per action named in
// skill.json. Each gets the arguments and a `ghost` object, the only way to
// reach the outside world. The skill runs in a sandboxed process: it can read
// its own folder and nothing else; files, AI and tasks go through `ghost`,
// limited to the permissions declared in skill.json.

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  const [header = [], ...body] = rows;
  const cols = header.map((h) => h.trim());
  return { cols, records: body.map((r) => Object.fromEntries(cols.map((c, i) => [c, (r[i] ?? '').trim()]))) };
}

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[₹$€£,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
  return Number.isFinite(n) ? n : null;
};
const money = (n) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const find = (cols, wanted, re) => (wanted && cols.find((c) => c.toLowerCase() === String(wanted).toLowerCase())) || cols.find((c) => re.test(c));

async function load(ghost, a) {
  const { cols, records } = parseCsv(await ghost.files.read(a.file));
  if (!records.length) throw new Error('The CSV has no rows.');
  const amountCol = find(cols, a.amountColumn, /amount|total|revenue|sales|value|price|cost|expense/i);
  if (!amountCol) throw new Error(`Could not find an amount column. Columns are: ${cols.join(', ')}. Say which with amountColumn.`);
  const rows = records.map((r) => ({ ...r, _amount: num(r[amountCol]) })).filter((r) => r._amount != null);
  return { cols, rows, amountCol, skipped: records.length - rows.length };
}

function kpis(rows) {
  const total = rows.reduce((s, r) => s + r._amount, 0);
  const sorted = [...rows].sort((x, y) => y._amount - x._amount);
  return { count: rows.length, total, average: total / rows.length, best: sorted[0], worst: sorted.at(-1) };
}

function breakdown(rows, col) {
  const m = new Map();
  for (const r of rows) {
    const k = r[col] || '(blank)';
    const g = m.get(k) || { key: k, total: 0, count: 0 };
    g.total += r._amount;
    g.count += 1;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

function monthly(rows, dateCol) {
  const m = new Map();
  for (const r of rows) {
    const d = new Date(r[dateCol]);
    if (Number.isNaN(d.getTime())) continue;
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    m.set(k, (m.get(k) || 0) + r._amount);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export const actions = {
  async 'bizreport.kpis'(a, ghost) {
    const { rows, amountCol, skipped } = await load(ghost, a);
    const k = kpis(rows);
    return {
      ...k,
      best: k.best?._amount,
      worst: k.worst?._amount,
      text: `${k.count} rows${skipped ? ` (${skipped} skipped)` : ''}; ${amountCol} total ${money(k.total)}, average ${money(k.average)}, highest ${money(k.best._amount)}, lowest ${money(k.worst._amount)}.`,
    };
  },

  async 'bizreport.sales_summary'(a, ghost) {
    const { cols, rows, amountCol, skipped } = await load(ghost, a);
    const k = kpis(rows);
    const groupCol = find(cols, a.groupBy, /product|item|category|region|city|customer|channel/i);
    const dateCol = find(cols, null, /date|month|day|time/i);
    const groups = groupCol ? breakdown(rows, groupCol) : [];
    const months = dateCol ? monthly(rows, dateCol) : [];

    const lines = [
      `# Sales report — ${a.file.split(/[\\/]/).pop()}`,
      '',
      `*${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })} · ${k.count} rows${skipped ? ` · ${skipped} rows without an amount skipped` : ''}*`,
      '',
      '## Headline',
      '',
      `| Total ${amountCol} | Rows | Average | Highest | Lowest |`,
      '| ---: | ---: | ---: | ---: | ---: |',
      `| ${money(k.total)} | ${k.count} | ${money(k.average)} | ${money(k.best._amount)} | ${money(k.worst._amount)} |`,
    ];
    if (groups.length) {
      lines.push('', `## By ${groupCol}`, '', `| ${groupCol} | Total | Share | Rows |`, '| --- | ---: | ---: | ---: |');
      for (const g of groups.slice(0, 15)) lines.push(`| ${g.key} | ${money(g.total)} | ${((g.total / k.total) * 100).toFixed(1)}% | ${g.count} |`);
      if (groups.length > 15) lines.push(`| …${groups.length - 15} more | | | |`);
    }
    if (months.length > 1) {
      lines.push('', '## By month', '', '| Month | Total | Change |', '| --- | ---: | ---: |');
      months.forEach(([m, v], i) => {
        const prev = i ? months[i - 1][1] : null;
        lines.push(`| ${m} | ${money(v)} | ${prev ? `${(((v - prev) / Math.abs(prev)) * 100).toFixed(1)}%` : '—'} |`);
      });
    }

    let insights = '';
    if (a.insights === true || a.insights === 'true') {
      insights = await ghost.ai(`You are a business analyst. From this report, write exactly 3 short, specific insights (one line each, starting with "- "). Use only these numbers.\n\n${lines.join('\n')}`);
      lines.push('', '## Insights', '', insights.trim());
    }

    const output = a.output || a.file.replace(/\.csv$/i, '') + '-report.md';
    const saved = await ghost.files.write(output, lines.join('\n') + '\n');
    const top = groups[0];
    const headline = `Total ${money(k.total)} from ${k.count} sales${top ? `; top ${groupCol}: ${top.key} (${((top.total / k.total) * 100).toFixed(0)}%)` : ''}.`;
    return { saved, headline, total: k.total, count: k.count, groups: groups.slice(0, 15), months, text: `${headline}\nReport saved to ${saved}.${insights ? `\n\n${insights.trim()}` : ''}` };
  },
};
