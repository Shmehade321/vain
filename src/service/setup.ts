import fs from 'node:fs'
import path from 'node:path'
import type { Setup } from '../shared/events.ts'
import { run, type Ran } from './exec.ts'
import { git } from './git.ts'
import { inside } from './paths.ts'
import { endTree } from './procs.ts'

const COPY = /(^|\/)(\.env(\.[^/]+)?|\.claude\/settings\.local\.json)$/
const LOCK: [string, string][] = [['pnpm-lock.yaml', 'pnpm install --prefer-offline'], ['bun.lock', 'bun install'], ['bun.lockb', 'bun install'], ['yarn.lock', 'yarn install'], ['package-lock.json', 'npm ci --prefer-offline'], ['uv.lock', 'uv sync'], ['poetry.lock', 'poetry install'], ['Gemfile.lock', 'bundle install']]

/** What a fresh copy of the repository probably needs before an agent can work in it. */
export async function suggest(root: string): Promise<{ setup: Setup; ignored: string[] }> {
  const ignored = (await git(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).split('\0').filter(Boolean)
  return { setup: { copy: ignored.filter((f) => COPY.test(f) && inside(root, f)).slice(0, 20), command: LOCK.find(([f]) => fs.existsSync(path.join(root, f)))?.[1] ?? '' }, ignored: ignored.slice(0, 50) }
}

/** The command that most likely tests this repository. */
export function suggestCheck(root: string): string {
  const has = (f: string) => fs.existsSync(path.join(root, f))
  try {
    const test = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts?.test
    // npm writes a test script that always fails into every new project.
    if (typeof test === 'string' && !/no test specified/.test(test)) return `${has('pnpm-lock.yaml') ? 'pnpm' : has('bun.lock') || has('bun.lockb') ? 'bun run' : has('yarn.lock') ? 'yarn' : 'npm'} test`
  } catch { /* no package.json, or not a usable one */ }
  return has('Cargo.toml') ? 'cargo test' : has('go.mod') ? 'go test ./...' : ''
}

/** Copies files Git ignores into the session's folder. Returns those it could not copy, with the reason. */
export function copyFiles(root: string, dir: string, files: string[]): string[] {
  const left: string[] = []
  for (const f of files) {
    if (!inside(root, f) || !inside(dir, f)) { left.push(`${f} leads to a place outside the repository`); continue }
    const from = path.join(root, f)
    if (!fs.existsSync(from)) continue
    try { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(from, path.join(dir, f)) } catch (e) { left.push(`${f}: ${(e as Error).message}`) }
  }
  return left
}

export function runSetup(dir: string, command: string, env: Record<string, string>, started?: (pid: number) => void): Promise<Ran> {
  const win = process.platform === 'win32'
  return run(win ? (env.ComSpec ?? 'cmd.exe') : '/bin/sh', win ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command], { cwd: dir, env: { ...env, CI: '1' }, timeout: 900_000, verbatim: win, started, kill: endTree })
}
