import type { Entry } from './entries.ts';
import { groupMinutes } from './report.ts';

export interface Stats {
  today: number;
  week: number; // Monday to Sunday
  month: number;
  total: number;
  withAgent: number;
  pending: number; // unconfirmed proposals (they do not count)
  byCategory: [string, number][];
  byReference: [string, number][];
}

const pad = (n: number) => String(n).padStart(2, '0');
export const dateString = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Statistics of the confirmed entries. `now` can be fixed to test them. */
export function buildStats(entries: Entry[], now: Date = new Date()): Stats {
  const confirmed = entries.filter((e) => e.status === 'confirmed');
  const sum = (es: Entry[]) => es.reduce((a, e) => a + e.minutes, 0);

  const sinceMonday = (now.getDay() + 6) % 7;
  const monday = dateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday));
  const sunday = dateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday + 6));
  const today = dateString(now);
  const month = today.slice(0, 7);

  return {
    today: sum(confirmed.filter((e) => e.date === today)),
    week: sum(confirmed.filter((e) => e.date >= monday && e.date <= sunday)),
    month: sum(confirmed.filter((e) => e.date.startsWith(month))),
    total: sum(confirmed),
    withAgent: sum(confirmed.filter((e) => e.with_agent === 'yes')),
    pending: entries.length - confirmed.length,
    byCategory: groupMinutes(confirmed, (e) => e.category),
    byReference: groupMinutes(confirmed, (e) => e.reference || '(no reference)'),
  };
}

export interface TeamStats extends Stats {
  byPerson: [string, number][]; // confirmed minutes per person, largest first (includes people with 0)
}

/** Statistics of all people together, with the breakdown per person. */
export function buildTeamStats(byPerson: Record<string, Entry[]>, now: Date = new Date()): TeamStats {
  const people = Object.entries(byPerson)
    .map(([name, es]): [string, number] => [
      name,
      es.filter((e) => e.status === 'confirmed').reduce((a, e) => a + e.minutes, 0),
    ])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { ...buildStats(Object.values(byPerson).flat(), now), byPerson: people };
}
