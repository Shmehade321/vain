import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { STEP_LIMITS } from './limits.ts'
import type { AgentKind, Ask, Body, KitItem, Stop, VainEvent } from '../shared/events.ts'
import { clip, estimate, oneLine, plain, plural, tokens } from '../shared/format.ts'
import { type AgentInfo, type FileDiff, type Limits, type NewSession, type Proc, type Push, UserError } from '../shared/protocol.ts'
import { clean, DEFAULTS, type Settings } from '../shared/settings.ts'
import { alive, sessionCode, type SessionState } from '../shared/state.ts'
import { startClaude } from './agents/claude.ts'
import { startCodex } from './agents/codex.ts'
import type { Answer, Host, Outcome, Run, RunOptions, Step } from './agents/types.ts'
import { AGENT_NAME, explain, type Ended } from './causes.ts'
import { claudeCatalog, claudeHome } from './catalog.ts'
import { codexCatalog } from './accounts.ts'
import { Detector, type Failure } from './detector.ts'
import { loginEnv } from './find.ts'
import { addWorktree, changes, checkRepo, commit, removeWorktree, Snapshots, uncommitted, undoEdits } from './git.ts'
import { handover } from './handover.ts'
import { inside } from './paths.ts'
import { all, end, endTree, label, type Mark, memory, type P, readTail, tree } from './procs.ts'
import { copyFiles, runSetup } from './setup.ts'
import type { Store } from './store.ts'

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
  snaps: Snapshots
  detector: Detector
  asks: Map<string, (a: Answer) => void>
  waits: Map<string, (v: { deny?: string; allow?: boolean }) => void>
  unsent: { agent: string; id: string; text: string }[]
  bg: Map<string, Bg>
  procs: Proc[]
  born: Map<number, number>
  kitDirty: boolean
  snapping?: Promise<void>
  snapAgain?: string
  lastCommand?: string
  idleAt: number
  setupFailed?: boolean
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
      const list = await all(), now = new Map(list.map((p) => [p.pid, p.start]))
      const same = old.marks.filter((m) => now.get(m.pid) === m.start)
      await end(same.flatMap((m) => tree(list, m.pid)), list)
    }
    this.store.writeJson('running.json', { marks: [] })
    this.store.load()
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
      id, turn: 0, marks: [], detector: new Detector(this.settings.loopCount, this.settings.budget), asks: new Map(), waits: new Map(), unsent: [], bg: new Map(), procs: [], born: new Map(), kitDirty: false, idleAt: Date.now(),
      snaps: new Snapshots(s.repo, s.dir, id, path.join(this.store.sessionDir(id), 'git'), s.snapshot.n, s.snapshot.commit, s.base),
    }
    // A message that never reached the agent goes out with the next one.
    for (const a of s.agents) for (const i of a.items) if (i.unsent) l.unsent.push({ agent: a.id, id: i.id, text: i.text })
    this.live.set(id, l)
    return l
  }
  list() { return [...this.store.sessions.values()].filter((s) => !s.archived) }
  procs() { return [...this.live.values()].flatMap((l) => l.procs) }
  /** True while closing the service would stop something. */
  busy() { return this.list().some((s) => alive(s) || s.asks.length > 0) || [...this.live.values()].some((l) => l.procs.some((p) => p.state === 'running' && p.kind === 'command')) }
  working() { return this.list().filter((s) => alive(s)).reduce((n, s) => n + s.agents.filter((a) => a.code === 'work' || a.code === 'held' || a.code === 'paused').length, 0) }

  async catalog(repo: string, agent: AgentKind) {
    const key = `${agent}\n${repo}`, have = this.catalogs.get(key)
    if (have && Date.now() - have.at < 30_000) return have.value
    const value = (async () => {
      const env = await loginEnv()
      if (agent === 'claude') return claudeCatalog(repo, env)
      const a = this.agents.find((x) => x.kind === 'codex')
      return a?.found && a.path ? codexCatalog(a.path, env, repo) : { kit: [], servers: {} }
    })()
    this.catalogs.set(key, { at: Date.now(), value })
    value.catch(() => this.catalogs.delete(key))
    const c = await value
    return { servers: c.servers, kit: c.kit.map((k) => (k.tokens === undefined && this.costs[k.id] !== undefined ? { ...k, tokens: this.costs[k.id] } : k)) }
  }

  // ---- a session's life

  async create(n: NewSession): Promise<{ id: string }> {
    const prompt = n.prompt.trim()
    if (!prompt) throw new UserError('Write what the agent should do first.', 'noprompt')
    const repo = await checkRepo(n.repo)
    const id = randomBytes(5).toString('hex'), title = short(oneLine(prompt.split('\n')[0]!, 200))
    const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || 'task'
    const branch = `vain/${slug}-${id.slice(0, 4)}`, dir = path.join(this.store.dir, 'worktrees', id, path.basename(repo.root).replace(/[^\w.-]/g, '-') || 'repo')
    await addWorktree(repo.root, dir, branch, repo.head)
    this.emit(id, { type: 'created', schema: 1, id, title, repo: repo.root, repoName: path.basename(repo.root), dir, branch, base: repo.head, baseBranch: repo.branch, agent: n.agent, model: n.model || undefined, approvals: n.approvals, setup: n.setup, kit: n.kit, prompt })
    const was = this.settings.repos[repo.root] ?? {}
    this.settings = { ...this.settings, recents: [repo.root, ...this.settings.recents.filter((r) => r !== repo.root)].slice(0, 12), repos: { ...this.settings.repos, [repo.root]: { ...was, setup: n.setup, agent: n.agent, approvals: n.approvals, model: { ...was.model, [n.agent]: n.model }, kit: { ...was.kit, ...n.remember } } } }
    this.saveSettings()
    this.say(this.at(id), 'main', prompt)
    void this.guard(id, () => this.prepare(id))
    return { id }
  }

  /** Turns an unexpected fault in vain itself into a visible stop. */
  private async guard(id: string, f: () => Promise<void>) {
    try { await f() } catch (e) {
      if (!this.store.sessions.has(id) || this.state(id).archived) return
      this.fail(id, { cause: 'start', head: e instanceof UserError ? 'The agent could not start' : 'Vain had a problem starting the agent', text: (e as Error).message, proof: [], actions: ['resume', 'settings'] })
    }
  }

  private async prepare(id: string) {
    const s = this.state(id), l = this.at(id)
    if (s.setup && (s.setup.copy.length || s.setup.command)) {
      copyFiles(s.repo, s.dir, s.setup.copy)
      if (s.setup.command) {
        const item = `setup-${Date.now()}`
        this.emit(id, { type: 'item', agent: 'main', item: { id: item, kind: 'tool', verb: 'Set up with', text: s.setup.command, cat: 'out' } })
        const r = await runSetup(s.dir, s.setup.command, await loginEnv()), out = plain(`${r.out}\n${r.err}`).trim()
        if (!this.live.has(id)) return
        this.store.saveOutput(id, item, out)
        // Only the person sees this, so it costs the agent nothing.
        this.emit(id, { type: 'itemDone', agent: 'main', id: item, patch: { ok: r.code === 0, res: r.code === 0 ? 'Done' : r.signal ? 'Stopped after 15 minutes' : `Exit code ${r.code}`, detail: tail(out), full: true, sent: 0 } })
        if (r.code !== 0) {
          l.setupFailed = true
          return this.fail(id, { cause: 'setup', head: 'The setup command failed', text: 'The agent has not started, so no tokens were used. Fix the cause and try again, or start without it.', actions: ['retry-setup', 'skip-setup'], proof: [{ a: 'Command', b: s.setup.command }, ...out.split('\n').slice(-4).map((b, i) => ({ a: i ? '' : 'It said', b: oneLine(b, 300) }))] })
        }
      }
    }
    await this.start(id)
  }

  /** Starts the agent program and gives it everything it has not received yet. */
  private async start(id: string, words?: string) {
    const s = this.state(id), l = this.at(id)
    if (l.run) { await l.run.stop(); l.run = undefined }
    l.setupFailed = false; l.kitDirty = false
    if (!fs.existsSync(s.dir)) throw new UserError(`The session's folder is gone: ${s.dir}`, 'nodir')
    const info = this.agents.find((a) => a.kind === s.agent), name = AGENT_NAME[s.agent]
    if (!info?.found || !info.path) return this.fail(id, { cause: 'start', head: `Vain cannot find ${name}`, text: info?.error ? `${info.error}` : `Install ${name}, or choose where it is in Settings, then resume.`, proof: [{ a: 'Looked for', b: info?.path ?? (s.agent === 'claude' ? 'claude' : 'codex') }], actions: ['settings', 'resume'] })
    if (info.tooOld) return this.fail(id, { cause: 'start', head: `${name} is too old`, text: `Vain needs version ${info.tooOld} or newer to hold and explain agents reliably. Update ${name}, then resume.`, proof: [{ a: 'Installed', b: info.version ?? 'unknown' }], actions: ['settings', 'resume'] })
    const key = this.settings.auth[s.agent] === 'key' ? this.keys[s.agent] : undefined
    if (this.settings.auth[s.agent] === 'key' && !key) return this.fail(id, { cause: 'signedout', head: `${name} is waiting for its API key`, text: 'Vain keeps keys in the app, not in the background service. Add the key in Settings, then resume.', proof: [], actions: ['settings', 'resume'] })
    const env = await loginEnv(), { servers } = await this.catalog(s.repo, s.agent).catch(() => ({ servers: {} }))
    if (!this.live.has(id)) return
    const turn = ++l.turn
    const o: RunOptions = { dir: s.dir, root: s.repo, outputs: this.store.outputs(id), program: info.path, env, key, model: s.model, approvals: s.approvals, kit: s.kit, servers, resume: s.native, trimOver: this.settings.savings.trim ? this.settings.trimOver : 0 }
    l.detector = new Detector(this.settings.savings.loop ? this.settings.loopCount : Infinity, this.settings.savings.loop ? this.settings.budget : Infinity)
    const main = this.agent(id, 'main')
    if (main.code !== 'work' || main.stop) this.emit(id, { type: 'cleared', agent: 'main', how: 'Starting' })
    else this.emit(id, { type: 'now', agent: 'main', now: `Starting ${name}` })
    l.run = (s.agent === 'claude' ? startClaude : startCodex)(o, this.host(id, turn))
    const waiting = l.unsent.filter((u) => u.agent === 'main').map((u) => u.text)
    l.run.send([...(words ? [words] : []), ...waiting].join('\n\n') || CONTINUE)
  }

  private host(id: string, turn: number): Host {
    const l = this.at(id), mine = () => l.turn === turn && this.live.has(id)
    const code = (agent: string) => this.state(id).agents.find((a) => a.id === agent)?.code
    const emit = (b: Body) => { if (mine()) this.emit(id, b) }
    return {
      agent: (aid, name, parent) => emit({ type: 'agent', id: aid, name: clip(oneLine(name, 80), 60), parent: parent ?? 'main' }),
      state: (agent, c, now) => { if (!mine()) return; const was = code(agent); if (was === c || (c === 'work' && (was === 'held' || was === 'paused'))) return; l.idleAt = Date.now(); emit({ type: 'agentState', agent, code: c, now }) },
      now: (agent, now) => { if (mine() && this.state(id).agents.find((a) => a.id === agent)?.now !== now) emit({ type: 'now', agent, now }) },
      item: (agent, item) => { if (item.verb === 'Ran') l.lastCommand = item.text; emit({ type: 'item', agent, item }) },
      itemDone: (agent, item, patch) => emit({ type: 'itemDone', agent, id: item, patch }),
      usage: (agent, usage, delta) => {
        if (!mine()) return
        emit({ type: 'usage', agent, usage })
        if (l.detector.used(agent, delta) && code(agent) === 'work') this.holdFor(id, agent, {
          cause: 'budget', head: `Used ${tokens(this.settings.budget)} tokens without visible progress`,
          text: 'Since the last progress, no new file was read, no file changed to something new, and no failing command started to pass. The count weighs cached tokens as cheaper and output as dearer.',
          proof: [{ a: 'Last step', b: this.agent(id, agent).now }], actions: this.actions(id, agent),
          draft: 'Stop and say in two sentences what you have learned and what is still blocking you. Then choose the most direct next step.',
        })
      },
      native: (n) => { if (mine() && this.state(id).native !== n) emit({ type: 'native', id: n }) },
      received: () => { if (!mine()) return; const sent = l.unsent.filter((u) => u.agent === 'main'); l.unsent = l.unsent.filter((u) => u.agent !== 'main'); for (const u of sent) emit({ type: 'itemDone', agent: u.agent, id: u.id, patch: { unsent: false } }) },
      before: async (step) => (mine() ? this.before(id, step) : { deny: 'Vain stopped this agent.' }),
      after: async (step, outcome) => { if (mine()) await this.after(id, step, outcome) },
      edited: (agent, file, before, after) => { if (!mine()) return; emit({ type: 'edit', agent, edit: { path: file, before, after } }); l.detector.saw(agent, `${file}:${after}`, `Edited ${file}`) },
      ask: (a) => new Promise((resolve) => {
        if (!mine()) return resolve({ allow: false })
        const ask: Ask = { ...a, id: randomBytes(5).toString('hex') }
        l.asks.set(ask.id, resolve)
        emit({ type: 'ask', ask })
      }),
      bg: (b) => { const was = l.bg.get(b.id); l.bg.set(b.id, { ...was, ...b, command: b.command || was?.command || '', log: b.log ?? was?.log, since: was?.since ?? Date.now(), until: b.state === 'exited' ? Date.now() : undefined }); void this.poll() },
      limits: (text, percent, resets) => { const agent = this.state(id).agent; this.setLimits({ agent, text, percent, resets }) },
      costs: (c) => { this.costs = { ...this.costs, ...c }; this.store.writeJson('costs.json', this.costs) },
      lostHold: (agent) => { if (!mine()) return; void this.stopAgent(id, agent); this.emit(id, { type: 'item', agent, item: { id: `lost-${Date.now()}`, kind: 'note', text: 'The hold on this agent was cut short, so vain stopped it instead of letting it go on.', cat: 'chat' } }) },
      pid: (pid) => { l.pid = pid; void this.poll() },
      ended: (e) => { if (mine()) void this.ended(id, e) },
    }
  }

  private actions(id: string, agent: string): Stop['actions'] { return ['redirect', 'continue', ...(this.agent(id, agent).edits.length ? (['undo'] as const) : [])] }

  private async before(id: string, step: Step): Promise<{ deny?: string; allow?: boolean }> {
    const s = this.state(id)
    if (!step.writes || inside(s.dir, step.writes) || this.agentOwnFolder(await loginEnv(), step.writes)) return {}
    this.holdFor(id, step.agent, {
      cause: 'outside', head: 'Wants to change a file outside its folder', text: 'The file is not part of this session, so vain held the step before it happened. Nothing was changed.',
      proof: [{ a: 'File', b: step.writes }, { a: 'Session folder', b: s.dir }], actions: ['redirect', 'continue'],
      draft: `Do not change files outside this folder. Make the change inside ${s.dir}, or explain why it has to be elsewhere.`,
    }, false)
    return new Promise((r) => this.at(id).waits.set(step.agent, r))
  }
  /** Claude Code keeps its own plans, notes and scratch files outside the project. */
  private agentOwnFolder(env: Record<string, string>, file: string) {
    return ['plans', 'projects'].some((d) => inside(path.join(claudeHome(env), d), file)) || /^(\/private)?\/tmp\/claude-[^/]*\//.test(file)
  }

  private holdFor(id: string, agent: string, stop: Stop, gate = true) {
    const l = this.at(id)
    if (gate) l.run?.hold(agent)
    this.emit(id, { type: 'stop', agent, stop })
  }

  private async after(id: string, step: Step, o: Outcome) {
    const l = this.at(id), text = plain(o.output), sent = plain(o.sent)
    const trimmed = sent.length < text.length, long = text.length > STEP_LIMITS.detail
    if (trimmed || long) this.store.saveOutput(id, step.id, text)
    this.emit(id, { type: 'itemDone', agent: step.agent, id: step.id, patch: { ok: o.ok, res: summary(step, o.ok, text), detail: tail(sent), sent: estimate(sent), raw: trimmed ? estimate(text) : undefined, full: trimmed || long || undefined } })
    if (o.ok) { l.detector.passed(step.agent, step.key); if (step.reads) l.detector.saw(step.agent, `read ${step.reads}`) }
    else {
      const f = l.detector.failed(step.agent, step.key, text)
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
    const l = this.at(id), run = l.run, marks = l.marks
    l.turn++; l.run = undefined; l.pid = undefined
    await run?.stop()
    await end(marks).catch(() => {})
    if (!this.live.has(id)) return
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
    this.dropWaiting(id, 'The agent stopped')
    this.closeAgents(this.state(id), 'Stopped with the main agent')
    this.emit(id, { type: 'stop', agent: 'main', stop })
    void this.settle(id).catch(() => {})
  }

  // ---- what a person can do

  private say(l: Live, agent: string, text: string) {
    const item = `u-${randomBytes(5).toString('hex')}`
    l.unsent.push({ agent, id: item, text })
    this.emit(l.id, { type: 'item', agent, item: { id: item, kind: 'user', text, cat: 'chat', sent: estimate(text), end: Date.now(), unsent: true } })
    return item
  }

  async send(id: string, agent: string, text: string): Promise<{ how: string }> {
    const words = text.trim(), l = this.at(id), a = this.agent(id, agent)
    if (!words) throw new UserError('Write a message first.', 'empty')
    if (a.stop && a.code === 'held') { await this.resolve(id, agent, 'redirect', words); return { how: 'Sent' } }
    if (agent === 'main') {
      if (l.setupFailed) throw new UserError('The setup command has to finish first. Try it again, or start without it.', 'setup')
      this.say(l, 'main', words)
      const others = this.state(id).agents.some((x) => x.parent && x.code === 'work')
      if (!l.run || (l.kitDirty && a.code !== 'work' && !others)) await this.guard(id, () => this.start(id))
      else l.run.send(words)
      return { how: 'Sent' }
    }
    if (!l.run) throw new UserError(`${a.name} is not running. Send the message to the main agent instead.`, 'norun')
    const item = this.say(l, agent, words), how = l.run.tell(agent, words)
    l.unsent = l.unsent.filter((u) => u.id !== item)
    this.emit(id, { type: 'itemDone', agent, id: item, patch: { unsent: false, res: how === 'next step' ? 'Arrives after its current step' : how === 'main' ? 'Sent through the main agent' : undefined } })
    return { how }
  }

  pause(id: string) {
    const l = this.at(id)
    for (const a of this.state(id).agents) if (a.code === 'work') { l.run?.hold(a.id); this.emit(id, { type: 'agentState', agent: a.id, code: 'paused', now: 'Paused by you' }) }
  }
  unpause(id: string) {
    const l = this.at(id)
    for (const a of this.state(id).agents) if (a.code === 'paused') { this.emit(id, { type: 'agentState', agent: a.id, code: 'work', now: 'Continuing' }); l.run?.release(a.id) }
  }

  async stopAgent(id: string, agent: string) {
    const l = this.at(id), a = this.agent(id, agent)
    l.waits.get(agent)?.({ deny: 'The person stopped this agent.' }); l.waits.delete(agent)
    for (const k of this.state(id).asks) if (k.agent === agent) { l.asks.get(k.id)?.({ allow: false }); l.asks.delete(k.id); this.emit(id, { type: 'answered', id: k.id, answer: 'The agent was stopped' }) }
    if (agent !== 'main') {
      await l.run?.stopAgent(agent)
      if (this.agent(id, agent).code !== 'stopped') this.emit(id, { type: 'agentState', agent, code: 'stopped', now: 'Stopped by you' })
      return
    }
    if (a.code !== 'work' && a.code !== 'held' && a.code !== 'paused' && !l.run) return
    l.turn++
    const run = l.run; l.run = undefined; l.pid = undefined
    this.dropWaiting(id, 'You stopped the agent')
    this.closeAgents(this.state(id), 'Stopped by you')
    this.emit(id, { type: 'agentState', agent: 'main', code: 'stopped', now: 'Stopped by you' })
    await run?.stop()
    await end(l.marks).catch(() => {})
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
      if (wait) wait(action === 'redirect' ? { deny: `The person stopped this step and said: ${words}` } : { allow: true })
      else l.run?.release(agent, action === 'redirect' ? words : undefined)
      return {}
    }
    if (action === 'retry-setup') { this.emit(id, { type: 'cleared', agent: 'main', how: 'Trying the setup again' }); void this.guard(id, () => this.prepare(id)); return {} }
    if (action === 'ask-first') this.emit(id, { type: 'approvals', approvals: 'ask' })
    if (action === 'ask-first' || action === 'skip-setup' || action === 'resume' || action === 'redirect') {
      if (a.id !== 'main') throw new UserError('Only the main agent can be resumed.', 'notmain')
      if (l.run || a.code === 'work') return {}
      if (words) this.say(l, 'main', words)
      this.emit(id, { type: 'cleared', agent: 'main', how: 'Starting' })
      if (action === 'resume') this.agents = await this.recheck()
      await this.guard(id, () => this.start(id))
      return {}
    }
    throw new UserError('Vain does not know that action.', 'action')
  }
  /** Set by the service, which knows how to look for the programs again. */
  recheck: () => Promise<AgentInfo[]> = async () => this.agents

  private async undo(id: string, agent: string) {
    const l = this.at(id), a = this.agent(id, agent)
    if (a.code === 'work' || a.code === 'paused') throw new UserError('Stop or hold the agent before undoing its changes.', 'busy')
    if (!a.edits.length) throw new UserError('This agent has not changed any files with its file tools.', 'noedits')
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
    this.emit(id, { type: 'answered', id: ask, answer })
    f({ allow: answer !== 'deny', always: answer === 'always', text, answers })
  }

  setKit(id: string, item: string, on: boolean) {
    const s = this.state(id), l = this.at(id)
    this.emit(id, { type: 'kit', kit: s.kit.map((k) => (k.id === item ? { ...k, on, why: 'Your choice' } : k)) })
    l.kitDirty = true
    const repos = this.settings.repos, was = repos[s.repo] ?? {}
    this.settings = { ...this.settings, repos: { ...repos, [s.repo]: { ...was, kit: { ...was.kit, [item]: on } } } }
    this.saveSettings()
  }

  async changes(id: string): Promise<FileDiff[]> { const s = this.state(id); await this.settle(id); return changes(s.dir, s.base, this.at(id).snaps.last) }

  async commit(id: string, message: string) {
    const s = this.state(id), c = sessionCode(s)
    if (c === 'work' || c === 'paused' || c === 'stuck' || c === 'ask') throw new UserError('Wait until the agents finish, or stop them, before you commit.', 'busy')
    if (!message.trim()) throw new UserError('Write a commit message first.', 'empty')
    await this.settle(id)
    const r = await commit(s.dir, message.trim())
    this.emit(id, { type: 'committed', commit: r.commit })
    return { commit: r.commit, branch: r.branch, merge: `git merge ${r.branch}` }
  }

  async archive(id: string, force = false) {
    const s = this.state(id)
    const n = fs.existsSync(s.dir) ? await uncommitted(s.dir) : 0
    if (n && !force) throw new UserError(`${plural(n, 'file')} ${n === 1 ? 'has' : 'have'} changes that are not committed. Archiving deletes them.`, 'uncommitted')
    await this.stopAgent(id, 'main')
    const l = this.at(id)
    while (l.snapping) await l.snapping
    this.live.delete(id)
    await removeWorktree(s.repo, s.dir, id)
    fs.rmSync(path.join(this.store.dir, 'worktrees', id), { recursive: true, force: true })
    this.emit(id, { type: 'archived' })
    this.push({ push: 'gone', session: id })
    this.push({ push: 'procs', procs: this.procs() })
  }

  async handover(id: string) { return { text: handover(this.state(id), await this.changes(id)) } }
  async fresh(id: string, text: string) {
    const s = this.state(id), l = this.at(id)
    if (s.agents.some((a) => a.code === 'work' || a.code === 'held' || a.code === 'paused')) throw new UserError('Wait until the agents finish, or stop them, before you start a new conversation.', 'busy')
    if (!text.trim()) throw new UserError('The handover is empty.', 'empty')
    await l.run?.stop(); l.run = undefined; l.turn++
    this.emit(id, { type: 'handover', at: Date.now() })
    this.emit(id, { type: 'item', agent: 'main', item: { id: `h-${Date.now()}`, kind: 'note', text: 'A new conversation starts here, with the handover you approved', cat: 'chat', end: Date.now() } })
    this.say(l, 'main', text.trim())
    await this.guard(id, () => this.start(id))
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
      const running = [...this.live.values()].filter((l) => l.run && l.pid)
      const m = await memory()
      this.memory = [...this.memory.filter((x) => x.t > Date.now() - 30_000), { t: Date.now(), ...m }]
      if (!running.length && ![...this.live.values()].some((l) => l.procs.some((p) => p.state === 'running'))) { this.saveMarks([]); return }
      const list = await all(), before = JSON.stringify(this.procs())
      for (const l of this.live.values()) this.watch(l, list)
      this.saveMarks([...this.live.values()].flatMap((l) => (l.run ? l.marks : [])))
      if (JSON.stringify(this.procs()) !== before) this.push({ push: 'procs', procs: this.procs() })
      for (const l of running) this.rest(l)
    } catch (e) { console.error('watching processes failed', e) } finally { this.polling = false }
  }
  private marked = ''
  private saveMarks(marks: Mark[]) { const t = JSON.stringify(marks.map(({ pid, start }) => ({ pid, start }))); if (t !== this.marked) { this.marked = t; this.store.writeJson('running.json', { marks: JSON.parse(t) }) } }

  private watch(l: Live, list: P[]) {
    const now = Date.now(), t = l.pid && l.run ? tree(list, l.pid) : []
    if (t.length) l.marks = t.map(({ pid, start }) => ({ pid, start }))
    const pids = new Map<string, number>(), procs: Proc[] = [], taken = new Set<string>()
    const servers = this.store.sessions.get(l.id)?.kit.filter((k) => k.kind === 'mcp' && k.on) ?? []
    for (const c of t.filter((p) => p.ppid === l.pid)) {
      if (!l.born.has(c.pid)) l.born.set(c.pid, now)
      const sub = tree(list, c.pid), args = squash(sub.map((p) => p.args).join(' '))
      const b = [...l.bg.values()].find((x) => x.state === 'running' && !taken.has(x.id) && x.command && args.includes(squash(x.command)))
      const since = l.born.get(c.pid)!
      if (!b && now - since < 1_500) continue
      if (b) taken.add(b.id)
      const id = b ? `bg-${b.id}` : `p-${c.pid}`, name = b?.command ?? label(sub)
      const server = !b && servers.find((k) => squash(k.desc).length > 4 && args.includes(squash(k.desc.replace(/^[^:]*: /, ''))))
      pids.set(id, c.pid)
      procs.push({ id, session: l.id, command: server ? server.name : oneLine(name, 300), kind: server ? 'server' : 'command', state: 'running', since: b?.since ?? since, cpu: Math.round(sub.reduce((n, p) => n + p.cpu, 0)), memory: sub.reduce((n, p) => n + p.memory, 0), hasLog: !!b?.log })
    }
    for (const pid of l.born.keys()) if (!t.some((p) => p.pid === pid)) l.born.delete(pid)
    // Background commands that have ended stay on the list, so a person can see how they went.
    for (const b of l.bg.values()) if (!taken.has(b.id) && b.command) {
      if (b.state === 'running' && now - b.since > 4_000) { b.state = 'exited'; b.until = now }
      procs.push({ id: `bg-${b.id}`, session: l.id, command: oneLine(b.command, 300), kind: 'command', state: b.state, ok: b.ok, since: b.since, until: b.until, hasLog: !!b.log })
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

  async close() { clearInterval(this.timer); await Promise.all([...this.live.values()].map(async (l) => { l.turn++; await l.run?.stop(); l.run = undefined; l.snapAgain = undefined; await l.snapping })); this.store.close() }
}
interface Live { pidOf?: Map<string, number> }

/** Cuts a title at a word. */
const short = (t: string) => (t.length <= 60 ? t : `${t.slice(0, 60).replace(/[\s,.;:]+\S*$/, '')}…`)
const squash = (t: string) => t.replace(/[\s'"\\]+/g, '')
const tail = (t: string) => (t.length > STEP_LIMITS.detail ? `${t.slice(0, STEP_LIMITS.detail / 2)}\n[...]\n${t.slice(-STEP_LIMITS.detail / 2)}` : t)
function summary(step: Step, ok: boolean, text: string): string | undefined {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  if (!ok) return oneLine(lines.find((l) => BAD_LINE.test(l) && !/^exit code \d+$/i.test(l)) ?? lines.at(-1) ?? 'Failed', 200)
  if (step.reads) return plural(lines.length, 'line')
  if (step.command !== undefined) return lines.length ? oneLine(lines.at(-1)!, 200) : 'No output'
  return undefined
}
