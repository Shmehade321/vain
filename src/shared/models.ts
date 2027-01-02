import type { AgentKind, Counts } from './events.ts'
import type { SessionState } from './state.ts'

/** What a model charges per million tokens. Dollars for Claude, credits for Codex. Read from both price lists on 2027-01-01. */
type Price = [input: number, cacheWrite: number, cacheRead: number, output: number]
const CLAUDE: [RegExp, Price][] = [
  [/(fable|mythos)-5-2/, [8, 10, 0.2, 40]], [/(fable|mythos)-5/, [10, 12.5, 1, 50]],
  [/opus-5-[56]/, [4, 5, 0.2, 20]], [/opus-(5|4-[5-9])/, [5, 6.25, 0.5, 25]],
  [/sonnet-5-[56]/, [2, 2.5, 0.1, 10]], [/sonnet-5/, [2, 2.5, 0.2, 10]], [/sonnet-4/, [3, 3.75, 0.3, 15]],
  [/haiku-5-5/, [0.1, 0.125, 0.01, 0.5]], [/haiku-4-5/, [1, 1.25, 0.1, 5]],
]
const CODEX: [RegExp, Price][] = [
  [/gpt-6\.[23]-astra/, [200, 200, 10, 1000]], [/gpt-6-astra/, [250, 250, 25, 1250]],
  [/gpt-6\.[12]-sol/, [50, 50, 2.5, 250]], [/gpt-6-sol/, [50, 50, 5, 250]], [/gpt-6\.1-terra/, [25, 25, 1.25, 125]],
  [/gpt-6-luna/, [2.5, 2.5, 0.25, 12.5]], [/gpt-5\.6-sol/, [125, 125, 12.5, 750]],
]
/** One new input token of the usual strong model, Opus 5.6 or GPT-6.3 Astra, counts as one. */
const UNIT = { claude: 4, codex: 200 }
const OTHER: Price = [1, 1.25, 0.1, 5]
function price(model = ''): Price {
  for (const [list, unit] of [[CLAUDE, UNIT.claude], [CODEX, UNIT.codex]] as const) { const p = list.find(([re]) => re.test(model))?.[1]; if (p) return p.map((n) => n / unit) as Price }
  return OTHER
}
/** Tokens weighed by what they cost, so that cheap and dear ones, and cheap and dear models, can be added up. */
export function weighted(u: Counts, model?: string): number { const p = price(model); return u.input * p[0] + u.cacheWrite * p[1] + u.cacheRead * p[2] + u.output * p[3] }

const NONE: Counts = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
export const add = (a: Counts = NONE, b: Counts = NONE): Counts => ({ input: a.input + b.input, cacheWrite: a.cacheWrite + b.cacheWrite, cacheRead: a.cacheRead + b.cacheRead, output: a.output + b.output })
/** Adds up two counts by model. */
export const merge = (a: Record<string, Counts> = {}, b: Record<string, Counts> = {}) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((m) => [m, add(a[m], b[m])]))
/** Everything a model was given. */
export const taken = (by: Record<string, Counts> = {}) => Object.values(by).reduce((n, c) => n + c.input + c.cacheWrite + c.cacheRead, 0)
/** What a session used, by model. The agent program's own count wins where it has given one. */
export function usedBy(s: { agents: Pick<SessionState['agents'][number], 'usage'>[] }): Record<string, Counts> {
  const main = s.agents[0]!, out: Record<string, Counts> = {}
  // Another program of the same session, such as a second look, has a count of its own.
  if (main.usage.exactBy) return s.agents.reduce((n, a) => merge(n, a.usage.exactBy && merge(a.usage.exactBy, a.usage.since)), {} as Record<string, Counts>)
  for (const a of s.agents) for (const [m, c] of Object.entries(a.usage.by ?? { '': a.usage })) out[m] = add(out[m], c)
  return out
}
/** What a session cost in dollars, as the agent program reports it. The main agent's count includes its subagents; a second look has its own. */
export const dollars = (s: { agents: Pick<SessionState['agents'][number], 'usage'>[] }) => s.agents.reduce((n, a) => n + (a.usage.cost ?? 0), 0)
export const spent = (by: Record<string, Counts>) => Object.entries(by).reduce((n, [m, c]) => n + weighted(c, m), 0)

/** A model and how hard it thinks. What is missing stays as the person has it. */
export interface Rung { model?: string; effort?: string }
/** A session that started small, and whether it has moved up to the person's own choice since. */
export interface Level { small: Rung; /** The person's own model and effort, as the agent program named them. */ full: Rung; up: boolean }

const EFFORT = /^(minimal|low|medium|high|xhigh|max)$/
/** Reads "gpt-6.2-sol", "sonnet low" or "low". */
export function rung(text = ''): Rung | undefined {
  const words = text.trim().split(/\s+/).filter(Boolean), effort = words.find((w) => EFFORT.test(w)), model = words.find((w) => !EFFORT.test(w))
  return words.length ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined
}
/** Where a session starts when the person named nothing. Undefined when vain knows nothing cheaper that is likely good enough. */
export function smaller(agent: AgentKind, model: string): Rung | undefined {
  // Cloud providers name their models differently, and may not offer this one. Half the price of Opus, and it passed the same 8 long runs. Low effort on the same model saved only 6%.
  if (agent === 'claude') return /^(claude-)?(opus|fable)/i.test(model) ? { model: 'claude-sonnet-5-6', effort: 'medium' } : { effort: 'low' }
  // Terra passed 4 of 4 long runs and moved a ChatGPT plan's limit far less. Sol failed one and moved it almost as much as Astra. Luna failed one.
  if (agent === 'codex' && /^gpt-6(\.\d)?-astra/.test(model)) return { model: 'gpt-6.1-terra' }
  return undefined
}
export const rungName = (r: Rung, usual = 'the usual model') => `${r.model ?? usual}${r.effort ? ` at ${r.effort} effort` : ''}`
