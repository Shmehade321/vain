// Turns stored benchmark runs into one line per saving. Used by the build, by `pnpm release:check` and by the tests.
import fs from 'node:fs'
import path from 'node:path'

export const SAVINGS = ['pick', 'trim', 'loop']
const TASKS = 30, RUNS = 3

export interface Row { agent: 'claude' | 'codex'; model?: string; version?: string; task: string; run: number; savings: string; pass: boolean; tokens: number; seconds?: number; holds?: number; note?: string }
export interface Line { passed: number; before: number; of: number; fewer: number; ok: boolean; agents: string[] }
export function read(dir: string): Row[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
}
/** Compares each saving with no savings for the same agent and model. A saving counts only when all runs are there. */
export function summary(rows: Row[]): Record<string, Line> {
  const sets = new Map<string, Record<string, Map<string, Row>>>()
  for (const r of rows) { const k = `${r.agent} ${r.model ?? ''}`; if (!sets.has(k)) sets.set(k, {}); (sets.get(k)![r.savings] ??= new Map()).set(`${r.task} ${r.run}`, r) }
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
