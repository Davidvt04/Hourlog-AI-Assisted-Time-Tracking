import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { INSTRUCTION_FILES, writeAgentsSnippet } from '../core/agents.ts';
import { categoryNameError, countCategory, moveEntries, saveCategoryList } from '../core/categories.ts';
import { upgradeAgentSetup } from '../core/upgrade.ts';
import { loadConfig, updateLocalConfig, updateStoredConfig, type Config } from '../core/config.ts';
import { ensureGitignore } from '../core/gitignore.ts';
import {
  appendEntry,
  isValidDate,
  readEntries,
  updateEntries,
  updateEntryAt,
  type Entry,
} from '../core/entries.ts';
import { buildReportBlocks } from '../core/report.ts';
import { readTeam, reportPath, writeReport } from '../core/team.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../core/timer.ts';
import { HourlogPanel, type Node, type StatsScope } from './panel.ts';
import { renderPdf } from './pdf.ts';

const pad = (n: number) => String(n).padStart(2, '0');
const dateOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/**
 * A project that was set up for agents keeps its own copy of the CLI and of the instruction block. When the
 * extension is newer, it brings both up to date, so the agents never work with outdated commands.
 */
function upgradeProject(ctx: vscode.ExtensionContext) {
  const config = getConfig(true);
  if (!config) return;
  try {
    const result = upgradeAgentSetup(config, ctx.asAbsolutePath(path.join('dist', 'hourlog.js')), ctx.extension.packageJSON.version);
    for (const w of result.warnings) vscode.window.showWarningMessage(`Hourlog: ${w}`);
    if (result.upgraded) {
      vscode.window.showInformationMessage(
        `Hourlog: the agent CLI and instructions in this project were updated to ${result.to} (${result.files.join(', ')}). You may want to commit them.`,
      );
    }
  } catch (e) {
    vscode.window.showWarningMessage(`Hourlog: could not update the agent CLI in this project: ${(e as Error).message}`);
  }
}

function getConfig(quiet = false): Config | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    if (!quiet) vscode.window.showErrorMessage('Hourlog needs an open folder to save the hours CSV.');
    return undefined;
  }
  try {
    // The name is not read from VS Code settings: the agents' CLI cannot see them. It goes in .hourlog.local.json.
    return loadConfig(folder.uri.fsPath);
  } catch (e) {
    if (!quiet) vscode.window.showErrorMessage((e as Error).message);
    return undefined;
  }
}

const SCOPE_KEY = 'hourlog.statsScope';
const NEW_CATEGORY = '$(add) New category…';

/** Saves the category list in .hourlog.json (which the CLI reads too) and in the instruction files. */
function saveCategories(config: Config, categories: string[]): void {
  // If an instruction file cannot be updated, the categories are already saved: a warning is shown but nothing is cancelled.
  const warnings = saveCategoryList(config, categories);
  for (const w of warnings) vscode.window.showWarningMessage(`Hourlog: ${w}`);
}

const categoryNameCheck = (config: Config, current?: string) => (v: string) =>
  categoryNameError(v, config.categories, current);

/** Asks for the name of a new category and saves it. Returns the name, or undefined if cancelled or it fails. */
async function addCategory(config: Config): Promise<string | undefined> {
  const raw = await vscode.window.showInputBox({
    title: 'Hourlog: new category',
    prompt: 'Name of the category',
    ignoreFocusOut: true,
    validateInput: categoryNameCheck(config),
  });
  if (raw === undefined) return undefined;
  const name = raw.trim();
  try {
    saveCategories(config, [...config.categories, name]);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return undefined;
  }
  vscode.window.showInformationMessage(`Hourlog: category “${name}” added.`);
  return name;
}

async function renameCategory(config: Config) {
  const old = await vscode.window.showQuickPick(config.categories, {
    title: 'Hourlog: rename category',
    placeHolder: 'Which category do you want to rename?',
    ignoreFocusOut: true,
  });
  if (old === undefined) return;
  const raw = await vscode.window.showInputBox({
    title: `Hourlog: rename “${old}”`,
    prompt: 'New name. The entries that already use it are updated.',
    value: old,
    ignoreFocusOut: true,
    validateInput: categoryNameCheck(config, old),
  });
  const name = raw?.trim();
  if (!name || name === old) return;
  try {
    saveCategories(config, config.categories.map((c) => (c === old ? name : c)));
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return;
  }
  const { moved, failed } = moveEntries(config, old, name);
  if (failed.length) {
    vscode.window.showWarningMessage(
      `Hourlog: “${old}” is now called “${name}”, but these files could not be updated and their rows keep the old name: ${failed.join(' | ')}`,
    );
  } else {
    vscode.window.showInformationMessage(`Hourlog: “${old}” is now “${name}” (${moved} entry(ies) updated).`);
  }
}

async function deleteCategory(config: Config) {
  if (config.categories.length <= 1) {
    vscode.window.showInformationMessage('Hourlog: at least one category must remain.');
    return;
  }
  const old = await vscode.window.showQuickPick(config.categories, {
    title: 'Hourlog: delete category',
    placeHolder: 'Which category do you want to delete?',
    ignoreFocusOut: true,
  });
  if (old === undefined) return;
  const others = config.categories.filter((c) => c !== old);
  const used = countCategory(config, old);
  let target: string | undefined;
  if (used > 0) {
    // If they were not moved, those rows would become invalid and be ignored in the report.
    target = await vscode.window.showQuickPick(others, {
      title: `Hourlog: “${old}” is used by ${used} entry(ies)`,
      placeHolder: 'Which category should I move them to?',
      ignoreFocusOut: true,
    });
    if (target === undefined) return;
  }
  const detail = target ? `The ${used} entry(ies) that use it will move to “${target}”.` : 'No entry uses it.';
  const ok = await vscode.window.showWarningMessage(`Delete the category “${old}”?`, { modal: true, detail }, 'Delete');
  if (!ok) return;
  if (target) {
    const { failed } = moveEntries(config, old, target);
    if (failed.length) {
      // Some rows still have the category: it is not deleted so they do not become invalid.
      vscode.window.showErrorMessage(
        `Hourlog: “${old}” was not deleted because these could not be updated: ${failed.join(' | ')}`,
      );
      return;
    }
  }
  try {
    saveCategories(config, others);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return;
  }
  vscode.window.showInformationMessage(`Hourlog: category “${old}” deleted.`);
}

async function manageCategories(config: Config) {
  const action = await vscode.window.showQuickPick(
    [
      { label: '$(add) Add category', run: addCategory },
      { label: '$(edit) Rename category', run: renameCategory },
      { label: '$(trash) Delete category', run: deleteCategory },
    ],
    { title: 'Hourlog: categories', placeHolder: config.categories.join(', '), ignoreFocusOut: true },
  );
  if (action) await action.run(config);
}

/** Asks the user for the fields of an entry. Returns undefined if cancelled. */
async function askEntry(
  config: Config,
  base: { date: string; minutes: number; start: string; end: string },
  opts: { askDate?: boolean; initial?: Entry } = {},
): Promise<Entry | undefined> {
  const initial = opts.initial; // when editing, each step starts from the current value
  const total = opts.askDate ? 7 : 6;
  let step = 0;
  const prefix = initial ? 'Hourlog · edit' : 'Hourlog';
  const title = (name: string) => `${prefix} (${++step}/${total}): ${name}`;
  const first = (current: string | undefined, all: string[]) =>
    current === undefined ? all : [current, ...all.filter((c) => c !== current)]; // the current one, first in the list

  let date = base.date;
  if (opts.askDate) {
    const input = await vscode.window.showInputBox({
      title: title('date'),
      prompt: 'Day you worked (YYYY-MM-DD)',
      value: base.date,
      ignoreFocusOut: true,
      validateInput: (v) => (isValidDate(v.trim()) ? undefined : 'Use the format YYYY-MM-DD with a real date'),
    });
    if (input === undefined) return undefined;
    date = input.trim();
  }
  const entryTitle = await vscode.window.showInputBox({
    title: title('title'),
    prompt: 'Short summary of what you did',
    value: initial?.title,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'The title is required'),
  });
  if (entryTitle === undefined) return undefined;
  const description = await vscode.window.showInputBox({
    title: title('description'),
    prompt: 'What was done',
    value: initial?.description,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'The description is required'),
  });
  if (description === undefined) return undefined;
  const reference = await vscode.window.showInputBox({
    title: title('reference (optional)'),
    prompt: 'Issue, ticket, URL... Used to group in the report',
    value: initial?.reference,
    ignoreFocusOut: true,
  });
  if (reference === undefined) return undefined;
  let category = await vscode.window.showQuickPick([...first(initial?.category, config.categories), NEW_CATEGORY], {
    title: title('category'),
    ignoreFocusOut: true,
  });
  if (category === undefined) return undefined;
  if (category === NEW_CATEGORY) {
    category = await addCategory(config);
    if (category === undefined) return undefined;
  }
  const agent = await vscode.window.showQuickPick(first(initial && (initial.with_agent === 'yes' ? 'Yes' : 'No'), ['No', 'Yes']), {
    title: title('did you work with an AI agent?'),
    ignoreFocusOut: true,
  });
  if (agent === undefined) return undefined;
  const minutes = await vscode.window.showInputBox({
    title: title('minutes'),
    value: String(base.minutes),
    ignoreFocusOut: true,
    validateInput: (v) => (/^\d+$/.test(v) && +v >= 1 && +v <= 1440 ? undefined : 'Whole number between 1 and 1440'),
  });
  if (minutes === undefined) return undefined;
  return {
    date,
    minutes: Number(minutes),
    start: base.start,
    end: base.end,
    title: entryTitle,
    description,
    reference,
    category,
    with_agent: agent === 'Yes' ? 'yes' : 'no',
    status: 'confirmed',
  };
}

function save(config: Config, entry: Entry): boolean {
  try {
    // The configuration is reloaded: the category may have been created while the form was being filled in.
    const fresh = getConfig(true) ?? config;
    appendEntry(fresh.file, entry, fresh.categories);
    vscode.window.showInformationMessage(`Hourlog: ${entry.minutes} min recorded in ${path.basename(config.file)}.`);
    return true;
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return false;
  }
}

async function reviewProposals(action: 'confirm' | 'reject') {
  const config = getConfig();
  if (!config) return;
  const { entries, errors } = readEntries(config.file, config.categories);
  if (errors.length) {
    vscode.window.showErrorMessage(`Hourlog: the CSV has errors. ${errors[0]}`);
    return;
  }
  const proposals = entries.filter((e) => e.status === 'proposed');
  if (!proposals.length) {
    vscode.window.showInformationMessage('Hourlog: there are no pending proposals.');
    return;
  }
  const items = proposals.map((e) => ({
    label: e.title,
    description: `${e.minutes} min · ${e.date} · ${e.category}`,
    detail: e.description,
    entry: e,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    title: `Hourlog: proposals to ${action}`,
    canPickMany: true,
    matchOnDetail: true,
    ignoreFocusOut: true,
  });
  if (!picked?.length) return;
  applyProposals(config, picked.map((p) => p.entry), action);
}

function applyProposals(config: Config, targets: Entry[], action: 'confirm' | 'reject') {
  // The entries read are new objects on each read, so they are compared by content.
  const key = (e: Entry) => JSON.stringify(e);
  const keys = new Set(targets.map(key));
  try {
    const n = updateEntries(config.file, config.categories, (e) => {
      if (e.status !== 'proposed' || !keys.has(key(e))) return undefined;
      return action === 'confirm' ? { ...e, status: 'confirmed' } : null;
    });
    vscode.window.showInformationMessage(`Hourlog: ${n} proposal(s) ${action === 'confirm' ? 'confirmed' : 'rejected'}.`);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
  }
}

const AGENT_PROMPT =
  'Close the Hourlog session: run `node .hourlog/hourlog.js stop --title "..." --description "..." --category "..."` with a title, a description and a category for what we did in this session. The timer computes the minutes.';

async function setupAgents(ctx: vscode.ExtensionContext) {
  const config = getConfig();
  if (!config) return;
  const targets = await vscode.window.showQuickPick(
    [
      { label: 'AGENTS.md', description: 'Codex, Copilot, Cursor and other agents', picked: true },
      { label: 'CLAUDE.md', description: 'Claude Code (does not read AGENTS.md)' },
    ],
    {
      title: 'Hourlog: where should I write the instructions for the agent?',
      placeHolder: 'If the file already exists, only the Hourlog block is added or updated',
      canPickMany: true,
      ignoreFocusOut: true,
    },
  );
  if (!targets?.length) return; // cancelled: nothing is touched

  const hourlogDir = path.join(config.root, '.hourlog');
  fs.mkdirSync(hourlogDir, { recursive: true });
  fs.copyFileSync(ctx.asAbsolutePath(path.join('dist', 'hourlog.js')), path.join(hourlogDir, 'hourlog.js'));
  // .hourlog.json is shared: it only holds the categories. The personal name and CSV go in .hourlog.local.json.
  updateStoredConfig(config.root, { categories: config.categories });
  const ignored = ensureGitignore(config.root);

  const written: string[] = [];
  const failed: string[] = [];
  for (const t of targets) {
    try {
      writeAgentsSnippet(config, t.label, true);
      written.push(t.label);
    } catch (e) {
      failed.push((e as Error).message);
    }
  }
  if (written.length) {
    vscode.window.showInformationMessage(
      `Hourlog: created .hourlog.json and .hourlog/hourlog.js, and instructions in ${written.join(' and ')}.${ignored.length ? ' Added to .gitignore: ' + ignored.join(', ') + '.' : ''}`,
    );
  }
  if (failed.length) vscode.window.showErrorMessage(`Hourlog: ${failed.join(' ')}`);
  // Without a name set, your CSV depends on Git or the system: it is asked for here, once.
  if (config.personSource === 'git' || config.personSource === 'system') await setPerson(config);
}

/** Sets your name in .hourlog.local.json (not committed to Git). Your hours CSV is named after it. */
async function setPerson(config: Config) {
  const raw = await vscode.window.showInputBox({
    title: 'Hourlog: your name',
    prompt: 'Your hours CSV is named after it. It is saved in .hourlog.local.json, which is not committed to Git.',
    value: config.person,
    ignoreFocusOut: true,
    validateInput: (v) => (!v.trim() ? 'The name cannot be empty' : v.trim().length > 60 ? 'At most 60 characters' : undefined),
  });
  const name = raw?.trim();
  if (!name || (name === config.person && config.personSource === 'local')) return;
  try {
    updateLocalConfig(config.root, { person: name });
    ensureGitignore(config.root);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return;
  }
  // Your CSV is named after you: if the name changes, the panel would read a different file. Offer to keep what was recorded.
  const after = getConfig(true);
  if (after && after.file !== config.file && fs.existsSync(config.file) && !fs.existsSync(after.file)) {
    const ok = await vscode.window.showWarningMessage(
      `Your hours are in ${path.basename(config.file)}`,
      {
        modal: true,
        detail: `With the name “${name}”, Hourlog will read ${path.basename(after.file)}, which does not exist yet. Rename your current CSV to keep your entries?`,
      },
      'Rename CSV',
    );
    if (ok) {
      try {
        fs.renameSync(config.file, after.file);
      } catch (e) {
        vscode.window.showErrorMessage(`Hourlog: could not rename the CSV: ${(e as Error).message}`);
      }
    }
  }
  vscode.window.showInformationMessage(`Hourlog: your name is now “${name}”.`);
}

export function activate(ctx: vscode.ExtensionContext) {
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  status.command = 'hourlog.toggle';
  // The timer lives in .hourlog/timer.json so the agents' CLI can see it too.
  const state = () => {
    const config = getConfig(true);
    return config ? readTimer(config.root) : undefined;
  };

  // Statistics scope: just me or the whole team. Remembered per project.
  const statsScope = () => ctx.workspaceState.get<StatsScope>(SCOPE_KEY, 'mine');
  const sections = { 'hourlog.panel': 'actions', 'hourlog.recent': 'recent', 'hourlog.stats': 'stats' } as const;
  const panels = Object.entries(sections).map(([viewId, section]) => {
    const panel = new HourlogPanel(section, () => getConfig(true), () => state()?.start, statsScope);
    ctx.subscriptions.push(vscode.window.registerTreeDataProvider(viewId, panel));
    return panel;
  });
  const refreshPanels = () => panels.forEach((p) => p.refresh());

  // Refreshes the panel when any CSV or the configuration changes (also when an agent writes).
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.csv');
  watcher.onDidChange(() => refreshPanels());
  watcher.onDidCreate(() => refreshPanels());
  watcher.onDidDelete(() => refreshPanels());
  // When an agent closes the timer with `hourlog stop`, the file disappears: refresh the status bar.
  const timerWatcher = vscode.workspace.createFileSystemWatcher('**/.hourlog/timer.json');
  timerWatcher.onDidChange(() => render());
  timerWatcher.onDidCreate(() => render());
  timerWatcher.onDidDelete(() => render());
  // .hourlog.json (categories) and .hourlog.local.json (name, file) may be changed by an agent's CLI too.
  const configWatcher = vscode.workspace.createFileSystemWatcher('**/.hourlog{,.local}.json');
  configWatcher.onDidChange(() => refreshPanels());
  configWatcher.onDidCreate(() => refreshPanels());
  configWatcher.onDidDelete(() => refreshPanels());
  ctx.subscriptions.push(watcher, timerWatcher, configWatcher);
  upgradeProject(ctx);

  const render = () => {
    panels[0].refresh(); // only the actions section shows the timer
    const s = state();
    if (s) {
      const mins = Math.floor((Date.now() - s.start) / 60000);
      status.text = `$(watch) Hourlog ${Math.floor(mins / 60)}:${pad(mins % 60)}`;
      status.tooltip = `Running since ${timeOf(new Date(s.start))}. Click to stop and record.`;
    } else {
      status.text = '$(clock) Hourlog';
      status.tooltip = 'Click to start the timer';
    }
    status.show();
  };
  render();
  const timer = setInterval(render, 15000);

  const reg = (id: string, fn: (...args: any[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  const start = async (minutesAgo = 0) => {
    if (state()) return vscode.window.showInformationMessage('Hourlog: the timer is already running.');
    const config = getConfig();
    if (!config) return;
    writeTimer(config.root, { start: Date.now() - minutesAgo * 60000 });
    render();
  };

  const stop = async () => {
    const s = state();
    if (!s) return vscode.window.showInformationMessage('Hourlog: the timer is not running.');
    const config = getConfig();
    if (!config) return;
    if (fs.existsSync(path.join(config.root, '.hourlog', 'hourlog.js'))) {
      const who = await vscode.window.showQuickPick(
        [
          { label: 'Fill it in myself', action: 'self' },
          { label: 'Let the agent fill it in', description: 'copies the instruction for your agent to the clipboard', action: 'agent' },
          { label: 'Discard timer', description: 'without recording anything', action: 'discard' },
        ],
        { title: 'Hourlog: stop timer', ignoreFocusOut: true },
      );
      if (!who) return; // cancelled: the timer keeps running
      if (who.action === 'discard') return vscode.commands.executeCommand('hourlog.cancel'); // asks for confirmation
      if (who.action === 'agent') {
        await vscode.env.clipboard.writeText(AGENT_PROMPT);
        vscode.window.showInformationMessage(
          'Hourlog: instruction copied. Paste it into your agent\'s chat; the timer keeps running until it runs "hourlog stop".',
        );
        return;
      }
    }
    const entry = await askEntry(config, elapsedFields(s.start));
    if (!entry) return; // cancelled: the timer keeps running
    if (save(config, entry)) {
      clearTimer(config.root);
      render();
    }
  };

  reg('hourlog.start', () => start());
  reg('hourlog.startAgo', async () => {
    const v = await vscode.window.showInputBox({
      prompt: 'How many minutes ago did you start?',
      validateInput: (x) => (/^\d+$/.test(x) && +x <= 1440 ? undefined : 'Whole number between 0 and 1440'),
    });
    if (v !== undefined) await start(Number(v));
  });
  reg('hourlog.stop', stop);
  reg('hourlog.toggle', () => (state() ? stop() : start()));
  reg('hourlog.cancel', async () => {
    if (!state()) return;
    const ok = await vscode.window.showWarningMessage('Discard the timer without recording?', { modal: true }, 'Discard');
    const config = getConfig();
    if (ok && config) {
      clearTimer(config.root);
      render();
    }
  });
  reg('hourlog.addManual', async () => {
    const config = getConfig();
    if (!config) return;
    const entry = await askEntry(config, { date: dateOf(new Date()), minutes: 30, start: '', end: '' }, { askDate: true });
    if (entry) save(config, entry);
  });
  const withConfig = (fn: (config: Config) => unknown) => async () => {
    const config = getConfig();
    if (config) await fn(config);
  };
  reg('hourlog.addCategory', withConfig(addCategory));
  reg('hourlog.renameCategory', withConfig(renameCategory));
  reg('hourlog.deleteCategory', withConfig(deleteCategory));
  reg('hourlog.manageCategories', withConfig(manageCategories));
  reg('hourlog.setPerson', withConfig(async (config) => {
    await setPerson(config);
    refreshPanels();
  }));
  reg('hourlog.confirm', () => reviewProposals('confirm'));
  reg('hourlog.reject', () => reviewProposals('reject'));
  reg('hourlog.refresh', () => refreshPanels());
  reg('hourlog.toggleStatsScope', async () => {
    await ctx.workspaceState.update(SCOPE_KEY, statsScope() === 'mine' ? 'team' : 'mine');
    refreshPanels();
  });
  const one = (action: 'confirm' | 'reject') => (n?: Node) => {
    const config = getConfig();
    if (config && n?.entry) applyProposals(config, [n.entry], action);
  };
  reg('hourlog.confirmOne', one('confirm'));
  reg('hourlog.rejectOne', one('reject'));

  // Applies a change to an entry of the panel (edit it or, with null, delete it).
  const changeEntry = (config: Config, n: Node, next: Entry | null, done: string) => {
    if (!n.entry || n.index === undefined) return;
    const fresh = getConfig(true) ?? config; // the category may have been created while editing
    try {
      if (updateEntryAt(fresh.file, fresh.categories, n.index, n.entry, next)) {
        vscode.window.showInformationMessage(`Hourlog: entry “${n.entry.title}” ${done}.`);
      } else {
        vscode.window.showWarningMessage('Hourlog: the file changed and the entry is no longer where it was. Nothing was modified; try again.');
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    }
    refreshPanels();
  };
  reg('hourlog.editEntry', async (n?: Node) => {
    const config = getConfig();
    const old = n?.entry;
    if (!config || !n || !old) return;
    const edited = await askEntry(config, old, { askDate: true, initial: old });
    if (!edited) return;
    changeEntry(config, n, { ...edited, status: old.status }, 'updated'); // a proposal stays a proposal
  });
  reg('hourlog.deleteEntry', async (n?: Node) => {
    const config = getConfig();
    const old = n?.entry;
    if (!config || !n || !old) return;
    const ok = await vscode.window.showWarningMessage(
      `Delete the entry “${old.title}”?`,
      { modal: true, detail: `${old.minutes} min · ${old.date}. This cannot be undone.` },
      'Delete',
    );
    if (ok) changeEntry(config, n, null, 'deleted');
  });
  reg('hourlog.openCsv', async () => {
    const config = getConfig();
    if (!config) return;
    if (!fs.existsSync(config.file)) {
      return vscode.window.showInformationMessage('Hourlog: there is no CSV yet; it is created when the first entry is recorded.');
    }
    await vscode.window.showTextDocument(vscode.Uri.file(config.file));
  });
  reg('hourlog.reportPdf', async () => {
    const config = getConfig();
    if (!config) return;
    const { files, byPerson, problems } = readTeam(config);
    if (!files.length) return vscode.window.showInformationMessage('Hourlog: there are no hours CSVs yet.');

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
    const period = await vscode.window.showQuickPick(
      [
        { label: 'All the time', range: {} as { from?: string; to?: string } },
        { label: 'This month', range: { from: dateOf(monthStart), to: dateOf(now) } },
        { label: 'Last month', range: { from: dateOf(lastMonthStart), to: dateOf(lastMonthEnd) } },
        { label: 'Custom range...', range: undefined },
      ],
      { title: 'Hourlog report (PDF): which period?' },
    );
    if (!period) return;
    let range = period.range;
    if (!range) {
      const validate = (v: string) => (isValidDate(v.trim()) ? undefined : 'A real date as YYYY-MM-DD');
      const from = await vscode.window.showInputBox({ prompt: 'From (YYYY-MM-DD)', validateInput: validate });
      if (from === undefined) return;
      const to = await vscode.window.showInputBox({
        prompt: 'To (YYYY-MM-DD)',
        validateInput: (v) => validate(v) ?? (v.trim() < from.trim() ? 'It is before the start date' : undefined),
      });
      if (to === undefined) return;
      range = { from: from.trim(), to: to.trim() };
    }
    const detail = await vscode.window.showQuickPick(
      [
        { label: 'Summary only', withDetail: false },
        { label: 'Summary and the detail of every entry', withDetail: true },
      ],
      { title: 'Hourlog report (PDF): how much detail?' },
    );
    if (!detail) return;

    let logo: Buffer | undefined;
    try {
      logo = fs.readFileSync(path.join(ctx.extensionPath, 'media', 'logo.png'));
    } catch {
      // Without the logo the report is still valid.
    }
    const blocks = buildReportBlocks(byPerson, {
      ...range,
      project: path.basename(config.root),
      now,
      categories: config.categories,
      detail: detail.withDetail,
    });
    const file = reportPath(config, now, 'pdf');
    try {
      fs.mkdirSync(config.reportsDir, { recursive: true });
      fs.writeFileSync(file, await renderPdf(blocks, { logo }));
    } catch (err) {
      return vscode.window.showErrorMessage(`Hourlog: could not create the PDF (${err instanceof Error ? err.message : err}).`);
    }
    if (problems.length) vscode.window.showWarningMessage(`Hourlog: ${problems.length} CSV row(s) with errors were left out of the report.`);
    const open = 'Open';
    const choice = await vscode.window.showInformationMessage(`Hourlog: report saved to ${path.relative(config.root, file)}`, open);
    if (choice === open) await vscode.env.openExternal(vscode.Uri.file(file));
  });

  reg('hourlog.report', async () => {
    const config = getConfig();
    if (!config) return;
    const report = writeReport(config);
    if (!report) return vscode.window.showInformationMessage('Hourlog: there are no hours CSVs yet.');
    const reportFile = report.file;
    await vscode.window.showTextDocument(vscode.Uri.file(reportFile));
    vscode.window.showInformationMessage(`Hourlog: report saved to ${path.relative(config.root, reportFile)}`);
  });
  reg('hourlog.setupAgents', () => setupAgents(ctx));

  ctx.subscriptions.push(status, { dispose: () => clearInterval(timer) });
}

export function deactivate() {}
