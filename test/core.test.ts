import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { formatRow, parseCsv } from '../src/core/csv.ts';
import { loadConfig, updateLocalConfig, updateStoredConfig } from '../src/core/config.ts';
import { ensureGitignore } from '../src/core/gitignore.ts';
import { appendEntry, DEFAULT_CATEGORIES, isValidDate, listCsvFiles, readEntries, reassignCategory, updateEntries, updateEntryAt, type Entry } from '../src/core/entries.ts';
import { buildReport, formatShort } from '../src/core/report.ts';
import { buildStats, buildTeamStats } from '../src/core/stats.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../src/core/timer.ts';
import { spawnSync } from 'node:child_process';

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

test('timer: escribir, leer y borrar; sin archivo o con basura no hay cronómetro', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  assert.equal(readTimer(root), undefined);
  writeTimer(root, { start: 1000 });
  assert.deepEqual(readTimer(root), { start: 1000 });
  clearTimer(root);
  assert.equal(readTimer(root), undefined);
  fs.mkdirSync(path.join(root, '.hourlog'), { recursive: true });
  fs.writeFileSync(path.join(root, '.hourlog', 'timer.json'), 'no es json');
  assert.equal(readTimer(root), undefined);
  clearTimer(root); // borrar algo que no existe no falla
});

test('timer: elapsedFields calcula minutos, fecha y horas; mínimo 1 minuto', () => {
  const start = new Date(2026, 11, 18, 9, 30).getTime();
  assert.deepEqual(elapsedFields(start, new Date(2026, 11, 18, 11, 15).getTime()), {
    fecha: '2026-12-18',
    inicio: '09:30',
    fin: '11:15',
    minutos: 105,
  });
  assert.equal(elapsedFields(start, start).minutos, 1);
});

const cli = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [path.resolve('src/cli/cli.ts'), ...args], { cwd, encoding: 'utf8' });

test('cli stop: sin cronómetro falla con error claro y no escribe nada', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  const r = cli(root, 'stop', '--titulo', 'T', '--descripcion', 'D', '--person', 'ana');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no hay un cronómetro en marcha/);
  assert.equal(fs.existsSync(path.join(root, 'hourlog')), false);
});

test('cli stop: registra propuesta con minutos del cronómetro y lo borra', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  writeTimer(root, { start: Date.now() - 45 * 60000 });
  const r = cli(root, 'stop', '--titulo', 'T', '--descripcion', 'D', '--categoria', 'codigo', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readTimer(root), undefined);
  const { entries } = readEntries(path.join(root, 'hourlog', 'entries', 'ana.csv'), cats);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].minutos, 45);
  assert.equal(entries[0].estado, 'propuesta');
  assert.equal(entries[0].con_agente, 'si');
});

test('cli stop: datos inválidos dejan el cronómetro en marcha', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  writeTimer(root, { start: Date.now() - 10 * 60000 });
  const r = cli(root, 'stop', '--descripcion', 'D', '--person', 'ana'); // falta el título
  assert.equal(r.status, 1);
  assert.match(r.stderr, /titulo/);
  assert.notEqual(readTimer(root), undefined);
});

test('isValidDate: rechaza fechas que no existen en el calendario', () => {
  assert.equal(isValidDate('2026-12-18'), true);
  assert.equal(isValidDate('2028-02-29'), true);
  assert.equal(isValidDate('2026-02-29'), false);
  assert.equal(isValidDate('2026-02-31'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('18/12/2026'), false);
  assert.equal(isValidDate(''), false);
});

test('formatShort: minutos u horas con minutos', () => {
  assert.equal(formatShort(45), '45 min');
  assert.equal(formatShort(60), '1 h 00 min');
  assert.equal(formatShort(125), '2 h 05 min');
});

test('stats: hoy, semana (lunes a domingo), mes, total; las propuestas no cuentan', () => {
  const now = new Date(2026, 11, 18, 12, 0); // viernes 18 de diciembre de 2026
  const es = [
    entry({ fecha: '2026-12-18', minutos: 60, categoria: 'código', referencia: 'B6', con_agente: 'si' }),
    entry({ fecha: '2026-12-14', minutos: 30, categoria: 'reunión' }), // lunes de esta semana
    entry({ fecha: '2026-12-13', minutos: 20, categoria: 'código' }), // domingo anterior: fuera de la semana
    entry({ fecha: '2026-11-30', minutos: 10, categoria: 'código' }), // otro mes
    entry({ fecha: '2026-12-18', minutos: 999, estado: 'propuesta' }),
  ];
  const st = buildStats(es, now);
  assert.equal(st.today, 60);
  assert.equal(st.week, 90);
  assert.equal(st.month, 110);
  assert.equal(st.total, 120);
  assert.equal(st.withAgent, 60);
  assert.equal(st.pending, 1);
  assert.deepEqual(st.byCategory, [['código', 90], ['reunión', 30]]);
  assert.deepEqual(Object.fromEntries(st.byReference), { B6: 60, '(sin referencia)': 60 });
});

test('stats: un domingo la semana empieza el lunes anterior', () => {
  const sunday = new Date(2026, 11, 20, 9, 0);
  const st = buildStats([entry({ fecha: '2026-12-14', minutos: 5 }), entry({ fecha: '2026-12-13', minutos: 7 })], sunday);
  assert.equal(st.week, 5);
});

test('updateStoredConfig: cambia solo las categorías y conserva el resto', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  fs.writeFileSync(path.join(root, '.hourlog.json'), JSON.stringify({ person: 'Ana', file: 'x/ana.csv' }));
  updateStoredConfig(root, { categories: [...cats, 'diseño'] });
  const config = loadConfig(root);
  assert.equal(config.person, 'Ana');
  assert.deepEqual(config.categories, [...cats, 'diseño']);
  // sin archivo previo lo crea
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  updateStoredConfig(empty, { categories: ['a'] });
  assert.deepEqual(loadConfig(empty, { person: 'x' }).categories, ['a']);
});

test('cli add: acepta una categoría nueva guardada en .hourlog.json', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  updateStoredConfig(root, { categories: [...cats, 'diseño'] });
  const r = cli(root, 'add', '--titulo', 'T', '--descripcion', 'D', '--minutos', '5', '--categoria', 'Diseno', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  const { entries } = readEntries(path.join(root, 'hourlog', 'entries', 'ana.csv'), [...cats, 'diseño']);
  assert.equal(entries[0].categoria, 'diseño');
});

test('reassignCategory: mueve las filas de una categoría a otra y deja el resto', () => {
  const file = tmpFile();
  const cats2 = [...cats, 'diseño'];
  appendEntry(file, entry({ titulo: 'A', categoria: 'diseño' }), cats2);
  appendEntry(file, entry({ titulo: 'B', categoria: 'código', estado: 'propuesta' }), cats2);
  appendEntry(file, entry({ titulo: 'C', categoria: 'diseño' }), cats2);
  assert.equal(reassignCategory(file, cats2, 'diseño', 'documentación'), 2);
  const { entries, errors } = readEntries(file, cats); // 'diseño' ya no hace falta
  assert.deepEqual(errors, []);
  assert.deepEqual(entries.map((e) => e.categoria), ['documentación', 'código', 'documentación']);
  assert.equal(entries[1].estado, 'propuesta');
  assert.equal(reassignCategory(path.join(os.tmpdir(), 'no-existe.csv'), cats, 'a', 'b'), 0);
});

test('updateEntryAt: edita solo la fila de esa posición aunque haya filas idénticas', () => {
  const file = tmpFile();
  for (const t of ['A', 'B', 'B']) appendEntry(file, entry({ titulo: t }), cats);
  const before = readEntries(file, cats).entries;
  assert.equal(updateEntryAt(file, cats, 2, before[2], { ...before[2], titulo: 'Editada', minutos: 99 }), true);
  const after = readEntries(file, cats).entries;
  assert.deepEqual(after.map((e) => e.titulo), ['A', 'B', 'Editada']);
  assert.equal(after[2].minutos, 99);
});

test('updateEntryAt: eliminar con null quita solo esa fila y conserva el estado de las demás', () => {
  const file = tmpFile();
  appendEntry(file, entry({ titulo: 'A', estado: 'propuesta' }), cats);
  appendEntry(file, entry({ titulo: 'B' }), cats);
  const before = readEntries(file, cats).entries;
  assert.equal(updateEntryAt(file, cats, 0, before[0], null), true);
  const after = readEntries(file, cats).entries;
  assert.deepEqual(after.map((e) => e.titulo), ['B']);
});

test('updateEntryAt: si la fila cambió desde que se mostró, no toca nada y devuelve false', () => {
  const file = tmpFile();
  appendEntry(file, entry({ titulo: 'A' }), cats);
  appendEntry(file, entry({ titulo: 'B' }), cats);
  const shown = readEntries(file, cats).entries; // lo que ve el panel
  updateEntries(file, cats, (e) => (e.titulo === 'A' ? null : undefined)); // otro proceso borra la fila 0
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(updateEntryAt(file, cats, 1, shown[1], null), false); // la posición 1 ya no existe
  assert.equal(updateEntryAt(file, cats, 0, shown[1], { ...shown[1], titulo: 'X' }), true); // 'B' ahora está en 0
  assert.equal(updateEntryAt(file, cats, 0, shown[0], null), false); // 'A' ya no está
  assert.notEqual(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(readEntries(file, cats).entries.map((e) => e.titulo), ['X']);
});

test('updateEntryAt: datos inválidos o archivo con errores lanzan y no modifican el archivo', () => {
  const file = tmpFile();
  appendEntry(file, entry({ titulo: 'A' }), cats);
  const [a] = readEntries(file, cats).entries;
  const text = fs.readFileSync(file, 'utf8');
  assert.throws(() => updateEntryAt(file, cats, 0, a, { ...a, fecha: '2026-02-31' }), /fecha/);
  assert.throws(() => updateEntryAt(file, cats, 0, a, { ...a, titulo: '  ' }), /titulo/);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  fs.appendFileSync(file, 'basura,x\n');
  assert.throws(() => updateEntryAt(file, cats, 0, a, null), /errores/);
});

test('updateEntryAt: la edición recorta textos y normaliza la categoría', () => {
  const file = tmpFile();
  appendEntry(file, entry({ titulo: 'A' }), cats);
  const [a] = readEntries(file, cats).entries;
  updateEntryAt(file, cats, 0, a, { ...a, titulo: '  Nuevo  ', categoria: 'Documentacion' });
  const [b] = readEntries(file, cats).entries;
  assert.equal(b.titulo, 'Nuevo');
  assert.equal(b.categoria, 'documentación');
});

test('stats de equipo: suma a todas las personas, ordena por persona e incluye a quien tiene 0', () => {
  const now = new Date(2026, 11, 18, 12, 0);
  const st = buildTeamStats(
    {
      ana: [entry({ fecha: '2026-12-18', minutos: 60, con_agente: 'si' }), entry({ minutos: 500, estado: 'propuesta' })],
      luis: [entry({ fecha: '2026-12-17', minutos: 90, categoria: 'reunión' })],
      eva: [entry({ minutos: 40, estado: 'propuesta' })],
    },
    now,
  );
  assert.equal(st.total, 150);
  assert.equal(st.today, 60);
  assert.equal(st.week, 150);
  assert.equal(st.withAgent, 60);
  assert.equal(st.pending, 2);
  assert.deepEqual(st.byPerson, [['luis', 90], ['ana', 60], ['eva', 0]]);
  assert.deepEqual(st.byCategory, [['código', 60], ['reunión', 90]].sort((a, b) => (b[1] as number) - (a[1] as number)));
});

test('stats de equipo: sin personas todo es cero', () => {
  const st = buildTeamStats({});
  assert.equal(st.total, 0);
  assert.deepEqual(st.byPerson, []);
});

test('listCsvFiles: solo los .csv, ordenados; una carpeta que no existe da lista vacía', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
  for (const f of ['luis.csv', 'ana.csv', 'notas.txt']) fs.writeFileSync(path.join(dir, f), '');
  assert.deepEqual(listCsvFiles(dir).map((f) => path.basename(f)), ['ana.csv', 'luis.csv']);
  assert.deepEqual(listCsvFiles(path.join(dir, 'no-existe')), []);
});

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));

test('config: el nombre sale de override > .hourlog.local.json > .hourlog.json > git/sistema', () => {
  const root = tmpDir();
  const none = loadConfig(root);
  assert.ok(none.personSource === 'git' || none.personSource === 'system');

  fs.writeFileSync(path.join(root, '.hourlog.json'), JSON.stringify({ person: 'Compartido' }));
  assert.deepEqual([loadConfig(root).person, loadConfig(root).personSource], ['Compartido', 'shared']);

  updateLocalConfig(root, { person: 'Ana Pérez' });
  const local = loadConfig(root);
  assert.deepEqual([local.person, local.personSource], ['Ana Pérez', 'local']);
  assert.equal(path.basename(local.file), 'ana-perez.csv');

  const over = loadConfig(root, { person: 'Flag' });
  assert.deepEqual([over.person, over.personSource], ['Flag', 'override']);
});

test('config: basta .hourlog.local.json para fijar la raíz, y las categorías siguen siendo las compartidas', () => {
  const root = tmpDir();
  updateLocalConfig(root, { person: 'Ana' });
  updateStoredConfig(path.join(root), { categories: ['a', 'b'] });
  const sub = path.join(root, 'src', 'x');
  fs.mkdirSync(sub, { recursive: true });
  const c = loadConfig(sub);
  assert.equal(c.root, root);
  assert.equal(c.person, 'Ana');
  assert.deepEqual(c.categories, ['a', 'b']);
  // las categorías no se leen del archivo local
  fs.writeFileSync(path.join(root, '.hourlog.local.json'), JSON.stringify({ person: 'Ana', categories: ['zzz'] }));
  assert.deepEqual(loadConfig(root).categories, ['a', 'b']);
});

test('updateLocalConfig: conserva el resto de claves y rechaza un JSON roto', () => {
  const root = tmpDir();
  updateLocalConfig(root, { person: 'Ana' });
  updateLocalConfig(root, { file: 'otro/ana.csv' });
  const c = loadConfig(root);
  assert.equal(c.person, 'Ana');
  assert.equal(c.file, path.resolve(root, 'otro/ana.csv'));
  fs.writeFileSync(path.join(root, '.hourlog.local.json'), '{roto');
  assert.throws(() => updateLocalConfig(root, { person: 'X' }), /JSON válido/);
});

test('ensureGitignore: añade solo lo que falta, conserva el contenido y no duplica', () => {
  const root = tmpDir();
  assert.deepEqual(ensureGitignore(root), []); // sin Git ni .gitignore no hace nada
  assert.equal(fs.existsSync(path.join(root, '.gitignore')), false);

  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.hourlog.local.json');
  assert.deepEqual(ensureGitignore(root), ['.hourlog/timer.json']);
  const text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert.match(text, /^node_modules\/\n\.hourlog\.local\.json\n/);
  assert.equal(text.match(/\.hourlog\.local\.json/g)?.length, 1);
  assert.deepEqual(ensureGitignore(root), []); // idempotente
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), text);
});

test('ensureGitignore: con .git crea el archivo; respeta los saltos CRLF', () => {
  const git = tmpDir();
  fs.mkdirSync(path.join(git, '.git'));
  assert.deepEqual(ensureGitignore(git), ['.hourlog/timer.json', '.hourlog.local.json']);
  assert.match(fs.readFileSync(path.join(git, '.gitignore'), 'utf8'), /^# Hourlog/);

  const crlf = tmpDir();
  fs.writeFileSync(path.join(crlf, '.gitignore'), 'dist/\r\n');
  ensureGitignore(crlf);
  assert.equal(/[^\r]\n/.test(fs.readFileSync(path.join(crlf, '.gitignore'), 'utf8')), false);
});

test('cli add: usa el nombre de .hourlog.local.json sin depender de Git', () => {
  const root = tmpDir();
  updateLocalConfig(root, { person: 'Lucía Gómez' });
  const r = cli(root, 'add', '--titulo', 'T', '--descripcion', 'D', '--minutos', '5');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(root, 'hourlog', 'entries', 'lucia-gomez.csv')), true);
});
