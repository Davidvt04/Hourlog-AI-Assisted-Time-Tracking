import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Config } from './config.ts';
import { listCsvFiles, readEntries, type Entry } from './entries.ts';
import { buildReport, buildReportCsv, buildReportJson, type ReportFormat } from './report.ts';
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

/** Where a report generated at `now` is saved; the time is in the name, so a previous report is never overwritten. */
export function reportPath(config: Pick<Config, 'reportsDir'>, now: Date, extension: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return path.join(config.reportsDir, `report-${dateString(now)}-${stamp}.${extension}`);
}

/**
 * Builds the report of all the people and saves it in the reports folder with a unique name (it has the time,
 * so a previous report is never overwritten). Returns undefined if there are no CSVs.
 */
export function writeReport(
  config: Pick<Config, 'root' | 'file' | 'categories' | 'reportsDir'>,
  now: Date = new Date(),
  options: { from?: string; to?: string; format?: ReportFormat; detail?: boolean } = {},
): { file: string; content: string; problems: string[] } | undefined {
  const { files, byPerson, problems } = readTeam(config);
  if (!files.length) return undefined;
  const { format = 'md', ...range } = options;
  const reportOptions = { ...range, project: path.basename(config.root), now, categories: config.categories, problems };
  let content: string;
  if (format === 'json') content = buildReportJson(byPerson, reportOptions);
  else if (format === 'csv') content = buildReportCsv(byPerson, reportOptions);
  else content = buildReport(byPerson, reportOptions);
  if (format === 'md' && problems.length) content += `\n## Rows ignored because of errors\n\n${problems.map((p) => `- ${p}`).join('\n')}\n`;
  const file = reportPath(config, now, format);
  fs.mkdirSync(config.reportsDir, { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return { file, content, problems };
}
