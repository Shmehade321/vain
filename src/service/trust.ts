import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentKind } from '../shared/events.ts'

const read = (f: string) => { try { return fs.readFileSync(f, 'utf8') } catch { return undefined } }
/** Settings that cannot run anything or send anything elsewhere. Every other key needs the person's word. */
const HARMLESS = new Set(['$schema', 'permissions', 'model', 'includeCoAuthoredBy', 'attribution', 'outputStyle', 'language', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'enableAllProjectMcpServers', 'skillOverrides'])
const SAYS: Record<string, string> = { hooks: 'commands that run by themselves', env: 'its own environment variables', enabledPlugins: 'plugins', apiKeyHelper: 'a program that supplies the API key', statusLine: 'a status line command', mcp_servers: 'tool servers', notify: 'a command that runs by itself' }

/**
 * Lists what a repository's own agent settings would start without asking. `print` changes whenever the settings do,
 * so an answer covers only what the person saw.
 */
export function brought(root: string, agent: AgentKind): { what: { file: string; does: string }[]; print?: string } {
  const what: { file: string; does: string }[] = [], hash = createHash('sha256')
  const add = (file: string, text: string, keys: string[]) => { if (!keys.length) return; what.push({ file, does: [...new Set(keys.map((k) => SAYS[k] ?? `the setting "${k}"`))].join(', ') }); hash.update(`${file}\0${text}\0`) }
  const done = () => (what.length ? { what, print: hash.digest('hex') } : { what })
  for (const f of agent === 'claude' ? ['.claude/settings.json', '.claude/settings.local.json'] : []) {
    const text = read(path.join(root, f))
    if (text === undefined) continue
    let v: unknown
    try { v = JSON.parse(text) } catch { continue } // Claude Code does not read it either.
    if (v && typeof v === 'object') add(f, text, Object.keys(v).filter((k) => !HARMLESS.has(k)))
  }
  if (agent === 'claude') return done()
  const codex = read(path.join(root, '.codex/config.toml'))
  if (codex?.trim()) add('.codex/config.toml', codex, /mcp_servers/.test(codex) ? ['mcp_servers'] : /^\s*notify/m.test(codex) ? ['notify'] : ['Codex settings'])
  const hooks = read(path.join(root, '.codex/hooks.json'))
  if (hooks?.trim()) add('.codex/hooks.json', hooks, ['hooks'])
  return done()
}
/** The repository's written instructions, for when its settings are left out. */
export const instructions = (root: string): string => ['CLAUDE.md', '.claude/CLAUDE.md'].map((f) => read(path.join(root, f))?.trim()).filter(Boolean).join('\n\n').slice(0, 60_000)
