import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));

const common = { bundle: true, platform: 'node', target: 'node18', format: 'cjs', sourcemap: false };

await build({
  ...common,
  entryPoints: ['src/extension/extension.ts'],
  outfile: 'dist/extension.js',
  external: ['vscode'],
  // PDFKit reads its font files from disk; the standalone build carries them inside, which a single bundle needs.
  alias: { pdfkit: './node_modules/pdfkit/js/pdfkit.standalone.js' },
});

// Self-contained CLI: it is copied into the user's project so agents can run it with `node`.
await build({
  ...common,
  entryPoints: ['src/cli/cli.ts'],
  outfile: 'dist/hourlog.js',
  // The marker lets the extension tell which version of the CLI a project has (see src/core/upgrade.ts).
  banner: { js: `#!/usr/bin/env node\n// hourlog-cli-version:${version}` },
  define: { __HOURLOG_VERSION__: JSON.stringify(version) },
});

console.log('Build OK');
