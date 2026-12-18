<p align="center">
  <img src="media/logo.png" alt="Hourlog logo: a clock face that doubles as a robot head" width="128" height="128">
</p>

<h1 align="center">Hourlog: AI-Assisted Time Tracking</h1>

Track your hours, and your AI agents' hours, in one CSV per person inside your project. No accounts, no external services.

- **Timer** in the status bar. It survives closing and reopening the editor (it is stored in `.hourlog/timer.json`).
- **Manual entry** with these fields: date, title, description, reference, category, with agent and minutes. The date is asked for, so you can record previous days.
- **Side panel** with three sections: *Hours* (actions and pending proposals), *Recent entries* (the 15 most recent) and *Statistics* (today, week, month, total, % with agent, by category and by reference). A toggle in that section switches between **just me** and **team** (it adds up the CSVs of everyone in the folder and adds a breakdown per person).
- **AI agents**: they record with a small CLI and their entries are saved as `proposed`. You confirm or reject them from the editor (or tell an agent to do it for you); only the confirmed ones count in the report. Agents can also manage the categories, always asking you first for what cannot be undone.
- **Report** in Markdown or PDF (with the Hourlog logo), for any period: totals by person, category, reference and week, who did what, proposals to review and warnings. The CLI can also write it as JSON or CSV.

### What a report looks like

<p align="center">
  <img src="media/screenshots/report-pdf.png" alt="PDF report with the Hourlog logo: totals by person, category, reference and week" width="520">
</p>

*PDF report with example data.*

## Usage

Commands (palette `Ctrl+Shift+P`, type "Hourlog"):

| Command | What it does |
| --- | --- |
| Start / stop timer | Also with a click on the status bar |
| Start timer with an offset | "I started X minutes ago" |
| Add manual entry | Without the timer; it asks for the date |
| Add category | Also from the category picker ("New category…"). It is saved in `.hourlog.json`, and the block in `AGENTS.md` and `CLAUDE.md` is updated if they already have it |
| Manage categories | Menu to add, rename or delete (also available as separate commands). Renaming updates the existing entries in all the CSVs. Deleting makes you move the entries that use the category to another one, so no invalid rows are left; at least one category must always remain |
| Confirm / Reject agent proposals | Review what the agents have recorded |
| Edit / Delete entry | Icons in *Recent entries* and right-click on proposals. Editing repeats the form with the current values (including the date); a proposal stays a proposal. From the panel you can only touch the 15 most recent ones; for the others, open the CSV |
| Generate report (PDF) | Same report as a PDF with the Hourlog logo. It asks for the period (all the time, this month, last month or a custom range) and whether to include the detail of every entry; saves it to `hourlog/reports/` and offers to open it |
| Generate report (Markdown) | Adds up all the CSVs in `hourlog/entries/` and saves it to `hourlog/reports/report-YYYY-MM-DD-HHMMSS.md` (unique name, it never overwrites a previous report) |
| Set my name | Saves your name in `.hourlog.local.json` (not committed to Git); your CSV is named after it. Also in the panel, under "Person: …". If it changes, it offers to rename your current CSV |
| Set up for AI agents | Creates `.hourlog.json` (categories only) and `.hourlog/hourlog.js`, and asks where to write the instruction block: `AGENTS.md` (Codex, Copilot, Cursor…), `CLAUDE.md` (Claude Code, which does not read `AGENTS.md`) or both. If the file exists, it only adds or updates the block and leaves the rest alone |
| Discard timer | Without recording anything, with confirmation. Also in the panel and when you press "Stop" |
| Statistics: switch between just me and the team | The same toggle as in the *Statistics* section |

## The CSV

One file per person (by default `hourlog/entries/<person>.csv`), comma-separated, UTF-8, RFC 4180 format.

`date, minutes, start, end, title, description, reference, category, with_agent, status`

- `date` YYYY-MM-DD; `start`/`end` HH:MM (optional); `with_agent` `yes`/`no`; `status` `proposed`/`confirmed`.
- The extension only appends rows at the end; it only rewrites the file when you confirm, reject, edit or delete an entry, or rename or delete a category.

**Excel in some locales** expects `;` and, on double click, puts everything in one column. Open it with *Data → From Text/CSV*. Google Sheets, LibreOffice and GitHub read it directly.

## Configuration

There are two files at the root of the project:

- **`.hourlog.json`** is shared and committed to Git. It only holds the `categories`, so the whole team uses the same list. "Set up for AI agents" creates it.
- **`.hourlog.local.json`** is personal and **not committed** (it is added to `.gitignore` automatically). It holds your `person`, which names your CSV, and optionally `file`. "Set my name" creates it, and both the extension and the agents' CLI read it, so both always write to the same CSV. Without it, the name comes from `git config user.name` or the system user, and the panel warns you.

There are no VS Code settings for these: everything lives in those two files, which the extension and the agents' CLI both read. Default categories: code, documentation, meeting, review, presentation, other.

**What to commit to Git:** the CSVs in `hourlog/entries/`, `.hourlog.json`, `.hourlog/hourlog.js` and `AGENTS.md` or `CLAUDE.md`. **Not** `.hourlog/timer.json` (the running timer) or `.hourlog.local.json`; the extension adds them to `.gitignore`. On GitLab or any other host it is the same, because `.gitignore` is a Git feature.

## CLI for agents

```
node .hourlog/hourlog.js status
node .hourlog/hourlog.js start --ago 10
node .hourlog/hourlog.js cancel --confirm
node .hourlog/hourlog.js stop --title "..." --description "..." --category code --reference B6
node .hourlog/hourlog.js add --title "..." --description "..." --minutes 45 --category code
node .hourlog/hourlog.js validate
node .hourlog/hourlog.js list --status confirmed --from 2026-12-01
node .hourlog/hourlog.js stats --team
node .hourlog/hourlog.js report --print
node .hourlog/hourlog.js report --from 2026-12-01 --to 2026-12-31 --format json --detail
node .hourlog/hourlog.js category list
node .hourlog/hourlog.js category add "design"
node .hourlog/hourlog.js category rename "design" "ux"
node .hourlog/hourlog.js category remove "design" --move-to other --confirm
node .hourlog/hourlog.js proposals
node .hourlog/hourlog.js approve --row 3 --confirm
node .hourlog/hourlog.js reject --row 3 --confirm
```

**Recommended flow**: you start the timer in VS Code; when you finish you ask the agent to "close the session" and it runs `stop`. The minutes, date, and start and end times come from the timer, and the agent only provides the title, description and category. If no timer is running, `stop` fails with a clear error and writes nothing; if the data is not valid, the timer keeps running so you can repeat the command. You can also press "Stop" in VS Code and choose "Let the agent fill it in": it copies the instruction to the clipboard.

`status` reports whether a timer is running and since when, without changing anything. `start` starts it (`--ago N` starts it N minutes ago) and **fails if one is already running**, so it is never restarted by accident; the agent should only use it if you ask. `cancel --confirm` discards the running timer **without recording anything**, so that time is lost. It is meant for the case where you ask the agent to throw a timer away. Without `--confirm` it refuses, changes nothing and says how much time would be lost; the instruction block tells agents never to use it on their own initiative. `add` records an estimate without a timer.

**Reading the hours.** Three read-only commands let an agent see the hours without opening the CSVs. `list` shows entries with the row numbers that `approve` and `reject` use (filters: `--from`, `--to`, `--status proposed|confirmed`). `stats` gives today, week, month, total, share with an agent, and the breakdown by category and reference. Both show only your own hours by default; `--team` covers everyone (and `stats --team` adds the breakdown by person); `--json` makes the output machine-readable. `report` writes the same report as VS Code, for everyone, to a new file in `hourlog/reports/`, and prints its path (`--print` also prints the content). `--from`/`--to` limit it to a period, `--format md|json|csv` picks the output (Markdown by default) and `--detail` adds every confirmed entry with its description (Markdown only). The numbers are computed by the same code as the panel, so they always agree. With `--team` an agent can see everyone's titles and hours, which are in the shared CSVs anyway.

**Categories.** Agents can manage them like you can. `category list` shows them, `category add` adds one (it should only do so if you ask, or if none fits), `category rename "old" "new"` renames one everywhere (also only if you ask), and `category remove` deletes one. Removing also rewrites **every person's CSV** (the entries that use it move to `--move-to`, which is required if any does) and cannot be undone, so it refuses without `--confirm` and says what would change. All three keep `.hourlog.json` and the `AGENTS.md` / `CLAUDE.md` blocks up to date.

**Approving proposals.** `proposals` lists the pending ones in your CSV with a row number. `approve` and `reject` take `--row N` (or `--all`) and refuse without `--confirm`, showing the entries they would touch; `reject` deletes the entry. They only work on proposals in your own CSV. The instruction block tells agents to use `--confirm` only after you have expressly told them, in the conversation, to approve or reject that proposal.

**Important:** `--confirm` is a convention, not a lock. The CLI cannot check that you really approved anything, so an agent that ignores its instructions could approve its own proposals. If you need a guarantee, review the proposals in VS Code and treat agent approvals as a convenience.

The CLI always creates `with_agent=yes` and `status=proposed`, and validates the data before writing. Mistakes on the command line (an unknown option, a missing value) are explained in plain words; run `hourlog --help` to see everything.

## Updates and concurrency

- **A project keeps its own copy of the CLI** (`.hourlog/hourlog.js`) and of the instruction block. When you open it with a newer extension, both are updated automatically and a message lists the files that changed, so you can commit them. It never goes back to an older version, and it never touches a project that was not set up. `hourlog --version` tells you which one a project has.
- **Two processes cannot overwrite each other.** Every write to a CSV takes an exclusive lock (a small file in the system's temp folder, not in your project), so a proposal an agent adds while you edit or approve something is not lost. It coordinates processes on the same machine; it does not protect a CSV synced between different machines.

## Development

```
npm install
npm run typecheck && npm test
npm run build      # generates dist/
npm run package    # generates the .vsix
```

Requires Node 22.18 or later (the tests run TypeScript directly). The CI workflow (`.github/workflows/ci.yml`) runs the type check, the tests, the build and the packaging on Linux and Windows for every push to `main` and every pull request; it can also be started by hand from the Actions tab.
Before publishing: change `publisher` in `package.json` and decide on a license.
