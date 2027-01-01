import { _electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { connect } from '../../src/app/client.ts'
import { anthropic, type Fake, type Script } from '../fakes/anthropic.ts'
import { env, world, type World } from '../fakes/world.ts'

export interface Rig { w: World; api: Fake; app: ElectronApplication; page: Page; errors: string[]; started: number; again(): Promise<void>; end(): Promise<void> }
export async function rig(name: string, script: Script, prepare: (w: World) => void = () => {}, more: Record<string, string> = {}): Promise<Rig> {
  const w = world(name), api = await anthropic(script)
  prepare(w)
  fs.writeFileSync(path.join(w.data, 'theme'), 'dark')
  fs.writeFileSync(path.join(w.data, 'settings.json'), JSON.stringify({ recents: [w.repo], savings: { pick: true, trim: true } }))
  const open = async (r: Rig) => {
    const t = Date.now()
    r.app = await _electron.launch({ args: ['.', '--no-sandbox', '--force-device-scale-factor=2'], env: { ...env(w, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' }), VAIN_AGENT_SDK: path.resolve('node_modules/@anthropic-ai/claude-agent-sdk'), DISPLAY: process.env.DISPLAY ?? '', XAUTHORITY: process.env.XAUTHORITY ?? '', ...more } })
    r.page = await r.app.firstWindow()
    r.page.on('pageerror', (e) => r.errors.push(String(e))); r.page.on('console', (m) => { if (m.type() === 'error') r.errors.push(m.text()) })
    await r.page.getByRole('navigation', { name: 'Sessions' }).waitFor({ timeout: 30_000 }); r.started = Date.now() - t
  }
  // On Linux the service inherits the window's open files, so wait for the exit itself, not for the streams to close.
  const quit = async () => { const p = r.app.process(); if (p.exitCode !== null || p.signalCode !== null) return; const gone = new Promise((k) => p.once('exit', k)); void r.app.close().catch(() => {}); await gone }
  const r = { w, api, errors: [] } as unknown as Rig
  r.again = async () => { await quit(); await open(r) }
  r.end = async () => { await quit(); const c = await connect(w.data).catch(() => undefined); if (c) { await c.call('shutdown', {}).catch(() => {}); await new Promise((k) => setTimeout(k, 800)) } api.close(); w.clean() }
  await open(r)
  return r
}
/** Folders inside the data folder that belong to the newest session. */
export const newest = (w: World) => { const d = path.join(w.data, 'worktrees'), l = fs.existsSync(d) ? fs.readdirSync(d).map((x) => path.join(d, x)).sort((a, b) => fs.statSync(b).birthtimeMs - fs.statSync(a).birthtimeMs) : []; return l[0] ? path.join(l[0], fs.readdirSync(l[0])[0]!) : '' }
