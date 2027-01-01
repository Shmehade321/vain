// Turns stored benchmark runs into one line per saving. Used by the build, by `pnpm release:check` and by the tests.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Counts } from '../src/shared/events.ts'

export const SAVINGS = ['pick', 'trim', 'loop', 'step']
/** These change what an agent gets to know, so they need proof before they may be on by default. Holding a stuck agent only asks the person. */
export const PROVE = ['pick', 'trim', 'step']
const TASKS = 30, RUNS = 3

/** Changes with the code that decides what a saving does, so an old result cannot approve new behaviour. */
export function code(root = path.join(import.meta.dirname, '..')): string {
  const h = createHash('sha256')
  for (const f of ['src/shared/picker.ts', 'src/shared/settings.ts', 'src/shared/models.ts', 'src/service/step.ts', 'src/service/review.ts', 'src/service/agents/claude.ts', 'src/service/agents/codex.ts', 'src/service/trim.ts', 'src/service/detector.ts', 'src/service/catalog.ts', 'trimmer/trim.blood', 'bench/tasks.ts', 'bench/hard.ts', 'bench/fixture.ts']) h.update(fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n'))
  // Most of the manager has nothing to do with savings, so only its part about starting small counts.
  const part = /\/\/ ---- starting small[^]*?\/\/ ----/.exec(fs.readFileSync(path.join(root, 'src/service/manager.ts'), 'utf8').replace(/\r\n/g, '\n'))
  if (!part) throw new Error('The part about starting small is no longer in manager.ts.')
  h.update(part[0])
  return h.digest('hex').slice(0, 12)
}

export interface Row { agent: 'claude' | 'codex'; model?: string; version?: string; task: string; run: number; savings: string; pass: boolean; tokens: number; /** What the tokens were spent on, before weighting. */ usage?: { input: number; cacheWrite: number; cacheRead: number; output: number }; by?: Record<string, Counts>; /** What the hidden tests said when they failed. */ why?: string; /** Whether the files were already right when the session moved up. */ small?: boolean; /** What the second look said. */ said?: string; /** How the second look ended. */ look?: string; /** Where a session that started small ended. */ level?: 'small' | 'up'; seconds?: number; holds?: number; note?: string; /** Which version of the savings was measured. */ code?: string }
export interface Line { passed: number; before: number; of: number; fewer: number; ok: boolean; agents: string[] }
export function read(dir: string): Row[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
}
/** One line per setting, over the task runs it shares with "none". For looking, not for proof: any number of runs will do. */
export function compare(rows: Row[]): string[] {
  const at = (r: Row) => `${r.task} ${r.run}`, none = new Map(rows.filter((r) => r.savings === 'none').map((r) => [at(r), r]))
  return [...new Set(rows.map((r) => r.savings))].filter((n) => n !== 'none').flatMap((name) => {
    const mine = rows.filter((r) => r.savings === name && none.has(at(r))), was = mine.map((r) => none.get(at(r))!)
    if (!mine.length) return []
    const sum = (l: Row[]) => l.reduce((n, r) => n + r.tokens, 0), passed = (l: Row[]) => l.filter((r) => r.pass).length, up = mine.filter((r) => r.level === 'up').length
    return [`${name}: ${passed(mine)} of ${mine.length} passed, ${passed(was)} without. ${Math.round(sum(mine) / 1000)}k instead of ${Math.round(sum(was) / 1000)}k, ${((1 - sum(mine) / sum(was)) * 100).toFixed(1)}% less.${mine.some((r) => r.level) ? ` ${up} moved up${up ? `, ${mine.filter((r) => r.level === 'up' && !r.small).length} of them from a wrong answer` : ''}.` : ''}`]
  })
}
/** Compares each saving with no savings for the same agent and model. A saving counts only when all runs are there. */
export function summary(rows: Row[]): Record<string, Line> {
  const sets = new Map<string, Record<string, Map<string, Row>>>()
  for (const r of rows) if (r.run <= RUNS && !/^(long|hard)-/.test(r.task)) { const k = `${r.agent} ${r.model ?? ''}`; if (!sets.has(k)) sets.set(k, {}); (sets.get(k)![r.savings] ??= new Map()).set(`${r.task} ${r.run}`, r) }
  const full = (m?: Map<string, Row>): m is Map<string, Row> => m?.size === TASKS * RUNS, sum = (m: Map<string, Row>, f: (r: Row) => number) => [...m.values()].reduce((n, r) => n + f(r), 0)
  const out: Record<string, Line & { used: number; was: number }> = {}
  for (const [key, set] of sets) for (const name of [...SAVINGS, 'all']) {
    const none = set.none, mine = set[name]
    if (!full(none) || !full(mine)) continue
    const passed = sum(mine, (r) => +r.pass), before = sum(none, (r) => +r.pass)
    const o = (out[name] ??= { passed: 0, before: 0, of: 0, fewer: 0, used: 0, was: 0, ok: true, agents: [] })
    o.passed += passed; o.before += before; o.of += none.size; o.used += sum(mine, (r) => r.tokens); o.was += sum(none, (r) => r.tokens); o.ok &&= passed >= before; o.agents.push(key.trim())
  }
  return Object.fromEntries(Object.entries(out).map(([k, { used, was, ...o }]) => [k, { ...o, fewer: was ? Math.round((1 - used / was) * 100) : 0 }]))
}
