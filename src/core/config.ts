import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_CATEGORIES } from './entries.ts';

export const CONFIG_FILE = '.hourlog.json';

export interface Config {
  root: string; // carpeta que contiene .hourlog.json (o la de partida)
  person: string;
  file: string; // ruta absoluta del CSV
  reportsDir: string; // carpeta donde se guardan los informes
  categories: string[];
}

export interface ConfigOverrides {
  person?: string;
  file?: string; // relativa a root o absoluta
  categories?: string[];
}

export const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'persona';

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
    return undefined; // sin git, sin configurar o fuera de un repo
  }
}

function findConfigDir(start: string): string | undefined {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Prioridad: overrides (ajustes de VS Code / flags) > .hourlog.json (se busca hacia arriba) > valores por defecto. */
export function loadConfig(start: string, overrides: ConfigOverrides = {}): Config {
  const root = findConfigDir(start) ?? path.resolve(start);
  let stored: ConfigOverrides = {};
  const configPath = path.join(root, CONFIG_FILE);
  if (fs.existsSync(configPath)) {
    try {
      stored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      throw new Error(`${configPath} no es un JSON válido.`);
    }
  }
  const person = overrides.person || stored.person || gitUserName(root) || os.userInfo().username;
  const file = overrides.file || stored.file || `${DEFAULT_DIR}/entries/${slug(person)}.csv`;
  const categories = overrides.categories?.length
    ? overrides.categories
    : stored.categories?.length
      ? stored.categories
      : DEFAULT_CATEGORIES;
  return {
    root,
    person,
    file: path.resolve(root, file),
    reportsDir: path.resolve(root, DEFAULT_DIR, 'reports'),
    categories,
  };
}

/** Cambia solo las claves indicadas de .hourlog.json, conservando el resto. Lo crea si no existe. */
export function updateStoredConfig(root: string, patch: ConfigOverrides): void {
  const configPath = path.join(root, CONFIG_FILE);
  let stored: ConfigOverrides = {};
  if (fs.existsSync(configPath)) {
    try {
      stored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      throw new Error(`${configPath} no es un JSON válido; corrígelo antes de modificarlo.`);
    }
  }
  fs.writeFileSync(configPath, JSON.stringify({ ...stored, ...patch }, null, 2) + '\n', 'utf8');
}

export function writeConfig(root: string, config: Config): void {
  const data: ConfigOverrides = {
    person: config.person,
    file: path.relative(root, config.file).split(path.sep).join('/'),
    categories: config.categories,
  };
  fs.writeFileSync(path.join(root, CONFIG_FILE), JSON.stringify(data, null, 2) + '\n', 'utf8');
}
