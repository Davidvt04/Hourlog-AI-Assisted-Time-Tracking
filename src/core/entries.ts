import * as fs from 'node:fs';
import * as path from 'node:path';
import { formatRow, parseCsv } from './csv.ts';
import { withFileLock } from './lock.ts';

export const COLUMNS = [
  'date',
  'minutes',
  'start',
  'end',
  'title',
  'description',
  'reference',
  'category',
  'with_agent',
  'status',
] as const;

export const DEFAULT_CATEGORIES = ['code', 'documentation', 'meeting', 'review', 'presentation', 'other'];

export type Status = 'proposed' | 'confirmed';

export interface Entry {
  date: string; // YYYY-MM-DD
  minutes: number;
  start: string; // HH:MM or empty
  end: string; // HH:MM or empty
  title: string;
  description: string;
  reference: string;
  category: string;
  with_agent: 'yes' | 'no';
  status: Status;
}

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

/** Returns the canonical category even if it comes without accents or with other capitalization. */
export function normalizeCategory(value: string, categories: string[]): string | undefined {
  return categories.find((c) => plain(c) === plain(value));
}

/** A YYYY-MM-DD date that really exists in the calendar (rejects 2026-02-31). */
export function isValidDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

export function validateEntry(e: Entry, categories: string[]): string[] {
  const errors: string[] = [];
  if (!isValidDate(e.date)) {
    errors.push(`invalid date "${e.date}" (format YYYY-MM-DD)`);
  }
  if (!Number.isInteger(e.minutes) || e.minutes < 1 || e.minutes > 1440) {
    errors.push(`invalid minutes "${e.minutes}" (integer between 1 and 1440)`);
  }
  for (const [name, value] of [['start', e.start], ['end', e.end]] as const) {
    if (value !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
      errors.push(`invalid ${name} "${value}" (format HH:MM)`);
    }
  }
  if (!e.title.trim()) errors.push('title is empty');
  if (!e.description.trim()) errors.push('description is empty');
  if (!categories.includes(e.category)) {
    errors.push(`category "${e.category}" is not valid; use one of: ${categories.join(', ')}`);
  }
  if (e.with_agent !== 'yes' && e.with_agent !== 'no') errors.push('with_agent must be yes or no');
  if (e.status !== 'proposed' && e.status !== 'confirmed') errors.push('status must be proposed or confirmed');
  return errors;
}

function fromFields(fields: string[], header: string[], categories: string[]): Entry {
  const get = (name: string) => (fields[header.indexOf(name)] ?? '').trim();
  const agent = plain(get('with_agent'));
  return {
    date: get('date'),
    minutes: Number(get('minutes')),
    start: get('start'),
    end: get('end'),
    title: get('title'),
    description: get('description'),
    reference: get('reference'),
    category: normalizeCategory(get('category'), categories) ?? get('category'),
    with_agent: (agent === 'yes' || agent === 'no' ? agent : get('with_agent')) as Entry['with_agent'],
    status: plain(get('status')) as Status,
  };
}

function toFields(e: Entry): string[] {
  return [
    e.date,
    String(e.minutes),
    e.start,
    e.end,
    e.title,
    e.description,
    e.reference,
    e.category,
    e.with_agent,
    e.status,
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
  if (missing.length) return { entries: [], errors: [`header: missing columns ${missing.join(', ')}`] };
  const entries: Entry[] = [];
  const errors: string[] = [];
  rows.slice(1).forEach((fields, i) => {
    const entry = fromFields(fields, header, categories);
    const errs = validateEntry(entry, categories);
    if (errs.length) errors.push(`row ${i + 2}: ${errs.join('; ')}`);
    else entries.push(entry);
  });
  return { entries, errors };
}

export function readEntries(file: string, categories: string[]): ReadResult {
  if (!fs.existsSync(file)) return { entries: [], errors: [] };
  return parseEntries(fs.readFileSync(file, 'utf8'), categories);
}

/** The hours CSVs in a folder (one per person). Returns absolute paths, sorted by name. */
export function listCsvFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.csv'))
    .sort()
    .map((f) => path.join(dir, f));
}

/** Trims the texts and turns the category into its canonical name. Throws if the entry is not valid. */
function cleanEntry(entry: Entry, categories: string[]): Entry {
  const clean: Entry = {
    ...entry,
    title: entry.title.trim(),
    description: entry.description.trim(),
    reference: entry.reference.trim(),
    category: normalizeCategory(entry.category, categories) ?? entry.category,
  };
  const errors = validateEntry(clean, categories);
  if (errors.length) throw new Error(errors.join('\n'));
  return clean;
}

/** Appends a row to the end of the file without rewriting it. Throws if the entry or the file are not valid. */
export function appendEntry(file: string, entry: Entry, categories: string[]): Entry {
  const clean = cleanEntry(entry, categories);
  // Locked: a rewrite running at the same time would otherwise overwrite the row we are adding.
  return withFileLock(file, () => appendRow(file, clean));
}

function appendRow(file: string, clean: Entry): Entry {
  const header = formatRow(COLUMNS) + '\n';
  let prefix = '';
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    prefix = header;
  } else {
    const text = fs.readFileSync(file, 'utf8');
    const firstRow = parseCsv(text)[0]?.map((h) => h.trim()) ?? [];
    if (COLUMNS.some((c) => !firstRow.includes(c))) {
      throw new Error(`${file} does not have the Hourlog header; it was not modified.`);
    }
    if (!text.endsWith('\n')) prefix = '\n';
  }
  fs.appendFileSync(file, prefix + formatRow(toFields(clean)) + '\n', 'utf8');
  return clean;
}

/**
 * Rewrites the file applying `fn` to each entry: returning an entry replaces it, `null` deletes it
 * and `undefined` leaves it as is. Refuses to touch files with invalid rows.
 */
export function updateEntries(
  file: string,
  categories: string[],
  fn: (entry: Entry, index: number) => Entry | null | undefined,
): number {
  return withFileLock(file, () => rewriteEntries(file, categories, fn));
}

function rewriteEntries(
  file: string,
  categories: string[],
  fn: (entry: Entry, index: number) => Entry | null | undefined,
): number {
  const { entries, errors } = readEntries(file, categories);
  if (errors.length) throw new Error(`The file has errors; fix them before modifying it:\n${errors.join('\n')}`);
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

/** Changes category `from` to `to` in every row of the file. `categories` is the list used to read it (the one before the change). */
export function reassignCategory(file: string, categories: string[], from: string, to: string): number {
  if (!fs.existsSync(file)) return 0;
  return updateEntries(file, categories, (e) => (e.category === from ? { ...e, category: to } : undefined));
}

/**
 * Replaces (or deletes, if `next` is null) the entry at position `index`, as long as it is still `expected`.
 * An entry is identified by position and content: two identical rows are legitimate, and if the file changed
 * since the entry was shown, nothing is touched. Returns false if the entry is no longer there.
 * Throws if `next` is not valid or the file has invalid rows; in both cases the file is not modified.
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
