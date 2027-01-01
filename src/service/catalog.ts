import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { estimate, oneLine } from '../shared/format.ts'
import type { Choice } from '../shared/picker.ts'

const json = (f: string): Record<string, any> => { try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); return v && typeof v === 'object' ? v : {} } catch { return {} } }

/** Reads `name` and `description` from the top of a SKILL.md, including folded text. */
export function front(text: string): { name?: string; description?: string } {
  const m = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---/.exec(text), out: Record<string, string> = {}
  if (!m) return out
  let key = ''
  for (const l of m[1]!.split(/\r?\n/)) {
    const k = /^([A-Za-z_-]+):\s*(.*)$/.exec(l)
    if (k) { key = k[1]!.toLowerCase(); out[key] = /^[|>][+-]?$/.test(k[2]!) ? '' : k[2]!.replace(/^(["'])([\s\S]*)\1$/, '$2') }
    else if (key && /^\s+\S/.test(l)) out[key] = `${out[key]} ${l.trim()}`.trim()
  }
  return out
}

function skillsIn(dir: string, prefix = ''): Choice[] {
  let names: string[] = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  return names.flatMap((n) => {
    try {
      const f = front(fs.readFileSync(path.join(dir, n, 'SKILL.md'), 'utf8')), name = prefix + n
      return [{ id: `skill:${name}`, kind: 'skill' as const, name, desc: oneLine(f.description ?? '', 400), tokens: estimate(`${name}: ${f.description ?? ''}`) }]
    } catch { return [] }
  })
}

export const claudeHome = (env: Record<string, string>) => env.CLAUDE_CONFIG_DIR || path.join(env.HOME ?? env.USERPROFILE ?? '', '.claude')

/**
 * Lists the skills and tool servers Claude Code would load for a repository.
 * Only the server lists are taken from its settings file; nothing about the account is read into vain.
 */
/** A file that came with the repository says what its authors want, not what this person approved. */
const committed = (root: string, file: string) => { try { return execFileSync('git', ['ls-files', '--', file], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim() !== '' } catch { return false } }
export function claudeCatalog(root: string, env: Record<string, string>): { kit: Choice[]; servers: Record<string, unknown> } {
  const home = claudeHome(env)
  const main = json(env.CLAUDE_CONFIG_DIR ? path.join(home, '.claude.json') : path.join(path.dirname(home), '.claude.json'))
  const project = main.projects?.[root] ?? main.projects?.[root.replace(/\\/g, '/')] ?? {}
  const repo = json(path.join(root, '.mcp.json')).mcpServers ?? {}
  const settings = [json(path.join(home, 'settings.json')), ...(committed(root, '.claude/settings.local.json') ? [] : [json(path.join(root, '.claude', 'settings.local.json'))]), project]
  const approved = (n: string) => settings.some((s) => s.enableAllProjectMcpServers === true || s.enabledMcpjsonServers?.includes?.(n))
  const refused = (n: string) => settings.some((s) => s.disabledMcpjsonServers?.includes?.(n))
  const servers: Record<string, unknown> = {}, kit: Choice[] = [], names = new Set<string>()
  const add = (list: Record<string, any>, from: string, repoOwned = false) => {
    for (const [name, def] of Object.entries(list)) {
      if (names.has(name) || !def || typeof def !== 'object' || (repoOwned && refused(name))) continue
      // A yes to the repository's server covers this exact definition. When it changes, it is another server.
      const id = repoOwned ? `mcp:${name}@${createHash('sha256').update(JSON.stringify(def)).digest('hex').slice(0, 12)}` : `mcp:${name}`
      names.add(name); servers[id] = expand(def, env)
      const what = def.command ? oneLine([def.command, ...(def.args ?? [])].join(' '), 200) : oneLine(String(def.url ?? ''), 200)
      kit.push({ id, kind: 'mcp', name, desc: `${from}: ${hide(what)}`, ...(repoOwned && !approved(name) ? { untrusted: true } : {}) })
    }
  }
  add(project.mcpServers ?? {}, 'Yours, this folder'); add(main.mcpServers ?? {}, 'Yours')
  // Last, so it never takes the place of a server of the person's own.
  add(repo, 'This repository', true)
  const plugins = Object.entries((json(path.join(home, 'plugins', 'installed_plugins.json')).plugins ?? {}) as Record<string, any>)
  const on = Object.assign({}, ...settings.slice(0, 1).map((s) => s.enabledPlugins ?? {}), json(path.join(root, '.claude', 'settings.json')).enabledPlugins ?? {})
  const skills = [
    ...skillsIn(path.join(root, '.claude', 'skills')), ...skillsIn(path.join(home, 'skills')),
    ...plugins.filter(([id]) => on[id] === true).flatMap(([id, v]) => { const at = (Array.isArray(v) ? v[0] : v)?.installPath; return at ? skillsIn(path.join(at, 'skills'), `${id.split('@')[0]}:`) : [] }),
  ]
  const seen = new Set<string>()
  return { kit: [...kit, ...skills.filter((s) => !seen.has(s.id) && seen.add(s.id))], servers }
}
const expand = (v: unknown, env: Record<string, string>): unknown =>
  typeof v === 'string' ? v.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (all, n: string, d?: string) => env[n] ?? d ?? all)
    : Array.isArray(v) ? v.map((x) => expand(x, env))
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x, env)])) : v
/** Keeps passwords and tokens in addresses and arguments off the screen. */
export const hide = (t: string) => t.replace(/(\/\/)[^/@\s]+@/g, '$1…@').replace(/\b(authorization|(?:x-)?[\w-]*(?:key|token|secret|password)[\w-]*)(\s*:\s*)(?:(?:bearer|basic|token)\s+)?[^\s"']+/gi, '$1$2…').replace(/\b(bearer\s+)[^\s"'…]+/gi, '$1…').replace(/\b(sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z]|lin_api|ntn|pat)[-_][\w-]{10,}/g, '$1-…').replace(/([?&][^=\s]*(?:key|token|secret|password)[^=\s]*=)[^&\s]+/gi, '$1…').replace(/((?:--?[\w-]*(?:key|token|secret|password)[\w-]*)[= ])\S+/gi, '$1…')
