import { AGENTS, type Approvals, type AgentKind, type Setup } from './events.ts'

export interface Savings { pick: boolean; trim: boolean; loop: boolean; handover: boolean; /** Start on a cheaper setting and move up when the check fails. */ step: boolean }
export interface RepoPrefs { setup?: Setup; check?: string; kit?: Record<string, boolean>; agent?: AgentKind; approvals?: Approvals; model?: Partial<Record<AgentKind, string>>; /** Fingerprint of the repository's own hooks and settings the person allowed. */ trust?: Partial<Record<AgentKind, string>> }
export interface Settings {
  savings: Savings
  loopCount: number
  budget: number
  quietSeconds: number
  trimOver: number
  handoverPercent: number
  /** With `step`: the person's own model takes one short look at the finished changes. */
  look: boolean
  /** Where sessions start when `step` is on, such as "sonnet low". Missing when vain chooses. */
  starts: Partial<Record<AgentKind, string>>
  paths: Partial<Record<AgentKind, string>>
  auth: Record<AgentKind, 'plan' | 'key'>
  recents: string[]
  repos: Record<string, RepoPrefs>
}
export const DEFAULTS: Settings = {
  // Choosing tools and trimming change what an agent knows, and were not shown to save much. People can switch them on.
  savings: { pick: false, trim: false, loop: true, handover: true, step: false },
  loopCount: 3, budget: 200_000, quietSeconds: 120, trimOver: 8_000, handoverPercent: 60,
  look: true, starts: {}, paths: {}, auth: { claude: 'key', codex: 'plan', antigravity: 'plan' }, recents: [], repos: {},
}

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d)

/** Accepts anything read from disk or a client and returns usable settings. */
export function clean(x: unknown): Settings {
  const r = (x && typeof x === 'object' ? x : {}) as Partial<Settings>
  const sv = (r.savings ?? {}) as Partial<Savings>
  const flag = (k: keyof Savings) => (typeof sv[k] === 'boolean' ? sv[k]! : DEFAULTS.savings[k])
  return {
    savings: { pick: flag('pick'), trim: flag('trim'), loop: flag('loop'), handover: flag('handover'), step: flag('step') },
    loopCount: num(r.loopCount, 3, 2, 20), budget: num(r.budget, 200_000, 20_000, 10_000_000), quietSeconds: num(r.quietSeconds, 120, 10, 3600),
    trimOver: num(r.trimOver, 8_000, 2_000, 200_000), handoverPercent: num(r.handoverPercent, 60, 20, 95),
    look: typeof r.look === 'boolean' ? r.look : DEFAULTS.look,
    starts: Object.fromEntries(AGENTS.flatMap((k) => { const v = (r.starts as Settings['starts'] | undefined)?.[k]; return typeof v === 'string' && v.trim() ? [[k, v.trim().slice(0, 100)]] : [] })),
    paths: r.paths && typeof r.paths === 'object' ? r.paths : {},
    // Anthropic does not let other apps use a person's Claude plan without its approval.
    auth: Object.fromEntries(AGENTS.map((k) => [k, k === 'claude' || r.auth?.[k] === 'key' ? 'key' : 'plan'])) as Settings['auth'],
    recents: Array.isArray(r.recents) ? r.recents.filter((p) => typeof p === 'string').slice(0, 12) : [],
    repos: r.repos && typeof r.repos === 'object' ? r.repos : {},
  }
}
