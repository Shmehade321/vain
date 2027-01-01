import { spawn } from 'node:child_process'
import type { AgentInfo, Limits } from '../shared/protocol.ts'
import { oneLine } from '../shared/format.ts'
import type { Choice } from '../shared/picker.ts'
import { limits } from './agents/codex.ts'
import { Acp, Rpc, trust } from './agents/rpc.ts'
import { hide } from './catalog.ts'
import { run } from './exec.ts'
import { direct } from './find.ts'
import { endTree } from './procs.ts'

type Env = Record<string, string>
async function codex<T>(program: string, env: Env, cwd: string, settings: string[], f: (r: Rpc) => Promise<T>): Promise<T> {
  const r = new Rpc(program, env, cwd, settings, { note() {}, ask: () => Promise.reject(new Error('Not supported')), exit() {} })
  try { await r.hello(); return await f(r) } finally { if (r.child.pid && r.child.exitCode === null) await endTree(r.child.pid) }
}

/** Asks each program about its own sign-in. Vain never opens the files where the sign-in is kept. */
export async function account(a: AgentInfo, env: Env, cwd: string): Promise<{ signedIn?: boolean; account?: string; limits?: Limits }> {
  if (!a.found || !a.path) return {}
  try {
    if (a.kind === 'claude') {
      const d = direct(a.path, env), r = await run(d.cmd, [...d.args, 'auth', 'status', '--json'], { env, timeout: 20_000 })
      const v = JSON.parse(r.out)
      return { signedIn: v.loggedIn === true, account: v.loggedIn ? ({ claude_ai: 'Claude plan', 'claude.ai': 'Claude plan', console: 'Anthropic Console', api_key: 'API key' } as Record<string, string>)[v.authMethod] ?? v.subscriptionType ?? 'Signed in' : undefined }
    }
    if (a.kind === 'antigravity') {
      const d = direct(a.path, env), r = await run(d.cmd, [...d.args, 'login', '--status'], { env, timeout: 20_000 })
      return r.code === 0 ? { signedIn: true, account: 'Antigravity account' } : /not signed in/i.test(`${r.out}${r.err}`) ? { signedIn: false } : {}
    }
    return await codex(a.path, env, cwd, [], async (r) => {
      const v = await r.call('account/read', {}, 20_000), who = v.account
      let l: Limits | undefined
      if (who?.type === 'chatgpt') await r.call('account/rateLimits/read', {}, 15_000).then((x) => limits(x.rateLimits, { limits: (text, percent, resets) => { l = { agent: 'codex', text, percent, resets } } })).catch(() => {})
      return { signedIn: !!who || !v.requiresOpenaiAuth, account: who?.type === 'chatgpt' ? `ChatGPT ${who.planType}` : who?.type === 'apiKey' ? 'API key' : who ? who.type : v.requiresOpenaiAuth ? undefined : 'Own provider', limits: l }
    })
  } catch { return {} }
}

/** Codex leaves servers that come with plugins out of its settings, so each plugin is asked. A slow one is not waited for. */
async function pluginServers(r: Rpc, root: string): Promise<{ plugin: string; name: string }[]> {
  const found: { plugin: string; name: string }[] = []
  const look = async () => {
    const all = (await r.call('plugin/installed', { cwds: [root] }, 10_000)).marketplaces as { name: string; path: string | null; plugins: { id: string; name: string; installed: boolean; enabled: boolean }[] }[]
    await Promise.all(all.flatMap((m) => m.plugins.filter((p) => p.installed && p.enabled).map(async (p) => {
      const d = await r.call('plugin/read', { ...(m.path ? { marketplacePath: m.path } : { remoteMarketplaceName: m.name }), pluginName: p.name }, 10_000)
      for (const name of d.plugin.mcpServers as string[]) found.push({ plugin: p.id, name })
    }).map((x) => x.catch(() => {}))))
  }
  let late: NodeJS.Timeout | undefined
  await Promise.race([look().catch(() => {}), new Promise((k) => { late = setTimeout(k, 10_000) })])
  clearTimeout(late)
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

export async function codexCatalog(program: string, env: Env, root: string, trusted: boolean): Promise<{ kit: Choice[]; servers: Record<string, unknown> }> {
  return codex(program, env, root, [trust(trusted, root)], async (r) => {
    const [s, c, extra] = await Promise.all([r.call('skills/list', { cwds: [root] }), r.call('config/read', { cwd: root }), pluginServers(r, root)])
    const kit: Choice[] = [], servers: Record<string, unknown> = {}
    for (const [name, d] of Object.entries((c.config?.mcp_servers ?? {}) as Record<string, any>)) if (d?.enabled !== false) kit.push({ id: `mcp:${name}`, kind: 'mcp', name, desc: hide(oneLine(d.command ? [d.command, ...(d.args ?? [])].join(' ') : String(d.url ?? ''), 200)) })
    for (const x of extra) if (!c.config?.mcp_servers?.[x.name]) kit.push({ id: `mcp:${x.plugin}/${x.name}`, kind: 'mcp', name: x.name, desc: `From the plugin ${x.plugin.split('@')[0]}` })
    for (const k of (s.data?.[0]?.skills ?? []) as any[]) if (k.enabled) {
      const id = `skill:${k.name}`
      servers[id] = k.path
      kit.push({ id, kind: 'skill', name: k.name, desc: oneLine(k.shortDescription ?? k.description ?? '', 400), tokens: Math.ceil((k.name.length + (k.description?.length ?? 0)) / 4) })
    }
    return { kit, servers }
  })
}

/** Starts the program's own sign-in. Resolves with an address to open, if the program gives one. */
export async function login(a: AgentInfo, env: Env, cwd: string, done: () => void): Promise<{ url?: string }> {
  if (a.kind === 'claude') {
    const d = direct(a.path!, env), p = spawn(d.cmd, [...d.args, 'auth', 'login', '--claudeai'], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    p.on('error', done); p.on('close', done)
    setTimeout(() => { if (p.exitCode === null && p.pid) void endTree(p.pid) }, 600_000).unref()
    return {} // Claude Code opens the browser itself.
  }
  if (a.kind === 'antigravity') {
    // It opens the browser itself, and answers once the person is done there.
    const r = new Acp(a.path!, env, cwd, [], { note() {}, ask: () => Promise.reject(new Error('Not supported')), exit: () => done() }), close = () => { if (r.child.pid) void endTree(r.child.pid) }
    await r.hello()
    r.call('authenticate', { methodId: 'oauth-personal' }, 600_000).then(close, close)
    return {}
  }
  let finish = () => {}
  const r = new Rpc(a.path!, env, cwd, [], { note: (m) => { if (m === 'account/login/completed') finish() }, ask: () => Promise.reject(new Error('Not supported')), exit: () => done() })
  finish = () => { if (r.child.pid) void endTree(r.child.pid) }
  await r.hello()
  const v = await r.call('account/login/start', { type: 'chatgpt' })
  setTimeout(finish, 600_000).unref()
  return { url: v.authUrl }
}
