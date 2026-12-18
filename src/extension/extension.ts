import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { loadConfig, updateLocalConfig, updateStoredConfig, type Config } from '../core/config.ts';
import { ensureGitignore } from '../core/gitignore.ts';
import {
  appendEntry,
  isValidDate,
  normalizeCategory,
  listCsvFiles,
  readEntries,
  reassignCategory,
  updateEntries,
  updateEntryAt,
  type Entry,
} from '../core/entries.ts';
import { buildReport } from '../core/report.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../core/timer.ts';
import { HourlogPanel, type Node, type StatsScope } from './panel.ts';

const pad = (n: number) => String(n).padStart(2, '0');
const dateOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function getConfig(quiet = false): Config | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    if (!quiet) vscode.window.showErrorMessage('Hourlog needs an open folder to save the hours CSV.');
    return undefined;
  }
  const s = vscode.workspace.getConfiguration('hourlog');
  try {
    // The name is not read from VS Code settings: the agents' CLI cannot see them. It goes in .hourlog.local.json.
    return loadConfig(folder.uri.fsPath, {
      file: s.get<string>('file'),
      categories: s.get<string[]>('categories'),
    });
  } catch (e) {
    if (!quiet) vscode.window.showErrorMessage((e as Error).message);
    return undefined;
  }
}

const SCOPE_KEY = 'hourlog.statsScope';
const NEW_CATEGORY = '$(add) New category…';

const MAX_CATEGORY = 40;

/** Saves the category list where it is read: .hourlog.json (read by the CLI), the VS Code setting if it is in use, and the instruction files. */
async function saveCategories(config: Config, categories: string[]): Promise<void> {
  updateStoredConfig(config.root, { categories });
  // The VS Code setting, if in use, takes priority in the extension.
  const setting = vscode.workspace.getConfiguration('hourlog');
  if (setting.get<string[]>('categories')?.length) {
    await setting.update('categories', categories, vscode.ConfigurationTarget.Workspace);
  }
  // Keeps the list up to date in the instruction files that already have the block.
  // If one fails, the categories are already saved: a warning is shown but nothing is cancelled.
  for (const f of INSTRUCTION_FILES) {
    try {
      writeAgentsSnippet({ ...config, categories }, f, false);
    } catch (e) {
      vscode.window.showWarningMessage(`Hourlog: ${(e as Error).message}`);
    }
  }
}

/** All the hours CSVs (one per person), which share the same category list. */
function csvFiles(config: Config): string[] {
  return listCsvFiles(path.dirname(config.file));
}

/** How many valid entries use the category, across all the CSVs. */
function countCategory(config: Config, name: string): number {
  return csvFiles(config).reduce(
    (n, f) => n + readEntries(f, config.categories).entries.filter((e) => e.category === name).length,
    0,
  );
}

/** Moves the entries of one category to another in all the CSVs. Returns the files that could not be touched. */
function moveEntries(config: Config, from: string, to: string): { moved: number; failed: string[] } {
  let moved = 0;
  const failed: string[] = [];
  for (const f of csvFiles(config)) {
    try {
      moved += reassignCategory(f, config.categories, from, to);
    } catch (e) {
      failed.push(`${path.basename(f)}: ${(e as Error).message.replace(/\s*\n\s*/g, ' ')}`);
    }
  }
  return { moved, failed };
}

const categoryNameCheck = (config: Config, current?: string) => (v: string) => {
  const name = v.trim();
  if (!name) return 'The name cannot be empty';
  if (name.length > MAX_CATEGORY) return `At most ${MAX_CATEGORY} characters`;
  const same = normalizeCategory(name, config.categories);
  if (same && same !== current) return 'That category already exists';
  return undefined;
};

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
    await saveCategories(config, [...config.categories, name]);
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
    await saveCategories(config, config.categories.map((c) => (c === old ? name : c)));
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
    await saveCategories(config, others);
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

const SNIPPET_START = '<!-- hourlog:start -->';
const SNIPPET_END = '<!-- hourlog:end -->';

function agentSnippet(config: Config): string {
  return `${SNIPPET_START}
## Time tracking (Hourlog)

If the person started the Hourlog timer and asks you to close the session (or you finish the work), close it with:

\`\`\`
node .hourlog/hourlog.js stop --title "..." --description "..." --category "<category>" [--reference "..."]
\`\`\`

The minutes, date and times come from the timer: do not provide them. If the command says no timer is running, do not make one up: tell the person. Only in that case, or if they ask you to, record an estimate with:

\`\`\`
node .hourlog/hourlog.js add --title "..." --description "..." --minutes N --category "<category>" [--reference "..."]
\`\`\`

To check or start the timer:

\`\`\`
node .hourlog/hourlog.js status
node .hourlog/hourlog.js start [--ago N]
\`\`\`

- \`status\` only reports. Run \`start\` only if the person asks you to; \`--ago N\` starts it N minutes ago. If one is already running, it fails: do not restart it or write \`.hourlog/timer.json\` by hand.
- Never discard a timer on your own initiative. \`node .hourlog/hourlog.js cancel --confirm\` throws the running timer away without recording anything, and that time is lost: use it only if the person expressly asks you to. Without \`--confirm\` it refuses and tells you how much time would be lost.
- Valid categories: ${config.categories.join(', ')}.
- Do not edit the hours CSVs by hand: always use this command. If it fails, read the error and fix the data.
- Your entries are saved as \`proposed\`; the person confirms them from VS Code. Do not confirm them yourself.
- The time is an honest estimate of your part of the session; do not invent long durations.
${SNIPPET_END}
`;
}

/** Instruction files where the block can go. Claude Code reads CLAUDE.md; other agents, AGENTS.md. */
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const;

/**
 * Writes the Hourlog block into an instruction file. If `create` is false, it only updates a block
 * that already exists. Throws if the file has an unpaired Hourlog marker (it does not touch it).
 */
function writeAgentsSnippet(config: Config, fileName: string, create: boolean) {
  const file = path.join(config.root, fileName);
  const snippet = agentSnippet(config);
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const start = text.indexOf(SNIPPET_START);
  const end = text.indexOf(SNIPPET_END);
  if ((start === -1) !== (end === -1) || (start !== -1 && end < start)) {
    throw new Error(`${fileName} has an unpaired Hourlog marker; fix it by hand. The file was not modified.`);
  }
  const hasBlock = start !== -1;
  if (!hasBlock && !create) return;
  if (hasBlock) {
    text = text.slice(0, start) + snippet.trimEnd() + text.slice(end + SNIPPET_END.length);
  } else {
    text = text ? text.replace(/\s*$/, '\n\n') + snippet : snippet;
  }
  fs.writeFileSync(file, text, 'utf8');
}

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

  // Refreshes the panel when any CSV changes (also when an agent writes) or the settings change.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.csv');
  watcher.onDidChange(() => refreshPanels());
  watcher.onDidCreate(() => refreshPanels());
  watcher.onDidDelete(() => refreshPanels());
  // When an agent closes the timer with `hourlog stop`, the file disappears: refresh the status bar.
  const timerWatcher = vscode.workspace.createFileSystemWatcher('**/.hourlog/timer.json');
  timerWatcher.onDidChange(() => render());
  timerWatcher.onDidCreate(() => render());
  timerWatcher.onDidDelete(() => render());
  ctx.subscriptions.push(
    watcher,
    timerWatcher,
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('hourlog') && refreshPanels()),
  );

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
  reg('hourlog.report', async () => {
    const config = getConfig();
    if (!config) return;
    const dir = path.dirname(config.file);
    const byPerson: Record<string, Entry[]> = {};
    const problems: string[] = [];
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.csv')) : [];
    for (const f of files) {
      const { entries, errors } = readEntries(path.join(dir, f), config.categories);
      byPerson[path.basename(f, '.csv')] = entries;
      problems.push(...errors.map((e) => `${f}: ${e}`));
    }
    if (!files.length) return vscode.window.showInformationMessage('Hourlog: there are no hours CSVs yet.');
    let content = buildReport(byPerson);
    if (problems.length) content += `\n## Rows ignored because of errors\n\n${problems.map((p) => `- ${p}`).join('\n')}\n`;
    // Unique name with the time: a previous report is never overwritten.
    const now = new Date();
    const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const reportFile = path.join(config.reportsDir, `report-${dateOf(now)}-${stamp}.md`);
    fs.mkdirSync(config.reportsDir, { recursive: true });
    fs.writeFileSync(reportFile, content, 'utf8');
    await vscode.window.showTextDocument(vscode.Uri.file(reportFile));
    vscode.window.showInformationMessage(`Hourlog: report saved to ${path.relative(config.root, reportFile)}`);
  });
  reg('hourlog.setupAgents', () => setupAgents(ctx));

  ctx.subscriptions.push(status, { dispose: () => clearInterval(timer) });
}

export function deactivate() {}
