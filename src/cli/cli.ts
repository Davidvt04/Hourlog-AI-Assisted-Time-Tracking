import { parseArgs } from 'node:util';
import { loadConfig } from '../core/config.ts';
import { appendEntry, readEntries, type Entry } from '../core/entries.ts';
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

Options of start (starts the timer, the same one the extension uses):
  --ago N   start N minutes ago (0 to 1440; default 0). Fails if one is already running.

status shows whether a timer is running and since when. It changes nothing.

cancel --confirm discards the running timer WITHOUT recording anything; the time is lost.
  Use it only if the person has expressly asked you to. Without --confirm it refuses, changes
  nothing, and tells you how much time would be lost.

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
