import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { code, read, summary } from '../bench/summary.ts'

// Anthropic's Agent SDK is not ours to hand out. The app downloads exactly this release when Claude is first used.
const SDK = '@anthropic-ai/claude-agent-sdk', found = new RegExp(`'${SDK}@([\\d.]+)':\\s+resolution: \\{integrity: (sha512-[^}]+)\\}`).exec(fs.readFileSync('pnpm-lock.yaml', 'utf8'))
if (!found) throw new Error(`${SDK} is not in pnpm-lock.yaml`)

const dev = process.argv.includes('--dev'), { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
fs.rmSync('dist', { recursive: true, force: true })
const shared = { bundle: true, minify: !dev, sourcemap: dev, logLevel: 'warning', legalComments: 'none', define: { __VERSION__: JSON.stringify(version), __SDK__: JSON.stringify({ version: found[1], integrity: found[2] }), __BENCH__: JSON.stringify(summary(read('bench/results').filter((r) => r.code === code()))), 'process.env.NODE_ENV': '"production"' } }
const banner = { js: "import{createRequire as __r}from'node:module';const require=__r(import.meta.url);" }
await Promise.all([
  build({ ...shared, entryPoints: ['src/service/main.ts'], outfile: 'dist/service/main.mjs', platform: 'node', format: 'esm', target: 'node24', external: [SDK], banner }),
  build({ ...shared, entryPoints: ['src/app/main.ts'], outfile: 'dist/app/main.cjs', platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] }),
  build({ ...shared, entryPoints: ['src/app/preload.ts'], outfile: 'dist/app/preload.cjs', platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] }),
  build({ ...shared, entryPoints: ['src/ui/main.tsx'], outfile: 'dist/ui/main.js', platform: 'browser', format: 'iife', target: 'chrome140', jsx: 'automatic', jsxImportSource: 'preact', loader: { '.woff2': 'file', '.svg': 'file' }, assetNames: '[name]' }),
])
fs.copyFileSync('src/ui/index.html', 'dist/ui/index.html')
for (const [from, to] of [['icons/256x256.png', 'icon.png'], ['icon-mac.png', 'icon-mac.png']]) fs.copyFileSync(path.join('assets', from), path.join('dist/app', to))
if (fs.existsSync('trimmer/bin')) for (const f of fs.readdirSync('trimmer/bin')) fs.copyFileSync(path.join('trimmer/bin', f), path.join('dist/service', f))
// The licences of what is bundled travel with the app.
const packages = ['preact', '@fontsource-variable/geist-mono', '@fontsource-variable/instrument-sans']
fs.writeFileSync('dist/THIRD_PARTY.txt', packages.map((p) => { const dir = path.join('node_modules', p), f = fs.readdirSync(dir).find((x) => /^licen[cs]e/i.test(x)); if (!f) throw new Error(`${p} has no licence file`); return `${p}\n\n${fs.readFileSync(path.join(dir, f), 'utf8').trim()}\n` }).join(`\n${'-'.repeat(80)}\n\n`) + `\n${'-'.repeat(80)}\n\nThe Codex icon belongs to OpenAI. It names their product and is not covered by vain's license. Vain is not made, sponsored or endorsed by OpenAI, Anthropic or Google.\n`)
