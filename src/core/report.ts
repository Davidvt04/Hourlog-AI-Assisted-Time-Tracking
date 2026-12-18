import { formatRow } from './csv.ts';
import { COLUMNS, type Entry } from './entries.ts';

export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h} h ${String(m).padStart(2, '0')} min (${(min / 60).toFixed(2)} h)`;
}

/** Short format for lists: "45 min" or "2 h 05 min". */
export function formatShort(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

/** Sums the minutes by key, largest first. */
export function groupMinutes(entries: Entry[], key: (e: Entry) => string): [string, number][] {
  const totals = new Map<string, number>();
  for (const e of entries) totals.set(key(e), (totals.get(key(e)) ?? 0) + e.minutes);
  return [...totals].sort((a, b) => b[1] - a[1]);
}

const pct = (part: number, total: number) => (total ? `${(Math.round((part / total) * 1000) / 10).toFixed(1)}%` : '–');
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ');

/** A report is a list of blocks; Markdown and PDF are two ways of drawing them. `**bold**` is allowed in text. */
export type Block =
  | { type: 'title'; text: string }
  | { type: 'meta'; text: string }
  | { type: 'text'; lines: string[] }
  | { type: 'note'; text: string }
  | { type: 'heading'; level: 2 | 3; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'bullets'; items: string[] };

const oneLine = (s: string) => s.replace(/\s+/g, ' ');

const table = (title: string, rows: [string, number][], total: number): Block[] => [
  { type: 'heading', level: 3, text: title },
  { type: 'table', headers: ['', 'Time', '%'], rows: rows.map(([k, v]) => [k, formatMinutes(v), pct(v, total)]) },
];

/** Monday (YYYY-MM-DD) of the week that contains the date. */
function weekStart(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(y, m - 1, d);
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** Rows are the values of `key` (largest first), columns are the people. Empty cells show a dash. */
function crossTable(title: string, byPerson: Record<string, Entry[]>, key: (e: Entry) => string): Block[] {
  const people = Object.keys(byPerson).filter((p) => byPerson[p].length);
  const keys = groupMinutes(Object.values(byPerson).flat(), key);
  const minutes = (p: string, k: string) => byPerson[p].filter((e) => key(e) === k).reduce((a, e) => a + e.minutes, 0);
  const show = (min: number) => (min ? formatShort(min) : '–');
  return [
    { type: 'heading', level: 3, text: title },
    {
      type: 'table',
      headers: ['', ...people, 'Total'],
      rows: keys.map(([k, total]) => [k, ...people.map((p) => show(minutes(p, k))), show(total)]),
    },
  ];
}

export interface ReportOptions {
  /** Only entries from this date on (YYYY-MM-DD, inclusive). */
  from?: string;
  /** Only entries up to this date (YYYY-MM-DD, inclusive). */
  to?: string;
  /** Project name for the heading. */
  project?: string;
  /** Generation time for the header. */
  now?: Date;
  /** Valid categories, to point out the ones with no hours. */
  categories?: string[];
  /** Adds the chronological list of the confirmed entries, with their descriptions. */
  detail?: boolean;
  /** A day with more hours than this (per person) is pointed out. Default 10. */
  maxDayHours?: number;
  /** Rows that were ignored because of errors (only the JSON report carries them; Markdown has its own section). */
  problems?: string[];
}

export type ReportFormat = 'md' | 'json' | 'csv';

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

type Pending = Entry & { person: string };

/** Keeps only the entries of the period. */
function inPeriod(byPersonAll: Record<string, Entry[]>, { from, to }: ReportOptions): Record<string, Entry[]> {
  const byPerson: Record<string, Entry[]> = {};
  for (const [name, es] of Object.entries(byPersonAll)) {
    byPerson[name] = es.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
  }
  return byPerson;
}

const sumMinutes = (es: Entry[]) => es.reduce((a, e) => a + e.minutes, 0);

/** Things worth a second look. Plain sentences, one per finding; empty if everything looks fine. */
function findWarnings(byPerson: Record<string, Entry[]>, options: ReportOptions): string[] {
  const out: string[] = [];
  const confirmed = Object.entries(byPerson).flatMap(([person, es]) =>
    es.filter((e) => e.status === 'confirmed').map((e): Pending => ({ person, ...e })),
  );

  const noRef = confirmed.filter((e) => !e.reference).length;
  if (noRef) out.push(`${noRef} confirmed entry(ies) have no reference.`);

  if (options.categories) {
    const used = new Set(confirmed.map((e) => e.category));
    const unused = options.categories.filter((c) => !used.has(c));
    if (unused.length) out.push(`Categories with no hours in this period: ${unused.join(', ')}.`);
  }

  const maxMin = (options.maxDayHours ?? 10) * 60;
  const perDay = new Map<string, number>();
  for (const e of confirmed) perDay.set(`${e.person}\t${e.date}`, (perDay.get(`${e.person}\t${e.date}`) ?? 0) + e.minutes);
  for (const [k, min] of [...perDay].sort()) {
    if (min > maxMin) {
      const [person, date] = k.split('\t');
      out.push(`${person} has ${formatShort(min)} on ${date}, more than ${options.maxDayHours ?? 10} h in one day.`);
    }
  }

  const overlaps: string[] = [];
  const groups = new Map<string, Pending[]>();
  for (const e of confirmed) {
    if (e.start && e.end && toMinutes(e.end) > toMinutes(e.start)) {
      const k = `${e.person}\t${e.date}`;
      groups.set(k, [...(groups.get(k) ?? []), e]);
    }
  }
  for (const [k, es] of [...groups].sort()) {
    es.sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
    let last = es[0];
    for (const e of es.slice(1)) {
      if (toMinutes(e.start) < toMinutes(last.end)) {
        const [person, date] = k.split('\t');
        overlaps.push(`${person}, ${date}: "${last.title}" (${last.start}-${last.end}) overlaps "${e.title}" (${e.start}-${e.end}).`);
      }
      if (toMinutes(e.end) > toMinutes(last.end)) last = e;
    }
  }
  out.push(...overlaps.slice(0, 10));
  if (overlaps.length > 10) out.push(`...and ${overlaps.length - 10} more overlaps.`);
  return out;
}

/** Report as JSON: the same figures as the Markdown one, plus every entry of the period (proposed ones included). */
export function buildReportJson(byPersonAll: Record<string, Entry[]>, options: ReportOptions = {}): string {
  const byPerson = inPeriod(byPersonAll, options);
  const entries = Object.entries(byPerson).flatMap(([person, es]) => es.map((e) => ({ person, ...e })));
  const confirmed = entries.filter((e) => e.status === 'confirmed');
  const totals = (key: (e: Entry) => string) => Object.fromEntries(groupMinutes(confirmed, key));
  return JSON.stringify(
    {
      project: options.project ?? null,
      generated_at: options.now ? options.now.toISOString() : null,
      from: options.from ?? null,
      to: options.to ?? null,
      total_minutes: sumMinutes(confirmed),
      with_agent_minutes: sumMinutes(confirmed.filter((e) => e.with_agent === 'yes')),
      by_person: Object.fromEntries(Object.entries(byPerson).map(([p, es]) => [p, sumMinutes(es.filter((e) => e.status === 'confirmed'))])),
      by_category: totals((e) => e.category),
      by_reference: totals((e) => e.reference || '(no reference)'),
      by_week: Object.fromEntries(groupMinutes(confirmed, (e) => weekStart(e.date)).sort((a, b) => a[0].localeCompare(b[0]))),
      warnings: findWarnings(byPerson, options),
      ignored_rows: options.problems ?? [],
      entries,
    },
    null,
    2,
  );
}

/** Every entry of the period as CSV, with the person in the first column and the status in the last one. */
export function buildReportCsv(byPersonAll: Record<string, Entry[]>, options: ReportOptions = {}): string {
  const byPerson = inPeriod(byPersonAll, options);
  const rows = Object.entries(byPerson).flatMap(([person, es]) =>
    es.map((e) => formatRow([person, ...COLUMNS.map((c) => String(e[c]))])),
  );
  return [formatRow(['person', ...COLUMNS]), ...rows].join('\n') + '\n';
}

const stamp = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Markdown rendering of the blocks. */
export function renderMarkdown(blocks: Block[]): string {
  const row = (cells: string[], f: (c: string) => string) => '|' + cells.map((c) => ` ${f(c)} `.replace('  ', ' ')).join('|') + '|';
  const lines = blocks.flatMap((b): string[] => {
    switch (b.type) {
      case 'title':
        return ['# ' + b.text, ''];
      case 'meta':
        return [`_${b.text}_`, ''];
      case 'text':
        return [...b.lines, ''];
      case 'note':
        return ['> ' + b.text, ''];
      case 'heading':
        return ['#'.repeat(b.level) + ' ' + b.text, ''];
      case 'table':
        return [row(b.headers, (c) => c), row(b.headers, () => '---'), ...b.rows.map((r) => row(r, cell)), ''];
      case 'bullets':
        return [...b.items.map((i) => '- ' + i), ''];
    }
  });
  return lines.join('\n');
}

/** Markdown report. Only confirmed entries count; the proposed ones are listed apart so they can be reviewed. */
export function buildReport(byPersonAll: Record<string, Entry[]>, options: ReportOptions = {}): string {
  return renderMarkdown(buildReportBlocks(byPersonAll, options));
}

/** The report as blocks, ready to be drawn as Markdown or PDF. */
export function buildReportBlocks(byPersonAll: Record<string, Entry[]>, options: ReportOptions = {}): Block[] {
  const { from, to } = options;
  const byPerson = inPeriod(byPersonAll, options);

  const all = Object.values(byPerson).flat();
  const confirmed = all.filter((e) => e.status === 'confirmed');
  const confirmedList = Object.entries(byPerson).flatMap(([person, es]) =>
    es.filter((e) => e.status === 'confirmed').map((e) => ({ person, ...e })),
  );
  const pending = Object.entries(byPerson).flatMap(([person, es]) =>
    es.filter((e) => e.status !== 'confirmed').map((e) => ({ person, ...e })),
  );
  const sum = sumMinutes;
  const total = sum(confirmed);

  const out: Block[] = [{ type: 'title', text: options.project ? `Hours log: ${options.project}` : 'Hours log' }];

  const dates = confirmed.map((e) => e.date).sort();
  const period =
    from || to
      ? `${from ?? 'start'} to ${to ?? 'today'}`
      : dates.length
        ? `${dates[0]} to ${dates[dates.length - 1]}`
        : 'no confirmed entries';
  const meta = [`Period: ${period}`];
  if (dates.length) meta.push(`${new Set(dates).size} day(s) with activity`);
  if (options.now) meta.push(`generated on ${stamp(options.now)}`);
  out.push({ type: 'meta', text: meta.join(' · ') });

  const withAgent = sum(confirmed.filter((e) => e.with_agent === 'yes'));
  out.push({
    type: 'text',
    lines: [
      `Total confirmed: **${formatMinutes(total)}**.`,
      `Of which with an AI agent: ${formatMinutes(withAgent)} (${pct(withAgent, total)}).`,
    ],
  });
  if (pending.length) {
    out.push({ type: 'note', text: `${pending.length} entry(ies) with status "proposed" are not counted until they are confirmed.` });
  }

  const people = Object.entries(byPerson).map(([name, es]): [string, number] => [
    name,
    sum(es.filter((e) => e.status === 'confirmed')),
  ]);
  out.push(...table('By person', people, total));
  out.push(...table('By category', groupMinutes(confirmed, (e) => e.category), total));
  out.push(...table('By reference', groupMinutes(confirmed, (e) => e.reference || '(no reference)'), total));
  out.push(...table('With AI agent', groupMinutes(confirmed, (e) => (e.with_agent === 'yes' ? 'With agent' : 'Without agent')), total));

  const weeks = groupMinutes(confirmed, (e) => weekStart(e.date)).sort((a, b) => a[0].localeCompare(b[0]));
  if (weeks.length) out.push(...table('By week (starting Monday)', weeks, total));

  // With a single person these would repeat the tables above.
  const confirmedByPerson: Record<string, Entry[]> = {};
  for (const [name, es] of Object.entries(byPerson)) confirmedByPerson[name] = es.filter((e) => e.status === 'confirmed');
  if (Object.values(confirmedByPerson).filter((es) => es.length).length > 1) {
    out.push(...crossTable('Category by person', confirmedByPerson, (e) => e.category));
    out.push(...crossTable('Reference by person', confirmedByPerson, (e) => e.reference || '(no reference)'));
    out.push(
      { type: 'heading', level: 3, text: 'AI agent by person' },
      {
        type: 'table',
        headers: ['Person', 'With agent', 'Without agent', '% with agent'],
        rows: Object.entries(confirmedByPerson)
          .filter(([, es]) => es.length)
          .map(([name, es]) => {
            const yes = sum(es.filter((e) => e.with_agent === 'yes'));
            return [name, formatShort(yes), formatShort(sum(es) - yes), pct(yes, sum(es))];
          }),
      },
    );
  }

  const warnings = findWarnings(byPerson, options);
  if (warnings.length) out.push({ type: 'heading', level: 3, text: 'To review' }, { type: 'bullets', items: warnings });

  if (confirmed.length > 1) {
    const longest = [...confirmedList].sort((a, b) => b.minutes - a.minutes || a.date.localeCompare(b.date)).slice(0, 5);
    out.push(
      {
        type: 'heading',
        level: 3,
        text: `Longest entries (average: ${formatShort(Math.round(total / confirmed.length))} over ${confirmed.length} entries)`,
      },
      {
        type: 'table',
        headers: ['Person', 'Date', 'Title', 'Time'],
        rows: longest.map((e) => [e.person, e.date, e.title, formatShort(e.minutes)]),
      },
    );
  }

  if (pending.length) {
    out.push(
      { type: 'heading', level: 3, text: 'Pending confirmation' },
      {
        type: 'table',
        headers: ['Person', 'Date', 'Title', 'Reference', 'Time'],
        rows: pending
          .sort((a, b) => a.date.localeCompare(b.date) || a.person.localeCompare(b.person))
          .map((e) => [e.person, e.date, e.title, e.reference || '–', formatShort(e.minutes)]),
      },
    );
  }
  if (options.detail && confirmed.length) {
    const rows = [...confirmedList].sort(
      (a, b) => a.date.localeCompare(b.date) || a.person.localeCompare(b.person) || a.start.localeCompare(b.start),
    );
    out.push({ type: 'heading', level: 2, text: 'Detail of the entries' }, {
      type: 'bullets',
      items: rows.map((e) => {
        const meta = [e.date, e.person, formatShort(e.minutes), e.category, e.reference].filter(Boolean).join(' · ');
        return `${meta}: **${oneLine(e.title)}**${e.description ? ` — ${oneLine(e.description)}` : ''}`;
      }),
    });
  }
  return out;
}
