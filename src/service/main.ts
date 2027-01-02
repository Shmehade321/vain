import fs from 'node:fs'
import path from 'node:path'
import { AGENTS, type AgentKind } from '../shared/events.ts'
import type { AgentInfo } from '../shared/protocol.ts'
import { account, login } from './accounts.ts'
import { inspect, loginEnv } from './find.ts'
import { checkRepo, useEnv } from './git.ts'
import { Manager } from './manager.ts'
import { dataDir, privateDir } from './paths.ts'
import { type Handlers, Server } from './server.ts'
import { suggest, suggestCheck } from './setup.ts'
import { Store } from './store.ts'

const VERSION = process.env.VAIN_VERSION ?? 'dev'
const IDLE = Number(process.env.VAIN_IDLE_MS) || 600_000

async function main() {
  const dir = privateDir(dataDir()), log = path.join(dir, 'service.log')
  try { if (fs.statSync(log).size > 5e6) fs.renameSync(log, `${log}.1`) } catch { /* no log yet */ }
  const out = fs.createWriteStream(log, { flags: 'a', mode: 0o600 })
  const store = new Store(dir)
  const write = (...a: unknown[]) => { out.write(store.redact(`${new Date().toISOString()} ${a.map((x) => (x instanceof Error ? (x.stack ?? x.message) : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`)) }
  console.log = console.error = console.warn = write

  // A fault before the first window connects would otherwise leave no trace.
  process.on('unhandledRejection', (e) => write('unhandled', e))
  process.on('uncaughtException', (e) => { write('crashed', e); out.end(() => process.exit(1)) })
  let server: Server
  const m = new Manager(store, (p) => server?.push(p))
  // Windows may connect at once, but get no answer before the sessions are there.
  let up = () => {}
  const recovered = new Promise<void>((r) => { up = r })
  const look = async (kinds: readonly AgentKind[] = AGENTS, fresh = false): Promise<AgentInfo[]> => {
    useEnv(await loginEnv(fresh))
    await Promise.all(kinds.map(async (k) => {
      const put = (a: AgentInfo) => { m.agents = [...m.agents.filter((x) => x.kind !== k), a].sort((x, y) => AGENTS.indexOf(x.kind) - AGENTS.indexOf(y.kind)); server.push({ push: 'agents', agents: m.agents }) }
      const was = m.agents.find((x) => x.kind === k), a = await inspect(k, m.settings.paths[k], !!m.keys[k])
      put({ ...a, signedIn: was?.signedIn, account: was?.account })
      const { limits, ...who } = await account(a, await loginEnv(), dir)
      put({ ...a, hasKey: !!m.keys[k], ...who })
      if (limits) m.setLimits(limits)
    }))
    return m.agents
  }
  m.recheck = () => look(undefined, true)
  let looked: Promise<unknown>

  const stop = async () => { server.close(); await m.close(); out.end(() => process.exit(0)); setTimeout(() => process.exit(0), 2_000).unref() }
  const handlers: Handlers = {
    state: () => ({ sessions: m.list().map((s) => ({ ...s, agents: s.agents.map((a) => ({ ...a, items: a.items.map(({ detail: _, ...i }) => i) })) })), procs: m.procs(), settings: m.settings, agents: m.agents, limits: m.limits, version: VERSION, platform: process.platform }),
    'repo.check': async ({ path: p }) => { const r = await checkRepo(p), s = await suggest(r.root), prefs = m.settings.repos[r.root], was = prefs?.setup; return { root: r.root, name: path.basename(r.root), branch: r.branch, dirty: r.dirty, setup: was ?? s.setup, check: prefs?.check ?? suggestCheck(r.root), ignored: s.ignored, brings: m.brings(r.root) } },
    catalog: async ({ repo, agent }) => { await looked; return (await m.catalog(repo, agent)).kit },
    'session.create': async (p) => { await looked; return m.create(p) },
    'session.send': async (p) => { await looked; return m.send(p.id, p.agent, p.text) },
    'session.pause': (p) => (m.pause(p.id), null), 'session.unpause': (p) => (m.unpause(p.id), null),
    'session.commit': (p) => m.commit(p.id, p.message, p.include),
    'session.archive': async (p) => { await m.archive(p.id, p.force); return null },
    'session.changes': (p) => m.changes(p.id),
    'session.kit': (p) => (m.setKit(p.id, p.item, p.on), null),
    'session.approvals': (p) => (m.setApprovals(p.id, p.approvals), null),
    'session.up': async (p) => { await looked; await m.up(p.id); return null },
    'session.handover': (p) => m.handover(p.id), 'session.fresh': async (p) => { await looked; await m.fresh(p.id, p.text); return null },
    'agent.stop': async (p) => { await m.stopAgent(p.id, p.agent); return null },
    'agent.resolve': async (p) => { await looked; return m.resolve(p.id, p.agent, p.action, p.text) },
    'ask.answer': (p) => (m.answer(p.id, p.ask, p.answer, p.text, p.answers), null),
    'item.detail': (p) => m.detail(p.id, p.agent, p.item), 'item.output': (p) => m.output(p.id, p.item),
    'proc.stop': async (p) => { await m.procStop(p.id, p.proc); return null }, 'proc.log': (p) => m.procLog(p.id, p.proc),
    'settings.set': async (p) => { const paths = JSON.stringify(m.settings.paths); m.setSettings(p.settings); if (JSON.stringify(m.settings.paths) !== paths) void look(); return null },
    'agents.refresh': () => look(undefined, true),
    'agent.login': async ({ agent }) => { const a = m.agents.find((x) => x.kind === agent); if (!a?.found) throw new Error('The program was not found'); return login(a, await loginEnv(), dir, () => void look([agent])) },
    'key.set': ({ agent, key }) => { if (key) m.keys[agent] = key; else delete m.keys[agent]; m.agents = m.agents.map((a) => (a.kind === agent ? { ...a, hasKey: !!key } : a)); server.push({ push: 'agents', agents: m.agents }); return null },
    shutdown: () => { setTimeout(() => void stop(), 50); return null },
  }
  const held = Object.fromEntries(Object.entries(handlers).map(([k, f]) => [k, async (p: never) => { await recovered; return (f as (p: never) => unknown)(p) }])) as unknown as Handlers
  server = new Server(dir, VERSION, held, () => m.working() || Number(m.busy()))

  if (!(await server.listen())) { process.exit(0) }
  try { await m.recover() } catch (e) { write('could not read the sessions', e); out.end(() => process.exit(1)); return }
  up()
  looked = look()
  process.on('SIGTERM', () => void stop()); process.on('SIGINT', () => void stop())
  let quiet = Date.now()
  setInterval(() => { if (server.clients.size || m.busy()) quiet = Date.now(); else if (Date.now() - quiet > IDLE) void stop() }, Math.min(15_000, IDLE / 3))
  write('started', VERSION)
}
void main()
