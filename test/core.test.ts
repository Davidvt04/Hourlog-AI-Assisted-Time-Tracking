import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { formatRow, parseCsv } from '../src/core/csv.ts';
import { loadConfig } from '../src/core/config.ts';
import { appendEntry, DEFAULT_CATEGORIES, readEntries, updateEntries, type Entry } from '../src/core/entries.ts';
import { buildReport } from '../src/core/report.ts';

const cats = DEFAULT_CATEGORIES;
const entry = (o: Partial<Entry> = {}): Entry => ({
  fecha: '2026-12-18',
  minutos: 30,
  inicio: '',
  fin: '',
  titulo: 'Tarea',
  descripcion: 'Hice algo',
  referencia: '',
  categoria: 'código',
  con_agente: 'no',
  estado: 'confirmada',
  ...o,
});
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-')), 'horas', 'david.csv');

test('csv: ida y vuelta con comas, comillas y saltos de línea', () => {
  const fields = ['a,b', 'dice "hola"', 'línea1\nlínea2', ' espacios ', ''];
  assert.deepEqual(parseCsv(formatRow(fields) + '\n'), [fields]);
});

test('csv: acepta BOM y CRLF', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\nc,d\r\n'), [['a', 'b'], ['c', 'd']]);
});

test('append crea el archivo con cabecera y añade al final', () => {
  const f = tmpFile();
  appendEntry(f, entry({ titulo: 'Uno' }), cats);
  appendEntry(f, entry({ titulo: 'Dos, con coma' }), cats);
  const { entries, errors } = readEntries(f, cats);
  assert.deepEqual(errors, []);
  assert.deepEqual(entries.map((e) => e.titulo), ['Uno', 'Dos, con coma']);
});

test('append normaliza la categoría sin tildes y rechaza datos inválidos', () => {
  const f = tmpFile();
  assert.equal(appendEntry(f, entry({ categoria: 'CODIGO' }), cats).categoria, 'código');
  assert.throws(() => appendEntry(f, entry({ minutos: 0 }), cats), /minutos/);
  assert.throws(() => appendEntry(f, entry({ categoria: 'inventada' }), cats), /categoria/);
  assert.throws(() => appendEntry(f, entry({ fecha: '18/12/2026' }), cats), /fecha/);
  assert.equal(readEntries(f, cats).entries.length, 1);
});

test('append no toca un archivo que no tiene la cabecera de Hourlog', () => {
  const f = tmpFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'otra,cosa\n1,2\n');
  assert.throws(() => appendEntry(f, entry(), cats), /cabecera/);
  assert.equal(fs.readFileSync(f, 'utf8'), 'otra,cosa\n1,2\n');
});

test('append añade salto de línea si el archivo no terminaba en uno', () => {
  const f = tmpFile();
  appendEntry(f, entry({ titulo: 'Uno' }), cats);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').trimEnd());
  appendEntry(f, entry({ titulo: 'Dos' }), cats);
  assert.equal(readEntries(f, cats).entries.length, 2);
});

test('readEntries informa de filas inválidas con su número', () => {
  const f = tmpFile();
  appendEntry(f, entry(), cats);
  fs.appendFileSync(f, '2026-12-18,abc,,,x,y,,código,no,confirmada\n');
  const { entries, errors } = readEntries(f, cats);
  assert.equal(entries.length, 1);
  assert.match(errors[0], /fila 3.*minutos/);
});

test('updateEntries confirma, elimina y se niega con filas inválidas', () => {
  const f = tmpFile();
  appendEntry(f, entry({ titulo: 'A', estado: 'propuesta', con_agente: 'si' }), cats);
  appendEntry(f, entry({ titulo: 'B', estado: 'propuesta', con_agente: 'si' }), cats);
  updateEntries(f, cats, (e) => (e.titulo === 'A' ? { ...e, estado: 'confirmada' } : null));
  const { entries } = readEntries(f, cats);
  assert.deepEqual(entries.map((e) => [e.titulo, e.estado]), [['A', 'confirmada']]);

  fs.appendFileSync(f, 'basura\n');
  assert.throws(() => updateEntries(f, cats, () => null), /errores/);
});

test('config: .hourlog.json se busca hacia arriba y los overrides ganan', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-cfg-'));
  fs.writeFileSync(path.join(root, '.hourlog.json'), JSON.stringify({ person: 'Ana López', categories: ['x', 'y'] }));
  const sub = path.join(root, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  const c = loadConfig(sub);
  assert.equal(c.root, root);
  assert.equal(c.file, path.join(root, 'hourlog', 'entries', 'ana-lopez.csv'));
  assert.equal(c.reportsDir, path.join(root, 'hourlog', 'reports'));
  assert.deepEqual(c.categories, ['x', 'y']);
  assert.equal(loadConfig(sub, { person: 'Bob' }).file, path.join(root, 'hourlog', 'entries', 'bob.csv'));
});

test('informe: solo cuenta las confirmadas', () => {
  const md = buildReport({
    david: [
      entry({ minutos: 90, referencia: 'B1' }),
      entry({ minutos: 60, estado: 'propuesta', con_agente: 'si' }),
    ],
  });
  assert.match(md, /Total confirmado: \*\*1 h 30 min/);
  assert.match(md, /1 entrada\(s\) en estado «propuesta»/);
  assert.match(md, /\| B1 \|/);
});
