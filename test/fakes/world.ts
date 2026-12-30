import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** A temporary home folder, data folder and repository. The real programs run in it, away from the developer's own settings. */
export function world(name: string) {
  // Not in the temporary folder: the agents treat that one as always writable.
  const under = process.env.VAIN_TEST_DIR ?? path.join(os.homedir(), '.cache'); fs.mkdirSync(under, { recursive: true })
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(under, `vain ${name}-`)))
  const home = path.join(base, 'home'), data = path.join(base, 'data'), repo = path.join(base, 'shop repo')
  for (const d of [home, data, repo, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true })
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' })
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.com')
  fs.writeFileSync(path.join(repo, 'cart.js'), 'export const total = (a, b) => a + b\n')
  fs.writeFileSync(path.join(repo, 'big.txt'), Array.from({ length: 3000 }, (_, i) => `row ${i}`).join('\n') + '\n')
  git('add', '-A'); git('commit', '-qm', 'start')
  return { base, home, data, repo, git, clean: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
}
export type World = ReturnType<typeof world>
/** The environment the agents see: nothing from the machine that runs the tests except the PATH. */
export function env(w: World, more: Record<string, string> = {}): Record<string, string> {
  // Windows programs need many variables of the system. Only what could change an agent is left out.
  const system = process.platform === 'win32' ? Object.fromEntries(Object.entries(process.env).filter(([k]) => !/claude|anthropic|openai|codex|^home$|^userprofile$|^path$|vain/i.test(k))) as Record<string, string> : {}
  return { ...system, PATH: process.env.PATH!, HOME: w.home, USERPROFILE: w.home, SHELL: '/bin/sh', CODEX_HOME: path.join(w.home, '.codex'), VAIN_DATA: w.data, VAIN_NO_LOGIN_SHELL: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', TMPDIR: os.tmpdir(), ...more }
}
export async function until<T>(f: () => T | undefined | false | null, what: string, ms = 30_000): Promise<T> {
  const t = Date.now()
  for (;;) { const v = f(); if (v) return v; if (Date.now() - t > ms) throw new Error(`Waited ${ms / 1000}s for ${what}`); await new Promise((r) => setTimeout(r, 40)) }
}
