import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { STEP_LIMITS } from './limits.ts'
import { AGENT_NAME, AGENTS, type AgentKind, type Approvals, type Ask, type Body, type KitItem, type Stop, type VainEvent } from '../shared/events.ts'
import { clip, estimate, oneLine, plain, plural, tokens } from '../shared/format.ts'
import { type AgentInfo, type FileDiff, type Limits, type NewSession, type Proc, type Push, UserError } from '../shared/protocol.ts'
import { rung, rungName, type Level } from '../shared/models.ts'
import { clean, DEFAULTS, type Settings } from '../shared/settings.ts'
import { alive, sessionCode, type SessionState } from '../shared/state.ts'
import { startAntigravity } from './agents/antigravity.ts'
import { billed, claudeModel, claudeSkills, startClaude } from './agents/claude.ts'
import { startCodex } from './agents/codex.ts'
import type { Answer, Host, Outcome, Run, RunOptions, Step } from './agents/types.ts'
import { explain, type Ended } from './causes.ts'
import { claudeCatalog, claudeHome, hide } from './catalog.ts'
import { codexCatalog } from './accounts.ts'
import { Detector, type Failure } from './detector.ts'
import { loginEnv, paid, PROGRAM } from './find.ts'
import { addWorktree, atRisk, changes, checkRepo, commit, removeWorktree, Snapshots, undoEdits, unpin } from './git.ts'
import { handover } from './handover.ts'
import { inside, obeyed, real } from './paths.ts'
import { brought, covers } from './trust.ts'
import { all, COLD, end, endTree, label, type Mark, memory, type P, readTail, strays, tree } from './procs.ts'
import { copyFiles, runSetup } from './setup.ts'
import { ROLE, found, look, question, verdict } from './review.ts'
import { failed, inconclusive, looped } from './step.ts'
import { loadSdk } from './sdk.ts'
import type { Store } from './store.ts'

const START: Record<AgentKind, (o: RunOptions, host: Host) => Run> = { claude: startClaude, codex: startCodex, antigravity: startAntigravity }
const CONTINUE = 'Continue where you left off. Check the current state of the files first.'
const BAD_LINE = /error|fail|fatal|panic|exception|not found|cannot|denied|timed? ?out|✗|×/i

interface Bg { id: string; command: string; log?: string; state: 'running' | 'exited'; ok?: boolean; since: number; until?: number }
interface Live {
  id: string
  run?: Run
  /** Goes up whenever the program is replaced, so late reports from an old one are ignored. */
  turn: number
  pid?: number
  marks: Mark[]
  /** Names each start of the agent in the environment of everything it starts. */
  runs: string[]
  snaps: Snapshots
  detector: Detector
  asks: Map<string, (a: Answer) => void>
  waits: Map<string, (v: { deny?: string; allow?: boolean; person?: boolean }) => void>
  /** `given` means the program that runs now has it, but has not shown so yet. */
  unsent: { agent: string; id: string; text: string; given?: boolean; /** Not the person's own words. */ note?: boolean }[]
  bg: Map<string, Bg>
  procs: Proc[]
  born: Map<number, number>
  kitDirty: boolean
  snapping?: Promise<void>
  snapAgain?: string
  lastCommand?: string
  /** True once the agent that runs now has run a command. What starts before that is its own. */
  ran?: boolean
  /** Programs the agent started for itself, by process id. */
  helpers: Set<number>
  idleAt: number
  /** True from the moment a start is decided until the program runs. Messages wait for it. */
  starting: boolean
  paused: boolean
  /** Starts that wait for the person to press Continue. */
  resumed: (() => void)[]
  /** The setup command, while it runs. */
  setup?: number
  skipSetup?: boolean
  /** The check that runs now. */
  check?: { pid?: number; look?: { stop(): Promise<boolean> } }
  /** The state of the files the last check looked at. */
  checked?: string
  /** How many messages of the person the last second look covered. Each gets one look at most. */
  looked?: number
  /** True while a second look is still owed, also after a message cut one off. */
  due?: boolean
}

export class Manager {
  settings: Settings
  agents: AgentInfo[] = []
  limits: Limits[] = []
  /** Kept in memory only. */
  readonly keys: Partial<Record<AgentKind, string>> = {}
  private live = new Map<string, Live>()
  private costs: Record<string, number>
  private catalogs = new Map<string, { at: number; value: Promise<{ kit: Omit<KitItem, 'on' | 'why'>[]; servers: Record<string, unknown> }> }>()
  private memory: { t: number; free: number; total: number }[] = []
  private timer: NodeJS.Timeout
  private polling = false

  constructor(readonly store: Store, private push: (p: Push) => void, readonly every = 2_000) {
    this.settings = clean(store.readJson('settings.json') ?? DEFAULTS)
    this.costs = (store.readJson('costs.json') ?? {}) as Record<string, number>
    store.secrets = () => Object.values(this.keys).filter((k): k is string => !!k)
    this.timer = setInterval(() => void this.poll(), every)
  }

  /** Ends whatever an earlier service left running, then marks the sessions it was working on. */
  async recover() {
    const old = this.store.readJson('running.json') as { marks?: Mark[] } | undefined
    if (old?.marks?.length) {
      try {
        const list = await all(COLD), now = new Map(list.map((p) => [p.pid, p.start]))
        await end(old.marks.filter((m) => now.get(m.pid) === m.start).flatMap((m) => tree(list, m.pid)), list)
      } catch (e) { console.error('could not look for programs an earlier service left behind', e) }
    } else if (process.platform === 'win32') void all(COLD).catch((e) => console.error('listing processes failed', e)) // Later lists, as for Stop, are fast then.
    this.store.writeJson('running.json', { marks: [] })
    this.store.load()
    for (const b of this.store.broken) {
      console.error('damaged session', b.id, b.error)
      if (b.usable) this.store.append(b.id, { type: 'item', agent: 'main', item: { id: `damaged-${Date.now()}`, kind: 'note', cat: 'chat', end: Date.now(), text: `Part of this session's history could not be read (${b.error}) and is not shown. Its files are not affected.` } })
    }
    for (const s of this.store.sessions.values()) {
      if (s.archived) continue
      for (const a of s.asks) this.store.append(s.id, { type: 'answered', id: a.id, answer: 'Vain restarted' })
      if (!alive(s)) continue
      const cut = s.agents.filter((a) => a.parent && ['work', 'held', 'paused'].includes(a.code))
      this.closeAgents(s, 'Cut off when vain restarted')
      this.store.append(s.id, { type: 'stop', agent: 'main', stop: {
        cause: 'restarted', head: 'Vain restarted', actions: ['resume', 'redirect'],
        text: `Vain's background service ended while this session was working. Its files and conversation are saved.${cut.length ? ` ${plural(cut.length, 'subagent')} ${cut.length === 1 ? 'was' : 'were'} cut off.` : ''}`,
        proof: cut.map((a) => ({ a: 'Cut off', b: a.name })),
      } })
    }
  }

  // ---- helpers

  private emit(id: string, body: Body): VainEvent { const event = this.store.append(id, body); this.push({ push: 'event', session: id, event }); return event }
  state(id: string): SessionState { const s = this.store.sessions.get(id); if (!s || s.archived) throw new UserError('That session does not exist any more.', 'nosession'); return s }
  private agent(id: string, agent: string) { const a = this.state(id).agents.find((x) => x.id === agent); if (!a) throw new UserError('That agent does not exist any more.', 'noagent'); return a }
  private at(id: string): Live {
    const have = this.live.get(id)
    if (have) return have
    const s = this.state(id)
    const l: Live = {
      id, turn: 0, marks: [], runs: [], detector: new Detector(this.settings.loopCount, this.settings.budget), asks: new Map(), waits: new Map(), unsent: [], bg: new Map(), procs: [], helpers: new Set(), born: new Map(), kitDirty: false, idleAt: Date.now(), starting: false, paused: false, resumed: [],
      snaps: new Snapshots(s.repo, s.dir, id, path.join(this.store.sessionDir(id), 'git'), s.snapshot.n, s.snapshot.commit, s.base),
    }
    // A message that never reached the agent goes out with the next one.
    for (const a of s.agents) for (const i of a.items) if (i.unsent) l.unsent.push({ agent: a.id, id: i.id, text: i.text, note: i.kind === 'note' })
    this.live.set(id, l)
    return l
  }
  list() { return [...this.store.sessions.values()].filter((s) => !s.archived) }
  procs() { return [...this.live.values()].flatMap((l) => l.procs) }
  /** True while closing the service would stop something. */
  busy() { return this.list().some((s) => alive(s) || s.asks.length > 0) || [...this.live.values()].some((l) => l.procs.some((p) => p.state === 'running' && p.kind === 'command')) }
  working() { return this.list().filter((s) => alive(s)).reduce((n, s) => n + s.agents.filter((a) => a.code === 'work' || a.code === 'held' || a.code === 'paused').length, 0) }

  async catalog(repo: string, agent: AgentKind) {
    const key = `${agent}\n${repo}\n${this.trusted(agent, repo)}`, have = this.catalogs.get(key)
    if (have && Date.now() - have.at < 30_000) return have.value
    const value = (async () => {
      const env = await loginEnv()
      if (agent === 'claude') {
        // Asked early, so that a start does not have to wait for it.
        const c = this.agents.find((x) => x.kind === 'claude')
        if (c?.found && c.path) void this.skills(c.path, env, repo)
        return claudeCatalog(repo, env)
      }
      // Antigravity loads everything it has. It gives other apps no way to choose.
      if (agent === 'antigravity') return { kit: [], servers: {} }
      const a = this.agents.find((x) => x.kind === 'codex')
      return a?.found && a.path ? codexCatalog(a.path, env, repo, this.trusted('codex', repo)) : { kit: [], servers: {} }
    })()
    this.catalogs.set(key, { at: Date.now(), value })
    value.catch(() => this.catalogs.delete(key))
    const c = await value
    return { servers: c.servers, kit: c.kit.map((k) => (k.tokens === undefined && this.costs[k.id.replace(/@.*/, '')] !== undefined ? { ...k, tokens: this.costs[k.id.replace(/@.*/, '')] } : k)) }
  }

  private known = new Map<string, { at: number; value: Promise<string[] | undefined> }>()
  /** Every skill the person's Claude Code has, by its own word. Undefined when it does not say. */
  private skills(program: string, env: Record<string, string>, repo: string) {
    const trust = this.trusted('claude', repo), key = `${program}\n${repo}\n${trust}`, have = this.known.get(key)
    if (have && Date.now() - have.at < 10 * 60_000) return have.value
    const value = loadSdk(this.store.dir).then(() => claudeSkills(program, env, trust ? repo : this.store.dir, trust)).catch((e) => { console.error('reading the skills of Claude Code failed', e); this.known.delete(key); return undefined })
    this.known.set(key, { at: Date.now(), value })
    return value
  }

  /** True when nothing in the repository runs by itself, or when the person allowed exactly what is there now. */
  private trusted(agent: AgentKind, repo: string, dir = repo): boolean {
    return [...new Set([repo, dir])].every((d) => covers(this.settings.repos[repo]?.trust?.[agent], brought(d, agent).print))
  }

  brings(repo: string) { const of = (a: AgentKind) => ({ ...brought(repo, a), allowed: this.trusted(a, repo) }); return Object.fromEntries(AGENTS.map((a) => [a, of(a)])) as Record<AgentKind, ReturnType<typeof of>> }

  // ---- a session's life

  async create(n: NewSession): Promise<{ id: string }> {
    const prompt = n.prompt.trim()
    if (!prompt) throw new UserError('Write what the agent should do first.', 'noprompt')
    const repo = await checkRepo(n.repo), print = brought(repo.root, n.agent).print
    if (n.trust !== undefined && !covers(n.trust, print)) throw new UserError('The settings this repository brings changed since you looked at them. Look at the list again.', 'changed')
    if (n.agent === 'antigravity' && !this.trusted(n.agent, repo.root) && !covers(n.trust, print)) throw new UserError('Antigravity always runs the settings a repository brings. Allow them first, or choose another agent.', 'untrusted')
    const id = randomBytes(5).toString('hex'), title = short(oneLine(prompt.split('\n')[0]!, 200))
    const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || 'task'
    const branch = `vain/${slug}-${id.slice(0, 4)}`, dir = path.join(this.store.dir, 'worktrees', id, path.basename(repo.root).replace(/[^\w.-]/g, '-') || 'repo')
    await addWorktree(repo.root, dir, branch, repo.head)
    this.emit(id, { type: 'created', schema: 1, id, title, repo: repo.root, repoName: path.basename(repo.root), dir, branch, base: repo.head, baseBranch: repo.branch, agent: n.agent, model: n.model || undefined, approvals: n.approvals, setup: n.setup, check: n.check?.trim() || undefined, kit: n.kit, prompt })
    const was = this.settings.repos[repo.root] ?? {}
    this.settings = { ...this.settings, recents: [repo.root, ...this.settings.recents.filter((r) => r !== repo.root)].slice(0, 12), repos: { ...this.settings.repos, [repo.root]: { ...was, setup: n.setup, ...(n.check === undefined ? {} : { check: n.check.trim() }), agent: n.agent, approvals: n.approvals, model: { ...was.model, [n.agent]: n.model }, kit: { ...was.kit, ...n.remember }, trust: { ...was.trust, [n.agent]: n.trust } } } }
    this.saveSettings()
    this.say(this.at(id), 'main', prompt)
    void this.guard(id, () => this.begin(id))
    return { id }
  }

  /** Turns an unexpected fault in vain itself into a visible stop. */
  private async guard(id: string, f: () => Promise<void>) {
    try { await f() } catch (e) {
      if (!this.store.sessions.has(id) || this.state(id).archived) return
      this.fail(id, { cause: 'start', head: e instanceof UserError ? 'The agent could not start' : 'Vain had a problem starting the agent', text: (e as Error).message, proof: [], actions: ['resume', 'settings'] })
    }
  }

  /** Prepares the folder if that has not happened yet, then starts the agent. */
  private async begin(id: string) {
    const s = this.state(id), l = this.at(id), ran = s.agents[0]!.items.findLast((i) => i.verb === 'Set up with')
    if (l.starting || !(await this.prepared(id, s, l, !!s.native || !!l.skipSetup || !!ran?.ok))) return
    await this.start(id)
  }
  private async prepared(id: string, s: SessionState, l: Live, done: boolean): Promise<boolean> {
    if (done || !s.setup) return true
    const turn = ++l.turn, mine = () => l.turn === turn && this.live.get(id) === l
    l.starting = true
    try {
      const left = copyFiles(s.repo, s.dir, s.setup.copy)
      if (left.length) this.note(id, `Not copied into the session's folder: ${left.join('; ')}.`)
      if (s.setup.command) {
        const item = `setup-${Date.now()}`
        this.emit(id, { type: 'item', agent: 'main', item: { id: item, kind: 'tool', verb: 'Set up with', text: s.setup.command, cat: 'out' } })
        const env = await loginEnv()
        if (!mine()) return false
        const r = await runSetup(s.dir, s.setup.command, env, (pid) => { l.setup = pid }), out = plain(`${r.out}\n${r.err}`).trim()
        l.setup = undefined
        // Stopped or archived meanwhile, so nothing may start.
        if (!mine()) return false
        this.store.saveOutput(id, item, out)
        // Only the person sees this, so it costs the agent nothing.
        this.emit(id, { type: 'itemDone', agent: 'main', id: item, patch: { ok: r.code === 0, res: r.code === 0 ? 'Done' : r.signal ? 'Stopped after 15 minutes' : `Exit code ${r.code}`, detail: tail(out), full: true, sent: 0 } })
        if (r.code !== 0) {
          this.fail(id, { cause: 'setup', head: 'The setup command failed', text: 'The agent has not started, so no tokens were used. Fix the cause and try again, or start without it.', actions: ['retry-setup', 'skip-setup'], proof: [{ a: 'Command', b: s.setup.command }, ...out.split('\n').slice(-4).map((b, i) => ({ a: i ? '' : 'It said', b: oneLine(b, 300) }))] })
          return false
        }
      }
      return true
    } finally { if (mine()) l.starting = false }
  }

  /** Starts the agent program and gives it everything it has not received yet. */
  private async start(id: string) {
    const l = this.at(id), turn = ++l.turn, mine = () => l.turn === turn && this.live.get(id) === l
    l.starting = true
    try { await this.launch(id, l, turn, mine) } catch (e) { if (mine()) throw e } finally { if (mine()) l.starting = false }
  }
  /** What a program of this session is started with. Each call has its own mark in `env`, so that its processes can be found. */
  private async options(s: SessionState, program: string) {
    const env = await loginEnv(), found = await this.catalog(s.repo, s.agent).catch(() => undefined), servers = found?.servers ?? {}
    const others = s.agent === 'claude' && s.kit.some((k) => !k.on && k.kind === 'skill' && k.name.includes(':')) ? await this.skills(program, env, s.repo) : undefined
    const key = this.settings.auth[s.agent] === 'key' ? this.keys[s.agent] : undefined, step = this.step(s)
    // Which model is cheaper depends on the one the person would get, and Claude Code names that only when it is asked.
    const usual = s.agent === 'claude' && step && !step.level && !step.start && !/^claude-/.test(s.model ?? '') ? await claudeModel(program, billed(env, key), s.dir, this.trusted('claude', s.repo, s.dir), s.model).catch((e) => { console.error('reading the model of Claude Code failed', e); return undefined }) : undefined
    const o: RunOptions = { dir: s.dir, root: s.repo, outputs: this.store.outputs(s.id), program, env: { ...env, VAIN_RUN: randomBytes(6).toString('hex') }, key, model: s.model, usual, step, approvals: s.agent === 'antigravity' ? 'ask' : s.approvals, kit: s.kit, servers, others: others?.filter((n) => !s.kit.some((k) => k.kind === 'skill' && k.name === n)), resume: s.native, used: Object.fromEntries(s.agents.map((a) => [a.id, a.usage])), trust: this.trusted(s.agent, s.repo, s.dir) && (s.agent !== 'codex' || !!brought(s.dir, 'codex').print), trimOver: this.settings.savings.trim ? this.settings.trimOver : 0 }
    return { o, found, servers }
  }
  /** `mine` turns false when the person stops, archives or restarts meanwhile. Check it after every wait. */
  private async launch(id: string, l: Live, turn: number, mine: () => boolean): Promise<void> {
    const old = l.run
    void this.uncheck(l)
    l.run = undefined; l.kitDirty = false
    await old?.stop()
    while (mine() && l.paused) await new Promise<void>((r) => l.resumed.push(r))
    if (!mine()) return
    const s = this.state(id)
    if (!fs.existsSync(s.dir)) throw new UserError(`The session's folder is gone: ${s.dir}`, 'nodir')
    const info = this.agents.find((a) => a.kind === s.agent), name = AGENT_NAME[s.agent]
    if (!info?.found || !info.path) return this.fail(id, { cause: 'start', head: `Vain cannot find ${name}`, text: info?.error ? `${info.error}` : `Install ${name}, or choose where it is in Settings, then resume.`, proof: [{ a: 'Looked for', b: info?.path ?? PROGRAM[s.agent] }], actions: ['settings', 'resume'] })
    if (info.tooOld) return this.fail(id, { cause: 'start', head: `${name} is too old`, text: `Vain needs version ${info.tooOld} or newer to hold and explain agents reliably. Update ${name}, then resume.`, proof: [{ a: 'Installed', b: info.version ?? 'unknown' }], actions: ['settings', 'resume'] })
    // Claude Code and Codex can leave these settings out. Antigravity cannot, so it does not start at all.
    if (s.agent === 'antigravity' && !this.trusted(s.agent, s.repo, s.dir)) return this.fail(id, { cause: 'start', head: 'This session has Antigravity settings you have not allowed', text: 'They can run programs without asking, and Antigravity cannot leave them out. Remove them from the session\'s folder and resume. Or allow them in the original folder by starting a new session there.', proof: brought(s.dir, s.agent).what.map((b) => ({ a: b.file, b: b.does })), actions: ['resume'] })
    const key = this.settings.auth[s.agent] === 'key' ? this.keys[s.agent] : undefined
    if (this.settings.auth[s.agent] === 'key' && !key && !(s.agent === 'claude' && paid(await loginEnv()))) return this.fail(id, { cause: 'signedout', head: `${name} needs an API key`, text: `${s.agent === 'claude' ? 'Anthropic does not let other apps use a Claude plan. ' : ''}Add a key in Settings, then resume. If you saved one before, open vain's window so that the background service gets it.`, proof: [], actions: ['settings', 'resume'] })
    if (s.agent === 'claude') try { await loadSdk(this.store.dir, () => { if (mine()) this.emit(id, { type: 'now', agent: 'main', now: "Downloading Anthropic's Agent SDK, only this once" }) }) } catch (e) {
      if (!mine()) return
      return this.fail(id, { cause: 'network', head: "Vain could not get Anthropic's Agent SDK", text: 'Claude needs it. Vain downloads it from registry.npmjs.org once. Check your connection, then resume.', proof: [{ a: 'It said', b: oneLine([(e as Error).message, ((e as Error).cause as Error | undefined)?.message].filter(Boolean).join(': '), 300) }], actions: ['resume'] })
    }
    const { o, found, servers } = await this.options(s, info.path)
    if (!mine()) return
    // Paused while the settings were read: wait again before anything can use tokens.
    if (l.paused) return this.launch(id, l, turn, mine)
    l.runs.push(o.env.VAIN_RUN!)
    const gone = s.agent === 'claude' && found ? s.kit.filter((k) => k.kind === 'mcp' && k.on && !servers[k.id]) : []
    if (gone.length) {
      this.emit(id, { type: 'kit', kit: s.kit.map((k) => (gone.includes(k) ? { ...k, on: false, why: 'Not loaded: it was changed or removed since you turned it on' } : k)) })
      this.note(id, `Not loaded, because ${gone.length === 1 ? 'it was' : 'they were'} changed or removed since you turned ${gone.length === 1 ? 'it' : 'them'} on: ${gone.map((k) => k.name).join(', ')}. A new session shows what is there now.`)
    }
    l.detector = new Detector(this.settings.savings.loop ? this.settings.loopCount : Infinity, this.settings.savings.loop ? this.settings.budget : Infinity)
    const main = this.agent(id, 'main')
    if (main.code !== 'work' || main.stop) this.emit(id, { type: 'cleared', agent: 'main', how: 'Starting' })
    else this.emit(id, { type: 'now', agent: 'main', now: `Starting ${name}` })
    l.ran = false
    l.run = START[s.agent](o, this.host(id, turn))
    for (const u of l.unsent) u.given = false
    const w = this.waiting(l)
    l.run.send(w.text || CONTINUE, w.person)
  }
  /** What the main agent has not been given yet. From here on it counts as given. */
  private waiting(l: Live) { const w = l.unsent.filter((u) => u.agent === 'main' && !u.given); for (const u of w) u.given = true; return { text: w.map((u) => u.text).join('\n\n'), person: w.length > 0 && w.every((u) => !u.note) } }
  private note(id: string, text: string) { this.emit(id, { type: 'item', agent: 'main', item: { id: `n-${randomBytes(5).toString('hex')}`, kind: 'note', cat: 'chat', end: Date.now(), text } }) }

  private host(id: string, turn: number): Host {
    const l = this.at(id), mine = () => l.turn === turn && this.live.has(id)
    const code = (agent: string) => this.state(id).agents.find((a) => a.id === agent)?.code
    const emit = (b: Body) => { if (mine()) this.emit(id, b) }
    return {
      agent: (aid, name, parent) => {
        emit({ type: 'agent', id: aid, name: clip(oneLine(name, 80), 60), parent: parent ?? 'main' })
        if (mine() && l.paused) { l.run?.hold(aid); emit({ type: 'agentState', agent: aid, code: 'paused', now: 'Paused by you' }) }
      },
      state: (agent, c, now) => { if (!mine()) return
        // A new message, or a subagent that woke it: the check would judge half the work.
        if (agent === 'main' && c === 'work') void this.uncheck(l)
        const was = code(agent); if (was === c || (c === 'work' && (was === 'held' || was === 'paused'))) return
        l.idleAt = Date.now()
        if (agent === 'main' && c === 'done' && this.mayCheck(id)) { void this.guard(id, () => this.check(id, l, turn, now)); return }
        // Woken by a subagent while everything is paused.
        if (c === 'work' && l.paused) { l.run?.hold(agent); emit({ type: 'agentState', agent, code: 'paused', now: 'Paused by you' }); return }
        emit({ type: 'agentState', agent, code: c, now })
        if (c !== 'work') { this.calm(id, agent); this.late(id, l, turn) }
      },
      now: (agent, now) => { if (mine() && this.state(id).agents.find((a) => a.id === agent)?.now !== now) emit({ type: 'now', agent, now }) },
      item: (agent, item) => { if (item.verb === 'Ran') { l.lastCommand = item.text; if (mine()) l.ran = true } emit({ type: 'item', agent, item }) },
      itemDone: (agent, item, patch) => emit({ type: 'itemDone', agent, id: item, patch }),
      usage: (agent, usage, delta, model) => {
        if (!mine()) return
        emit({ type: 'usage', agent, usage })
        if (l.detector.used(agent, delta, model) && code(agent) === 'work') this.holdFor(id, agent, {
          cause: 'budget', head: `Used ${tokens(this.settings.budget)} tokens without visible progress`,
          text: 'Since the last progress, no new file was read, no file changed to something new, and no failing command started to pass. The count weighs cached tokens as cheaper and output as dearer.',
          proof: [{ a: 'Last step', b: this.agent(id, agent).now }], actions: this.actions(id, agent),
          draft: 'Stop and say in two sentences what you have learned and what is still blocking you. Then choose the most direct next step.',
        })
      },
      level: (level) => emit({ type: 'level', level }),
      native: (n) => { if (mine() && this.state(id).native !== n) emit({ type: 'native', id: n }) },
      received: (text) => { if (!mine()) return; const sent = l.unsent.filter((u) => u.agent === 'main' && u.given && (text === undefined || text.includes(u.text))); l.unsent = l.unsent.filter((u) => !sent.includes(u)); for (const u of sent) emit({ type: 'itemDone', agent: u.agent, id: u.id, patch: { unsent: false } }) },
      before: async (step) => (mine() ? this.before(id, step) : { deny: 'Vain stopped this agent.' }),
      after: async (step, outcome) => { if (mine()) await this.after(id, step, outcome) },
      edited: (agent, file, before, after) => { if (!mine()) return; emit({ type: 'edit', agent, edit: { path: file, before, after } }); l.detector.saw(agent, `${file}:${after}`, `Edited ${file}`) },
      ask: (a) => new Promise((resolve) => {
        if (!mine()) return resolve({ allow: false })
        const ask: Ask = { ...a, id: randomBytes(5).toString('hex') }
        l.asks.set(ask.id, resolve)
        emit({ type: 'ask', ask })
      }),
      askNote: (step, note) => { if (mine()) for (const a of this.state(id).asks) if (a.step === step) emit({ type: 'askNote', id: a.id, note }) },
      unask: (agent) => { if (mine()) this.unask(id, agent, 'No longer needed') },
      had: async (file) => { try { return await l.snaps.had(file) } catch { return 'unknown' } },
      bg: (b) => { const was = l.bg.get(b.id); l.bg.set(b.id, { ...was, ...b, command: b.command || was?.command || '', log: b.log ?? was?.log, since: was?.since ?? Date.now(), until: b.state === 'exited' ? Date.now() : undefined }); void this.poll() },
      limits: (text, percent, resets) => { const agent = this.state(id).agent; this.setLimits({ agent, text, percent, resets }) },
      costs: (c) => { this.costs = { ...this.costs, ...c }; this.store.writeJson('costs.json', this.costs) },
      lostHold: (agent) => { if (!mine()) return; void this.stopAgent(id, agent); this.emit(id, { type: 'item', agent, item: { id: `lost-${Date.now()}`, kind: 'note', text: 'The hold on this agent was cut short, so vain stopped it instead of letting it go on.', cat: 'chat' } }) },
      approvals: (now, why) => { if (!mine()) return; emit({ type: 'approvals', approvals: now }); this.note(id, why) },
      pid: (pid) => { l.pid = pid; void this.poll() },
      ended: (e) => { if (mine()) void this.ended(id, e) },
    }
  }

  private actions(id: string, agent: string): Stop['actions'] { return ['redirect', 'continue', ...(this.agent(id, agent).edits.length ? (['undo'] as const) : [])] }

  private async before(id: string, step: Step): Promise<{ deny?: string; allow?: boolean; person?: boolean }> {
    const s = this.state(id)
    if (!step.writes || inside(s.dir, step.writes)) return {}
    // Claude Code lets these through by itself. Antigravity asks about them, because vain makes it ask about everything.
    if (this.agentOwnFolder(await loginEnv(), step.writes)) return { allow: s.agent === 'antigravity' }
    // In Safe auto the agent's own check judges this step like a command that writes there. Files that programs obey stay with the person.
    if (s.approvals === 'auto' && !obeyed(real(step.writes))) return {}
    this.holdFor(id, step.agent, {
      cause: 'outside', head: 'Wants to change a file outside its folder', text: 'The file is not part of this session, so vain held the step before it happened. Nothing was changed.',
      proof: [{ a: 'File', b: step.writes }, { a: 'Session folder', b: s.dir }], actions: ['redirect', 'continue'],
      draft: `Do not change files outside this folder. Make the change inside ${s.dir}, or explain why it has to be elsewhere.`,
    }, false)
    return new Promise((r) => this.at(id).waits.set(step.agent, r))
  }
  /** Claude Code and Antigravity keep their own plans, notes and scratch files outside the project. */
  private agentOwnFolder(env: Record<string, string>, file: string) {
    if (env.HOME ?? env.USERPROFILE) { const gemini = path.join((env.HOME ?? env.USERPROFILE)!, '.gemini'), r = path.relative(gemini, file).split(path.sep); if (/^antigravity/.test(r[0]!) && r[1] === 'brain') return inside(path.join(gemini, r[0]!, 'brain'), file) }
    return ['plans', 'projects'].some((d) => inside(path.join(claudeHome(env), d), file)) || /^(\/private)?\/tmp\/claude-[^/]*\//.test(file)
  }

  private holdFor(id: string, agent: string, stop: Stop, gate = true) {
    const l = this.at(id)
    if (gate) l.run?.hold(agent)
    this.emit(id, { type: 'stop', agent, stop })
  }

  private async after(id: string, step: Step, o: Outcome) {
    const l = this.at(id), s = this.state(id), text = plain(o.output), sent = plain(o.sent)
    const trimmed = sent.length < text.length, long = text.length > STEP_LIMITS.detail
    if (trimmed || long) this.store.saveOutput(id, step.id, text)
    this.emit(id, { type: 'itemDone', agent: step.agent, id: step.id, patch: { ok: o.ok, res: summary(step, o.ok, text), detail: tail(sent), sent: estimate(sent), raw: trimmed ? estimate(text) : undefined, full: trimmed || long || undefined } })
    if (o.ok) { l.detector.passed(step.agent, step.key); if (step.reads) l.detector.saw(step.agent, `read ${step.reads}`) }
    else {
      const f = l.detector.failed(step.agent, step.key, text)
      // A cheaper setting that goes in circles gets help from the stronger one before the person is asked. Waiting here keeps Claude Code from sending one more request.
      if (f && step.agent === 'main' && s.level && !s.level.up && this.agent(id, 'main').code === 'work') { await this.guard(id, () => this.up(id, looped(step.key, f.length, f.at(-1)!.error), `The same step failed ${f.length} times`)); return }
      if (f && this.agent(id, step.agent).code === 'work') this.holdFor(id, step.agent, this.loop(id, step, f))
    }
    if (step.command !== undefined || !step.reads) this.snapshot(id, step.agent, `${step.tool} ${oneLine(step.key, 100)}`)
  }
  private loop(id: string, step: Step, f: Failure[]): Stop {
    const what = step.command === undefined ? 'step' : 'command'
    return {
      cause: 'loop', head: `The same ${what} failed ${f.length} times with the same error`, text: 'Vain held the agent before it could try again. Other agents keep working.',
      proof: [{ a: what === 'step' ? 'Step' : 'Command', b: oneLine(step.key, 300) }, ...f.slice(-5).map((x, i) => ({ a: `Try ${Math.max(0, f.length - 5) + i + 1}`, b: oneLine(`${x.after ? `${x.after}, then: ` : ''}${x.error || 'Failed without a message'}`, 300) }))],
      actions: this.actions(id, step.agent),
      draft: `You ran the same ${what} ${f.length} times and got the same error. Do not run it again yet. Say in one sentence what the error means, then try a different approach.`,
    }
  }

  // ---- starting small and moving up

  /** A session starts small only when something can tell whether the result is good enough. */
  private step(s: SessionState): RunOptions['step'] {
    if (s.level) return { level: s.level }
    return this.settings.savings.step && s.check && !s.native && s.agent !== 'antigravity' ? { start: rung(this.settings.starts[s.agent]) } : undefined
  }
  private mayCheck(id: string) { const s = this.state(id); return !!s.level && !!s.check && s.agents[0]!.code === 'work' && !s.agents.some((a) => a.parent && ['work', 'held', 'paused'].includes(a.code)) }
  /** The main agent can finish before its last subagent. The check waits for that one. If it wakes the main agent, the check waits again. */
  private late(id: string, l: Live, turn: number) {
    const s = this.state(id), main = s.agents[0]!
    if (!l.run || !s.level || !s.check || main.code !== 'done' || s.agents.some((a) => a.parent && ['work', 'held', 'paused'].includes(a.code))) return
    this.emit(id, { type: 'agentState', agent: 'main', code: l.paused ? 'paused' : 'work', now: l.paused ? 'Paused by you' : 'Checking the work' })
    void this.guard(id, () => this.check(id, l, turn, main.now))
  }
  private async uncheck(l: Live): Promise<boolean> {
    const c = l.check
    l.check = undefined
    if (c?.look) return c.look.stop()
    return c?.pid === undefined || endTree(c.pid)
  }
  /** Runs the person's check once the agent says it is finished. It costs no tokens unless it fails. */
  private async check(id: string, l: Live, turn: number, now?: string) {
    const me: Live['check'] = {}, mine = () => l.turn === turn && this.live.get(id) === l && l.check === me
    await this.uncheck(l)
    l.check = me
    const finish = () => { l.check = undefined; this.emit(id, { type: 'agentState', agent: 'main', code: 'done', now: now ?? 'Finished' }); this.calm(id, 'main') }
    await this.settle(id)
    if (!mine()) return
    const s = this.state(id), command = s.check!, item = `check-${Date.now()}`, files = s.snapshot.commit
    if (files === (l.checked ?? s.base)) return l.due && !s.level!.up && this.settings.look ? this.look(id, l, me, mine, finish) : finish()
    this.emit(id, { type: 'item', agent: 'main', item: { id: item, kind: 'tool', verb: 'Checked with', text: command, cat: 'out' } })
    const env = await loginEnv()
    if (!mine()) return
    const r = await runSetup(s.dir, command, env, (pid) => { me.pid = pid; if (!mine()) void endTree(pid) }), out = plain(`${r.out}\n${r.err}`).trim(), ok = r.code === 0
    me.pid = undefined
    if (!this.live.has(id)) return
    this.store.saveOutput(id, item, out)
    // Only the person sees this, so it costs the agent nothing.
    this.emit(id, { type: 'itemDone', agent: 'main', id: item, patch: mine() ? { ok, res: ok ? 'Passed' : r.signal ? 'Stopped after 15 minutes' : `Exit code ${r.code}`, detail: tail(out), full: true, sent: 0 } : { ok: false, res: 'Cut off', sent: 0 } })
    while (mine() && l.paused) await new Promise<void>((go) => l.resumed.push(go))
    if (!mine()) return
    l.checked = files
    if (ok) return s.level!.up || !this.settings.look || (!l.due && l.looked === this.asked(s).length) ? finish() : this.look(id, l, me, mine, finish)
    if (inconclusive(r)) { this.note(id, `The check "${command}" could not finish, so nothing tested this work.`); return finish() }
    if (s.level!.up) { this.note(id, `The check "${command}" still fails with the stronger setting. If it failed before this session too, change or clear the check command for this folder, because each failure costs a second pass.`); return finish() }
    await this.up(id, failed(command, out), 'The check failed')
  }
  private asked(s: SessionState) { return s.agents[0]!.items.filter((i) => i.kind === 'user').map((i) => i.text) }
  /** The person's own model looks at the changes once, in a short conversation of its own. Tests miss what nobody wrote a test for. */
  private async look(id: string, l: Live, me: NonNullable<Live['check']>, mine: () => boolean, finish: () => void) {
    const s = this.state(id), program = this.agents.find((a) => a.kind === s.agent)?.path
    l.due = !!program
    if (!program) return finish()
    const files = await this.changes(id), { o } = await this.options(s, program)
    while (mine() && l.paused) await new Promise<void>((go) => l.resumed.push(go))
    if (!mine()) return
    // Nothing changed, so there is nothing to look at.
    if (!files.length) { l.due = false; return finish() }
    l.runs.push(o.env.VAIN_RUN!)
    const agent = `look-${Date.now()}`, asked = this.asked(s)
    this.emit(id, { type: 'agent', id: agent, name: 'Second look', parent: 'main' })
    this.emit(id, { type: 'now', agent, now: 'Reading the changes' })
    this.emit(id, { type: 'now', agent: 'main', now: 'Waiting for the second look' })
    const over = (code: 'done' | 'stopped', now: string) => { if (this.live.get(id) === l && this.agent(id, agent).code !== 'stopped') this.emit(id, { type: 'agentState', agent, code, now }) }
    const one = look(START[s.agent], { ...o, model: s.level!.full.model ?? s.model, step: undefined, bare: ROLE, resume: undefined, used: {}, approvals: 'ask', kit: s.kit.map((k) => ({ ...k, on: false })), trimOver: 0 }, question(asked, files), { pid: (pid) => { me.pid = pid }, usage: (usage) => { if (this.live.get(id) === l) this.emit(id, { type: 'usage', agent, usage }) } })
    me.look = one; l.looked = asked.length
    const answer = await one.answer
    me.look = undefined; me.pid = undefined
    await one.stop()
    if (answer) this.emit(id, { type: 'item', agent, item: { id: `${agent}-says`, kind: 'say', text: answer, cat: 'chat', sent: estimate(answer), end: Date.now() } })
    const wrong = answer === undefined ? '' : verdict(answer)
    over(answer === undefined ? 'stopped' : 'done', answer === undefined ? 'Gave no answer' : wrong ? 'Found something' : 'Found nothing wrong')
    while (mine() && l.paused) await new Promise<void>((go) => l.resumed.push(go))
    if (!mine()) return
    l.due = false
    if (answer === undefined) this.note(id, 'The second look gave no answer, so only the tests checked this work.')
    if (!wrong) return finish()
    // Reading is the cheap part for the dearer model. Checking and fixing stays with the cheaper one, and the tests run again.
    l.check = undefined
    this.note(id, `A second look by ${rungName(s.level!.full, 'your own model')} found something, so ${rungName(s.level!.small)} checks it.`)
    this.say(l, 'main', found(wrong), 'note')
    if (!l.run) return this.begin(id)
    const w = this.waiting(l)
    l.run.send(w.text, w.person)
  }
  /** Goes on with the person's own model and effort. The same conversation continues. */
  async up(id: string, words?: string, why = 'You asked for it') {
    const l = this.at(id), s = this.state(id)
    if (!s.level || s.level.up) return
    const busy = ['work', 'held', 'paused'].includes(s.agents[0]!.code) || s.agents.some((a) => a.parent && ['work', 'held', 'paused'].includes(a.code))
    this.emit(id, { type: 'level', level: { ...s.level, up: true } satisfies Level })
    this.note(id, `${why}, so this session moved up from ${rungName(s.level.small)} to ${rungName(s.level.full, 'your own setting')}.`)
    if (words) this.say(l, 'main', words, 'note')
    // Takes effect with the next message.
    if (!busy && !words) { l.kitDirty = true; return }
    if (l.starting) return
    this.dropWaiting(id, 'Moving to the stronger setting')
    this.closeAgents(s, 'Stopped to move to the stronger setting')
    await this.start(id)
  }

  /** Saves the files after a step. Steps that finish while one is being saved share the next. */
  private snapshot(id: string, agent: string, label: string): void {
    const l = this.at(id)
    if (l.snapping) { l.snapAgain = label; return }
    l.snapping = (async () => {
      try { const s = await l.snaps.take(label); if (s && this.live.get(id) === l) { this.emit(id, { type: 'snapshot', ...s }); l.detector.saw(agent, `tree ${s.commit}`) } } catch (e) { console.error('snapshot failed', id, e) }
      l.snapping = undefined
      if (l.snapAgain && this.live.get(id) === l) { const next = l.snapAgain; l.snapAgain = undefined; this.snapshot(id, agent, next) }
    })()
  }
  private async settle(id: string) { const l = this.at(id); while (l.snapping) await l.snapping; const s = await l.snaps.take('Now'); if (s) this.emit(id, { type: 'snapshot', ...s }) }

  private async ended(id: string, e: Omit<Ended, 'agent' | 'lastCommand' | 'memory'>) {
    const l = this.at(id), run = l.run, marks = l.marks, runs = l.runs.splice(0)
    const turn = ++l.turn
    l.run = undefined; l.pid = undefined
    void this.uncheck(l)
    this.dropWaiting(id, 'The agent stopped')
    this.closeAgents(this.state(id), 'Stopped with the main agent')
    await run?.stop()
    await this.sweep(marks, runs)
    // A message written meanwhile has already started the agent again.
    if (this.live.get(id) !== l || l.turn !== turn) return
    // The program was ended before it saved the conversation. Start again with what vain knows, instead of failing each time.
    if (this.state(id).native && /no conversation found|no rollout found|thread not found|failed to read session/i.test(`${e.stderr} ${e.reported?.message ?? ''}`)) return this.guard(id, async () => this.anew(id, handover(this.state(id), await this.changes(id)), 'The saved conversation could not be found, so a new one starts here with a short handover'))
    const recent = this.memory.filter((m) => m.t > Date.now() - 15_000), low = recent.length ? recent.reduce((a, b) => (b.free < a.free ? b : a)) : undefined
    this.fail(id, explain({ ...e, agent: this.state(id).agent, lastCommand: l.lastCommand, memory: low }))
  }

  private closeAgents(s: SessionState, why: string) {
    for (const a of s.agents) {
      for (const i of a.items) if (i.kind === 'tool' && i.end === undefined) this.emit(s.id, { type: 'itemDone', agent: a.id, id: i.id, patch: { ok: false, res: 'Cut off' } })
      if (a.parent && ['work', 'held', 'paused'].includes(a.code)) this.emit(s.id, { type: 'agentState', agent: a.id, code: 'stopped', now: why })
    }
  }
  private dropWaiting(id: string, why: string) {
    const l = this.at(id)
    for (const [k, f] of l.asks) { f({ allow: false, text: why }); this.emit(id, { type: 'answered', id: k, answer: why }) }
    for (const f of l.waits.values()) f({ deny: why })
    l.asks.clear(); l.waits.clear()
  }
  private fail(id: string, stop: Stop) {
    this.goOn(this.at(id))
    this.dropWaiting(id, 'The agent stopped')
    this.closeAgents(this.state(id), 'Stopped with the main agent')
    this.emit(id, { type: 'stop', agent: 'main', stop })
    void this.settle(id).catch(() => {})
  }

  // ---- what a person can do

  private say(l: Live, agent: string, text: string, kind: 'user' | 'note' = 'user') {
    const item = `u-${randomBytes(5).toString('hex')}`
    l.unsent.push({ agent, id: item, text, note: kind === 'note' })
    this.emit(l.id, { type: 'item', agent, item: { id: item, kind, text, cat: 'chat', sent: estimate(text), end: Date.now(), unsent: true } })
    return item
  }

  async send(id: string, agent: string, text: string): Promise<{ how: string }> {
    const words = text.trim(), l = this.at(id), a = this.agent(id, agent)
    if (!words) throw new UserError('Write a message first.', 'empty')
    if (a.stop && a.code === 'held') { await this.resolve(id, agent, 'redirect', words); return { how: 'Sent' } }
    l.detector.reset(agent)
    if (agent === 'main') {
      if (a.stop?.cause === 'setup') throw new UserError('The setup command has to finish first. Try it again, or start without it.', 'setup')
      this.say(l, 'main', words)
      // The start that is under way takes the message along.
      if (l.starting) return { how: 'Sent' }
      this.calm(id)
      if (l.paused) return { how: 'paused' }
      const others = this.state(id).agents.some((x) => x.parent && x.code === 'work')
      if (!l.run || (l.kitDirty && a.code !== 'work' && !others)) await this.guard(id, () => this.begin(id))
      else { const w = this.waiting(l); if (w.text) l.run.send(w.text, w.person) }
      return { how: 'Sent' }
    }
    if (!l.run || agent.startsWith('look-')) throw new UserError(`${a.name} ${l.run ? 'takes no messages' : 'is not running'}. Send the message to the main agent instead.`, 'norun')
    const item = this.say(l, agent, words), how = l.run.tell(agent, words)
    l.unsent = l.unsent.filter((u) => u.id !== item)
    this.emit(id, { type: 'itemDone', agent, id: item, patch: { unsent: false, res: how === 'next step' ? 'Arrives after its current step' : how === 'main' ? 'Sent through the main agent' : undefined } })
    return { how }
  }

  /** Takes effect at once in Claude Code, and in Codex from its next turn on. An open question stays open. */
  setApprovals(id: string, to: Approvals) {
    const l = this.at(id), s = this.state(id)
    if (to !== 'ask' && to !== 'auto') throw new UserError('Choose between asking every time and safe auto.', 'approvals')
    if (s.agent === 'antigravity') throw new UserError('Safe auto is not available for Antigravity yet.', 'approvals')
    if (s.approvals === 'sandbox') throw new UserError('This session runs its commands in a sandbox. Start a new one to change that.', 'approvals')
    if (s.approvals === to) return
    this.emit(id, { type: 'approvals', approvals: to })
    l.run?.approvals?.(to)
  }

  pause(id: string) {
    const l = this.at(id)
    l.paused = true
    // The main agent is held even when it only waits, because a finished subagent would wake it.
    l.run?.hold('main')
    for (const a of this.state(id).agents) if (a.code === 'work') { if (a.id !== 'main') l.run?.hold(a.id); this.emit(id, { type: 'agentState', agent: a.id, code: 'paused', now: 'Paused by you' }) }
  }
  unpause(id: string) {
    const l = this.at(id), idle = this.agent(id, 'main').code !== 'paused' && this.agent(id, 'main').code !== 'held'
    this.goOn(l)
    for (const a of this.state(id).agents) if (a.code === 'paused') { this.emit(id, { type: 'agentState', agent: a.id, code: 'work', now: 'Continuing' }); l.run?.release(a.id) }
    if (idle) l.run?.release('main')
    const w = l.run && this.waiting(l)
    if (w?.text) l.run?.send(w.text, w.person)
  }
  private goOn(l: Live) { l.paused = false; for (const f of l.resumed.splice(0)) f() }
  /** Opens what would otherwise stay shut: a hold that outlived its turn, or a pause with nobody left to pause. */
  private calm(id: string, agent?: string) {
    const l = this.at(id), agents = this.state(id).agents
    // A subagent that finishes is about to wake the main agent, so that must not end the pause.
    if (l.paused && (agent === undefined || agent === 'main') && !agents.some((a) => ['work', 'paused', 'held'].includes(a.code))) this.goOn(l)
    if (l.paused) return
    for (const a of agents) if ((agent === undefined || a.id === agent || a.id === 'main') && !['work', 'paused', 'held'].includes(a.code)) l.run?.release(a.id)
  }
  private unask(id: string, agent: string, why: string) {
    const l = this.at(id)
    for (const k of this.state(id).asks) if (k.agent === agent) { const f = l.asks.get(k.id); l.asks.delete(k.id); this.emit(id, { type: 'answered', id: k.id, answer: why }); f?.({ allow: false }) }
  }

  async stopAgent(id: string, agent: string) {
    const l = this.at(id), a = this.agent(id, agent)
    l.waits.get(agent)?.({ deny: 'The person stopped this agent.' }); l.waits.delete(agent)
    this.unask(id, agent, 'The agent was stopped')
    if (agent !== 'main') {
      if (agent.startsWith('look-')) await l.check?.look?.stop()
      else await l.run?.stopAgent(agent)
      if (this.agent(id, agent).code !== 'stopped') this.emit(id, { type: 'agentState', agent, code: 'stopped', now: 'Stopped by you' })
      this.calm(id, agent)
      if (!agent.startsWith('look-')) this.late(id, l, l.turn)
      return
    }
    if (a.code !== 'work' && a.code !== 'held' && a.code !== 'paused' && !l.run && !l.starting) return
    // From here on, a start or setup that is still under way finds that it is no longer wanted.
    l.turn++
    const run = l.run, setup = l.setup, marks = l.marks, runs = l.runs.splice(0); l.run = undefined; l.pid = undefined; l.setup = undefined; l.starting = false
    this.goOn(l)
    this.dropWaiting(id, 'You stopped the agent')
    this.closeAgents(this.state(id), 'Stopped by you')
    this.emit(id, { type: 'agentState', agent: 'main', code: 'stopped', now: 'Stopped by you' })
    const clean = [await run?.stop(), setup === undefined || (await endTree(setup)), await this.uncheck(l), await this.sweep(marks, runs)].every((x) => x !== false)
    if (!clean) this.emit(id, { type: 'item', agent: 'main', item: { id: `left-${Date.now()}`, kind: 'note', cat: 'chat', end: Date.now(), text: 'Vain stopped the agent, but could not list the programs on this computer. Something the agent started may still be running.' } })
    await this.settle(id)
  }

  async resolve(id: string, agent: string, action: string, text?: string): Promise<{ restored?: string[]; left?: string[] }> {
    const l = this.at(id), a = this.agent(id, agent), words = text?.trim()
    if (action === 'undo') return this.undo(id, agent)
    if (a.code === 'held' && a.stop) {
      if (action === 'redirect' && !words) throw new UserError('Write what the agent should do instead.', 'empty')
      const wait = l.waits.get(agent)
      l.waits.delete(agent); l.detector.reset(agent)
      this.emit(id, { type: 'cleared', agent, how: action === 'redirect' ? 'Redirected by you' : 'Continuing' })
      if (action === 'redirect') this.emit(id, { type: 'item', agent, item: { id: `u-${randomBytes(5).toString('hex')}`, kind: 'user', text: words!, cat: 'chat', sent: estimate(words!), end: Date.now() } })
      if (wait) wait(action === 'redirect' ? { deny: `The person stopped this step and said: ${words}`, person: true } : { allow: true })
      else l.run?.release(agent, action === 'redirect' ? words : undefined)
      return {}
    }
    if (l.starting) return {}
    if (action === 'retry-setup') { this.emit(id, { type: 'cleared', agent: 'main', how: 'Trying the setup again' }); void this.guard(id, () => this.begin(id)); return {} }
    if (action === 'ask-first') this.emit(id, { type: 'approvals', approvals: 'ask' })
    if (action === 'ask-first' || action === 'skip-setup' || action === 'resume' || action === 'redirect') {
      if (a.id !== 'main') throw new UserError('Only the main agent can be resumed.', 'notmain')
      if (l.run || l.starting || a.code === 'work') return {}
      if (action === 'skip-setup') l.skipSetup = true
      if (words) this.say(l, 'main', words)
      this.emit(id, { type: 'cleared', agent: 'main', how: 'Starting' })
      const turn = l.turn
      if (action === 'resume') this.agents = await this.recheck()
      // Stopped, archived or started with a message meanwhile.
      if (l.turn !== turn || this.live.get(id) !== l || l.run) return {}
      if (!l.starting) await this.guard(id, () => this.begin(id))
      return {}
    }
    throw new UserError('Vain does not know that action.', 'action')
  }
  /** Set by the service, which knows how to look for the programs again. */
  recheck: () => Promise<AgentInfo[]> = async () => this.agents

  private async undo(id: string, agent: string) {
    const l = this.at(id), a = this.agent(id, agent)
    if (a.code === 'work' || a.code === 'paused') throw new UserError('Stop or hold the agent before undoing its changes.', 'busy')
    if (!a.edits.length) throw new UserError('This agent has changed no files with its file tools since the last commit.', 'noedits')
    await this.settle(id)
    const others = this.state(id).agents.filter((x) => x.id !== agent)
    const r = await l.snaps.lock(() => undoEdits(this.state(id).dir, a.edits))
    this.emit(id, { type: 'undone', agent })
    const kept = r.left.map((f) => { const o = others.find((x) => x.edits.some((e) => e.path === f)); return o ? `${f} (also changed by ${o.id === 'main' ? 'the main agent' : o.name})` : `${f} (changed by something else since)` })
    this.emit(id, { type: 'item', agent, item: { id: `undo-${Date.now()}`, kind: 'note', cat: 'chat', end: Date.now(), text: `You undid this agent's changes to ${plural(r.restored.length, 'file')}${r.restored.length ? `: ${r.restored.join(', ')}` : ''}.${kept.length ? ` Left as they are: ${kept.join(', ')}.` : ''}` } })
    if (a.stop && a.code === 'held') this.emit(id, { type: 'stop', agent, stop: { ...a.stop, text: `Its file changes are undone. ${a.stop.text}`, actions: a.stop.actions.filter((x) => x !== 'undo'), draft: `The person undid the file changes you made. ${a.stop.draft ?? ''}`.trim() } })
    await this.settle(id)
    return { restored: r.restored, left: kept }
  }

  answer(id: string, ask: string, answer: 'allow' | 'always' | 'deny', text?: string, answers?: Record<string, string>) {
    const l = this.at(id), f = l.asks.get(ask)
    if (!f) throw new UserError('That question was already answered.', 'answered')
    l.asks.delete(ask)
    const agent = this.state(id).asks.find((x) => x.id === ask)?.agent
    this.emit(id, { type: 'answered', id: ask, answer })
    if (answer === 'deny' && text?.trim() && agent) this.emit(id, { type: 'item', agent, item: { id: `u-${randomBytes(5).toString('hex')}`, kind: 'user', text: text.trim(), cat: 'chat', sent: estimate(text), end: Date.now() } })
    f({ person: true, allow: answer !== 'deny', always: answer === 'always', text, answers })
  }

  setKit(id: string, item: string, on: boolean) {
    const s = this.state(id), l = this.at(id)
    this.emit(id, { type: 'kit', kit: s.kit.map((k) => (k.id === item ? { ...k, on, why: 'Your choice' } : k)) })
    l.kitDirty = true
    const repos = this.settings.repos, was = repos[s.repo] ?? {}
    this.settings = { ...this.settings, repos: { ...repos, [s.repo]: { ...was, kit: { ...was.kit, [item]: on } } } }
    this.saveSettings()
  }

  async changes(id: string): Promise<FileDiff[]> {
    const s = this.state(id)
    await this.settle(id)
    const last = this.at(id).snaps.last, all = await changes(s.dir, s.base, last)
    // Work that takes back a commit ends where the session began, but it is still not committed.
    return all.length ? all : changes(s.dir, 'HEAD', last)
  }

  async commit(id: string, message: string, include: string[] = []) {
    const s = this.state(id), c = sessionCode(s)
    if (c === 'work' || c === 'paused' || c === 'stuck' || c === 'ask') throw new UserError('Wait until the agents finish, or stop them, before you commit.', 'busy')
    if (!message.trim()) throw new UserError('Write a commit message first.', 'empty')
    await this.settle(id)
    const r = await this.at(id).snaps.lock(() => commit(s.dir, message.trim(), include, this.at(id).snaps.skipped))
    this.emit(id, { type: 'committed', commit: r.commit })
    return { commit: r.commit, branch: r.branch, merge: `git merge ${r.branch}` }
  }

  async archive(id: string, force = false) {
    const s = this.state(id), l = this.at(id)
    if (!force) {
      const lost: string[] = []
      if (alive(s) || l.starting) lost.push('It is still working. Archiving stops it.')
      if (fs.existsSync(s.dir)) try {
        const x = await atRisk(s.dir, s.branch), copied = new Set(s.setup?.copy)
        const own = x.ignored.filter((f) => !copied.has(f))
        if (x.files) lost.push(`${plural(x.files, 'file')} ${x.files === 1 ? 'has' : 'have'} changes that are not committed. Archiving deletes them.`)
        if (x.commits) lost.push(`${plural(x.commits, 'commit')} ${x.commits === 1 ? 'is' : 'are'} on no branch, because the agent left ${s.branch}. Archiving loses them.`)
        if (own.length) lost.push(`Files that Git ignores are deleted too: ${own.slice(0, 5).join(', ')}${own.length > 5 ? ` and ${own.length - 5} more` : ''}.`)
      } catch (e) { lost.push(`Vain could not check what would be lost. ${(e as Error).message}`) }
      if (lost.length) throw new UserError(lost.join(' '), 'uncommitted')
    }
    await this.stopAgent(id, 'main').catch((e) => console.error('stopping before archiving failed', id, e))
    while (l.snapping) await l.snapping
    this.live.delete(id)
    unpin(s.dir)
    await removeWorktree(s.repo, s.dir, id)
    fs.rmSync(path.join(this.store.dir, 'worktrees', id), { recursive: true, force: true })
    this.emit(id, { type: 'archived' })
    this.store.forget(id)
    this.push({ push: 'gone', session: id })
    this.push({ push: 'procs', procs: this.procs() })
  }

  async handover(id: string) { return { text: handover(this.state(id), await this.changes(id)) } }
  async fresh(id: string, text: string) {
    const s = this.state(id), l = this.at(id)
    if (s.agents.some((a) => a.code === 'work' || a.code === 'held' || a.code === 'paused')) throw new UserError('Wait until the agents finish, or stop them, before you start a new conversation.', 'busy')
    if (!text.trim()) throw new UserError('The handover is empty.', 'empty')
    const turn = ++l.turn, run = l.run; l.run = undefined; l.starting = true
    await run?.stop()
    if (l.turn !== turn || this.live.get(id) !== l) return
    l.starting = false
    await this.guard(id, () => this.anew(id, text.trim(), 'A new conversation starts here, with the handover you approved'))
  }
  private async anew(id: string, text: string, note: string) {
    const l = this.at(id)
    this.emit(id, { type: 'handover', at: Date.now() })
    this.emit(id, { type: 'item', agent: 'main', item: { id: `h-${Date.now()}`, kind: 'note', text: note, cat: 'chat', end: Date.now() } })
    this.say(l, 'main', text)
    l.skipSetup = true
    await this.begin(id)
  }

  detail(id: string, agent: string, item: string) { return { text: this.agent(id, agent).items.find((i) => i.id === item)?.detail ?? '' } }
  output(id: string, item: string) { this.state(id); try { return { text: this.store.readOutput(id, item) } } catch { throw new UserError('The complete output of this step is not stored.', 'nooutput') } }
  procLog(id: string, proc: string) {
    const b = this.live.get(id)?.bg.get(proc.replace(/^bg-/, ''))
    if (!b?.log) throw new UserError('This process has no log vain can read.', 'nolog')
    try { return { text: this.store.redact(plain(readTail(b.log))) } } catch { throw new UserError('The log file is gone.', 'nolog') }
  }
  async procStop(id: string, proc: string) {
    const l = this.at(id), p = l.procs.find((x) => x.id === proc)
    if (!p || p.state === 'exited') return
    const list = await all(), pid = l.pidOf?.get(proc), m = pid === undefined ? undefined : list.find((x) => x.pid === pid)
    if (m && l.marks.some((k) => k.pid === m.pid && k.start === m.start)) await endTree(m.pid)
    await this.poll()
  }

  setSettings(x: Settings) { this.settings = clean(x); this.saveSettings() }
  private saveSettings() { this.store.writeJson('settings.json', this.settings); this.push({ push: 'settings', settings: this.settings }) }
  setLimits(l: Limits) { this.limits = [...this.limits.filter((x) => x.agent !== l.agent), l]; this.push({ push: 'limits', limits: this.limits }) }

  // ---- watching processes

  private async poll() {
    if (this.polling) return
    this.polling = true
    try {
      const running = [...this.live.values()].filter((l) => (l.run && l.pid) || l.setup)
      const m = await memory()
      this.memory = [...this.memory.filter((x) => x.t > Date.now() - 30_000), { t: Date.now(), ...m }]
      if (!running.length && ![...this.live.values()].some((l) => l.procs.some((p) => p.state === 'running'))) { this.saveMarks([]); return }
      const list = await all(), of = await strays(list), before = JSON.stringify(this.procs())
      for (const l of this.live.values()) this.watch(l, list, of)
      this.saveMarks([...this.live.values()].flatMap((l) => (l.run || l.setup || l.check ? l.marks : [])))
      if (JSON.stringify(this.procs()) !== before) this.push({ push: 'procs', procs: this.procs() })
      for (const l of running) if (l.run) this.rest(l)
    } catch (e) { console.error('watching processes failed', e) } finally { this.polling = false }
  }
  private marked = ''
  /** Ends what is left of an agent after its program has ended. False when the system could not list its programs. */
  private async sweep(marks: Mark[], runs: string[]): Promise<boolean> {
    try { const list = await all(), of = await strays(list); await end([...marks, ...list.filter((p) => runs.includes(of.get(p.pid) ?? '')).flatMap((p) => tree(list, p.pid))], list); return true } catch { return false }
  }
  private saveMarks(marks: Mark[]) { const t = JSON.stringify(marks.map(({ pid, start }) => ({ pid, start }))); if (t !== this.marked) { this.marked = t; this.store.writeJson('running.json', { marks: JSON.parse(t) }) } }

  private watch(l: Live, list: P[], of: Map<number, string>) {
    const now = Date.now(), roots = [l.run ? l.pid : l.setup, l.check?.pid].filter((x) => x !== undefined), t = roots.flatMap((r) => tree(list, r))
    // A program that cut itself loose from the agent is still the agent's. Keep showing it, and end it with the rest.
    const free = list.filter((p) => l.runs.includes(of.get(p.pid) ?? '')).flatMap((p) => tree(list, p.pid))
    const loose = list.filter((p) => !t.includes(p) && (free.includes(p) || l.marks.some((k) => k.pid === p.pid && k.start === p.start)))
    if (t.length) l.marks = [...t, ...loose].map(({ pid, start }) => ({ pid, start }))
    const pids = new Map<string, number>(), procs: Proc[] = [], taken = new Set<string>()
    const servers = this.store.sessions.get(l.id)?.kit.filter((k) => k.kind === 'mcp' && k.on) ?? []
    for (const c of [...t.filter((p) => roots.includes(p.ppid)), ...(t.length ? loose.filter((p) => !loose.some((q) => q.pid === p.ppid)) : [])]) {
      // Windows runs one of these for every console program.
      if (/\bconhost\.exe\b/i.test(c.args)) continue
      if (!l.born.has(c.pid)) { l.born.set(c.pid, now); if (l.run && !l.ran) l.helpers.add(c.pid) }
      const sub = tree(list, c.pid), args = squash(hide(sub.map((p) => p.args).join(' ')))
      const b = [...l.bg.values()].find((x) => x.state === 'running' && !taken.has(x.id) && x.command && args.includes(squash(hide(x.command))))
      const since = l.born.get(c.pid)!
      if (!b && now - since < 1_500) continue
      if (b) taken.add(b.id)
      const id = b ? `bg-${b.id}` : `p-${c.pid}`, name = hide(b?.command ?? label(sub))
      const server = !b && servers.find((k) => squash(k.desc).length > 4 && args.includes(squash(launched(k.desc))))
      const own = !b && !server && ( l.helpers.has(c.pid) || OWN_HELPER.test(sub.map((p) => p.args).join('\n')))
      pids.set(id, c.pid)
      procs.push({ id, session: l.id, command: server ? server.name : oneLine(name, 300), kind: server ? 'server' : own ? 'helper' : 'command', state: 'running', since: b?.since ?? since, cpu: Math.round(sub.reduce((n, p) => n + p.cpu, 0)), memory: sub.reduce((n, p) => n + p.memory, 0), hasLog: !!b?.log })
    }
    for (const pid of l.born.keys()) if (![...t, ...loose].some((p) => p.pid === pid)) { l.born.delete(pid); l.helpers.delete(pid) }
    // Background commands that have ended stay on the list, so a person can see how they went.
    for (const b of l.bg.values()) if (!taken.has(b.id) && b.command) {
      if (b.state === 'running' && now - b.since > 4_000) { b.state = 'exited'; b.until = now }
      procs.push({ id: `bg-${b.id}`, session: l.id, command: oneLine(hide(b.command), 300), kind: 'command', state: b.state, ok: b.ok, since: b.since, until: b.until, hasLog: !!b.log })
    }
    l.procs = procs.slice(-40); l.pidOf = pids
  }

  /** A finished agent program uses memory for nothing, so vain closes it and resumes the conversation when needed. */
  private rest(l: Live) {
    const s = this.store.sessions.get(l.id)
    if (!s || alive(s) || s.asks.length || l.procs.some((p) => p.state === 'running' && p.kind === 'command') || Date.now() - l.idleAt < STEP_LIMITS.rest) return
    const run = l.run; l.run = undefined; l.pid = undefined; l.turn++
    void run?.stop()
  }

  async close() { clearInterval(this.timer); await Promise.all([...this.live.values()].map(async (l) => { l.turn++; this.goOn(l); if (l.setup) await endTree(l.setup); await this.uncheck(l); await l.run?.stop(); if (l.runs.length) await this.sweep(l.marks, l.runs); l.run = undefined; l.snapAgain = undefined; await l.snapping })); this.store.close() }
}
interface Live { pidOf?: Map<string, number> }

/** Cuts a title at a word. */
const short = (t: string) => (t.length <= 60 ? t : `${t.slice(0, 60).replace(/[\s,.;:]+\S*$/, '')}…`)
/** What the list of programs shows of a tool server's command: npx runs as "npm exec", without its own flags. */
export const launched = (desc: string) => desc.replace(/^[^:/\\]*: /, '').replace(/^\S*\b(?:npx|bunx|pnpx|npm exec|npm x|pnpm dlx|yarn dlx|pnpm exec)(?:\.cmd|\.exe)?\s+(?:(?:-y|--yes|-q|--quiet|--)\s+)*/, '').replace(/…$/, '')
/** Programs Codex starts for its own use, at any time. */
const OWN_HELPER = /\bcodex-code-mode-host\b|\bnode_repl\b/
const squash = (t: string) => t.replace(/[\s'"\\]+/g, '')
const tail = (t: string) => (t.length > STEP_LIMITS.detail ? `${t.slice(0, STEP_LIMITS.detail / 2)}\n[...]\n${t.slice(-STEP_LIMITS.detail / 2)}` : t)
function summary(step: Step, ok: boolean, text: string): string | undefined {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  if (!ok) return oneLine(lines.find((l) => BAD_LINE.test(l) && !/^exit code \d+$/i.test(l)) ?? lines.at(-1) ?? 'Failed', 200)
  if (step.reads) return plural(lines.length, 'line')
  if (step.command !== undefined) return lines.length ? oneLine(lines.at(-1)!, 200) : 'No output'
  return undefined
}
