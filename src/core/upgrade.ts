import * as fs from 'node:fs';
import * as path from 'node:path';
import { INSTRUCTION_FILES, writeAgentsSnippet } from './agents.ts';
import type { Config } from './config.ts';

/** The CLI bundle carries this marker in its first lines (added by the build). */
const VERSION_MARKER = /hourlog-cli-version:(\d+\.\d+\.\d+)/;

/** Version of the CLI copy installed in a project, or undefined if it has none (written by an older version). */
export function installedCliVersion(file: string): string | undefined {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(400);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return VERSION_MARKER.exec(buf.toString('utf8', 0, n))?.[1];
  } finally {
    fs.closeSync(fd);
  }
}

/** Negative, zero or positive, like a comparator, for versions written as x.y.z. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export interface UpgradeResult {
  upgraded: boolean;
  from?: string; // version that was installed in the project ('older' if it had no marker)
  to?: string;
  files: string[]; // files that were changed, relative to the project root
  warnings: string[];
}

/**
 * Brings a project that was already set up for AI agents up to the version of the extension: it replaces
 * `.hourlog/hourlog.js` and refreshes the instruction block in the files that already have it. It never
 * downgrades (a teammate with a newer extension may have committed a newer copy), never creates anything in a
 * project that was not set up, and does nothing if the copy is already current.
 */
export function upgradeAgentSetup(
  config: Pick<Config, 'root' | 'categories'>,
  bundledCli: string,
  version: string,
): UpgradeResult {
  const none: UpgradeResult = { upgraded: false, files: [], warnings: [] };
  const target = path.join(config.root, '.hourlog', 'hourlog.js');
  if (!fs.existsSync(target) || !fs.existsSync(bundledCli)) return none;
  const installed = installedCliVersion(target);
  if (installed && compareVersions(installed, version) >= 0) return none;

  fs.copyFileSync(bundledCli, target);
  const files = ['.hourlog/hourlog.js'];
  const warnings: string[] = [];
  for (const f of INSTRUCTION_FILES) {
    try {
      if (writeAgentsSnippet(config, f, false)) files.push(f);
    } catch (e) {
      warnings.push((e as Error).message);
    }
  }
  return { upgraded: true, from: installed ?? 'older', to: version, files, warnings };
}
