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
  return { setup: { copy: ignored.filter((f) => COPY.test(f)).slice(0, 20), command: LOCK.find(([f]) => fs.existsSync(path.join(root, f)))?.[1] ?? '' }, ignored: ignored.slice(0, 50) }
}

export function copyFiles(root: string, dir: string, files: string[]) {
  for (const f of files) {
    if (!inside(root, f) || !inside(dir, f)) throw new Error(`${f} is outside the repository`)
    const from = path.join(root, f)
    if (!fs.existsSync(from)) continue
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.copyFileSync(from, path.join(dir, f))
  }
}

export function runSetup(dir: string, command: string, env: Record<string, string>, started?: (pid: number) => void): Promise<Ran> {
  const win = process.platform === 'win32'
  return run(win ? (env.ComSpec ?? 'cmd.exe') : '/bin/sh', win ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command], { cwd: dir, env: { ...env, CI: '1' }, timeout: 900_000, verbatim: win, started, kill: endTree })
}
