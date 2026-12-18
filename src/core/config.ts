import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_CATEGORIES } from './entries.ts';

/** Configuración compartida del proyecto (se versiona): categorías. */
export const CONFIG_FILE = '.hourlog.json';
/** Configuración personal (no se versiona): quién eres y dónde está tu CSV. */
export const LOCAL_CONFIG_FILE = '.hourlog.local.json';

/** De dónde sale el nombre de la persona. */
export type PersonSource = 'override' | 'local' | 'shared' | 'git' | 'system';

export interface Config {
  root: string; // carpeta que contiene .hourlog.json (o la de partida)
  person: string;
  personSource: PersonSource;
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
    throw new Error(`${file} no es un JSON válido.`);
  }
}

/**
 * Prioridad del nombre: overrides (flag --person) > .hourlog.local.json > .hourlog.json > git user.name > usuario del sistema.
 * Prioridad del CSV: overrides > .hourlog.local.json > .hourlog.json > hourlog/entries/<persona>.csv.
 * Las categorías son compartidas: overrides (ajuste de VS Code) > .hourlog.json > valores por defecto.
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

/** Cambia solo las claves indicadas de un archivo de configuración, conservando el resto. Lo crea si no existe. */
function updateJson(root: string, name: string, patch: ConfigOverrides): void {
  const file = path.join(root, name);
  const current = readJson(file);
  fs.writeFileSync(file, JSON.stringify({ ...current, ...patch }, null, 2) + '\n', 'utf8');
}

/** Configuración compartida (.hourlog.json): normalmente, solo las categorías. */
export const updateStoredConfig = (root: string, patch: ConfigOverrides) => updateJson(root, CONFIG_FILE, patch);

/** Configuración personal (.hourlog.local.json): nombre y archivo propios. No se versiona. */
export const updateLocalConfig = (root: string, patch: Pick<ConfigOverrides, 'person' | 'file'>) =>
  updateJson(root, LOCAL_CONFIG_FILE, patch);
