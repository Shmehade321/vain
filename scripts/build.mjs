import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'

const dev = process.argv.includes('--dev'), { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
fs.rmSync('dist', { recursive: true, force: true })
const shared = { bundle: true, minify: !dev, sourcemap: dev, logLevel: 'warning', legalComments: 'none', define: { __VERSION__: JSON.stringify(version), 'process.env.NODE_ENV': '"production"' } }
const banner = { js: "import{createRequire as __r}from'node:module';const require=__r(import.meta.url);" }
await Promise.all([
  build({ ...shared, entryPoints: ['src/service/main.ts'], outfile: 'dist/service/main.mjs', platform: 'node', format: 'esm', target: 'node24', banner }),
  build({ ...shared, entryPoints: ['src/app/main.ts'], outfile: 'dist/app/main.cjs', platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] }),
  build({ ...shared, entryPoints: ['src/app/preload.ts'], outfile: 'dist/app/preload.cjs', platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] }),
  build({ ...shared, entryPoints: ['src/ui/main.tsx'], outfile: 'dist/ui/main.js', platform: 'browser', format: 'iife', target: 'chrome140', jsx: 'automatic', jsxImportSource: 'preact', loader: { '.woff2': 'file' }, assetNames: '[name]' }),
])
fs.copyFileSync('src/ui/index.html', 'dist/ui/index.html')
if (fs.existsSync('trimmer/bin')) for (const f of fs.readdirSync('trimmer/bin')) fs.copyFileSync(path.join('trimmer/bin', f), path.join('dist/service', f))
