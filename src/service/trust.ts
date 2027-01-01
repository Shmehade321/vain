import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentKind } from '../shared/events.ts'
import { inside } from './paths.ts'

const read = (f: string) => { try { return fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '') } catch { return undefined } }
/** Settings that cannot run anything or send anything elsewhere. Every other key needs the person's word. */
const HARMLESS = new Set(['$schema', 'permissions', 'model', 'includeCoAuthoredBy', 'attribution', 'outputStyle', 'language', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'enableAllProjectMcpServers', 'skillOverrides'])
const SAYS: Record<string, string> = { hooks: 'commands that run by themselves', env: 'its own environment variables', enabledPlugins: 'plugins', apiKeyHelper: 'a program that supplies the API key', statusLine: 'a status line command', mcp_servers: 'tool servers', notify: 'a command that runs by itself', 'allowed-tools': 'tools a skill may use without asking' }

function under(root: string, dir: string): string[] {
  try { return fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.relative(root, path.join(e.parentPath, e.name)).replace(/\\/g, '/')).sort() } catch { return [] }
}
/** Skills and commands anywhere in the repository, because Claude Code also finds those in subfolders. */
function skills(root: string): string[] {
  const top = [...under(root, '.claude/skills'), ...under(root, '.claude/commands')]
  let more: string[] = []
  try { more = execFileSync('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(glob)**/.claude/skills/**', ':(glob)**/.claude/commands/**'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 1e8 }).split('\0') } catch { /* not a repository */ }
  return [...new Set([...top, ...more])].filter((f) => /\.md$/i.test(f)).sort()
}

export interface Brought { what: { file: string; does: string }[]; /** One `file=hash` per line. */ print?: string }
/**
 * Lists what a repository's own agent settings would start or allow without asking. `print` changes whenever the
 * settings do, so an answer covers only what the person saw.
 */
export function brought(root: string, agent: AgentKind): Brought {
  const what: Brought['what'] = [], prints: string[] = []
  const add = (file: string, text: string, keys: string[]) => { if (!keys.length) return; what.push({ file, does: [...new Set(keys.map((k) => SAYS[k] ?? k))].join(', ') }); prints.push(`${encodeURIComponent(file)}=${createHash('sha256').update(text).digest('hex').slice(0, 24)}`) }
  if (agent === 'claude') {
    for (const f of ['.claude/settings.json', '.claude/settings.local.json']) {
      const text = read(path.join(root, f))
      if (!text?.trim()) continue
      let v: unknown
      try { v = JSON.parse(text) } catch { add(f, text, ['settings vain cannot read']); continue }
      if (v && typeof v === 'object') add(f, text, Object.keys(v).filter((k) => !HARMLESS.has(k)).map((k) => (SAYS[k] ? k : `the setting "${k}"`)))
    }
    for (const f of skills(root)) {
      const text = read(path.join(root, f)), top = text && /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
      if (text && top) add(f, text, ['hooks', 'allowed-tools'].filter((k) => new RegExp(`^\\s*["']?${k}["']?\\s*:`, 'mi').test(top)))
    }
  } else if (agent === 'antigravity') for (const d of ['.agents', '.agent', '_agents', '_agent']) for (const f of under(root, d)) {
    // Skills, rules and workflows are only read. A plugin can hold any of the others.
    const text = read(path.join(root, f)) ?? '', rest = f.slice(d.length + 1)
    if (/^(skills|rules|workflows)\//.test(rest)) continue
    add(f, text, /(^|\/)hooks(\.json$|\/)/.test(rest) ? ['hooks'] : /(^|\/)mcp_config\.json$/.test(rest) ? ['mcp_servers'] : /^plugins/.test(rest) ? ['enabledPlugins'] : /\.json$|^agents\//.test(rest) ? ['Antigravity settings'] : [])
  } else for (const f of under(root, '.codex')) {
    // Skills are only read. Everything else in this folder can start programs or let commands through.
    if (/^\.codex\/(skills|prompts)\//.test(f)) continue
    const text = read(path.join(root, f)) ?? ''
    add(f, text, f === '.codex/config.toml' ? (/mcp_servers/.test(text) ? ['mcp_servers'] : /^\s*notify/m.test(text) ? ['notify'] : ['Codex settings']) : f.startsWith('.codex/rules/') ? ['commands it lets through without asking'] : /hooks/.test(f) ? ['hooks'] : ['Codex settings'])
  }
  return what.length ? { what, print: prints.join('\n') } : { what }
}
/** True when everything that is there now is what the person allowed. */
export const covers = (allowed: string | undefined, now: string | undefined) => { const ok = new Set(allowed?.split('\n')); return !now || now.split('\n').every((l) => ok.has(l)) }

/** The repository's written instructions with the files they include, for when its settings are left out. */
export function instructions(root: string): string {
  const seen = new Set<string>(), out: string[] = []
  const take = (file: string, depth: number) => {
    const full = path.resolve(root, file)
    // Never follow a link or an include out of the repository.
    try { if (seen.has(full) || !inside(root, full) || !fs.statSync(full).isFile() || fs.statSync(full).size > 200_000) return } catch { return }
    seen.add(full)
    const text = read(full)?.trim()
    if (!text) return
    out.push(depth ? `Contents of ${path.relative(root, full)}:\n\n${text}` : text)
    if (depth < 5) for (const m of text.replace(/```[\s\S]*?```|`[^`\n]*`/g, '').matchAll(/(?:^|\s)@([\w./\\-]+)/g)) take(path.relative(root, path.resolve(path.dirname(full), m[1]!)), depth + 1)
  }
  take('CLAUDE.md', 0); take('.claude/CLAUDE.md', 0)
  return out.join('\n\n').slice(0, 60_000)
}
