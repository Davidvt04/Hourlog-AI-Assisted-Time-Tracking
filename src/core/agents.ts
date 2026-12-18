import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Config } from './config.ts';

export const SNIPPET_START = '<!-- hourlog:start -->';
export const SNIPPET_END = '<!-- hourlog:end -->';

/** Instruction files where the block can go. Claude Code reads CLAUDE.md; other agents, AGENTS.md. */
export const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const;

/** The instructions for AI agents. They always carry the current category list. */
export function agentSnippet(config: Pick<Config, 'categories'>): string {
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

Entries are marked as done with an AI agent by default. If the person asks you to log work they did themselves, without an agent (for example something from two days ago, which you also place with \`--date YYYY-MM-DD\`), add \`--manual\` to \`add\` (or \`stop\`) so it is marked as manual. Use \`--manual\` only if the person said so; never guess it.

To check or start the timer:

\`\`\`
node .hourlog/hourlog.js status
node .hourlog/hourlog.js start [--ago N]
\`\`\`

- \`status\` only reports. Run \`start\` only if the person asks you to; \`--ago N\` starts it N minutes ago. If one is already running, it fails: do not restart it or write \`.hourlog/timer.json\` by hand.
- Never discard a timer on your own initiative. \`node .hourlog/hourlog.js cancel --confirm\` throws the running timer away without recording anything, and that time is lost: use it only if the person expressly asks you to. Without \`--confirm\` it refuses and tells you how much time would be lost.
- Valid categories: ${config.categories.join(', ')}.

To read the hours (they only read, they change nothing):

\`\`\`
node .hourlog/hourlog.js list [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--status proposed|confirmed] [--team] [--json]
node .hourlog/hourlog.js stats [--team] [--json]
node .hourlog/hourlog.js report [--print]
\`\`\`

- Use these instead of reading or adding up the CSVs yourself: they apply the same rules as VS Code (only confirmed entries count, the week goes from Monday to Sunday).
- By default they show the person's own hours; \`--team\` adds up everyone. \`report\` always covers everyone and saves a new file in \`hourlog/reports/\`; run it only if the person asks for a report.

Categories are shared by the whole team. You can manage them like the person can:

\`\`\`
node .hourlog/hourlog.js category list
node .hourlog/hourlog.js category add "<name>"
node .hourlog/hourlog.js category rename "<old>" "<new>"
node .hourlog/hourlog.js category remove "<name>" [--move-to "<other>"] --confirm
\`\`\`

- Use \`category add\` only if the person asks you to, or if none of the existing categories fits what you did. Use \`category rename\` only if the person asks you to; it renames the category in every person's entries too.
- \`category remove\` also changes the CSV of every person (the entries that use it move to \`--move-to\`), and it cannot be undone. Never run it with \`--confirm\` on your own initiative: only if the person expressly asked you to remove that category. Without \`--confirm\` it refuses and tells you what would change.

Proposals (the entries you record are saved as \`proposed\` and do not count until they are approved):

\`\`\`
node .hourlog/hourlog.js proposals
node .hourlog/hourlog.js approve --row N --confirm
node .hourlog/hourlog.js reject --row N --confirm
\`\`\`

- \`proposals\` lists them with a row number. It changes nothing.
- Never approve or reject a proposal on your own initiative, and never approve your own. Run \`approve\` or \`reject\` with \`--confirm\` only after the person has expressly told you, in this conversation, to approve or reject that proposal. \`reject\` deletes the entry and cannot be undone. Without \`--confirm\` they refuse and show you the entry. Use \`--all\` instead of \`--row N\` only if the person asked for all of them.
- Do not edit the hours CSVs by hand: always use these commands. If one fails, read the error and fix the data.
- The time is an honest estimate of your part of the session; do not invent long durations.
${SNIPPET_END}
`;
}

/**
 * Writes the Hourlog block into an instruction file. If `create` is false, it only updates a block
 * that already exists. Throws if the file has an unpaired Hourlog marker (it does not touch it).
 * Returns whether the file was written; it is left alone if it would not change.
 */
export function writeAgentsSnippet(config: Pick<Config, 'root' | 'categories'>, fileName: string, create: boolean): boolean {
  const file = path.join(config.root, fileName);
  const snippet = agentSnippet(config);
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const start = text.indexOf(SNIPPET_START);
  const end = text.indexOf(SNIPPET_END);
  if ((start === -1) !== (end === -1) || (start !== -1 && end < start)) {
    throw new Error(`${fileName} has an unpaired Hourlog marker; fix it by hand. The file was not modified.`);
  }
  const hasBlock = start !== -1;
  if (!hasBlock && !create) return false;
  if (hasBlock) {
    text = text.slice(0, start) + snippet.trimEnd() + text.slice(end + SNIPPET_END.length);
  } else {
    text = text ? text.replace(/\s*$/, '\n\n') + snippet : snippet;
  }
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false;
  fs.writeFileSync(file, text, 'utf8');
  return true;
}
