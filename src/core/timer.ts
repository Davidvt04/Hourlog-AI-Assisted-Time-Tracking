import * as fs from 'node:fs';
import * as path from 'node:path';

/** The timer lives in a file (not in VS Code state) so the agents' CLI can see it too. */
export const TIMER_FILE = path.join('.hourlog', 'timer.json');

export interface TimerState {
  start: number; // epoch ms
}

const pad = (n: number) => String(n).padStart(2, '0');
const dateOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const timerPath = (root: string) => path.join(root, TIMER_FILE);

/** Returns the running timer, or undefined if there is none (or the file is not valid). */
export function readTimer(root: string): TimerState | undefined {
  try {
    const data = JSON.parse(fs.readFileSync(timerPath(root), 'utf8'));
    return Number.isFinite(data?.start) ? { start: data.start } : undefined;
  } catch {
    return undefined;
  }
}

export function writeTimer(root: string, state: TimerState): void {
  const file = timerPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state) + '\n', 'utf8');
}

export function clearTimer(root: string): void {
  fs.rmSync(timerPath(root), { force: true });
}

/** Date, start and end time, and minutes (at least 1) of a timer that started at `start` and ends at `now`. */
export function elapsedFields(start: number, now: number = Date.now()) {
  return {
    date: dateOf(new Date(start)),
    start: timeOf(new Date(start)),
    end: timeOf(new Date(now)),
    minutes: Math.max(1, Math.round((now - start) / 60000)),
  };
}
