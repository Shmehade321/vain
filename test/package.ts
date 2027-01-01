/** Opens the packaged app from release/, runs one session in it and closes it. Works on macOS, Windows and Linux. */
import { chromium, type Page } from '@playwright/test'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect } from '../src/app/client.ts'
import { anthropic, sh } from './fakes/anthropic.ts'
import { env, world } from './fakes/world.ts'

const found = (dir: string, end: RegExp): string | undefined => { for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) { const p = path.join(dir, e.name); if (end.test(p)) return p; if (e.isDirectory()) { const r = found(p, end); if (r) return r } } return undefined }
const arch = process.arch === 'arm64' ? '-arm64' : ''
const file = process.platform === 'darwin' ? found(`release/mac${arch}`, /Contents\/MacOS\/vain$/) : process.platform === 'win32' ? found(`release/win${arch}-unpacked`, /vain\.exe$/) : found(`release/linux${arch}-unpacked`, /unpacked\/vain$/)
if (!file) throw new Error('Package the app first: pnpm build && pnpm exec electron-builder --dir')

const w = world('package'), port = 20_000 + Math.floor(Math.random() * 20_000)
const api = await anthropic((b) => (JSON.stringify(b.messages).includes('tool_result') ? { text: 'The packaged app works.' } : { tools: [sh('node -e "for(let i=0;i<3000;i++)console.log(\'row\',i)"')] }))
fs.writeFileSync(path.join(w.data, 'theme'), 'dark'); fs.writeFileSync(path.join(w.data, 'settings.json'), JSON.stringify({ recents: [w.repo], savings: { pick: true, trim: true } }))
const app = spawn(path.resolve(file), [`--remote-debugging-port=${port}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], { stdio: 'ignore', env: { ...env(w, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' }), ...Object.fromEntries(['HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))), DISPLAY: process.env.DISPLAY ?? '', XAUTHORITY: process.env.XAUTHORITY ?? '' } })
let code = 1
try {
  let page: Page | undefined
  for (let i = 0; i < 120 && !page; i++) { await new Promise((r) => setTimeout(r, 500)); page = (await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined))?.contexts()[0]?.pages()[0] }
  if (!page) throw new Error('The window did not open')
  await page.getByLabel('Task', { exact: true }).fill('Check the package'); await page.getByRole('button', { name: 'Start session' }).click({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Allow once' }).click({ timeout: 90_000 })
  await page.getByText('The packaged app works.').waitFor({ timeout: 60_000 })
  const sdk = fs.readdirSync(w.data).filter((f) => f.startsWith('agent-sdk-')); if (sdk.length !== 1) throw new Error(`The Agent SDK was not downloaded once: ${sdk}`)
  const kept = JSON.stringify(api.reqs.at(-1).messages); if (!kept.includes('lines left out')) throw new Error('The output was not trimmed')
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.SHOTS, `package-${process.platform}-${process.arch}.png`) }) }
  console.log(`The packaged app ran a session on ${process.platform} ${process.arch}.`); code = 0
} catch (e) { console.error(e); try { console.error(fs.readFileSync(path.join(w.data, 'service.log'), 'utf8')) } catch { console.error('The service wrote no log.') } }
const gone = new Promise((r) => app.once('exit', r))
if (process.platform === 'win32') execFile('taskkill', ['/pid', String(app.pid), '/T']); else app.kill()
await Promise.race([gone, new Promise((r) => setTimeout(r, 5_000))]); app.kill('SIGKILL')
const c = await connect(w.data).catch(() => undefined); if (c) { await c.call('shutdown', {}).catch(() => {}); await new Promise((r) => setTimeout(r, 1_500)) }
api.close(); try { w.clean() } catch { /* Windows may still hold a file */ }
process.exit(code)
