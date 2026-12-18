# Changelog

All notable changes to Hourlog are listed here, newest first.

## 0.3.0 - First public release

Earlier versions (0.1.x and 0.2.x) were internal and were never published, so this entry describes everything the extension does.

### Tracking your hours
- Timer in the status bar. It is stored in `.hourlog/timer.json`, so it survives closing the editor and is visible to AI agents.
- Start the timer with an offset ("I started 20 minutes ago"), or discard it without recording anything.
- Manual entries that ask for the date, so previous days can be recorded.
- One CSV per person, in `hourlog/entries/`, with the fields date, minutes, start, end, title, description, reference, category, with agent and status.
- Edit and delete past entries from the side panel.
- Categories: add, rename and delete. Renaming updates every person's entries; deleting makes you move the entries that use the category to another one.

### Side panel
- Three sections: *Hours* (actions and pending proposals), *Recent entries* and *Statistics* (today, this week, this month, total, share done with an AI agent, and breakdown by category and reference).
- A switch between your own statistics and the team's, which adds a breakdown by person.

### Reports
- By person, category and reference, as Markdown or PDF (with the Hourlog logo), saved in `hourlog/reports/` with a unique name so it never overwrites an earlier one.
- Reports cover any period: all the time, this month, last month or a custom range. The CLI takes `--from` and `--to` (YYYY-MM-DD).
- Totals by week (starting Monday) and, for teams, *Category by person* and *Reference by person* cross tables.
- A *To review* list of warnings: confirmed entries with no reference, overlapping entries of the same person on the same day, and proposals still waiting for confirmation.
- Optional detail of every confirmed entry with its description (`--detail` in the CLI; asked for in the panel).
- The PDF is generated from the panel's menu ("Generate report (PDF)") and offers to open the file.
- `report --format json|csv` writes the entries as machine-readable JSON (with totals and warnings) or CSV, next to the Markdown output.

### AI agents
- A small command line tool (`.hourlog/hourlog.js`) that agents use to record time. What they record is saved as `proposed` and only counts once you confirm it.
- Commands: `start`, `status`, `stop`, `add`, `cancel --confirm`, `validate`, `list`, `stats`, `report`, `category list|add|rename|remove`, and `proposals`, `approve`, `reject`.
- `list`, `stats` and `report` read the hours with the same rules as the panel; `--team` covers everyone and `--json` gives machine-readable output.
- Agents can also manage categories and approve or reject proposals. Anything that cannot be undone needs an explicit `--confirm`, and the instructions tell agents to use it only when you ask. This is a convention, not a lock.
- "Set up for AI agents" writes the instructions into `AGENTS.md`, `CLAUDE.md` or both, touching only its own block.
- A project that was set up keeps its CLI and instructions up to date automatically when it is opened with a newer extension, and never goes back to an older version.

### Teams and Git
- Shared settings (the category list) live in `.hourlog.json`; your own name and CSV live in `.hourlog.local.json`, which is kept out of Git automatically together with the running timer.
- Every write to a CSV takes a file lock, so a row added by an agent while you edit something is not lost.

### Good to know
- The interface, messages and CSV format are in English. The columns are `date, minutes, start, end, title, description, reference, category, with_agent, status`, with the values `yes`/`no` and `proposed`/`confirmed`.
- There are no VS Code settings: configuration is in `.hourlog.json` and `.hourlog.local.json`.
- Only the first folder of a multi-root workspace is used.
