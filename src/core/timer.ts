import * as fs from 'node:fs';
import * as path from 'node:path';

/** El cronómetro vive en un archivo (no en el estado de VS Code) para que el CLI de los agentes también lo vea. */
export const TIMER_FILE = path.join('.hourlog', 'timer.json');

export interface TimerState {
  start: number; // epoch ms
}

const pad = (n: number) => String(n).padStart(2, '0');
const dateOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const timerPath = (root: string) => path.join(root, TIMER_FILE);

/** Devuelve el cronómetro en marcha, o undefined si no hay (o el archivo no es válido). */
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

/** Fecha, hora de inicio y fin, y minutos (mínimo 1) de un cronómetro que empezó en `start` y termina en `now`. */
export function elapsedFields(start: number, now: number = Date.now()) {
  return {
    fecha: dateOf(new Date(start)),
    inicio: timeOf(new Date(start)),
    fin: timeOf(new Date(now)),
    minutos: Math.max(1, Math.round((now - start) / 60000)),
  };
}
