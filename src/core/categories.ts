import * as path from 'node:path';
import { INSTRUCTION_FILES, writeAgentsSnippet } from './agents.ts';
import { updateStoredConfig, type Config } from './config.ts';
import { listCsvFiles, normalizeCategory, readEntries, reassignCategory } from './entries.ts';

export const MAX_CATEGORY = 40;

/** Why the name cannot be used for a new or renamed category, or undefined if it can. */
export function categoryNameError(raw: string, categories: string[], current?: string): string | undefined {
  const name = raw.trim();
  if (!name) return 'The name cannot be empty';
  if (name.length > MAX_CATEGORY) return `At most ${MAX_CATEGORY} characters`;
  const same = normalizeCategory(name, categories);
  if (same && same !== current) return 'That category already exists';
  return undefined;
}

/** All the hours CSVs (one per person), which share the same category list. */
export const csvFiles = (config: Pick<Config, 'file'>): string[] => listCsvFiles(path.dirname(config.file));

/** How many valid entries use the category, across all the CSVs. */
export function countCategory(config: Pick<Config, 'file' | 'categories'>, name: string): number {
  return csvFiles(config).reduce(
    (n, f) => n + readEntries(f, config.categories).entries.filter((e) => e.category === name).length,
    0,
  );
}

/** Moves the entries of one category to another in all the CSVs. Returns the files that could not be touched. */
export function moveEntries(
  config: Pick<Config, 'file' | 'categories'>,
  from: string,
  to: string,
): { moved: number; failed: string[] } {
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

/**
 * Saves the category list in .hourlog.json and refreshes the instruction files that already have the block.
 * Returns warnings (a file that could not be updated); the categories are saved anyway.
 */
export function saveCategoryList(config: Pick<Config, 'root' | 'categories'>, categories: string[]): string[] {
  updateStoredConfig(config.root, { categories });
  const warnings: string[] = [];
  for (const f of INSTRUCTION_FILES) {
    try {
      writeAgentsSnippet({ root: config.root, categories }, f, false);
    } catch (e) {
      warnings.push((e as Error).message);
    }
  }
  return warnings;
}
