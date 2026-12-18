import type { Entry } from './entries.ts';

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

const table = (title: string, rows: [string, number][]) =>
  [`### ${title}`, '', '| | Time |', '| --- | --- |', ...rows.map(([k, v]) => `| ${k} | ${formatMinutes(v)} |`), ''].join('\n');

/** Markdown report. Only confirmed entries count. */
export function buildReport(byPerson: Record<string, Entry[]>): string {
  const all = Object.values(byPerson).flat();
  const confirmed = all.filter((e) => e.status === 'confirmed');
  const pending = all.length - confirmed.length;
  const sum = (es: Entry[]) => es.reduce((a, e) => a + e.minutes, 0);

  const out = ['# Hours log', ''];
  out.push(`Total confirmed: **${formatMinutes(sum(confirmed))}**.`);
  const withAgent = sum(confirmed.filter((e) => e.with_agent === 'yes'));
  out.push(`Of which with an AI agent: ${formatMinutes(withAgent)}.`, '');
  if (pending) out.push(`> ${pending} entry(ies) with status "proposed" are not counted until they are confirmed.`, '');

  const people = Object.entries(byPerson).map(([name, es]): [string, number] => [
    name,
    sum(es.filter((e) => e.status === 'confirmed')),
  ]);
  out.push(table('By person', people));
  out.push(table('By category', groupMinutes(confirmed, (e) => e.category)));
  out.push(table('By reference', groupMinutes(confirmed, (e) => e.reference || '(no reference)')));
  out.push(table('With AI agent', groupMinutes(confirmed, (e) => (e.with_agent === 'yes' ? 'With agent' : 'Without agent'))));
  return out.join('\n');
}
