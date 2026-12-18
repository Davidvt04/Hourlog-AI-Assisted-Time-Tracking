import type { Entry } from './entries.ts';

export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h} h ${String(m).padStart(2, '0')} min (${(min / 60).toFixed(2)} h)`;
}

function group(entries: Entry[], key: (e: Entry) => string): [string, number][] {
  const totals = new Map<string, number>();
  for (const e of entries) totals.set(key(e), (totals.get(key(e)) ?? 0) + e.minutos);
  return [...totals].sort((a, b) => b[1] - a[1]);
}

const table = (title: string, rows: [string, number][]) =>
  [`### ${title}`, '', '| | Tiempo |', '| --- | --- |', ...rows.map(([k, v]) => `| ${k} | ${formatMinutes(v)} |`), ''].join('\n');

/** Informe en Markdown. Solo cuentan las entradas confirmadas. */
export function buildReport(byPerson: Record<string, Entry[]>): string {
  const all = Object.values(byPerson).flat();
  const confirmed = all.filter((e) => e.estado === 'confirmada');
  const pending = all.length - confirmed.length;
  const sum = (es: Entry[]) => es.reduce((a, e) => a + e.minutos, 0);

  const out = ['# Registro de horas', ''];
  out.push(`Total confirmado: **${formatMinutes(sum(confirmed))}**.`);
  const withAgent = sum(confirmed.filter((e) => e.con_agente === 'si'));
  out.push(`De ellas, con agente de IA: ${formatMinutes(withAgent)}.`, '');
  if (pending) out.push(`> Hay ${pending} entrada(s) en estado «propuesta» que no se cuentan hasta que se confirmen.`, '');

  const people = Object.entries(byPerson).map(([name, es]): [string, number] => [
    name,
    sum(es.filter((e) => e.estado === 'confirmada')),
  ]);
  out.push(table('Por persona', people));
  out.push(table('Por categoría', group(confirmed, (e) => e.categoria)));
  out.push(table('Por referencia', group(confirmed, (e) => e.referencia || '(sin referencia)')));
  out.push(table('Con agente de IA', group(confirmed, (e) => (e.con_agente === 'si' ? 'Con agente' : 'Sin agente'))));
  return out.join('\n');
}
