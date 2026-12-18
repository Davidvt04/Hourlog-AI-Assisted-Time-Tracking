import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_CATEGORIES } from './entries.ts';

/** Shared project configuration (versioned): categories. */
export const CONFIG_FILE = '.hourlog.json';
/** Personal configuration (not versioned): who you are and where your CSV is. */
export const LOCAL_CONFIG_FILE = '.hourlog.local.json';

/** Where the person's name comes from. */
export type PersonSource = 'override' | 'local' | 'shared' | 'git' | 'system';

export interface Config {
  root: string; // folder that contains .hourlog.json (or the starting folder)
  person: string;
  personSource: PersonSource;
  file: string; // absolute path of the CSV
  reportsDir: string; // folder where reports are saved
  categories: string[];
}

export interface ConfigOverrides {
  person?: string;
  file?: string; // relative to root, or absolute
  categories?: string[];
}

export const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'person';

export const DEFAULT_DIR = 'hourlog';

function gitUserName(cwd: string): string | undefined {
  try {
    const name = execFileSync('git', ['config', 'user.name'], {
      cwd,
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return name || undefined;
  } catch {
    return undefined; // no git, not configured, or outside a repo
  }
}

function findConfigDir(start: string): string | undefined {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE)) || fs.existsSync(path.join(dir, LOCAL_CONFIG_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function readJson(file: string): ConfigOverrides {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not valid JSON.`);
  }
}

/**
 * Name priority: overrides (--person flag) > .hourlog.local.json > .hourlog.json > git user.name > system user.
 * CSV priority: overrides > .hourlog.local.json > .hourlog.json > hourlog/entries/<person>.csv.
 * Categories are shared: overrides (VS Code setting) > .hourlog.json > defaults.
 */
export function loadConfig(start: string, overrides: ConfigOverrides = {}): Config {
  const root = findConfigDir(start) ?? path.resolve(start);
  const stored = readJson(path.join(root, CONFIG_FILE));
  const local = readJson(path.join(root, LOCAL_CONFIG_FILE));

  let person: string;
  let personSource: PersonSource;
  if (overrides.person) [person, personSource] = [overrides.person, 'override'];
  else if (local.person) [person, personSource] = [local.person, 'local'];
  else if (stored.person) [person, personSource] = [stored.person, 'shared'];
  else {
    const git = gitUserName(root);
    [person, personSource] = git ? [git, 'git'] : [os.userInfo().username, 'system'];
  }

  const file = overrides.file || local.file || stored.file || `${DEFAULT_DIR}/entries/${slug(person)}.csv`;
  const categories = overrides.categories?.length
    ? overrides.categories
    : stored.categories?.length
      ? stored.categories
      : DEFAULT_CATEGORIES;
  return {
    root,
    person,
    personSource,
    file: path.resolve(root, file),
    reportsDir: path.resolve(root, DEFAULT_DIR, 'reports'),
    categories,
  };
}

/** Changes only the given keys of a configuration file, keeping the rest. Creates it if it does not exist. */
function updateJson(root: string, name: string, patch: ConfigOverrides): void {
  const file = path.join(root, name);
  const current = readJson(file);
  fs.writeFileSync(file, JSON.stringify({ ...current, ...patch }, null, 2) + '\n', 'utf8');
}

/** Shared configuration (.hourlog.json): normally, only the categories. */
export const updateStoredConfig = (root: string, patch: ConfigOverrides) => updateJson(root, CONFIG_FILE, patch);

/** Personal configuration (.hourlog.local.json): your own name and file. Not versioned. */
export const updateLocalConfig = (root: string, patch: Pick<ConfigOverrides, 'person' | 'file'>) =>
  updateJson(root, LOCAL_CONFIG_FILE, patch);
