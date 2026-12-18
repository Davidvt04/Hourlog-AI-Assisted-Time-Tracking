import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { registerHooks } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.ts';
import { appendEntry, DEFAULT_CATEGORIES, type Entry } from '../src/core/entries.ts';

// The panel imports `vscode`, which only exists inside the editor: point it at a stub.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'vscode') return { url: new URL('./support/vscode-stub.ts', import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
  },
});
const { HourlogPanel } = await import('../src/extension/panel.ts');
type Panel = InstanceType<typeof HourlogPanel>;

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
const project = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hourlog-panel-'));
  return { root, file: (p: string) => path.join(root, 'hourlog', 'entries', `${p}.csv`) };
};
const make = (root: string, section: 'actions' | 'recent' | 'stats', opts: { timer?: number; scope?: 'mine' | 'team' } = {}): Panel =>
  new HourlogPanel(section, () => loadConfig(root, { person: 'ana' }), () => opts.timer, () => opts.scope ?? 'mine');
const labels = (p: Panel) => p.getChildren().map((n) => String(n.label));
const find = (p: Panel, label: string) => p.getChildren().find((n) => String(n.label) === label);

test('panel: without an open folder every section asks for one', () => {
  for (const section of ['actions', 'recent', 'stats'] as const) {
    const p = new HourlogPanel(section, () => undefined, () => undefined, () => 'mine');
    assert.deepEqual(labels(p), ['Open a folder to use Hourlog']);
  }
});

test('panel actions: start or stop depending on the timer, and who you are', () => {
  const { root } = project();
  const idle = make(root, 'actions');
  assert.equal(find(idle, 'Start timer')?.command?.command, 'hourlog.start');
  assert.equal(find(idle, 'Discard timer'), undefined);
  assert.equal(find(idle, 'Person: ana')?.command?.command, 'hourlog.setPerson');

  const running = make(root, 'actions', { timer: Date.now() - 75 * 60000 });
  assert.equal(find(running, 'Start timer'), undefined);
  assert.match(String(find(running, 'Stop and record')?.description), /running: 1:15/);
  assert.equal(find(running, 'Discard timer')?.command?.command, 'hourlog.cancel');
});

test('panel actions: lists agent proposals with their position, expanded only if there are any', () => {
  const { root, file } = project();
  const none = make(root, 'actions');
  assert.equal(find(none, 'Agent proposals')?.collapsibleState, 0);

  appendEntry(file('ana'), entry({ title: 'Mine' }), cats);
  appendEntry(file('ana'), entry({ title: 'Idea', status: 'proposed', with_agent: 'yes' }), cats);
  const p = make(root, 'actions');
  const proposals = find(p, 'Agent proposals');
  assert.equal(proposals?.description, '1');
  assert.equal(proposals?.collapsibleState, 2);
  const [child] = p.getChildren(proposals);
  assert.equal(child.label, 'Idea');
  assert.equal(child.contextValue, 'proposal');
  assert.equal(child.index, 1); // position in the CSV, which edit and delete rely on
  assert.equal(child.entry?.title, 'Idea');
});

test('panel actions: warns when the CSV has rows with errors', () => {
  const { root, file } = project();
  appendEntry(file('ana'), entry(), cats);
  fs.appendFileSync(file('ana'), 'garbage\n');
  assert.equal(find(make(root, 'actions'), 'The CSV has rows with errors')?.command?.command, 'hourlog.openCsv');
});

test('panel recent: only confirmed, newest date first, last written first on ties, at most 15', () => {
  const { root, file } = project();
  assert.deepEqual(labels(make(root, 'recent')), ['No confirmed entries yet']);
  appendEntry(file('ana'), entry({ title: 'old', date: '2026-12-01' }), cats);
  appendEntry(file('ana'), entry({ title: 'tie-a', date: '2026-12-10' }), cats);
  appendEntry(file('ana'), entry({ title: 'tie-b', date: '2026-12-10' }), cats);
  appendEntry(file('ana'), entry({ title: 'pending', date: '2026-12-20', status: 'proposed' }), cats);
  assert.deepEqual(labels(make(root, 'recent')), ['tie-b', 'tie-a', 'old']);
  const first = make(root, 'recent').getChildren()[0];
  assert.equal(first.index, 2);
  assert.equal(first.contextValue, 'entry');

  for (let i = 0; i < 20; i++) appendEntry(file('ana'), entry({ title: `n${i}`, date: '2026-11-01' }), cats);
  assert.equal(make(root, 'recent').getChildren().length, 15);
});

test('panel stats: just me, with the toggle first and the numbers of the panel', () => {
  const { root, file } = project();
  assert.deepEqual(labels(make(root, 'stats')), ['Just me', 'No data yet']);
  appendEntry(file('ana'), entry({ minutes: 90, with_agent: 'yes', reference: 'B6' }), cats);
  appendEntry(file('ana'), entry({ minutes: 10, status: 'proposed' }), cats);
  appendEntry(file('luis'), entry({ minutes: 500 }), cats);
  const p = make(root, 'stats');
  assert.equal(String(p.getChildren()[0].label), 'Just me');
  assert.equal(find(p, 'Total')?.description, '1 h 30 min');
  assert.equal(find(p, 'With AI agent')?.description, '1 h 30 min · 100 %');
  assert.match(String(find(p, 'Unconfirmed')?.description), /1 proposal/);
  assert.equal(find(p, 'By person'), undefined);
  const byRef = find(p, 'By reference');
  assert.deepEqual(p.getChildren(byRef).map((n) => n.label), ['B6']);
});

test('panel stats: team mode adds everyone and the breakdown by person', () => {
  const { root, file } = project();
  appendEntry(file('ana'), entry({ minutes: 60 }), cats);
  appendEntry(file('luis'), entry({ minutes: 120, category: 'meeting' }), cats);
  const p = make(root, 'stats', { scope: 'team' });
  assert.equal(String(p.getChildren()[0].label), 'Team (all people)');
  assert.equal(find(p, 'Total')?.description, '3 h 00 min');
  const people = find(p, 'By person');
  assert.equal(people?.collapsibleState, 2);
  assert.deepEqual(p.getChildren(people).map((n) => [n.label, n.description]), [
    ['luis', '2 h 00 min · 67 %'],
    ['ana', '1 h 00 min · 33 %'],
  ]);
  fs.appendFileSync(file('luis'), 'garbage\n');
  assert.match(String(find(make(root, 'stats', { scope: 'team' }), 'Some files have rows with errors')?.description), /luis\.csv/);
});

test('panel: refresh notifies the listeners', () => {
  const { root } = project();
  const p = make(root, 'recent');
  let fired = 0;
  p.onDidChangeTreeData(() => fired++);
  p.refresh();
  p.refresh();
  assert.equal(fired, 2);
});
