import fs from 'node:fs'
import path from 'node:path'
import type { AgentKind } from '../shared/events.ts'
import type { AgentInfo } from '../shared/protocol.ts'
import { run } from './exec.ts'

export const MINIMUM: Record<AgentKind, string> = { claude: '2.1.326', codex: '0.180.0', antigravity: '1.6.7' }
/** What the program is called on disk. */
export const PROGRAM: Record<AgentKind, string> = { claude: 'claude', codex: 'codex', antigravity: 'agy' }
const DROP = /^(ELECTRON_|VAIN_|CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION_ID|CHILD_SESSION)$|NODE_OPTIONS$|npm_)/

let shellEnv: Promise<Record<string, string>> | undefined
/** The environment a terminal would have. Apps opened from the Dock get a much shorter one. */
export function loginEnv(fresh = false): Promise<Record<string, string>> {
  if (!shellEnv || fresh) shellEnv = read()
  return shellEnv
}
async function read(): Promise<Record<string, string>> {
  const own = tidy(process.env)
  if (process.platform === 'win32' || process.env.VAIN_NO_LOGIN_SHELL) return own
  const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
  try {
    const r = await run(shell, ['-ilc', 'printf "\\n__VAIN__\\n"; env -0'], { timeout: 5_000, env: { ...own, TERM: 'dumb' } })
    const at = r.out.indexOf('__VAIN__\n')
    if (at < 0) return own
    const env: Record<string, string> = {}
    for (const l of r.out.slice(at + 9).split('\0')) { const i = l.indexOf('='); if (i > 0) env[l.slice(0, i)] = l.slice(i + 1) }
    const dirs = [...(env.PATH ?? '').split(':'), ...(own.PATH ?? '').split(':')].filter(Boolean)
    return { ...own, ...tidy(env), PATH: [...new Set(dirs)].join(':') }
  } catch { return own }
}
export function tidy(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !DROP.test(e[0])))
}

const usual = () => {
  const h = process.env.HOME ?? process.env.USERPROFILE ?? ''
  return process.platform === 'win32'
    ? [path.join(h, '.local', 'bin'), path.join(process.env.APPDATA ?? '', 'npm')]
    : [path.join(h, '.local/bin'), path.join(h, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin', path.join(h, '.bun/bin'), path.join(h, '.volta/bin')]
}
export function which(name: string, env: Record<string, string>): string | undefined {
  const win = process.platform === 'win32'
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).concat(usual())
  for (const d of dirs) for (const ext of win ? ['.exe', '.cmd'] : ['']) {
    const f = path.join(d, name + ext)
    try { if (fs.statSync(f).isFile()) { fs.accessSync(f, fs.constants.X_OK); return f } } catch { /* keep looking */ }
  }
  return undefined
}
/**
 * Windows npm installs a `.cmd` file that only a shell can start. Vain starts the program behind it instead,
 * so nothing an agent or a person types is ever read by a shell.
 */
export function direct(file: string, env: Record<string, string>): { cmd: string; args: string[] } {
  if (/\.(cmd|bat)$/i.test(file)) {
    // The file also names the node.exe that may lie beside it. The program itself comes last.
    const m = [...fs.readFileSync(file, 'utf8').matchAll(/"%(?:dp0|~dp0)%?\\?([^"]+\.(?:c?js|mjs|exe))"/gi)].filter((x) => !/(^|\\)node\.exe$/i.test(x[1]!)).at(-1)
    if (m) file = path.join(path.dirname(file), m[1]!.replace(/\\/g, path.sep))
  }
  if (/\.[cm]?js$/i.test(file)) return { cmd: which('node', env) ?? 'node', args: [file] }
  return { cmd: file, args: [] }
}
export function older(a: string, b: string): boolean {
  const n = (v: string) => v.split('.').map((x) => parseInt(x, 10) || 0), x = n(a), y = n(b)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}

/** True when the environment itself pays for Claude: with an API key, or through a cloud provider. */
export const paid = (env: Record<string, string>) => !!env.ANTHROPIC_API_KEY || ['BEDROCK', 'VERTEX', 'FOUNDRY'].some((k) => /^(1|true|yes|on)$/i.test(env[`CLAUDE_CODE_USE_${k}`] ?? ''))

export async function inspect(kind: AgentKind, manual: string | undefined, hasKey: boolean): Promise<AgentInfo> {
  const env = await loginEnv()
  const base = { kind, envKey: kind === 'claude' ? paid(env) : kind === 'codex' && !!env.OPENAI_API_KEY /* Antigravity leaves a key in the environment alone unless told to use it. */, hasKey }
  const file = manual || which(PROGRAM[kind], env)
  if (!file) return { ...base, found: false }
  try {
    const d = direct(file, env)
    const r = await run(d.cmd, [...d.args, '--version'], { env, timeout: 20_000 })
    const version = /\d+\.\d+\.\d+/.exec(r.out)?.[0]
    if (!version) return { ...base, found: false, path: file, error: `This program did not answer with a version: ${(r.err || r.out).trim().slice(0, 200) || 'no output'}` }
    return { ...base, found: true, path: file, version, tooOld: older(version, MINIMUM[kind]) ? MINIMUM[kind] : undefined }
  } catch (e) { return { ...base, found: false, path: file, error: (e as Error).message } }
}
