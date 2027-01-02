import type { Level } from './models.ts'
import type { AgentCode, Ask, Created, Edit, Item, KitItem, Stop, Usage, VainEvent } from './events.ts'

export interface AgentState {
  id: string
  name: string
  parent?: string
  from: number
  to?: number
  code: AgentCode
  now: string
  items: Item[]
  usage: Usage
  edits: Edit[]
  stop?: Stop
}

export interface SessionState extends Omit<Created, 'kit'> {
  seq: number
  t0: number
  last: number
  kit: KitItem[]
  agents: AgentState[]
  asks: Ask[]
  native?: string
  level?: Level
  snapshot: { n: number; commit: string; files: number; plus: number; minus: number; skipped?: string[] }
  handoverAt: number
  committed?: string
  archived: boolean
}

export type Group = 'needs' | 'working' | 'ready'
export type Code = 'ask' | 'stuck' | 'failed' | 'work' | 'paused' | 'ready' | 'stopped'

export const NO_USAGE: Usage = { context: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }

const NOW: Record<string, string> = { Ran: 'Running', Read: 'Reading', Edited: 'Editing', Wrote: 'Writing', Opened: 'Opening', 'Searched for': 'Searching for', 'Searched the web for': 'Searching the web for', 'Started subagent': 'Starting subagent', 'Loaded skill': 'Loading skill', 'Set up with': 'Setting up with', 'Checked with': 'Checking with' }
const doing = (i: { verb?: string; text: string }) => `${i.verb?.startsWith('Used ') ? `Using ${i.verb.slice(5)}` : (NOW[i.verb ?? ''] ?? i.verb)} ${i.text}`
const live = (c: AgentCode) => c === 'work' || c === 'held' || c === 'paused'

/** A stopped agent cannot go on, so of its card only the undo is left. */
const leftOver = (a: AgentState): Stop | undefined => (a.stop?.actions.includes('undo') && a.edits.length ? { ...a.stop, head: 'Stopped', text: 'You can still undo the files it changed.', proof: [], actions: ['undo'] } : undefined)

export function reduce(s: SessionState | undefined, e: VainEvent): SessionState {
  if (e.type === 'created') {
    const { type: _t, seq, t, schema: _s, ...rest } = e
    return { ...rest, seq, t0: t, last: t, agents: [{ id: 'main', name: 'Main agent', from: t, code: 'work', now: 'Starting', items: [], edits: [], usage: NO_USAGE }], asks: [], snapshot: { n: 0, commit: rest.base, files: 0, plus: 0, minus: 0 }, handoverAt: 0, archived: false }
  }
  if (!s) throw new Error('the first event must be "created"')
  const next: SessionState = { ...s, seq: e.seq, last: e.t }
  const agent = (id: string, f: (a: AgentState) => AgentState) => { next.agents = s.agents.map((a) => (a.id === id ? f(a) : a)) }
  switch (e.type) {
    case 'agent':
      if (s.agents.some((a) => a.id === e.id)) agent(e.id, (a) => ({ ...a, name: e.name, code: 'work', to: undefined, stop: undefined }))
      else next.agents = [...s.agents, { id: e.id, name: e.name, parent: e.parent, from: e.t, code: 'work', now: 'Starting', items: [], edits: [], usage: NO_USAGE }]
      break
    case 'agentState':
      agent(e.agent, (a) => ({ ...a, code: e.code, now: e.now ?? a.now, to: live(e.code) ? undefined : (a.to ?? e.t), stop: e.code === 'stopped' ? leftOver(a) : live(e.code) || e.code === 'done' ? (e.code === 'held' ? a.stop : undefined) : a.stop }))
      break
    case 'now': agent(e.agent, (a) => ({ ...a, now: e.now })); break
    case 'item': agent(e.agent, (a) => ({ ...a, items: [...a.items, { ...e.item, t: e.t }], now: e.item.kind === 'tool' ? doing(e.item) : a.now })); break
    case 'itemDone': agent(e.agent, (a) => ({ ...a, items: a.items.map((i) => (i.id === e.id ? { ...i, end: e.t, ...e.patch } : i)) })); break
    case 'usage': agent(e.agent, (a) => ({ ...a, usage: { ...e.usage, window: e.usage.window ?? a.usage.window, cost: e.usage.cost ?? a.usage.cost, by: e.usage.by ?? a.usage.by, exactBy: e.usage.exactBy ?? a.usage.exactBy, since: e.usage.since ?? a.usage.since, own: e.usage.own ?? a.usage.own } })); break
    case 'snapshot': next.snapshot = { n: e.n, commit: e.commit, files: e.files, plus: e.plus, minus: e.minus, skipped: e.skipped }; if (e.n !== s.snapshot.n) next.committed = undefined; break
    case 'ask': next.asks = [...s.asks.filter((a) => a.id !== e.ask.id), e.ask]; break
    case 'askNote': next.asks = s.asks.map((a) => (a.id === e.id ? { ...a, note: e.note } : a)); break
    case 'answered': next.asks = s.asks.filter((a) => a.id !== e.id); break
    case 'stop':
      agent(e.agent, (a) => ({ ...a, code: ['loop', 'outside', 'budget'].includes(e.stop.cause) ? 'held' : 'failed', to: ['loop', 'outside', 'budget'].includes(e.stop.cause) ? undefined : e.t, stop: e.stop, now: e.stop.head }))
      break
    case 'cleared': agent(e.agent, (a) => ({ ...a, stop: undefined, code: 'work', to: undefined, now: e.how })); break
    case 'native': next.native = e.id; break
    case 'level': next.level = e.level; break
    case 'approvals': next.approvals = e.approvals; break
    case 'kit': next.kit = e.kit; break
    case 'handover': next.handoverAt = e.at; next.native = undefined; break
    case 'edit': agent(e.agent, (a) => ({ ...a, edits: [...a.edits, e.edit] })); break
    case 'undone': agent(e.agent, (a) => ({ ...a, edits: [], stop: a.code === 'stopped' ? undefined : a.stop })); break
    // Undo is for work that is not committed yet.
    case 'committed': next.committed = e.commit; next.agents = s.agents.map((a) => (a.edits.length ? { ...a, edits: [], stop: a.code === 'stopped' ? undefined : a.stop } : a)); break
    case 'archived': next.archived = true; break
  }
  return next
}

export function sessionCode(s: SessionState): Code {
  if (s.asks.length) return 'ask'
  const main = s.agents[0]!
  if (main.stop && main.code === 'failed') return 'failed'
  if (s.agents.some((a) => a.stop && a.code === 'held')) return 'stuck'
  if (s.agents.some((a) => a.code === 'work')) return 'work'
  if (s.agents.some((a) => a.code === 'paused')) return 'paused'
  if (main.code === 'stopped') return 'stopped'
  return 'ready'
}

export const group = (c: Code): Group => (c === 'ask' || c === 'stuck' || c === 'failed' ? 'needs' : c === 'work' || c === 'paused' ? 'working' : 'ready')

export const CODE_NAME: Record<Code, string> = { ask: 'Needs you', stuck: 'Needs you', failed: 'Needs you', work: 'Working', paused: 'Paused', ready: 'Ready to review', stopped: 'Stopped' }

export function statusLine(s: SessionState): string {
  const c = sessionCode(s)
  if (c === 'ask') return `${s.asks[0]!.title}`
  const held = s.agents.find((a) => a.stop)
  if ((c === 'stuck' || c === 'failed') && held) return held.id === 'main' ? held.stop!.head : `${held.name}: ${lower(held.stop!.head)}`
  if (c === 'paused') return 'Paused by you'
  if (c === 'stopped') return 'Stopped by you'
  if (c === 'ready') return s.committed ? 'Committed' : s.snapshot.files ? `${s.snapshot.files} ${s.snapshot.files === 1 ? 'file' : 'files'} changed` : 'Finished, no changes to review'
  const busy = s.agents.filter((a) => a.code === 'work')
  return busy.at(-1)!.now
}

const lower = (t: string) => (/^[A-Z][a-z]/.test(t) ? t[0]!.toLowerCase() + t.slice(1) : t)

export const running = (s: SessionState) => s.agents.filter((a) => a.parent && a.code === 'work').length
/** True while the background service has to stay alive for this session. */
export const alive = (s: SessionState) => !s.archived && s.agents.some((a) => a.code !== 'failed' && live(a.code))
