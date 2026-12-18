import { parseArgs } from 'node:util';
import { categoryNameError, countCategory, moveEntries, saveCategoryList } from '../core/categories.ts';
import { loadConfig } from '../core/config.ts';
import { appendEntry, normalizeCategory, readEntries, updateEntries, updateEntryAt, type Entry } from '../core/entries.ts';
import { formatShort } from '../core/report.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../core/timer.ts';

const HELP = `Hourlog - time tracking

Usage:
  hourlog start [--ago N]
  hourlog status
  hourlog cancel --confirm
  hourlog add --title "..." --description "..." --minutes N [options]
  hourlog stop --title "..." --description "..." [options]
  hourlog validate
  hourlog category list
  hourlog category add "name"
  hourlog category remove "name" [--move-to "other"] --confirm
  hourlog proposals
  hourlog approve (--row N | --all) --confirm
  hourlog reject (--row N | --all) --confirm

Options of start (starts the timer, the same one the extension uses):
  --ago N   start N minutes ago (0 to 1440; default 0). Fails if one is already running.

status shows whether a timer is running and since when. It changes nothing.

cancel --confirm discards the running timer WITHOUT recording anything; the time is lost.
  Use it only if the person has expressly asked you to. Without --confirm it refuses, changes
  nothing, and tells you how much time would be lost.

category list shows the valid categories. category add adds one (use it only if the person asks, or
  if none fits). category remove deletes one and ALSO changes the CSV of every person: the entries
  that use it move to --move-to (required if any does). It cannot be undone, so it refuses without
  --confirm; use --confirm only if the person expressly asked you to remove that category.
  Both keep .hourlog.json and the AGENTS.md / CLAUDE.md blocks up to date.

proposals lists the entries with status proposed in your CSV, with a row number. It changes nothing.
approve confirms a proposal; reject deletes it (it cannot be undone). Both refuse without --confirm
  and show you the entry. Use --confirm only after the person expressly told you, in this
  conversation, to approve or reject it; never approve your own proposals on your own initiative.
  --all applies to every proposal; use it only if the person asked for all of them.

Options of add:
  --date YYYY-MM-DD   (default: today)
  --start HH:MM --end HH:MM   (if you do not give --minutes, it is computed from these)
  --reference "..."   issue, ticket, URL...
  --category "..."    default: the first category (code)

Options of stop (closes the timer the person started in VS Code):
  The minutes, date and start and end times come from the timer; do not provide them.
  Accepts --reference and --category. Fails if no timer is running.

General options:
  --file PATH   CSV to use (default: the one in .hourlog.local.json or .hourlog.json)
  --person NAME   (default: the one in .hourlog.local.json; if missing, git user.name)

The entries created by this command always have with_agent=yes and status=proposed:
the person must confirm them from the extension. Do not edit the CSV by hand.`;

const pad = (n: number) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}

/** Reads the command line. Node's own parse errors are in English but cryptic, so they are rephrased. */
function parseCommandLine() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        title: { type: 'string' },
        description: { type: 'string' },
        minutes: { type: 'string' },
        ago: { type: 'string' },
        date: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        reference: { type: 'string' },
        category: { type: 'string' },
        'move-to': { type: 'string' },
        row: { type: 'string' },
        all: { type: 'boolean' },
        file: { type: 'string' },
        person: { type: 'string' },
        confirm: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    const option = /'(-{1,2}[\w-]+)/.exec(err.message)?.[1] ?? 'an option';
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      fail(`unknown option ${option}. Run "hourlog --help" to see the valid options.`);
    }
    if (err.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
      if (/ambiguous/.test(err.message)) fail(`the value of ${option} starts with a dash. Write it as ${option}=VALUE.`);
      if (/does not take an argument/.test(err.message)) fail(`${option} does not take a value.`);
      fail(`${option} needs a value.`);
    }
    fail(err.message);
  }
}

type Values = ReturnType<typeof parseCommandLine>['values'];
type Cfg = ReturnType<typeof loadConfig>;

function categoryCommand(config: Cfg, action: string | undefined, rawName: string | undefined, values: Values) {
  const cats = config.categories;
  if (action === 'list') return console.log(cats.join('\n'));
  if (action !== 'add' && action !== 'remove') fail('use "category list", "category add NAME" or "category remove NAME".');
  if (rawName === undefined) fail(`category ${action} needs the name of the category.`);
  const name = rawName.trim();

  if (action === 'add') {
    const problem = categoryNameError(name, cats);
    if (problem) fail(`${problem}: "${name}". Valid categories: ${cats.join(', ')}.`);
    const warnings = saveCategoryList(config, [...cats, name]);
    console.log(`Category "${name}" added. Valid categories: ${[...cats, name].join(', ')}.`);
    for (const w of warnings) console.error(`Warning: ${w}`);
    return;
  }

  const old = normalizeCategory(name, cats);
  if (!old) fail(`category "${name}" does not exist. Valid categories: ${cats.join(', ')}.`);
  if (cats.length <= 1) fail('at least one category must remain.');
  const others = cats.filter((c) => c !== old);
  const used = countCategory(config, old);
  let target: string | undefined;
  if (used > 0) {
    if (values['move-to'] === undefined) {
      fail(
        `"${old}" is used by ${used} ${used === 1 ? 'entry' : 'entries'}. Say where they should go with --move-to (one of: ${others.join(', ')}). Nothing was changed.`,
      );
    }
    target = normalizeCategory(values['move-to'], others);
    if (!target) fail(`--move-to "${values['move-to']}" is not one of the remaining categories: ${others.join(', ')}.`);
  } else if (values['move-to'] !== undefined) {
    fail(`no entry uses "${old}", so --move-to is not needed.`);
  }
  if (!values.confirm) {
    fail(
      `refusing to remove "${old}": ${target ? `the ${used} ${used === 1 ? 'entry' : 'entries'} that use it, in the CSV of every person, would move to "${target}"; ` : 'no entry uses it; '}this cannot be undone. Nothing was changed. If the person expressly asked you to remove it, repeat the command with --confirm.`,
    );
  }
  if (target) {
    const { failed } = moveEntries(config, old, target);
    if (failed.length) {
      fail(`"${old}" was not removed because these files could not be updated: ${failed.join(' | ')}`);
    }
  }
  const warnings = saveCategoryList(config, others);
  console.log(
    `Category "${old}" removed${target ? `; its ${used} ${used === 1 ? 'entry' : 'entries'} moved to "${target}"` : ''}. Valid categories: ${others.join(', ')}.`,
  );
  for (const w of warnings) console.error(`Warning: ${w}`);
}

const describe = (e: Entry) => `${e.date}, ${e.minutes} min, ${e.category}, "${e.title}"`;

function proposalCommand(config: Cfg, command: 'proposals' | 'approve' | 'reject', values: Values) {
  const { entries, errors } = readEntries(config.file, config.categories);
  if (errors.length) fail(`${config.file}\n${errors.join('\n')}`);
  const pending = entries.map((e, i) => ({ e, row: i + 1 })).filter((x) => x.e.status === 'proposed');

  if (command === 'proposals') {
    if (!pending.length) return console.log('No proposals are pending.');
    console.log(`${pending.length} pending ${pending.length === 1 ? 'proposal' : 'proposals'} in ${config.file}:`);
    for (const { e, row } of pending) console.log(`  row ${row}: ${describe(e)}`);
    return;
  }

  if (values.all && values.row !== undefined) fail('use --row N or --all, not both.');
  const verb = command === 'approve' ? 'approve' : 'reject (delete)';
  let chosen: typeof pending;
  if (values.all) {
    chosen = pending;
    if (!chosen.length) fail('no proposals are pending.');
  } else {
    if (values.row === undefined) fail(`say which proposal with --row N (see "proposals"), or use --all.`);
    const row = Number(values.row);
    if (!/^\d+$/.test(values.row) || row < 1 || row > entries.length) {
      fail(`--row must be a row number from "proposals" (1 to ${entries.length}).`);
    }
    const found = pending.find((x) => x.row === row);
    if (!found) fail(`row ${row} is not a proposal (it is already ${entries[row - 1].status}). Nothing was changed.`);
    chosen = [found];
  }

  if (!values.confirm) {
    fail(
      `refusing to ${verb} ${chosen.length === 1 ? 'this proposal' : `these ${chosen.length} proposals`} without --confirm:\n${chosen.map((x) => `  row ${x.row}: ${describe(x.e)}`).join('\n')}\nNothing was changed. If the person expressly told you to ${command} ${chosen.length === 1 ? 'it' : 'them'}, repeat the command with --confirm.`,
    );
  }

  if (values.all) {
    const n = updateEntries(config.file, config.categories, (e) =>
      e.status !== 'proposed' ? undefined : command === 'approve' ? { ...e, status: 'confirmed' } : null,
    );
    return console.log(`${n} ${n === 1 ? 'proposal' : 'proposals'} ${command === 'approve' ? 'approved' : 'rejected and deleted'}.`);
  }
  const { e, row } = chosen[0];
  const done = updateEntryAt(config.file, config.categories, row - 1, e, command === 'approve' ? { ...e, status: 'confirmed' } : null);
  if (!done) fail('the entry changed since it was listed. Nothing was changed; run "proposals" again.');
  console.log(`Proposal row ${row} ${command === 'approve' ? 'approved' : 'rejected and deleted'}: ${describe(e)}.`);
}

function main() {
  const { values, positionals } = parseCommandLine();
  const command = positionals[0];
  if (!command || values.help) return console.log(HELP);

  const config = loadConfig(process.cwd(), { file: values.file, person: values.person });

  if (command === 'validate') {
    const { entries, errors } = readEntries(config.file, config.categories);
    if (errors.length) fail(`${config.file}\n${errors.join('\n')}`);
    return console.log(`OK: ${entries.length} valid ${entries.length === 1 ? 'entry' : 'entries'} in ${config.file}`);
  }

  if (command === 'category') return categoryCommand(config, positionals[1], positionals[2], values);
  if (command === 'proposals' || command === 'approve' || command === 'reject') {
    return proposalCommand(config, command, values);
  }

  if (command === 'status') {
    const timer = readTimer(config.root);
    if (!timer) return console.log('No timer is running.');
    const t = elapsedFields(timer.start);
    return console.log(`Timer running since ${t.start} on ${t.date} (${formatShort(t.minutes)} so far).`);
  }

  if (command === 'cancel') {
    const timer = readTimer(config.root);
    if (!timer) fail('no timer is running; there is nothing to discard.');
    const t = elapsedFields(timer.start);
    const lost = `the timer running since ${t.start} on ${t.date} (${formatShort(t.minutes)} so far)`;
    if (!values.confirm) {
      fail(
        `refusing to discard ${lost}: that time would be lost and nothing would be recorded. Nothing was changed. If the person expressly asked you to discard it, run "cancel --confirm". Otherwise close it with "stop".`,
      );
    }
    clearTimer(config.root);
    return console.log(`Timer discarded: ${lost} was thrown away. Nothing was recorded.`);
  }

  if (command === 'start') {
    let ago = 0;
    if (values.ago !== undefined) {
      ago = Number(values.ago);
      if (!/^\d+$/.test(values.ago) || ago > 1440) fail('--ago must be a whole number of minutes between 0 and 1440.');
    }
    const running = readTimer(config.root);
    if (running) {
      const t = elapsedFields(running.start);
      fail(
        `a timer is already running since ${t.start} on ${t.date} (${formatShort(t.minutes)} so far). Nothing was changed. Close it with "stop". Discard it with "cancel --confirm" only if the person expressly asked you to.`,
      );
    }
    const start = Date.now() - ago * 60000;
    writeTimer(config.root, { start });
    const t = elapsedFields(start);
    return console.log(`Timer started at ${t.start} on ${t.date}${ago ? ` (${formatShort(ago)} ago)` : ''}.`);
  }

  if (command === 'stop') {
    const timer = readTimer(config.root);
    if (!timer) {
      fail('no timer is running. Start one with "start" if the person asked you to, or use "add" with --minutes.');
    }
    const entry: Entry = {
      ...elapsedFields(timer.start),
      title: values.title ?? '',
      description: values.description ?? '',
      reference: values.reference ?? '',
      category: values.category ?? config.categories[0],
      with_agent: 'yes',
      status: 'proposed',
    };
    try {
      const saved = appendEntry(config.file, entry, config.categories);
      clearTimer(config.root); // only once saved: if validation fails, the timer keeps running
      console.log(
        `Timer closed. Proposal recorded in ${config.file}: ${saved.minutes} min (${saved.start}-${saved.end}), "${saved.title}". Pending confirmation.`,
      );
    } catch (e) {
      fail(`${(e as Error).message}\nThe timer is still running: fix the data and repeat the command.`);
    }
    return;
  }

  if (command === 'add') {
    let minutes = values.minutes !== undefined ? Number(values.minutes) : NaN;
    const start = values.start ?? '';
    const end = values.end ?? '';
    if (Number.isNaN(minutes) && start && end) {
      minutes = toMin(end) - toMin(start);
      if (minutes <= 0) minutes += 1440;
    }
    if (Number.isNaN(minutes)) fail('provide --minutes (or --start and --end).');
    const entry: Entry = {
      date: values.date ?? today(),
      minutes,
      start,
      end,
      title: values.title ?? '',
      description: values.description ?? '',
      reference: values.reference ?? '',
      category: values.category ?? config.categories[0],
      with_agent: 'yes',
      status: 'proposed',
    };
    try {
      const saved = appendEntry(config.file, entry, config.categories);
      console.log(`Proposal recorded in ${config.file}: ${saved.minutes} min, "${saved.title}". Pending confirmation.`);
    } catch (e) {
      fail((e as Error).message);
    }
    return;
  }

  fail(`unknown command "${command}".\n\n${HELP}`);
}

try {
  main();
} catch (e) {
  fail((e as Error).message);
}
