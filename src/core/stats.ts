import type { Entry } from './entries.ts';
import { groupMinutes } from './report.ts';

export interface Stats {
  today: number;
  week: number; // de lunes a domingo
  month: number;
  total: number;
  withAgent: number;
  pending: number; // propuestas sin confirmar (no cuentan)
  byCategory: [string, number][];
  byReference: [string, number][];
}

const pad = (n: number) => String(n).padStart(2, '0');
export const dateString = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Estadísticas de las entradas confirmadas. `now` se puede fijar para probarlas. */
export function buildStats(entries: Entry[], now: Date = new Date()): Stats {
  const confirmed = entries.filter((e) => e.estado === 'confirmada');
  const sum = (es: Entry[]) => es.reduce((a, e) => a + e.minutos, 0);

  const sinceMonday = (now.getDay() + 6) % 7;
  const monday = dateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday));
  const sunday = dateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday + 6));
  const today = dateString(now);
  const month = today.slice(0, 7);

  return {
    today: sum(confirmed.filter((e) => e.fecha === today)),
    week: sum(confirmed.filter((e) => e.fecha >= monday && e.fecha <= sunday)),
    month: sum(confirmed.filter((e) => e.fecha.startsWith(month))),
    total: sum(confirmed),
    withAgent: sum(confirmed.filter((e) => e.con_agente === 'si')),
    pending: entries.length - confirmed.length,
    byCategory: groupMinutes(confirmed, (e) => e.categoria),
    byReference: groupMinutes(confirmed, (e) => e.referencia || '(sin referencia)'),
  };
}

export interface TeamStats extends Stats {
  byPerson: [string, number][]; // minutos confirmados por persona, de mayor a menor (incluye a quien tiene 0)
}

/** Estadísticas de todas las personas juntas, con el desglose por persona. */
export function buildTeamStats(byPerson: Record<string, Entry[]>, now: Date = new Date()): TeamStats {
  const people = Object.entries(byPerson)
    .map(([name, es]): [string, number] => [
      name,
      es.filter((e) => e.estado === 'confirmada').reduce((a, e) => a + e.minutos, 0),
    ])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { ...buildStats(Object.values(byPerson).flat(), now), byPerson: people };
}
