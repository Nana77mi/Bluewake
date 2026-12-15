import { build } from 'esbuild'

const hostOptions = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external: ['@deepseek-ai/*', 'node:*'],
}

await Promise.all([
  build({
    ...hostOptions,
    entryPoints: ['src/host/index.ts'],
    outfile: 'lib/index.js',
  }),
  build({
    ...hostOptions,
    entryPoints: ['src/host/policy.ts'],
    outfile: 'lib/policy.js',
  }),
  build({
    entryPoints: ['src/client/index.ts'],
    outfile: 'lib/client.js',
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    sourcemap: true,
    external: ['react'],
    banner: {
      js: "window.__ModuleLoader__.load({ id: 'dsh-dafeiyu', factory(require) { const module = { exports: {} }; const exports = module.exports;\n",
    },
    footer: {
      js: '\nreturn module.exports.default ?? module.exports; } });',
    },
  }),
])
