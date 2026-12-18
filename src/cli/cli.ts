import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { categoryNameError, countCategory, moveEntries, saveCategoryList } from '../core/categories.ts';
import { loadConfig } from '../core/config.ts';
import {
  appendEntry,
  isValidDate,
  normalizeCategory,
  readEntries,
  updateEntries,
  updateEntryAt,
  type Entry,
} from '../core/entries.ts';
import { formatShort } from '../core/report.ts';
import { buildStats, buildTeamStats, type TeamStats } from '../core/stats.ts';
import { readTeam, writeReport } from '../core/team.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../core/timer.ts';

declare const __HOURLOG_VERSION__: string | undefined; // set by the build (esbuild.mjs)
const VERSION = typeof __HOURLOG_VERSION__ === 'undefined' ? 'development' : __HOURLOG_VERSION__;

const HELP = `Hourlog ${VERSION} - time tracking

Usage:
  hourlog start [--ago N]
  hourlog status
  hourlog cancel --confirm
  hourlog add --title "..." --description "..." --minutes N [options]
  hourlog stop --title "..." --description "..." [options]
  hourlog validate
  hourlog list [--from DATE] [--to DATE] [--status S] [--team] [--json]
  hourlog stats [--team] [--json]
  hourlog report [--from DATE] [--to DATE] [--format md|json|csv] [--detail] [--print]
  hourlog category list
  hourlog category add "name"
  hourlog category rename "old" "new"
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

list shows entries with their row number (the one approve and reject use). By default, yours; with
  --team, those of every person. --from/--to (YYYY-MM-DD) filter by date, --status is proposed,
  confirmed or all (default). --json prints them as JSON. It changes nothing.

stats shows today, this week (Monday to Sunday), this month, the total, the share with an AI agent
  and the breakdown by category and reference. Only confirmed entries count. With --team it adds up
  every person and shows the breakdown by person. --json prints it as JSON. It changes nothing.

report writes the Markdown report of every person to hourlog/reports/report-DATE-TIME.md (a new
  file each time) and prints its path; --print also prints the content. Same report as VS Code.
  It lists the proposed entries apart, uncounted, and points out what to review (no reference, overlaps...).
  --from/--to (YYYY-MM-DD) limit it to a period. --format json or csv writes report-DATE-TIME.json or .csv
  with the entries instead; --detail adds every confirmed entry with its description (Markdown only).

category list shows the valid categories. category add adds one (use it only if the person asks, or
  if none fits). category remove deletes one and ALSO changes the CSV of every person: the entries
  that use it move to --move-to (required if any does). It cannot be undone, so it refuses without
  --confirm; use --confirm only if the person expressly asked you to remove that category.
  category rename changes the name in the list and in the entries of every person (use it only if
  the person asks).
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
        from: { type: 'string' },
        to: { type: 'string' },
        status: { type: 'string' },
        team: { type: 'boolean' },
        json: { type: 'boolean' },
        format: { type: 'string' },
        detail: { type: 'boolean' },
        print: { type: 'boolean' },
        all: { type: 'boolean' },
        file: { type: 'string' },
        person: { type: 'string' },
        confirm: { type: 'boolean' },
        version: { type: 'boolean', short: 'v' },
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

function categoryCommand(
  config: Cfg,
  action: string | undefined,
  rawName: string | undefined,
  rawNewName: string | undefined,
  values: Values,
) {
  const cats = config.categories;
  if (action === 'list') return console.log(cats.join('\n'));
  if (action !== 'add' && action !== 'remove' && action !== 'rename') {
    fail('use "category list", "category add NAME", "category rename OLD NEW" or "category remove NAME".');
  }
  if (rawName === undefined) fail(`category ${action} needs the name of the category.`);
  const name = rawName.trim();

  if (action === 'rename') {
    const current = normalizeCategory(name, cats);
    if (!current) fail(`category "${name}" does not exist. Valid categories: ${cats.join(', ')}.`);
    if (rawNewName === undefined) fail('category rename needs the old and the new name: category rename "old" "new".');
    const next = rawNewName.trim();
    const problem = categoryNameError(next, cats, current);
    if (problem) fail(`${problem}: "${next}". Valid categories: ${cats.join(', ')}.`);
    if (next === current) fail(`"${current}" already has that name. Nothing was changed.`);
    // Both names are valid while the entries move, so a failure half way never leaves invalid rows.
    const during = { ...config, categories: [...cats, next] };
    saveCategoryList(config, during.categories);
    const { moved, failed } = moveEntries(during, current, next);
    if (failed.length) {
      moveEntries(during, next, current); // best effort: put back what was already moved
      saveCategoryList(config, cats);
      fail(`"${current}" was not renamed because these files could not be updated: ${failed.join(' | ')}`);
    }
    const final = cats.map((c) => (c === current ? next : c));
    const warnings = saveCategoryList(config, final);
    console.log(`Category "${current}" is now "${next}" (${moved} ${moved === 1 ? 'entry' : 'entries'} updated). Valid categories: ${final.join(', ')}.`);
    for (const w of warnings) console.error(`Warning: ${w}`);
    return;
  }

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

/** Tells the person that some rows were left out; the valid ones are still shown. */
const warnProblems = (problems: string[]) => {
  if (problems.length) console.error(`Warning: ${problems.length} row(s) with errors were ignored:\n${problems.map((p) => `  ${p}`).join('\n')}`);
};

/** The entries to work on: yours, or those of every person with --team. */
function loadScope(config: Cfg, team: boolean | undefined) {
  if (team) return readTeam(config);
  const { entries, errors } = readEntries(config.file, config.categories);
  const name = path.basename(config.file, '.csv');
  return { byPerson: { [name]: entries } as Record<string, Entry[]>, problems: errors.map((e) => `${path.basename(config.file)}: ${e}`) };
}

function dateRange(values: Values) {
  const { from, to } = values;
  for (const [flag, v] of [['--from', from], ['--to', to]] as const) {
    if (v !== undefined && !isValidDate(v)) fail(`${flag} must be a real date as YYYY-MM-DD.`);
  }
  if (from && to && from > to) fail('--from is after --to.');
  return { from, to };
}

function listCommand(config: Cfg, values: Values) {
  const { from, to } = dateRange(values);
  const status = values.status ?? 'all';
  if (!['all', 'proposed', 'confirmed'].includes(status)) fail('--status must be proposed, confirmed or all.');

  const { byPerson, problems } = loadScope(config, values.team);
  const rows = Object.entries(byPerson).flatMap(([person, entries]) =>
    entries.map((entry, i) => ({ person, row: i + 1, ...entry })),
  ).filter(
    (r) => (!from || r.date >= from) && (!to || r.date <= to) && (status === 'all' || r.status === status),
  );
  warnProblems(problems);
  if (values.json) return console.log(JSON.stringify(rows, null, 2));
  if (!rows.length) return console.log('No entries.');
  for (const r of rows) {
    const who = values.team ? `${r.person} ` : '';
    const ref = r.reference ? ` [${r.reference}]` : '';
    const agent = r.with_agent === 'yes' ? ' (agent)' : '';
    console.log(`${who}row ${r.row}: ${r.date}, ${formatShort(r.minutes)}, ${r.category}, "${r.title}"${ref}${agent}, ${r.status}`);
  }
  const total = rows.filter((r) => r.status === 'confirmed').reduce((n, r) => n + r.minutes, 0);
  console.log(`${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}; confirmed time: ${formatShort(total)}.`);
}

function statsCommand(config: Cfg, values: Values) {
  const { byPerson, problems } = loadScope(config, values.team);
  const st = values.team ? buildTeamStats(byPerson) : buildStats(Object.values(byPerson).flat());
  warnProblems(problems);
  if (values.json) return console.log(JSON.stringify({ scope: values.team ? 'team' : 'me', ...st }, null, 2));
  const pct = st.total ? Math.round((st.withAgent / st.total) * 100) : 0;
  console.log(values.team ? 'Statistics of the team (confirmed entries only):' : `Statistics of ${config.person} (confirmed entries only):`);
  console.log(`  Today: ${formatShort(st.today)}`);
  console.log(`  This week: ${formatShort(st.week)}`);
  console.log(`  This month: ${formatShort(st.month)}`);
  console.log(`  Total: ${formatShort(st.total)}`);
  console.log(`  With AI agent: ${formatShort(st.withAgent)} (${pct}%)`);
  console.log(`  Unconfirmed proposals: ${st.pending}`);
  const section = (title: string, rows: [string, number][]) => {
    if (!rows.length) return;
    console.log(`${title}:`);
    for (const [k, v] of rows) console.log(`  ${k}: ${formatShort(v)}`);
  };
  if (values.team) section('By person', (st as TeamStats).byPerson);
  section('By category', st.byCategory);
  section('By reference', st.byReference);
}

function reportCommand(config: Cfg, values: Values) {
  const format = values.format ?? 'md';
  if (format !== 'md' && format !== 'json' && format !== 'csv') fail('--format must be md, json or csv.');
  const report = writeReport(config, new Date(), { ...dateRange(values), format, detail: values.detail });
  if (!report) fail('there are no hours CSVs yet, so there is nothing to report.');
  warnProblems(report.problems);
  console.log(`Report saved to ${report.file}`);
  if (values.print) console.log(`\n${report.content}`);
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
  if (values.version) return console.log(VERSION);
  if (!command || values.help) return console.log(HELP);

  const config = loadConfig(process.cwd(), { file: values.file, person: values.person });

  if (command === 'validate') {
    const { entries, errors } = readEntries(config.file, config.categories);
    if (errors.length) fail(`${config.file}\n${errors.join('\n')}`);
    return console.log(`OK: ${entries.length} valid ${entries.length === 1 ? 'entry' : 'entries'} in ${config.file}`);
  }

  if (command === 'list') return listCommand(config, values);
  if (command === 'stats') return statsCommand(config, values);
  if (command === 'report') return reportCommand(config, values);
  if (command === 'category') return categoryCommand(config, positionals[1], positionals[2], positionals[3], values);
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
