import * as fs from 'node:fs';
import * as path from 'node:path';

/** Lo que Hourlog no quiere que se suba: estado y configuración personales. */
export const GITIGNORE_LINES = ['.hourlog/timer.json', '.hourlog.local.json'];

/**
 * Añade al .gitignore de `root` las líneas que falten, sin tocar el resto ni duplicar.
 * Solo actúa si el proyecto usa Git (hay .git o ya hay un .gitignore). Devuelve las líneas añadidas.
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
  fs.appendFileSync(file, `${prefix}# Hourlog: estado y configuración personales${eol}${missing.join(eol)}${eol}`, 'utf8');
  return missing;
}
