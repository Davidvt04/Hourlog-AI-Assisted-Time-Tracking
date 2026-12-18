import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node18', format: 'cjs', sourcemap: false };

await build({
  ...common,
  entryPoints: ['src/extension/extension.ts'],
  outfile: 'dist/extension.js',
  external: ['vscode'],
});

// CLI autocontenido: se copia al proyecto del usuario para que los agentes lo ejecuten con `node`.
await build({
  ...common,
  entryPoints: ['src/cli/cli.ts'],
  outfile: 'dist/hourlog.js',
  banner: { js: '#!/usr/bin/env node' },
});

console.log('Build OK');
