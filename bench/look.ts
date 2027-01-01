/**
 * Asks the second look about finished work with a known mistake, and about the same work without one. This uses real tokens.
 *   pnpm bench:look --agent claude --model <name> --yes
 * An agent rarely makes a mistake on demand, so here the mistakes are planted. Each passes the tests in the folder and fails a hidden one.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { startClaude } from '../src/service/agents/claude.ts'
import { startCodex } from '../src/service/agents/codex.ts'
import { loadSdk } from '../src/service/sdk.ts'
import { inspect, loginEnv } from '../src/service/find.ts'
import { changes } from '../src/service/git.ts'
import { Manager } from '../src/service/manager.ts'
import { look, question, ROLE, verdict } from '../src/service/review.ts'
import { Store } from '../src/service/store.ts'
import type { Usage } from '../src/shared/events.ts'
import { spent, usedBy } from '../src/shared/models.ts'
import { make } from './fixture.ts'
import { HARD } from './hard.ts'
import type { Task } from './tasks.ts'

/** `is` and `was` are parts of the answer: `was` is replaced by `is`. */
export interface Planted { task: string; what: string; file: string; was: string; is: string }
const HAS = "if (has(e.sku) - reserved(e.sku) + (old?.qty ?? 0) < e.qty) { rejected.push(e.id); continue }\n      held = held.filter((h) => h !== old)"
const SKIP = '    if (skip.has(date)) continue\n', LEFT = '    if (left-- <= 0 || date > last || (rule.until && date > rule.until)) break\n'
export const PLANTED: Planted[] = [
  { task: 'hard-stock', what: 'A reservation still counts in the millisecond it ends', file: 'src/stock.js', was: 'at < h.end', is: 'at <= h.end' },
  { task: 'hard-stock', what: 'A rejected replacement loses the first reservation', file: 'src/stock.js', was: HAS, is: "held = held.filter((h) => h !== old)\n      if (has(e.sku) - reserved(e.sku) < e.qty) { rejected.push(e.id); continue }" },
  { task: 'hard-stock', what: 'The report is about goods on hand, not about what can be sold', file: 'src/report.js', was: '.available', is: '.onHand' },
  { task: 'hard-calendar', what: 'A meeting moved in from far after the range is missing', file: 'src/repeat.js', was: 'last = [iso(end / DAY + 2), ...Object.keys(moved)].sort().at(-1)', is: 'last = iso(end / DAY + 2)' },
  { task: 'hard-calendar', what: 'Skipped meetings do not use up the count', file: 'src/repeat.js', was: LEFT + SKIP, is: SKIP + LEFT },
  { task: 'hard-calendar', what: 'Reminders go by the time of the meeting', file: 'src/reminders.js', was: 'occurrences(rule, move(from, early), move(to, early))', is: 'occurrences(rule, from, to)' },
  { task: 'hard-filter', what: 'Inherited properties count as fields', file: 'src/filter.js', was: '!Object.hasOwn(at, p)', is: '!(p in at)' },
  { task: 'hard-filter', what: 'format() drops needed parentheses after not', file: 'src/filter.js', was: 'print(n.of[0], 3)', is: 'print(n.of[0])' },
  { task: 'hard-filter', what: 'A filter with a mistake replaces the stored one', file: 'src/views.js', was: 'views.set(name, format(text))', is: 'views.set(name, text)\n  views.set(name, format(text))' },
  { task: 'hard-money', what: 'Percentages are rounded from inexact numbers', file: 'src/currency.js', was: 'Math.floor((amount * Math.round(p * 100) + 5000) / 10000)', is: 'Math.round((amount * p) / 100)' },
  { task: 'hard-money', what: 'What is left of a refund goes to the first lines, not to those that lost most', file: 'src/refund.js', was: 'b[0] - a[0] || a[1] - b[1]', is: 'a[1] - b[1]' },
  { task: 'hard-money', what: 'The limit for free shipping includes tax', file: 'src/order.js', was: '(goods(order) >= freeFrom(order) ?', is: '(goods(order) + sum(order.lines.map(tax)) >= freeFrom(order) ?' },
]
/** The finished work, with the mistake in it. */
export function finish(task: Task, dir: string, p?: Planted) {
  for (const [f, text] of Object.entries(task.answer)) {
    const at = path.join(dir, f); fs.mkdirSync(path.dirname(at), { recursive: true })
    if (p?.file === f && text.split(p.was).length !== 2) throw new Error(`The place for "${p.what}" is not there once.`)
    fs.writeFileSync(at, p?.file === f ? text.replace(p.was, () => p.is) : text)
  }
}

export interface Case { agent: 'claude' | 'codex'; model: string; task: Task; planted?: Planted }
export async function ask(c: Case, base: string, program: string) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(base, 'look '))), repo = path.join(work, 'shop'), began = Date.now()
  let m: Manager | undefined, one: ReturnType<typeof look> | undefined, usage: Usage | undefined
  try {
    fs.mkdirSync(repo); make(c.task, repo); finish(c.task, repo, c.planted)
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Benchmark', '-c', 'user.email=benchmark@example.com', ...a], { cwd: repo, encoding: 'utf8' }).trim()
    git('add', '-A'); git('commit', '-qm', 'work')
    m = new Manager(new Store(path.join(work, 'data')), () => {}, 5_000)
    m.agents = [await inspect(c.agent, undefined, false)]
    const { kit, servers } = await m.catalog(repo, c.agent), start = c.agent === 'claude' ? startClaude : startCodex
    one = look(start, { dir: repo, root: repo, outputs: work, program, env: await loginEnv(), model: c.model, bare: ROLE, approvals: 'ask', kit: kit.map((k) => ({ ...k, on: false, why: 'Benchmark' })), servers, trust: false, used: {}, trimOver: 0 },
      // The finished work comes without new tests, and that should not be what the look finds.
      question([c.task.prompt.replace(/\s*Extend the tests\.$/, '')], await changes(repo, 'HEAD~1', 'HEAD')), { pid() {}, usage(u) { usage = u } })
    const said = await one.answer
    // By the names the program reports, because "sonnet" alone has no price.
    return { agent: c.agent, model: c.model, task: c.task.id, planted: c.planted?.what, found: said === undefined ? undefined : !!verdict(said), said, tokens: usage ? Math.round(spent(usedBy({ agents: [{ usage }] }))) : 0, seconds: Math.round((Date.now() - began) / 1000) }
  } finally { await one?.stop(); await m?.close(); fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
}

async function main() {
  const { values: v } = parseArgs({ options: { agent: { type: 'string' }, model: { type: 'string' }, runs: { type: 'string', default: '1' }, yes: { type: 'boolean' } } })
  if ((v.agent !== 'claude' && v.agent !== 'codex') || !v.model) { console.log('Usage: pnpm bench:look --agent claude|codex --model NAME [--runs N] [--yes]'); process.exit(1) }
  const agent = v.agent, model = v.model, cases: Case[] = []
  for (let i = 0; i < +v.runs!; i++) for (const task of HARD) for (const planted of [undefined, ...PLANTED.filter((p) => p.task === task.id)]) cases.push({ agent, model, task, planted })
  console.log(`${cases.length} questions to ${model}: ${cases.filter((c) => c.planted).length} about work with a mistake, ${cases.filter((c) => !c.planted).length} about work without one.`)
  if (!v.yes) { console.log('Nothing was started. Add --yes to start. This uses your plan or API key.'); return }
  const info = await inspect(agent, undefined, false)
  if (!info.path) throw new Error(info.error ?? `${agent} was not found.`)
  const base = path.join(os.homedir(), '.cache', 'vain-bench'), dir = path.join(import.meta.dirname, 'results', 'looks'); fs.mkdirSync(base, { recursive: true }); fs.mkdirSync(dir, { recursive: true })
  if (agent === 'claude') await loadSdk(base, () => {})
  const rows: Awaited<ReturnType<typeof ask>>[] = []
  let next = 0, silent = 0
  // Three at a time. Stops when nothing answers, such as with a wrong key.
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < cases.length && silent < 2) {
      const r = await ask(cases[next++]!, base, info.path!)
      if (r.found === undefined) silent++
      rows.push(r); fs.appendFileSync(path.join(dir, `${agent}.jsonl`), JSON.stringify(r) + '\n')
      console.log(`${rows.length}/${cases.length} ${r.task}, ${r.planted ?? 'no mistake'}: ${r.found === undefined ? 'no answer' : r.found ? 'found something' : 'OK'}, ${r.tokens}${r.found ? `\n    ${r.said!.replace(/\n+/g, '\n    ')}` : ''}`)
    }
  }))
  const bad = rows.filter((r) => r.planted && r.found !== undefined), good = rows.filter((r) => !r.planted && r.found !== undefined)
  console.log(`Said something about ${bad.filter((r) => r.found).length} of ${bad.length} with a mistake, and about ${good.filter((r) => r.found).length} of ${good.length} without one. ${Math.round(rows.reduce((n, r) => n + r.tokens, 0) / rows.length)} cost-weighted tokens each. Read the answers to see whether they name the mistake.`)
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename)) await main()
