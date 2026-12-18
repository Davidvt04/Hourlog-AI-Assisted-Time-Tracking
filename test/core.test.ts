import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { loadConfig, updateLocalConfig, updateStoredConfig } from '../src/core/config.ts';
import { formatRow, parseCsv } from '../src/core/csv.ts';
import {
  appendEntry,
  DEFAULT_CATEGORIES,
  isValidDate,
  listCsvFiles,
  readEntries,
  reassignCategory,
  updateEntries,
  updateEntryAt,
  type Entry,
} from '../src/core/entries.ts';
import { ensureGitignore } from '../src/core/gitignore.ts';
import { lockFileFor, withFileLock } from '../src/core/lock.ts';
import { buildReport, buildReportBlocks, buildReportCsv, buildReportJson, formatShort } from '../src/core/report.ts';
import { renderPdf } from '../src/extension/pdf.ts';
import { buildStats, buildTeamStats } from '../src/core/stats.ts';
import { readTeam, writeReport } from '../src/core/team.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../src/core/timer.ts';
import { compareVersions, installedCliVersion, upgradeAgentSetup } from '../src/core/upgrade.ts';

const cats = DEFAULT_CATEGORIES;
const entry = (o: Partial<Entry> = {}): Entry => ({
  date: '2026-12-18',
  minutes: 30,
  start: '',
  end: '',
  title: 'Task',
  description: 'Did something',
  reference: '',
  category: 'code',
  with_agent: 'no',
  status: 'confirmed',
  ...o,
});
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-'));
const tmpFile = () => path.join(tmpDir(), 'hours', 'david.csv');
const cli = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [path.resolve('src/cli/cli.ts'), ...args], { cwd, encoding: 'utf8' });

test('csv: round trip with commas, quotes and line breaks', () => {
  const fields = ['a,b', 'says "hello"', 'line1\nline2', ' spaces ', ''];
  assert.deepEqual(parseCsv(formatRow(fields) + '\n'), [fields]);
});

test('csv: accepts BOM and CRLF', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\nc,d\r\n'), [['a', 'b'], ['c', 'd']]);
});

test('append creates the file with a header and adds at the end', () => {
  const f = tmpFile();
  appendEntry(f, entry({ title: 'One' }), cats);
  appendEntry(f, entry({ title: 'Two, with comma' }), cats);
  const { entries, errors } = readEntries(f, cats);
  assert.deepEqual(errors, []);
  assert.deepEqual(entries.map((e) => e.title), ['One', 'Two, with comma']);
  assert.match(fs.readFileSync(f, 'utf8'), /^date,minutes,start,end,title,description,reference,category,with_agent,status\n/);
});

test('append normalizes the category (accents, case) and rejects invalid data', () => {
  const f = tmpFile();
  assert.equal(appendEntry(f, entry({ category: 'CODE' }), cats).category, 'code');
  assert.equal(appendEntry(f, entry({ category: ' Diseno ' }), ['diseño']).category, 'diseño'); // accents are ignored when matching
});

test('append rejects invalid data and writes nothing', () => {
  const f = tmpFile();
  assert.throws(() => appendEntry(f, entry({ minutes: 0 }), cats), /minutes/);
  assert.throws(() => appendEntry(f, entry({ category: 'made-up' }), cats), /category/);
  assert.throws(() => appendEntry(f, entry({ date: '18/12/2026' }), cats), /date/);
  assert.equal(fs.existsSync(f), false);
});

test('append does not touch a file that lacks the Hourlog header', () => {
  const f = tmpFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'other,thing\n1,2\n');
  assert.throws(() => appendEntry(f, entry(), cats), /header/);
  assert.equal(fs.readFileSync(f, 'utf8'), 'other,thing\n1,2\n');
});

test('append adds a line break if the file did not end with one', () => {
  const f = tmpFile();
  appendEntry(f, entry({ title: 'One' }), cats);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').trimEnd());
  appendEntry(f, entry({ title: 'Two' }), cats);
  assert.equal(readEntries(f, cats).entries.length, 2);
});

test('readEntries reports invalid rows with their number', () => {
  const f = tmpFile();
  appendEntry(f, entry(), cats);
  fs.appendFileSync(f, '2026-12-18,abc,,,x,y,,code,no,confirmed\n');
  const { entries, errors } = readEntries(f, cats);
  assert.equal(entries.length, 1);
  assert.match(errors[0], /row 3.*minutes/);
});

test('readEntries does not accept the old Spanish values', () => {
  const f = tmpFile();
  appendEntry(f, entry(), cats);
  fs.appendFileSync(f, '2026-12-18,5,,,x,y,,code,si,confirmada\n');
  const { entries, errors } = readEntries(f, cats);
  assert.equal(entries.length, 1);
  assert.match(errors[0], /with_agent must be yes or no/);
  assert.match(errors[0], /status must be proposed or confirmed/);
});

test('updateEntries confirms, deletes and refuses to work with invalid rows', () => {
  const f = tmpFile();
  appendEntry(f, entry({ title: 'A', status: 'proposed', with_agent: 'yes' }), cats);
  appendEntry(f, entry({ title: 'B', status: 'proposed', with_agent: 'yes' }), cats);
  updateEntries(f, cats, (e) => (e.title === 'A' ? { ...e, status: 'confirmed' } : null));
  const { entries } = readEntries(f, cats);
  assert.deepEqual(entries.map((e) => [e.title, e.status]), [['A', 'confirmed']]);

  fs.appendFileSync(f, 'garbage\n');
  assert.throws(() => updateEntries(f, cats, () => null), /errors/);
});

test('config: .hourlog.json is searched upwards and overrides win', () => {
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

test('report: only counts the confirmed entries', () => {
  const md = buildReport({
    david: [
      entry({ minutes: 90, reference: 'B1' }),
      entry({ minutes: 60, status: 'proposed', with_agent: 'yes' }),
    ],
  });
  assert.match(md, /Total confirmed: \*\*1 h 30 min/);
  assert.match(md, /1 entry\(ies\) with status "proposed"/);
  assert.match(md, /\| B1 \|/);
});

test('report: header, percentages and the list of pending entries', () => {
  const md = buildReport(
    {
      david: [
        entry({ date: '2026-12-01', minutes: 60, reference: 'B1', with_agent: 'yes' }),
        entry({ date: '2026-12-03', minutes: 180 }),
        entry({ date: '2026-12-03', minutes: 45, title: 'Wait | see', status: 'proposed' }),
      ],
    },
    { project: 'demo', now: new Date(2026, 11, 18, 9, 5) },
  );
  assert.match(md, /^# Hours log: demo/);
  assert.match(md, /_Period: 2026-12-01 to 2026-12-03 · 2 day\(s\) with activity · generated on 2026-12-18 09:05_/);
  assert.match(md, /with an AI agent: 1 h 00 min \(1\.00 h\) \(25\.0%\)/);
  assert.match(md, /\| code \| 4 h 00 min \(4\.00 h\) \| 100\.0% \|/);
  assert.match(md, /### Pending confirmation[\s\S]*\| david \| 2026-12-03 \| Wait \\\| see \| – \| 45 min \|/);
});

test('report: --from/--to keep only the entries of the period, pending ones included', () => {
  const md = buildReport(
    {
      david: [
        entry({ date: '2026-11-30', minutes: 600 }),
        entry({ date: '2026-12-02', minutes: 60 }),
        entry({ date: '2026-12-09', minutes: 600, status: 'proposed' }),
      ],
    },
    { from: '2026-12-01', to: '2026-12-05' },
  );
  assert.match(md, /Period: 2026-12-01 to 2026-12-05/);
  assert.match(md, /Total confirmed: \*\*1 h 00 min/);
  assert.doesNotMatch(md, /Pending confirmation/);
});

test('report: hours by week, and the cross tables only when more than one person has hours', () => {
  const one = buildReport({ ana: [entry({ date: '2026-12-02', minutes: 60 })] });
  assert.match(one, /### By week \(starting Monday\)[\s\S]*\| 2026-11-30 \| 1 h 00 min/);
  assert.doesNotMatch(one, /### Category by person/);

  const md = buildReport({
    ana: [
      entry({ date: '2026-12-02', minutes: 60, category: 'code', reference: 'B1', with_agent: 'yes' }),
      entry({ date: '2026-12-09', minutes: 30, category: 'meeting' }),
    ],
    luis: [entry({ date: '2026-12-02', minutes: 120, category: 'code', reference: 'B1' })],
    eve: [entry({ minutes: 500, status: 'proposed' })],
  });
  assert.match(md, /\| 2026-12-07 \| 0 h 30 min/);
  assert.match(md, /### Category by person\n\n\| \| ana \| luis \| Total \|/);
  assert.match(md, /\| code \| 1 h 00 min \| 2 h 00 min \| 3 h 00 min \|/);
  assert.match(md, /\| meeting \| 30 min \| – \| 30 min \|/);
  assert.match(md, /### Reference by person[\s\S]*\| B1 \| 1 h 00 min \| 2 h 00 min \| 3 h 00 min \|/);
  assert.match(md, /\| ana \| 1 h 00 min \| 30 min \| 66\.7% \|/);
});

test('report: points out entries without reference, unused categories, long days and overlaps', () => {
  const md = buildReport(
    {
      ana: [
        entry({ date: '2026-12-02', minutes: 60, start: '09:00', end: '10:00', title: 'A', reference: 'B1' }),
        entry({ date: '2026-12-02', minutes: 60, start: '09:30', end: '10:30', title: 'B', reference: 'B1' }),
        entry({ date: '2026-12-03', minutes: 11 * 60, title: 'Marathon', reference: 'B1' }),
        entry({ date: '2026-12-04', minutes: 30, start: '10:00', end: '10:30', title: 'Fine', reference: 'B1' }),
        entry({ date: '2026-12-04', minutes: 30, start: '10:30', end: '11:00', title: 'Next', reference: 'B1' }),
      ],
    },
    { categories: ['code', 'meeting'] },
  );
  assert.match(md, /### To review\n\n- Categories with no hours in this period: meeting\./);
  assert.match(md, /- ana has 11 h 00 min on 2026-12-03, more than 10 h in one day\./);
  assert.match(md, /- ana, 2026-12-02: "A" \(09:00-10:00\) overlaps "B" \(09:30-10:30\)\./);
  assert.doesNotMatch(md, /"Fine"[^\n]*overlaps/); // back to back is not an overlap
  assert.doesNotMatch(md, /have no reference/);
  assert.match(buildReport({ ana: [entry({ minutes: 5 })] }), /1 confirmed entry\(ies\) have no reference\./);
  assert.doesNotMatch(buildReport({ ana: [entry({ reference: 'B1' })] }), /### To review/);
  assert.match(md, /### Longest entries \(average: [^)]*over 5 entries\)[\s\S]*\| ana \| 2026-12-03 \| Marathon \| 11 h 00 min \|/);
});

test('report: --detail adds the chronological list with descriptions; JSON and CSV carry every entry', () => {
  const people = {
    ana: [entry({ date: '2026-12-03', title: 'Later', description: 'Second', reference: 'B2' })],
    luis: [
      entry({ date: '2026-12-02', title: 'First, with "quotes"', description: '', minutes: 20 }),
      entry({ date: '2026-12-02', title: 'Maybe', status: 'proposed' }),
    ],
  };
  assert.doesNotMatch(buildReport(people), /Detail of the entries/);
  const md = buildReport(people, { detail: true });
  assert.match(md, /## Detail of the entries\n\n- 2026-12-02 · luis · 20 min · code: \*\*First, with "quotes"\*\*\n- 2026-12-03 · ana · 30 min · code · B2: \*\*Later\*\* — Second\n/);
  assert.doesNotMatch(md.split('## Detail')[1], /Maybe/);

  const json = JSON.parse(buildReportJson(people, { project: 'demo', from: '2026-12-02' }));
  assert.equal(json.total_minutes, 50);
  assert.deepEqual(json.by_person, { ana: 30, luis: 20 });
  assert.equal(json.entries.length, 3);
  assert.equal(json.entries.find((e: { title: string }) => e.title === 'Maybe').status, 'proposed');

  const rows = parseCsv(buildReportCsv(people)).filter((r) => r.length > 1);
  assert.deepEqual(rows[0].slice(0, 3), ['person', 'date', 'minutes']);
  assert.equal(rows.length, 4);
  assert.equal(rows[2][5], 'First, with "quotes"');
});

test('pdf: the report blocks become a PDF with the logo, long reports included', async () => {
  const many = Array.from({ length: 120 }, (_, i) => entry({ date: '2026-12-02', minutes: 10 + i, title: `Task ${i} with a title \u2013 long enough to wrap around the cell ${'x'.repeat(40)}`, reference: `R${i}` }));
  const blocks = buildReportBlocks({ ana: many, luis: [entry()] }, { project: 'demo', detail: true, now: new Date(2026, 11, 18) });
  const logo = fs.readFileSync(path.join(import.meta.dirname, '..', 'media', 'logo.png'));
  const pdf = await renderPdf(blocks, { logo });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 5000);
  assert.ok((await renderPdf(blocks)).length > 5000); // also without the logo
});

test('timer: write, read and delete; no file or garbage means no timer', () => {
  const root = tmpDir();
  assert.equal(readTimer(root), undefined);
  writeTimer(root, { start: 1000 });
  assert.deepEqual(readTimer(root), { start: 1000 });
  clearTimer(root);
  assert.equal(readTimer(root), undefined);
  fs.mkdirSync(path.join(root, '.hourlog'), { recursive: true });
  fs.writeFileSync(path.join(root, '.hourlog', 'timer.json'), 'not json');
  assert.equal(readTimer(root), undefined);
  clearTimer(root); // deleting something that does not exist does not fail
});

test('timer: elapsedFields computes minutes, date and times; at least 1 minute', () => {
  const start = new Date(2026, 11, 18, 9, 30).getTime();
  assert.deepEqual(elapsedFields(start, new Date(2026, 11, 18, 11, 15).getTime()), {
    date: '2026-12-18',
    start: '09:30',
    end: '11:15',
    minutes: 105,
  });
  assert.equal(elapsedFields(start, start).minutes, 1);
});

test('cli stop: without a timer it fails with a clear error and writes nothing', () => {
  const root = tmpDir();
  const r = cli(root, 'stop', '--title', 'T', '--description', 'D', '--person', 'ana');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no timer is running/);
  assert.equal(fs.existsSync(path.join(root, 'hourlog')), false);
});

test('cli stop: records a proposal with the timer minutes and deletes the timer', () => {
  const root = tmpDir();
  writeTimer(root, { start: Date.now() - 45 * 60000 });
  const r = cli(root, 'stop', '--title', 'T', '--description', 'D', '--category', 'CODE', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readTimer(root), undefined);
  const { entries } = readEntries(path.join(root, 'hourlog', 'entries', 'ana.csv'), cats);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].minutes, 45);
  assert.equal(entries[0].status, 'proposed');
  assert.equal(entries[0].with_agent, 'yes');
});

test('cli stop: invalid data leaves the timer running', () => {
  const root = tmpDir();
  writeTimer(root, { start: Date.now() - 10 * 60000 });
  const r = cli(root, 'stop', '--description', 'D', '--person', 'ana'); // the title is missing
  assert.equal(r.status, 1);
  assert.match(r.stderr, /title is empty/);
  assert.match(r.stderr, /timer is still running/);
  assert.notEqual(readTimer(root), undefined);
});

test('isValidDate: rejects dates that do not exist in the calendar', () => {
  assert.equal(isValidDate('2026-12-18'), true);
  assert.equal(isValidDate('2028-02-29'), true);
  assert.equal(isValidDate('2026-02-29'), false);
  assert.equal(isValidDate('2026-02-31'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('18/12/2026'), false);
  assert.equal(isValidDate(''), false);
});

test('formatShort: minutes, or hours with minutes', () => {
  assert.equal(formatShort(45), '45 min');
  assert.equal(formatShort(60), '1 h 00 min');
  assert.equal(formatShort(125), '2 h 05 min');
});

test('stats: today, week (Monday to Sunday), month, total; proposals do not count', () => {
  const now = new Date(2026, 11, 18, 12, 0); // Friday 18 December 2026
  const es = [
    entry({ date: '2026-12-18', minutes: 60, category: 'code', reference: 'B6', with_agent: 'yes' }),
    entry({ date: '2026-12-14', minutes: 30, category: 'meeting' }), // Monday of this week
    entry({ date: '2026-12-13', minutes: 20, category: 'code' }), // previous Sunday: outside the week
    entry({ date: '2026-11-30', minutes: 10, category: 'code' }), // another month
    entry({ date: '2026-12-18', minutes: 999, status: 'proposed' }),
  ];
  const st = buildStats(es, now);
  assert.equal(st.today, 60);
  assert.equal(st.week, 90);
  assert.equal(st.month, 110);
  assert.equal(st.total, 120);
  assert.equal(st.withAgent, 60);
  assert.equal(st.pending, 1);
  assert.deepEqual(st.byCategory, [['code', 90], ['meeting', 30]]);
  assert.deepEqual(Object.fromEntries(st.byReference), { B6: 60, '(no reference)': 60 });
});

test('stats: on a Sunday the week starts the previous Monday', () => {
  const sunday = new Date(2026, 11, 20, 9, 0);
  const st = buildStats([entry({ date: '2026-12-14', minutes: 5 }), entry({ date: '2026-12-13', minutes: 7 })], sunday);
  assert.equal(st.week, 5);
});

test('updateStoredConfig: changes only the categories and keeps the rest', () => {
  const root = tmpDir();
  fs.writeFileSync(path.join(root, '.hourlog.json'), JSON.stringify({ person: 'Ana', file: 'x/ana.csv' }));
  updateStoredConfig(root, { categories: [...cats, 'design'] });
  const config = loadConfig(root);
  assert.equal(config.person, 'Ana');
  assert.deepEqual(config.categories, [...cats, 'design']);
  // without a previous file it creates one
  const empty = tmpDir();
  updateStoredConfig(empty, { categories: ['a'] });
  assert.deepEqual(loadConfig(empty, { person: 'x' }).categories, ['a']);
});

test('cli add: accepts a new category saved in .hourlog.json', () => {
  const root = tmpDir();
  updateStoredConfig(root, { categories: [...cats, 'diseño'] });
  const r = cli(root, 'add', '--title', 'T', '--description', 'D', '--minutes', '5', '--category', 'Diseno', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  const { entries } = readEntries(path.join(root, 'hourlog', 'entries', 'ana.csv'), [...cats, 'diseño']);
  assert.equal(entries[0].category, 'diseño');
});

test('reassignCategory: moves the rows of one category to another and leaves the rest', () => {
  const file = tmpFile();
  const cats2 = [...cats, 'design'];
  appendEntry(file, entry({ title: 'A', category: 'design' }), cats2);
  appendEntry(file, entry({ title: 'B', category: 'code', status: 'proposed' }), cats2);
  appendEntry(file, entry({ title: 'C', category: 'design' }), cats2);
  assert.equal(reassignCategory(file, cats2, 'design', 'documentation'), 2);
  const { entries, errors } = readEntries(file, cats); // 'design' is no longer needed
  assert.deepEqual(errors, []);
  assert.deepEqual(entries.map((e) => e.category), ['documentation', 'code', 'documentation']);
  assert.equal(entries[1].status, 'proposed');
  assert.equal(reassignCategory(path.join(os.tmpdir(), 'does-not-exist.csv'), cats, 'a', 'b'), 0);
});

test('updateEntryAt: edits only the row at that position even if there are identical rows', () => {
  const file = tmpFile();
  for (const t of ['A', 'B', 'B']) appendEntry(file, entry({ title: t }), cats);
  const before = readEntries(file, cats).entries;
  assert.equal(updateEntryAt(file, cats, 2, before[2], { ...before[2], title: 'Edited', minutes: 99 }), true);
  const after = readEntries(file, cats).entries;
  assert.deepEqual(after.map((e) => e.title), ['A', 'B', 'Edited']);
  assert.equal(after[2].minutes, 99);
});

test('updateEntryAt: deleting with null removes only that row and keeps the others as they were', () => {
  const file = tmpFile();
  appendEntry(file, entry({ title: 'A', status: 'proposed' }), cats);
  appendEntry(file, entry({ title: 'B' }), cats);
  const before = readEntries(file, cats).entries;
  assert.equal(updateEntryAt(file, cats, 0, before[0], null), true);
  const after = readEntries(file, cats).entries;
  assert.deepEqual(after.map((e) => e.title), ['B']);
});

test('updateEntryAt: if the row changed since it was shown, it touches nothing and returns false', () => {
  const file = tmpFile();
  appendEntry(file, entry({ title: 'A' }), cats);
  appendEntry(file, entry({ title: 'B' }), cats);
  const shown = readEntries(file, cats).entries; // what the panel shows
  updateEntries(file, cats, (e) => (e.title === 'A' ? null : undefined)); // another process deletes row 0
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(updateEntryAt(file, cats, 1, shown[1], null), false); // position 1 no longer exists
  assert.equal(updateEntryAt(file, cats, 0, shown[1], { ...shown[1], title: 'X' }), true); // 'B' is now at 0
  assert.equal(updateEntryAt(file, cats, 0, shown[0], null), false); // 'A' is gone
  assert.notEqual(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(readEntries(file, cats).entries.map((e) => e.title), ['X']);
});

test('updateEntryAt: invalid data or a file with errors throw and leave the file unchanged', () => {
  const file = tmpFile();
  appendEntry(file, entry({ title: 'A' }), cats);
  const [a] = readEntries(file, cats).entries;
  const text = fs.readFileSync(file, 'utf8');
  assert.throws(() => updateEntryAt(file, cats, 0, a, { ...a, date: '2026-02-31' }), /date/);
  assert.throws(() => updateEntryAt(file, cats, 0, a, { ...a, title: '  ' }), /title/);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  fs.appendFileSync(file, 'garbage,x\n');
  assert.throws(() => updateEntryAt(file, cats, 0, a, null), /errors/);
});

test('updateEntryAt: editing trims the texts and normalizes the category', () => {
  const file = tmpFile();
  appendEntry(file, entry({ title: 'A' }), cats);
  const [a] = readEntries(file, cats).entries;
  updateEntryAt(file, cats, 0, a, { ...a, title: '  New  ', category: 'Documentation' });
  const [b] = readEntries(file, cats).entries;
  assert.equal(b.title, 'New');
  assert.equal(b.category, 'documentation');
});

test('team stats: adds up all people, sorts by person and includes those with 0', () => {
  const now = new Date(2026, 11, 18, 12, 0);
  const st = buildTeamStats(
    {
      ana: [entry({ date: '2026-12-18', minutes: 60, with_agent: 'yes' }), entry({ minutes: 500, status: 'proposed' })],
      luis: [entry({ date: '2026-12-17', minutes: 90, category: 'meeting' })],
      eva: [entry({ minutes: 40, status: 'proposed' })],
    },
    now,
  );
  assert.equal(st.total, 150);
  assert.equal(st.today, 60);
  assert.equal(st.week, 150);
  assert.equal(st.withAgent, 60);
  assert.equal(st.pending, 2);
  assert.deepEqual(st.byPerson, [['luis', 90], ['ana', 60], ['eva', 0]]);
  assert.deepEqual(st.byCategory, [['meeting', 90], ['code', 60]]);
});

test('team stats: with no people everything is zero', () => {
  const st = buildTeamStats({});
  assert.equal(st.total, 0);
  assert.deepEqual(st.byPerson, []);
});

test('listCsvFiles: only the .csv files, sorted; a folder that does not exist gives an empty list', () => {
  const dir = tmpDir();
  for (const f of ['luis.csv', 'ana.csv', 'notes.txt']) fs.writeFileSync(path.join(dir, f), '');
  assert.deepEqual(listCsvFiles(dir).map((f) => path.basename(f)), ['ana.csv', 'luis.csv']);
  assert.deepEqual(listCsvFiles(path.join(dir, 'does-not-exist')), []);
});

test('config: the name comes from override > .hourlog.local.json > .hourlog.json > git/system', () => {
  const root = tmpDir();
  const none = loadConfig(root);
  assert.ok(none.personSource === 'git' || none.personSource === 'system');

  fs.writeFileSync(path.join(root, '.hourlog.json'), JSON.stringify({ person: 'Shared' }));
  assert.deepEqual([loadConfig(root).person, loadConfig(root).personSource], ['Shared', 'shared']);

  updateLocalConfig(root, { person: 'Ana Pérez' });
  const local = loadConfig(root);
  assert.deepEqual([local.person, local.personSource], ['Ana Pérez', 'local']);
  assert.equal(path.basename(local.file), 'ana-perez.csv');

  const over = loadConfig(root, { person: 'Flag' });
  assert.deepEqual([over.person, over.personSource], ['Flag', 'override']);
});

test('config: .hourlog.local.json alone is enough to set the root, and categories stay shared', () => {
  const root = tmpDir();
  updateLocalConfig(root, { person: 'Ana' });
  updateStoredConfig(path.join(root), { categories: ['a', 'b'] });
  const sub = path.join(root, 'src', 'x');
  fs.mkdirSync(sub, { recursive: true });
  const c = loadConfig(sub);
  assert.equal(c.root, root);
  assert.equal(c.person, 'Ana');
  assert.deepEqual(c.categories, ['a', 'b']);
  // categories are not read from the local file
  fs.writeFileSync(path.join(root, '.hourlog.local.json'), JSON.stringify({ person: 'Ana', categories: ['zzz'] }));
  assert.deepEqual(loadConfig(root).categories, ['a', 'b']);
});

test('updateLocalConfig: keeps the other keys and rejects broken JSON', () => {
  const root = tmpDir();
  updateLocalConfig(root, { person: 'Ana' });
  updateLocalConfig(root, { file: 'other/ana.csv' });
  const c = loadConfig(root);
  assert.equal(c.person, 'Ana');
  assert.equal(c.file, path.resolve(root, 'other/ana.csv'));
  fs.writeFileSync(path.join(root, '.hourlog.local.json'), '{broken');
  assert.throws(() => updateLocalConfig(root, { person: 'X' }), /valid JSON/);
});

test('ensureGitignore: adds only what is missing, keeps the content and does not duplicate', () => {
  const root = tmpDir();
  assert.deepEqual(ensureGitignore(root), []); // without Git or a .gitignore it does nothing
  assert.equal(fs.existsSync(path.join(root, '.gitignore')), false);

  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.hourlog.local.json');
  assert.deepEqual(ensureGitignore(root), ['.hourlog/timer.json']);
  const text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert.match(text, /^node_modules\/\n\.hourlog\.local\.json\n/);
  assert.equal(text.match(/\.hourlog\.local\.json/g)?.length, 1);
  assert.deepEqual(ensureGitignore(root), []); // idempotent
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), text);
});

test('ensureGitignore: with .git it creates the file; it respects CRLF line breaks', () => {
  const git = tmpDir();
  fs.mkdirSync(path.join(git, '.git'));
  assert.deepEqual(ensureGitignore(git), ['.hourlog/timer.json', '.hourlog.local.json']);
  assert.match(fs.readFileSync(path.join(git, '.gitignore'), 'utf8'), /^# Hourlog/);

  const crlf = tmpDir();
  fs.writeFileSync(path.join(crlf, '.gitignore'), 'dist/\r\n');
  ensureGitignore(crlf);
  assert.equal(/[^\r]\n/.test(fs.readFileSync(path.join(crlf, '.gitignore'), 'utf8')), false);
});

test('cli add: uses the name in .hourlog.local.json without depending on Git', () => {
  const root = tmpDir();
  updateLocalConfig(root, { person: 'Lucía Gómez' });
  const r = cli(root, 'add', '--title', 'T', '--description', 'D', '--minutes', '5');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(root, 'hourlog', 'entries', 'lucia-gomez.csv')), true);
});

test('cli add: --start and --end give the minutes, across midnight too', () => {
  const root = tmpDir();
  assert.equal(cli(root, 'add', '--title', 'T', '--description', 'D', '--start', '09:00', '--end', '10:30', '--person', 'ana').status, 0);
  assert.equal(cli(root, 'add', '--title', 'N', '--description', 'D', '--start', '23:30', '--end', '00:15', '--person', 'ana').status, 0);
  const { entries } = readEntries(path.join(root, 'hourlog', 'entries', 'ana.csv'), cats);
  assert.deepEqual(entries.map((e) => e.minutes), [90, 45]);
});

test('cli status: without a timer it reports without error; with one it says since when and changes nothing', () => {
  const root = tmpDir();
  const none = cli(root, 'status', '--person', 'ana');
  assert.equal(none.status, 0);
  assert.match(none.stdout, /No timer is running/);

  const start = Date.now() - 50 * 60000;
  writeTimer(root, { start });
  const running = cli(root, 'status', '--person', 'ana');
  assert.equal(running.status, 0);
  assert.match(running.stdout, /running since \d\d:\d\d/);
  assert.match(running.stdout, /50 min/);
  assert.deepEqual(readTimer(root), { start });
});

test('cli start: creates the timer and fails without touching an existing one', () => {
  const root = tmpDir();
  const before = Date.now();
  const r = cli(root, 'start', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Timer started/);
  const t = readTimer(root);
  assert.ok(t && t.start >= before && t.start <= Date.now());

  const again = cli(root, 'start', '--ago', '30', '--person', 'ana');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already running/);
  assert.deepEqual(readTimer(root), t); // the original, intact
});

test('cli start --ago: starts N minutes ago and stop picks them up', () => {
  const root = tmpDir();
  assert.equal(cli(root, 'start', '--ago', '45', '--person', 'ana').status, 0);
  const r = cli(root, 'stop', '--title', 'T', '--description', 'D', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  const { entries } = readEntries(path.join(root, 'hourlog', 'entries', 'ana.csv'), cats);
  assert.equal(entries[0].minutes, 45);
  assert.equal(readTimer(root), undefined);
});

test('cli start: an invalid --ago fails and does not create the timer', () => {
  const root = tmpDir();
  for (const bad of ['abc', '1.5', '1441', '-5']) {
    const r = cli(root, 'start', `--ago=${bad}`, '--person', 'ana');
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /--ago must be a whole number of minutes between 0 and 1440/);
  }
  assert.equal(readTimer(root), undefined);
});

test('cli: command line mistakes are explained in plain words, not with Node internals', () => {
  const root = tmpDir();
  const negative = cli(root, 'start', '--ago', '-5');
  assert.equal(negative.status, 1);
  assert.match(negative.stderr, /the value of --ago starts with a dash\. Write it as --ago=VALUE/);
  assert.doesNotMatch(negative.stderr, /ambiguous|Did you forget/);

  const unknown = cli(root, 'add', '--titulo', 'x');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown option --titulo\. Run "hourlog --help"/);
  assert.doesNotMatch(unknown.stderr, /positional/);

  const missing = cli(root, 'add', '--title');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--title needs a value/);

  const flag = cli(root, 'status', '--help=x');
  assert.equal(flag.status, 1);
  assert.match(flag.stderr, /does not take a value/);
});

test('cli: help and unknown commands', () => {
  const root = tmpDir();
  const help = cli(root, '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /hourlog start \[--ago N\]/);
  assert.match(help.stdout, /--title/);
  assert.match(help.stdout, /hourlog cancel --confirm/);
  assert.match(help.stdout, /hourlog category remove/);
  assert.match(help.stdout, /hourlog category rename/);
  assert.match(help.stdout, /hourlog approve/);
  assert.match(help.stdout, /hourlog stats \[--team\]/);
  assert.match(help.stdout, /hourlog report/);
  const unknown = cli(root, 'bogus');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown command "bogus"/);
});

test('cli cancel: without --confirm it refuses, says how much time would be lost and changes nothing', () => {
  const root = tmpDir();
  const start = Date.now() - 30 * 60000;
  writeTimer(root, { start });
  const r = cli(root, 'cancel', '--person', 'ana');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refusing to discard/);
  assert.match(r.stderr, /30 min/);
  assert.match(r.stderr, /cancel --confirm/);
  assert.deepEqual(readTimer(root), { start });
  assert.equal(fs.existsSync(path.join(root, 'hourlog')), false);
});

test('cli cancel --confirm: discards the timer and records nothing', () => {
  const root = tmpDir();
  writeTimer(root, { start: Date.now() - 12 * 60000 });
  const r = cli(root, 'cancel', '--confirm', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Timer discarded/);
  assert.match(r.stdout, /12 min/);
  assert.match(r.stdout, /Nothing was recorded/);
  assert.equal(readTimer(root), undefined);
  assert.equal(fs.existsSync(path.join(root, 'hourlog')), false);
});

test('cli cancel: with no timer it fails whether or not --confirm is given', () => {
  const root = tmpDir();
  for (const args of [['cancel'], ['cancel', '--confirm']]) {
    const r = cli(root, ...args, '--person', 'ana');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no timer is running; there is nothing to discard/);
  }
});

test('cli start: when one is running, the error points to stop and to cancel --confirm', () => {
  const root = tmpDir();
  writeTimer(root, { start: Date.now() - 5 * 60000 });
  const r = cli(root, 'start', '--person', 'ana');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"stop"/);
  assert.match(r.stderr, /cancel --confirm/);
  assert.match(r.stderr, /expressly asked/);
});

const csvOf = (root: string, person = 'ana') => path.join(root, 'hourlog', 'entries', `${person}.csv`);

test('cli category list: prints the valid categories, one per line', () => {
  const root = tmpDir();
  const r = cli(root, 'category', 'list');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [...cats]);
});

test('cli category add: saves it in .hourlog.json, refreshes the instruction block and rejects duplicates', () => {
  const root = tmpDir();
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Mine\n\n<!-- hourlog:start -->\nold\n<!-- hourlog:end -->\n\nAfter\n');
  const r = cli(root, 'category', 'add', 'Design');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(loadConfig(root).categories, [...cats, 'Design']);
  const md = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.match(md, /Valid categories: code, documentation, meeting, review, presentation, other, Design\./);
  assert.match(md, /^# Mine/);
  assert.match(md, /After\n$/);
  assert.equal(fs.existsSync(path.join(root, 'CLAUDE.md')), false); // it only refreshes existing blocks

  const dup = cli(root, 'category', 'add', 'design');
  assert.equal(dup.status, 1);
  assert.match(dup.stderr, /already exists/);
  assert.equal(cli(root, 'category', 'add').status, 1);
  assert.match(cli(root, 'category', 'add', '   ').stderr, /cannot be empty/);
  assert.deepEqual(loadConfig(root).categories, [...cats, 'Design']);
});

test('cli category remove: refuses without --confirm, needs --move-to when it is used, and moves every person\'s entries', () => {
  const root = tmpDir();
  appendEntry(csvOf(root, 'ana'), entry({ title: 'A', category: 'review' }), cats);
  appendEntry(csvOf(root, 'luis'), entry({ title: 'L', category: 'review' }), cats);
  appendEntry(csvOf(root, 'luis'), entry({ title: 'M', category: 'code' }), cats);

  const noMove = cli(root, 'category', 'remove', 'review', '--confirm');
  assert.equal(noMove.status, 1);
  assert.match(noMove.stderr, /used by 2 entries/);
  assert.match(noMove.stderr, /--move-to/);

  const noConfirm = cli(root, 'category', 'remove', 'review', '--move-to', 'code');
  assert.equal(noConfirm.status, 1);
  assert.match(noConfirm.stderr, /refusing to remove "review"/);
  assert.match(noConfirm.stderr, /every person/);
  assert.match(noConfirm.stderr, /--confirm/);
  assert.ok(loadConfig(root).categories.includes('review'));

  const bad = cli(root, 'category', 'remove', 'review', '--move-to', 'review', '--confirm');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not one of the remaining categories/);

  const ok = cli(root, 'category', 'remove', 'Review', '--move-to', 'Code', '--confirm');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /2 entries moved to "code"/);
  const left = cats.filter((c) => c !== 'review');
  assert.deepEqual(loadConfig(root).categories, left);
  assert.deepEqual(readEntries(csvOf(root, 'ana'), left).entries.map((e) => e.category), ['code']);
  assert.deepEqual(readEntries(csvOf(root, 'luis'), left).entries.map((e) => e.category), ['code', 'code']);
});

test('cli category remove: an unused category goes with --confirm only; unknown or last one fail', () => {
  const root = tmpDir();
  assert.match(cli(root, 'category', 'remove', 'other').stderr, /refusing to remove "other"/);
  assert.match(cli(root, 'category', 'remove', 'other', '--move-to', 'code', '--confirm').stderr, /--move-to is not needed/);
  assert.equal(cli(root, 'category', 'remove', 'other', '--confirm').status, 0);
  assert.equal(loadConfig(root).categories.includes('other'), false);
  assert.match(cli(root, 'category', 'remove', 'nope', '--confirm').stderr, /does not exist/);

  const single = tmpDir();
  updateStoredConfig(single, { categories: ['only'] });
  assert.match(cli(single, 'category', 'remove', 'only', '--confirm').stderr, /at least one category must remain/);
  assert.match(cli(single, 'category', 'sing').stderr, /category list/);
});

test('cli category remove: if a CSV cannot be updated, nothing is removed from the list', () => {
  const root = tmpDir();
  appendEntry(csvOf(root, 'ana'), entry({ category: 'review' }), cats);
  fs.appendFileSync(csvOf(root, 'ana'), 'garbage\n');
  const r = cli(root, 'category', 'remove', 'review', '--move-to', 'code', '--confirm');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /was not removed/);
  assert.ok(loadConfig(root).categories.includes('review'));
});

test('cli proposals: lists only the pending ones with their row numbers', () => {
  const root = tmpDir();
  const none = cli(root, 'proposals', '--person', 'ana');
  assert.match(none.stdout, /No proposals are pending/);
  appendEntry(csvOf(root), entry({ title: 'Mine' }), cats);
  appendEntry(csvOf(root), entry({ title: 'P1', status: 'proposed', with_agent: 'yes' }), cats);
  appendEntry(csvOf(root), entry({ title: 'P2', status: 'proposed', with_agent: 'yes' }), cats);
  const r = cli(root, 'proposals', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 pending proposals/);
  assert.match(r.stdout, /row 2: .*"P1"/);
  assert.match(r.stdout, /row 3: .*"P2"/);
  assert.doesNotMatch(r.stdout, /Mine/);
});

test('cli approve: refuses without --confirm; with it confirms only that row', () => {
  const root = tmpDir();
  appendEntry(csvOf(root), entry({ title: 'P1', status: 'proposed', with_agent: 'yes' }), cats);
  appendEntry(csvOf(root), entry({ title: 'P2', status: 'proposed', with_agent: 'yes' }), cats);
  const before = fs.readFileSync(csvOf(root), 'utf8');

  const no = cli(root, 'approve', '--row', '1', '--person', 'ana');
  assert.equal(no.status, 1);
  assert.match(no.stderr, /refusing to approve/);
  assert.match(no.stderr, /"P1"/);
  assert.equal(fs.readFileSync(csvOf(root), 'utf8'), before);

  const ok = cli(root, 'approve', '--row', '1', '--confirm', '--person', 'ana');
  assert.equal(ok.status, 0, ok.stderr);
  const { entries } = readEntries(csvOf(root), cats);
  assert.deepEqual(entries.map((e) => [e.title, e.status, e.with_agent]), [['P1', 'confirmed', 'yes'], ['P2', 'proposed', 'yes']]);

  const again = cli(root, 'approve', '--row', '1', '--confirm', '--person', 'ana');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /not a proposal \(it is already confirmed\)/);
});

test('cli reject: refuses without --confirm; with it deletes only that proposal', () => {
  const root = tmpDir();
  appendEntry(csvOf(root), entry({ title: 'Keep' }), cats);
  appendEntry(csvOf(root), entry({ title: 'Drop', status: 'proposed', with_agent: 'yes' }), cats);
  const no = cli(root, 'reject', '--row', '2', '--person', 'ana');
  assert.equal(no.status, 1);
  assert.match(no.stderr, /refusing to reject \(delete\)/);
  assert.equal(readEntries(csvOf(root), cats).entries.length, 2);
  const ok = cli(root, 'reject', '--row', '2', '--confirm', '--person', 'ana');
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(readEntries(csvOf(root), cats).entries.map((e) => e.title), ['Keep']);
  assert.match(cli(root, 'reject', '--row', '1', '--confirm', '--person', 'ana').stderr, /not a proposal/); // confirmed ones are untouchable
});

test('cli approve --all: needs --confirm, skips confirmed entries and cannot be mixed with --row', () => {
  const root = tmpDir();
  appendEntry(csvOf(root), entry({ title: 'Done' }), cats);
  appendEntry(csvOf(root), entry({ title: 'P1', status: 'proposed', with_agent: 'yes' }), cats);
  appendEntry(csvOf(root), entry({ title: 'P2', status: 'proposed', with_agent: 'yes' }), cats);
  const no = cli(root, 'approve', '--all', '--person', 'ana');
  assert.equal(no.status, 1);
  assert.match(no.stderr, /these 2 proposals/);
  assert.match(cli(root, 'approve', '--all', '--row', '2', '--confirm', '--person', 'ana').stderr, /not both/);
  const ok = cli(root, 'approve', '--all', '--confirm', '--person', 'ana');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /2 proposals approved/);
  assert.deepEqual(readEntries(csvOf(root), cats).entries.map((e) => e.status), ['confirmed', 'confirmed', 'confirmed']);
  assert.match(cli(root, 'approve', '--all', '--confirm', '--person', 'ana').stderr, /no proposals are pending/);
});

test('cli approve: bad or missing rows are explained and change nothing', () => {
  const root = tmpDir();
  appendEntry(csvOf(root), entry({ status: 'proposed', with_agent: 'yes' }), cats);
  const before = fs.readFileSync(csvOf(root), 'utf8');
  assert.match(cli(root, 'approve', '--confirm', '--person', 'ana').stderr, /say which proposal/);
  for (const bad of ['0', '9', 'x', '1.5']) {
    assert.match(cli(root, 'approve', `--row=${bad}`, '--confirm', '--person', 'ana').stderr, /--row must be a row number/, bad);
  }
  assert.equal(fs.readFileSync(csvOf(root), 'utf8'), before);
});

test('cli: the instruction block explains categories and proposals and forbids acting on its own', async () => {
  const { agentSnippet } = await import('../src/core/agents.ts');
  const text = agentSnippet({ categories: ['a', 'b'] });
  for (const needle of ['list [--from', 'stats [--team] [--json]', 'report [--print]', 'category list', 'category add', 'category remove', 'proposals', 'approve --row N --confirm', 'reject --row N --confirm', 'Valid categories: a, b.']) {
    assert.ok(text.includes(needle), needle);
  }
  assert.match(text, /Never approve or reject a proposal on your own initiative/);
  assert.match(text, /Never run it with `--confirm` on your own initiative/);
});

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** A project with two people: ana (confirmed + proposed) and luis (confirmed). */
function teamProject() {
  const root = tmpDir();
  appendEntry(csvOf(root, 'ana'), entry({ date: '2026-01-10', minutes: 60, title: 'Old', reference: 'B1' }), cats);
  appendEntry(csvOf(root, 'ana'), entry({ date: todayStr(), minutes: 30, title: 'New', with_agent: 'yes' }), cats);
  appendEntry(csvOf(root, 'ana'), entry({ date: todayStr(), minutes: 99, title: 'Maybe', status: 'proposed', with_agent: 'yes' }), cats);
  appendEntry(csvOf(root, 'luis'), entry({ date: todayStr(), minutes: 45, title: 'Luis work', category: 'meeting' }), cats);
  return root;
}

test('cli list: shows my entries with the row numbers that approve uses, and never the team\'s', () => {
  const root = teamProject();
  const r = cli(root, 'list', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /row 1: 2026-01-10, 1 h 00 min, code, "Old" \[B1\], confirmed/);
  assert.match(r.stdout, /row 3: .*"Maybe".*\(agent\), proposed/);
  assert.doesNotMatch(r.stdout, /Luis work/);
  assert.match(r.stdout, /3 entries; confirmed time: 1 h 30 min\./);
});

test('cli list: filters by date and status, and validates them', () => {
  const root = teamProject();
  const proposed = cli(root, 'list', '--status', 'proposed', '--person', 'ana');
  assert.match(proposed.stdout, /"Maybe"/);
  assert.doesNotMatch(proposed.stdout, /"Old"/);
  const old = cli(root, 'list', '--to', '2026-02-01', '--person', 'ana');
  assert.match(old.stdout, /1 entry;/);
  assert.match(old.stdout, /"Old"/);
  assert.match(cli(root, 'list', '--from', '2030-01-01', '--person', 'ana').stdout, /No entries\./);
  assert.match(cli(root, 'list', '--from', '2026-02-31').stderr, /--from must be a real date/);
  assert.match(cli(root, 'list', '--from', '2026-03-01', '--to', '2026-01-01').stderr, /--from is after --to/);
  assert.match(cli(root, 'list', '--status', 'x').stderr, /--status must be/);
});

test('cli list --team: every person, with their name and their own row numbers; --json is parseable', () => {
  const root = teamProject();
  const r = cli(root, 'list', '--team', '--status', 'confirmed');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ana row 1:/m);
  assert.match(r.stdout, /^luis row 1: .*"Luis work"/m);
  assert.doesNotMatch(r.stdout, /Maybe/);
  const j = JSON.parse(cli(root, 'list', '--team', '--json').stdout);
  assert.equal(j.length, 4);
  assert.deepEqual(j.filter((x: { person: string }) => x.person === 'luis').map((x: { title: string }) => x.title), ['Luis work']);
  assert.equal(j[0].with_agent, 'no');
  assert.equal(cli(tmpDir(), 'list', '--person', 'ana').stdout.trim(), 'No entries.');
});

test('cli list: rows with errors are ignored with a warning, not a failure', () => {
  const root = teamProject();
  fs.appendFileSync(csvOf(root, 'ana'), 'garbage\n');
  const r = cli(root, 'list', '--person', 'ana');
  assert.equal(r.status, 0);
  assert.match(r.stderr, /1 row\(s\) with errors were ignored/);
  assert.match(r.stdout, /3 entries/);
});

test('cli stats: the same numbers as buildStats, only confirmed, individual then team', () => {
  const root = teamProject();
  const mine = JSON.parse(cli(root, 'stats', '--json', '--person', 'ana').stdout);
  const expected = buildStats(readEntries(csvOf(root, 'ana'), cats).entries);
  assert.equal(mine.scope, 'me');
  assert.equal(mine.total, 90);
  assert.equal(mine.today, 30);
  assert.equal(mine.pending, 1);
  const { scope, ...numbers } = mine;
  assert.equal(scope, 'me');
  assert.deepEqual(numbers, JSON.parse(JSON.stringify(expected)));
  assert.equal('byPerson' in mine, false);

  const team = JSON.parse(cli(root, 'stats', '--team', '--json', '--person', 'ana').stdout);
  assert.equal(team.scope, 'team');
  assert.equal(team.total, 135);
  assert.equal(team.today, 75);
  assert.deepEqual(team.byPerson, [['ana', 90], ['luis', 45]]);

  const text = cli(root, 'stats', '--team', '--person', 'ana').stdout;
  assert.match(text, /Total: 2 h 15 min/);
  assert.match(text, /With AI agent: 30 min \(22%\)/);
  assert.match(text, /By person:\n  ana: 1 h 30 min\n  luis: 45 min/);
  assert.match(text, /By reference:/);
  assert.doesNotMatch(cli(root, 'stats', '--person', 'ana').stdout, /By person/);
  assert.match(cli(tmpDir(), 'stats', '--person', 'x').stdout, /Total: 0 min/);
});

test('cli report: writes a new file each time with everyone\'s hours, and --print shows it', () => {
  const root = teamProject();
  const r = cli(root, 'report', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  const file = /Report saved to (.+)/.exec(r.stdout)?.[1].trim() ?? '';
  assert.match(path.basename(file), /^report-\d{4}-\d\d-\d\d-\d{6}\.md$/);
  const md = fs.readFileSync(file, 'utf8');
  assert.match(md, /Total confirmed: \*\*2 h 15 min/);
  assert.match(md, /\| luis \|/);
  assert.doesNotMatch(r.stdout, /# Hours log/);
  assert.match(cli(root, 'report', '--print', '--person', 'ana').stdout, /# Hours log/);
  assert.match(cli(tmpDir(), 'report').stderr, /no hours CSVs yet/);
});

test('cli report: --format json and csv write a file with that extension; --detail adds the list', () => {
  const root = teamProject();
  const j = cli(root, 'report', '--format', 'json', '--print', '--person', 'ana');
  assert.equal(j.status, 0, j.stderr);
  assert.match(/Report saved to (.+)/.exec(j.stdout)?.[1].trim() ?? '', /\.json$/);
  assert.equal(JSON.parse(j.stdout.slice(j.stdout.indexOf('{'))).total_minutes, 135);
  const c = cli(root, 'report', '--format', 'csv', '--person', 'ana');
  assert.match(/Report saved to (.+)/.exec(c.stdout)?.[1].trim() ?? '', /\.csv$/);
  assert.match(cli(root, 'report', '--detail', '--print', '--person', 'ana').stdout, /## Detail of the entries/);
  assert.match(cli(root, 'report', '--format', 'pdf', '--person', 'ana').stderr, /--format must be md, json or csv/);
});

test('cli report: --from/--to limit the period and are validated like in list', () => {
  const root = teamProject();
  const r = cli(root, 'report', '--print', '--from', '2026-01-01', '--to', '2026-01-31', '--person', 'ana');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Total confirmed: \*\*1 h 00 min/);
  assert.match(cli(root, 'report', '--from', 'nope', '--person', 'ana').stderr, /--from must be a real date/);
  assert.match(cli(root, 'report', '--from', '2026-02-01', '--to', '2026-01-01', '--person', 'ana').stderr, /--from is after --to/);
});

test('team: writeReport never overwrites, and lists ignored rows; readTeam names people by their CSV', () => {
  const root = teamProject();
  fs.appendFileSync(csvOf(root, 'luis'), 'garbage\n');
  const config = loadConfig(root, { person: 'ana' });
  assert.deepEqual(Object.keys(readTeam(config).byPerson), ['ana', 'luis']);
  const a = writeReport(config, new Date(2026, 11, 18, 9, 5, 7));
  const b = writeReport(config, new Date(2026, 11, 18, 9, 5, 8));
  assert.ok(a && b && a.file !== b.file);
  assert.match(path.basename(a.file), /^report-2026-12-18-090507\.md$/);
  assert.match(a.content, /## Rows ignored because of errors\n\n- luis\.csv: row 3: /);
  assert.equal(writeReport(loadConfig(tmpDir(), { person: 'x' })), undefined);
});

test('lock: runs the function, releases the lock, and is re-entrant inside one process', () => {
  const file = tmpFile();
  assert.equal(withFileLock(file, () => withFileLock(file, () => 'inner')), 'inner');
  assert.equal(fs.existsSync(lockFileFor(file)), false);
  assert.throws(() => withFileLock(file, () => { throw new Error('boom'); }), /boom/);
  assert.equal(fs.existsSync(lockFileFor(file)), false); // released even if the function fails
  assert.equal(withFileLock(file, () => 1), 1);
});

test('lock: a lock left by a dead process is discarded once it is stale', () => {
  const file = tmpFile();
  fs.writeFileSync(lockFileFor(file), '');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(lockFileFor(file), old, old);
  assert.equal(withFileLock(file, () => 'ran', { staleMs: 1000, timeoutMs: 500 }), 'ran');
  assert.equal(fs.existsSync(lockFileFor(file)), false);
});

test('lock: another process holding it makes us wait, then fail if it takes too long', async () => {
  const file = tmpFile();
  const lockModule = path.resolve('src/core/lock.ts').replace(/\\/g, '/');
  const holder = spawn(
    process.execPath,
    ['--input-type=module', '-e', `import { withFileLock } from 'file:///${lockModule}'; withFileLock(process.argv[1], () => { console.log('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200); });`, file],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await new Promise<void>((resolve) => holder.stdout.once('data', () => resolve()));
  const t0 = Date.now();
  assert.throws(() => withFileLock(file, () => 1, { timeoutMs: 150 }), /being modified by another process/);
  assert.ok(Date.now() - t0 >= 140);
  assert.equal(withFileLock(file, () => 'got it', { timeoutMs: 5000 }), 'got it'); // waits for the holder to finish
  await new Promise((resolve) => holder.once('close', resolve));
});

test('concurrency: a row added while another process is rewriting the file is not lost', async () => {
  const file = csvOf(tmpDir());
  appendEntry(file, entry({ title: 'p1', status: 'proposed', with_agent: 'yes' }), cats);
  const url = (p: string) => `file:///${path.resolve(p).replace(/\\/g, '/')}`;
  // A slow rewrite: it has already read the file when it prints "reading", then it takes 700 ms to finish.
  const script = `import { updateEntries } from '${url('src/core/entries.ts')}';
    let first = true;
    updateEntries(process.argv[1], ${JSON.stringify(cats)}, (e) => {
      if (first) { first = false; console.log('reading'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700); }
      return { ...e, status: 'confirmed' };
    });`;
  const slow = spawn(process.execPath, ['--input-type=module', '-e', script, file], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve) => slow.stdout.once('data', () => resolve()));
  appendEntry(file, entry({ title: 'late' }), cats); // without the lock this row would be overwritten by the rewrite
  await new Promise((resolve) => slow.once('close', resolve));
  const { entries, errors } = readEntries(file, cats);
  assert.deepEqual(errors, []);
  assert.deepEqual(entries.map((e) => [e.title, e.status]), [['p1', 'confirmed'], ['late', 'confirmed']]);
});

test('concurrency: several CLI processes adding and approving at once leave a valid file with every row', async () => {
  const root = tmpDir();
  const file = csvOf(root);
  for (const t of ['p1', 'p2', 'p3']) appendEntry(file, entry({ title: t, status: 'proposed', with_agent: 'yes' }), cats);
  const run = (...args: string[]) =>
    new Promise<number | null>((resolve) =>
      spawn(process.execPath, [path.resolve('src/cli/cli.ts'), ...args, '--person', 'ana'], { cwd: root, stdio: 'ignore' }).once('close', resolve),
    );
  const codes = await Promise.all([
    ...Array.from({ length: 8 }, (_, i) => run('add', '--title', `c${i}`, '--description', 'd', '--minutes', '5')),
    ...Array.from({ length: 4 }, () => run('approve', '--all', '--confirm')),
  ]);
  assert.deepEqual(codes.slice(0, 8), Array(8).fill(0));
  const { entries, errors } = readEntries(file, cats);
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 11);
  assert.equal(fs.existsSync(lockFileFor(file)), false);
});

test('versions: compared numerically, and read from the marker of the CLI copy', () => {
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0);
  assert.ok(compareVersions('0.3.0', '0.3.0') === 0);
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'a.js'), '#!/usr/bin/env node\n// hourlog-cli-version:1.2.3\ncode');
  fs.writeFileSync(path.join(dir, 'b.js'), 'no marker here');
  assert.equal(installedCliVersion(path.join(dir, 'a.js')), '1.2.3');
  assert.equal(installedCliVersion(path.join(dir, 'b.js')), undefined);
});

/** A project set up for agents with the given CLI copy, plus a "bundled" CLI to upgrade it to. */
function upgradeProject(installed: string | null) {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, '.hourlog'), { recursive: true });
  if (installed !== null) fs.writeFileSync(path.join(root, '.hourlog', 'hourlog.js'), installed);
  const bundled = path.join(tmpDir(), 'hourlog.js');
  fs.writeFileSync(bundled, '#!/usr/bin/env node\n// hourlog-cli-version:0.3.0\nNEW');
  return { root, bundled, config: { root, categories: ['a', 'b'] } };
}

test('upgrade: an older CLI copy and block are brought up to date; files without a block are not created', () => {
  const { root, bundled, config } = upgradeProject('old cli without marker');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Mine\n\n<!-- hourlog:start -->\nold text\n<!-- hourlog:end -->\n\nTail\n');
  const r = upgradeAgentSetup(config, bundled, '0.3.0');
  assert.equal(r.upgraded, true);
  assert.equal(r.from, 'older');
  assert.deepEqual(r.files, ['.hourlog/hourlog.js', 'AGENTS.md']);
  assert.equal(fs.readFileSync(path.join(root, '.hourlog', 'hourlog.js'), 'utf8'), fs.readFileSync(bundled, 'utf8'));
  const md = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.match(md, /^# Mine/);
  assert.match(md, /category rename/);
  assert.match(md, /Valid categories: a, b\./);
  assert.match(md, /Tail\n$/);
  assert.doesNotMatch(md, /old text/);
  assert.equal(fs.existsSync(path.join(root, 'CLAUDE.md')), false);
  // already current: nothing else happens
  assert.deepEqual(upgradeAgentSetup(config, bundled, '0.3.0'), { upgraded: false, files: [], warnings: [] });
});

test('upgrade: never downgrades, never touches a project that was not set up', () => {
  const newer = upgradeProject('// hourlog-cli-version:0.9.0\nNEWER');
  assert.equal(upgradeAgentSetup(newer.config, newer.bundled, '0.3.0').upgraded, false);
  assert.match(fs.readFileSync(path.join(newer.root, '.hourlog', 'hourlog.js'), 'utf8'), /NEWER/);
  const same = upgradeProject('// hourlog-cli-version:0.3.0\nSAME');
  assert.equal(upgradeAgentSetup(same.config, same.bundled, '0.3.0').upgraded, false);

  const bare = upgradeProject(null);
  assert.equal(upgradeAgentSetup(bare.config, bare.bundled, '0.3.0').upgraded, false);
  assert.equal(fs.existsSync(path.join(bare.root, '.hourlog', 'hourlog.js')), false);
  assert.equal(upgradeAgentSetup({ root: tmpDir(), categories: [] }, bare.bundled, '0.3.0').upgraded, false);
});

test('upgrade: a file with a broken marker is reported but does not stop the CLI from being updated', () => {
  const { root, bundled, config } = upgradeProject('old');
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'x\n<!-- hourlog:start -->\nno end\n');
  const before = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  const r = upgradeAgentSetup(config, bundled, '0.3.0');
  assert.equal(r.upgraded, true);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /unpaired Hourlog marker/);
  assert.equal(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), before);
});

test('cli --version: prints the version, or "development" when run from the sources', () => {
  assert.equal(cli(tmpDir(), '--version').stdout.trim(), 'development');
});

test('cli category rename: changes the list, every person\'s entries and the instruction block', () => {
  const root = tmpDir();
  appendEntry(csvOf(root, 'ana'), entry({ category: 'review' }), cats);
  appendEntry(csvOf(root, 'luis'), entry({ category: 'review' }), cats);
  appendEntry(csvOf(root, 'luis'), entry({ category: 'code' }), cats);
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '<!-- hourlog:start -->\nx\n<!-- hourlog:end -->\n');
  const r = cli(root, 'category', 'rename', 'Review', 'peer-review');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"review" is now "peer-review" \(2 entries updated\)/);
  const next = cats.map((c) => (c === 'review' ? 'peer-review' : c));
  assert.deepEqual(loadConfig(root).categories, next); // same position in the list
  assert.deepEqual(readEntries(csvOf(root, 'ana'), next).entries.map((e) => e.category), ['peer-review']);
  assert.deepEqual(readEntries(csvOf(root, 'luis'), next).entries.map((e) => e.category), ['peer-review', 'code']);
  assert.match(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), /peer-review/);
  // changing only the capitalization is allowed
  assert.equal(cli(root, 'category', 'rename', 'peer-review', 'Peer-Review').status, 0);
  assert.ok(loadConfig(root).categories.includes('Peer-Review'));
});

test('cli category rename: bad names are explained and change nothing', () => {
  const root = tmpDir();
  assert.match(cli(root, 'category', 'rename', 'nope', 'x').stderr, /does not exist/);
  assert.match(cli(root, 'category', 'rename', 'code').stderr, /needs the old and the new name/);
  assert.match(cli(root, 'category', 'rename', 'code', 'meeting').stderr, /already exists/);
  assert.match(cli(root, 'category', 'rename', 'code', '  ').stderr, /cannot be empty/);
  assert.match(cli(root, 'category', 'rename', 'code', 'code').stderr, /already has that name/);
  assert.equal(fs.existsSync(path.join(root, '.hourlog.json')), false);
});

test('cli category rename: if a CSV cannot be updated, the list and the entries are left as they were', () => {
  const root = tmpDir();
  appendEntry(csvOf(root, 'ana'), entry({ category: 'review' }), cats);
  appendEntry(csvOf(root, 'luis'), entry({ category: 'review' }), cats);
  fs.appendFileSync(csvOf(root, 'ana'), 'garbage\n'); // ana's file cannot be rewritten
  const r = cli(root, 'category', 'rename', 'review', 'peer-review');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /was not renamed/);
  assert.deepEqual(loadConfig(root).categories, [...cats]);
  assert.deepEqual(readEntries(csvOf(root, 'luis'), cats).entries.map((e) => e.category), ['review']); // put back
});
