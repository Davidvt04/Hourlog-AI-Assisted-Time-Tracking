import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Config } from './config.ts';
import { listCsvFiles, readEntries, type Entry } from './entries.ts';
import { buildReport } from './report.ts';
import { dateString } from './stats.ts';

export interface TeamData {
  files: string[];
  byPerson: Record<string, Entry[]>; // keyed by the CSV name without extension
  problems: string[]; // "file.csv: row N: ..." for the rows that were ignored
}

/** Reads the CSV of every person in the entries folder. Rows with errors are ignored and reported in `problems`. */
export function readTeam(config: Pick<Config, 'file' | 'categories'>): TeamData {
  const files = listCsvFiles(path.dirname(config.file));
  const byPerson: Record<string, Entry[]> = {};
  const problems: string[] = [];
  for (const f of files) {
    const { entries, errors } = readEntries(f, config.categories);
    byPerson[path.basename(f, '.csv')] = entries;
    problems.push(...errors.map((e) => `${path.basename(f)}: ${e}`));
  }
  return { files, byPerson, problems };
}

/**
 * Builds the report of all the people and saves it in the reports folder with a unique name (it has the time,
 * so a previous report is never overwritten). Returns undefined if there are no CSVs.
 */
export function writeReport(
  config: Pick<Config, 'file' | 'categories' | 'reportsDir'>,
  now: Date = new Date(),
): { file: string; content: string; problems: string[] } | undefined {
  const { files, byPerson, problems } = readTeam(config);
  if (!files.length) return undefined;
  let content = buildReport(byPerson);
  if (problems.length) content += `\n## Rows ignored because of errors\n\n${problems.map((p) => `- ${p}`).join('\n')}\n`;
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const file = path.join(config.reportsDir, `report-${dateString(now)}-${stamp}.md`);
  fs.mkdirSync(config.reportsDir, { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return { file, content, problems };
}
