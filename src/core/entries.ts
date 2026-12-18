import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatRow, parseCsv } from './csv.ts';

export const COLUMNS = [
  'fecha',
  'minutos',
  'inicio',
  'fin',
  'titulo',
  'descripcion',
  'referencia',
  'categoria',
  'con_agente',
  'estado',
] as const;

export const DEFAULT_CATEGORIES = ['código', 'documentación', 'reunión', 'revisión', 'presentación', 'otra'];

export type Estado = 'propuesta' | 'confirmada';

export interface Entry {
  fecha: string; // YYYY-MM-DD
  minutos: number;
  inicio: string; // HH:MM o vacío
  fin: string; // HH:MM o vacío
  titulo: string;
  descripcion: string;
  referencia: string;
  categoria: string;
  con_agente: 'si' | 'no';
  estado: Estado;
}

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

/** Devuelve la categoría canónica aunque venga sin tildes o en otra capitalización. */
export function normalizeCategory(value: string, categories: string[]): string | undefined {
  return categories.find((c) => plain(c) === plain(value));
}

/** Fecha AAAA-MM-DD que existe de verdad en el calendario (rechaza 2026-02-31). */
export function isValidDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

export function validateEntry(e: Entry, categories: string[]): string[] {
  const errors: string[] = [];
  if (!isValidDate(e.fecha)) {
    errors.push(`fecha inválida "${e.fecha}" (formato AAAA-MM-DD)`);
  }
  if (!Number.isInteger(e.minutos) || e.minutos < 1 || e.minutos > 1440) {
    errors.push(`minutos inválidos "${e.minutos}" (entero entre 1 y 1440)`);
  }
  for (const [name, value] of [['inicio', e.inicio], ['fin', e.fin]] as const) {
    if (value !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
      errors.push(`${name} inválido "${value}" (formato HH:MM)`);
    }
  }
  if (!e.titulo.trim()) errors.push('titulo vacío');
  if (!e.descripcion.trim()) errors.push('descripcion vacía');
  if (!categories.includes(e.categoria)) {
    errors.push(`categoria "${e.categoria}" no válida; usa una de: ${categories.join(', ')}`);
  }
  if (e.con_agente !== 'si' && e.con_agente !== 'no') errors.push(`con_agente debe ser si o no`);
  if (e.estado !== 'propuesta' && e.estado !== 'confirmada') errors.push(`estado debe ser propuesta o confirmada`);
  return errors;
}

function fromFields(fields: string[], header: string[], categories: string[]): Entry {
  const get = (name: string) => (fields[header.indexOf(name)] ?? '').trim();
  const agente = plain(get('con_agente'));
  return {
    fecha: get('fecha'),
    minutos: Number(get('minutos')),
    inicio: get('inicio'),
    fin: get('fin'),
    titulo: get('titulo'),
    descripcion: get('descripcion'),
    referencia: get('referencia'),
    categoria: normalizeCategory(get('categoria'), categories) ?? get('categoria'),
    con_agente: (agente === 'si' || agente === 'no' ? agente : get('con_agente')) as Entry['con_agente'],
    estado: plain(get('estado')) as Estado,
  };
}

function toFields(e: Entry): string[] {
  return [
    e.fecha,
    String(e.minutos),
    e.inicio,
    e.fin,
    e.titulo,
    e.descripcion,
    e.referencia,
    e.categoria,
    e.con_agente,
    e.estado,
  ];
}

export interface ReadResult {
  entries: Entry[];
  errors: string[];
}

export function parseEntries(text: string, categories: string[]): ReadResult {
  const rows = parseCsv(text);
  if (rows.length === 0) return { entries: [], errors: [] };
  const header = rows[0].map((h) => h.trim());
  const missing = COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) return { entries: [], errors: [`cabecera: faltan columnas ${missing.join(', ')}`] };
  const entries: Entry[] = [];
  const errors: string[] = [];
  rows.slice(1).forEach((fields, i) => {
    const entry = fromFields(fields, header, categories);
    const errs = validateEntry(entry, categories);
    if (errs.length) errors.push(`fila ${i + 2}: ${errs.join('; ')}`);
    else entries.push(entry);
  });
  return { entries, errors };
}

export function readEntries(file: string, categories: string[]): ReadResult {
  if (!fs.existsSync(file)) return { entries: [], errors: [] };
  return parseEntries(fs.readFileSync(file, 'utf8'), categories);
}

/** Los CSV de horas de una carpeta (uno por persona). Devuelve rutas absolutas, ordenadas por nombre. */
export function listCsvFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.csv'))
    .sort()
    .map((f) => path.join(dir, f));
}

/** Recorta los textos y lleva la categoría a su nombre canónico. Lanza un error si la entrada no es válida. */
function cleanEntry(entry: Entry, categories: string[]): Entry {
  const clean: Entry = {
    ...entry,
    titulo: entry.titulo.trim(),
    descripcion: entry.descripcion.trim(),
    referencia: entry.referencia.trim(),
    categoria: normalizeCategory(entry.categoria, categories) ?? entry.categoria,
  };
  const errors = validateEntry(clean, categories);
  if (errors.length) throw new Error(errors.join('\n'));
  return clean;
}

/** Añade una fila al final del archivo sin reescribirlo. Lanza un error si la entrada o el archivo no son válidos. */
export function appendEntry(file: string, entry: Entry, categories: string[]): Entry {
  const clean = cleanEntry(entry, categories);

  const header = formatRow(COLUMNS) + '\n';
  let prefix = '';
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    prefix = header;
  } else {
    const text = fs.readFileSync(file, 'utf8');
    const firstRow = parseCsv(text)[0]?.map((h) => h.trim()) ?? [];
    if (COLUMNS.some((c) => !firstRow.includes(c))) {
      throw new Error(`${file} no tiene la cabecera de Hourlog; no se ha modificado.`);
    }
    if (!text.endsWith('\n')) prefix = '\n';
  }
  fs.appendFileSync(file, prefix + formatRow(toFields(clean)) + '\n', 'utf8');
  return clean;
}

/**
 * Reescribe el archivo aplicando `fn` a cada entrada: devolver una entrada la sustituye,
 * `null` la elimina y `undefined` la deja igual. Se niega a tocar archivos con filas inválidas.
 */
export function updateEntries(
  file: string,
  categories: string[],
  fn: (entry: Entry, index: number) => Entry | null | undefined,
): number {
  const { entries, errors } = readEntries(file, categories);
  if (errors.length) throw new Error(`El archivo tiene errores; corrígelos antes de modificarlo:\n${errors.join('\n')}`);
  let changed = 0;
  const next: Entry[] = [];
  entries.forEach((e, i) => {
    const r = fn(e, i);
    if (r === undefined) next.push(e);
    else {
      changed++;
      if (r !== null) next.push(r);
    }
  });
  if (changed === 0) return 0;
  const text = [formatRow(COLUMNS), ...next.map((e) => formatRow(toFields(e)))].join('\n') + '\n';
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  return changed;
}

/** Cambia la categoría `from` por `to` en todas las filas del archivo. `categories` es la lista con la que se leen (la anterior al cambio). */
export function reassignCategory(file: string, categories: string[], from: string, to: string): number {
  if (!fs.existsSync(file)) return 0;
  return updateEntries(file, categories, (e) => (e.categoria === from ? { ...e, categoria: to } : undefined));
}

/**
 * Sustituye (o elimina, si `next` es null) la entrada que está en la posición `index`, siempre que siga siendo
 * `expected`. Se identifica por posición y contenido: dos filas idénticas son legítimas, y si el archivo cambió
 * desde que se mostró la entrada, no se toca nada. Devuelve false si la entrada ya no está ahí.
 * Lanza un error si `next` no es válida o el archivo tiene filas inválidas; en ambos casos no se modifica.
 */
export function updateEntryAt(
  file: string,
  categories: string[],
  index: number,
  expected: Entry,
  next: Entry | null,
): boolean {
  const replacement = next === null ? null : cleanEntry(next, categories);
  const key = JSON.stringify(expected);
  return (
    updateEntries(file, categories, (e, i) => (i === index && JSON.stringify(e) === key ? replacement : undefined)) > 0
  );
}
