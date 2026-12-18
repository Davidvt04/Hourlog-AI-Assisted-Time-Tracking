import * as fs from 'node:fs';
import * as path from 'node:path';

/** What Hourlog does not want committed: personal state and configuration. */
export const GITIGNORE_LINES = ['.hourlog/timer.json', '.hourlog.local.json'];

/**
 * Adds the missing lines to the .gitignore of `root`, without touching the rest or duplicating.
 * Only acts if the project uses Git (there is a .git or a .gitignore already). Returns the lines added.
 */
export function ensureGitignore(root: string, lines: string[] = GITIGNORE_LINES): string[] {
  const file = path.join(root, '.gitignore');
  const hasGitignore = fs.existsSync(file);
  if (!hasGitignore && !fs.existsSync(path.join(root, '.git'))) return [];
  const text = hasGitignore ? fs.readFileSync(file, 'utf8') : '';
  const present = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const missing = lines.filter((l) => !present.has(l));
  if (!missing.length) return [];
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const prefix = text === '' ? '' : text.endsWith('\n') ? eol : eol + eol;
  fs.appendFileSync(file, `${prefix}# Hourlog: personal state and configuration${eol}${missing.join(eol)}${eol}`, 'utf8');
  return missing;
}
