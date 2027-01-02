import { useEffect, useState } from 'preact/hooks'
import type { Bridge, Link } from '../app/bridge.ts'
import { AGENT_NAME, type AgentKind } from '../shared/events.ts'
import type { AgentInfo, Limits, Method, Params, Proc, Push, Result } from '../shared/protocol.ts'
import { DEFAULTS, type Settings } from '../shared/settings.ts'
import { group, reduce, sessionCode, type SessionState } from '../shared/state.ts'

declare global { interface Window { vain: Bridge } }
export const bridge = window.vain

export type View = { at: 'session'; id: string } | { at: 'new' } | { at: 'settings' }
/** What is open beside the conversation. Nothing is, until the person asks. */
export type Side = 'details' | 'context' | 'changes'
interface App {
  link: Link; loaded: boolean; platform: string
  sessions: Map<string, SessionState>; procs: Proc[]; agents: AgentInfo[]; limits: Limits[]; settings: Settings
  view: View; side?: Side; /** The file shown in the changes. */ file?: string; lanes: boolean; toast?: { text: string; bad: boolean; n: number }
  theme: 'dark' | 'light'
}
export let app: App = { link: { state: 'connecting' }, loaded: false, platform: '', sessions: new Map(), procs: [], agents: [], limits: [], settings: DEFAULTS, view: { at: 'new' }, lanes: false, theme: location.hash === '#light' ? 'light' : 'dark' }

const listeners = new Set<() => void>()
let queued = false
let later: ReturnType<typeof setTimeout> | undefined
const draw = () => { clearTimeout(later); later = undefined; queued = false; listeners.forEach((f) => f()) }
/** What a person does is shown in the next frame. What agents do is gathered for a moment, so ten busy sessions cannot slow down typing. */
export function set(p: Partial<App>, soon = true) {
  app = { ...app, ...p }
  if (!soon) { later ??= setTimeout(draw, 120); return }
  if (queued) return
  queued = true
  requestAnimationFrame(draw)
}
export function useApp(): App { const [, go] = useState(0); useEffect(() => { const f = () => go((n) => n + 1); listeners.add(f); return () => { listeners.delete(f) } }, []); return app }
/** Counts seconds, for clocks on screen. */
export function useNow(on = true): number { const [t, go] = useState(Date.now()); useEffect(() => { if (!on) return; const i = setInterval(() => go(Date.now()), 1_000); return () => clearInterval(i) }, [on]); return on ? Date.now() : t }

export async function call<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
  const r = await bridge.call(method, params)
  if (r && typeof r === 'object' && '__error' in r) throw Object.assign(new Error((r as { __error: { message: string } }).__error.message), { code: (r as { __error: { code: string } }).__error.code })
  return r as Result<M>
}
let toasts = 0
export function toast(text: string, bad = false) { const n = ++toasts; set({ toast: { text, bad, n } }); setTimeout(() => { if (app.toast?.n === n) set({ toast: undefined }) }, bad ? 9_000 : 4_000) }
/** Runs an action and shows its error, if any, in the person's words. */
export async function attempt<T>(f: () => Promise<T>): Promise<T | undefined> { try { return await f() } catch (e) { toast((e as Error).message, true); return undefined } }

let seenSeq = new Map<string, number>()
function push(p: Push) {
  if (p.push === 'event') {
    if (loading || !app.loaded) { waiting.push(p); return }
    const was = app.sessions.get(p.session)
    if (p.event.seq <= (seenSeq.get(p.session) ?? 0)) return
    seenSeq.set(p.session, p.event.seq)
    if (!was && p.event.type !== 'created') return
    const sessions = new Map(app.sessions); sessions.set(p.session, reduce(was, p.event)); set({ sessions }, false)
  } else if (p.push === 'gone') { const sessions = new Map(app.sessions); sessions.delete(p.session); set({ sessions, ...(app.view.at === 'session' && app.view.id === p.session ? { view: first(sessions) } : {}) }) }
  else if (p.push === 'procs') set({ procs: p.procs }, false)
  else if (p.push === 'agents') set({ agents: p.agents })
  else if (p.push === 'limits') set({ limits: p.limits })
  else if (p.push === 'settings') set({ settings: p.settings })
}
let waiting: Push[] = []
export const ordered = (m: Map<string, SessionState>) => [...m.values()].sort((a, b) => b.t0 - a.t0)
const RANK = { needs: 0, working: 1, ready: 2 }
export const shown = (m: Map<string, SessionState>) => ordered(m).map((s) => ({ s, code: sessionCode(s) })).sort((a, b) => RANK[group(a.code)] - RANK[group(b.code)])
const first = (m: Map<string, SessionState>): View => { const s = shown(m)[0]; return s ? { at: 'session', id: s.s.id } : { at: 'new' } }

/** Reads everything again. What is on screen stays until the answer is there, so nobody loses their place. */
async function load() {
  const n = ++loads; loading = true; waiting = []
  const r = await call('state', {}).catch((e: Error) => { if (n === loads) loading = false; throw e })
  if (n !== loads) return // A newer read is on its way.
  loading = false
  const sessions = new Map(r.sessions.map((s) => [s.id, s]))
  seenSeq = new Map(r.sessions.map((s) => [s.id, s.seq]))
  const keep = app.view.at === 'session' ? sessions.has(app.view.id) : app.view.at === 'settings' || started
  set({ sessions, procs: r.procs, settings: r.settings, agents: r.agents, limits: r.limits, platform: r.platform, loaded: true, view: keep ? app.view : first(sessions) })
  started = true
  const late = waiting; waiting = []; late.forEach(push)
}
let started = false, loading = false, loads = 0
export function start() {
  bridge.onPush(push)
  bridge.onLink((link) => { set({ link, ...(link.state === 'failed' || (link.state === 'old' && link.must) ? { loaded: false } : {}) }); if (link.state === 'up' || (link.state === 'old' && !link.must)) load().catch((e: Error) => { if ((e as { code?: string }).code !== 'closed') set({ loaded: false, link: { state: 'failed', message: e.message } }) }) })
  bridge.onCommand((c) => {
    if (c === 'new' || c === 'settings') return set({ view: { at: c } })
    const l = shown(app.sessions); if (!l.length) return
    const i = l.findIndex((x) => app.view.at === 'session' && x.s.id === app.view.id), n = i < 0 ? 0 : (i + (c === 'next' ? 1 : -1) + l.length) % l.length
    set({ view: { at: 'session', id: l[n]!.s.id } })
  })
}
export function flipTheme() { const theme = app.theme === 'dark' ? 'light' : 'dark'; document.body.className = theme; void bridge.theme(theme); set({ theme }) }
export const saveSettings = (s: Settings) => { set({ settings: s }); return attempt(() => call('settings.set', { settings: s })) }
export const AGENT = AGENT_NAME
/** The program vain looks for on the computer. */
export const PROGRAM: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

// Unsent text and open parts of the screen, kept while moving between sessions.
export const drafts = new Map<string, string>()
export const viewOf = new Map<string, string>()
