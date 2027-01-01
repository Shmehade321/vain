/**
 * Runs the benchmark with the person's own Claude Code or Codex. This uses real tokens.
 *   pnpm bench --agent claude --model <name> --savings none,all --yes
 * Finished runs are kept in bench/results, so a stopped benchmark goes on where it was.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { inspect } from '../src/service/find.ts'
import { Manager } from '../src/service/manager.ts'
import { Store } from '../src/service/store.ts'
import { tokens } from '../src/shared/format.ts'
import { add, rung, spent, usedBy } from '../src/shared/models.ts'
import { pick } from '../src/shared/picker.ts'
import { DEFAULTS, type Savings } from '../src/shared/settings.ts'
import { sessionCode } from '../src/shared/state.ts'
import { HARD } from './hard.ts'
import { check, make, SKILLS } from './fixture.ts'
import { code, compare, read, SAVINGS, summary, type Row } from './summary.ts'
import { LONG, TASKS, type Task } from './tasks.ts'

const HELP = `Usage: pnpm bench --agent claude|codex --model NAME [options]

  --savings LIST   none, all, pick, trim, loop, step. Separate with commas. Default: none,all
                   "step" starts small and moves up when npm test fails. Name another start like this: "step=sonnet low"
                   "nolook" and "nolook=sonnet low" do the same without the second look at the changes
  --runs N         how often each task is run. Default: 3
  --tasks LIST     only these tasks. "long" means the four longer ones and "hard" the four harder
                   ones. Neither is part of the thirty
  --max N          stop after N cost-weighted tokens in this go. Default: 3000000
  --limit N        stop once N percent of a plan's 5-hour limit are used, by anything. Codex only
  --minutes N      give up on a task after N minutes. Default: 15
  --yes            start. Without it, only the plan is shown

Agents run commands without asking you, in temporary folders but on this computer.
Use a computer or container where that is fine.`

export function savingsFor(name: string): Savings {
  const [kind, from] = name.split('='), start = kind === 'step' || kind === 'nolook'
  if (from !== undefined && !(start && rung(from))) throw new Error('Name a model or an effort after "step=" or "nolook=".')
  if (!start && name !== 'none' && name !== 'all' && !SAVINGS.includes(name)) throw new Error(`There is no saving called "${name}".`)
  const on = (k: string) => name === 'all' || name === k || (start && k === 'step')
  // Suggesting a new conversation needs a person to accept it, so it never happens here.
  return { pick: on('pick'), trim: on('trim'), loop: on('loop'), handover: false, step: on('step') }
}
/** Which hidden checks failed, so that a failure can be understood later. */
export const missed = (out: string) => out.split('\n').filter((l) => /^\s*(✖|not ok|\w*Error\b|[+-] )/.test(l)).slice(0, 12).join('\n').slice(0, 1_500) || out.slice(-600)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Does what a person who always takes the first suggestion would do. */
export async function attend(m: Manager, id: string, deadline: number): Promise<{ note?: string; holds: number; /** The files when the session moved up. */ before?: string }> {
  let holds = 0, before: string | undefined
  for (;;) {
    const s = m.store.sessions.get(id)!, code = sessionCode(s)
    if (s.level?.up) before ??= s.snapshot.commit
    if (Date.now() > deadline) { await m.stopAgent(id, 'main'); return { holds, before, note: 'Ran out of time' } }
    for (const a of s.asks) m.answer(id, a.id, a.kind === 'question' ? 'deny' : 'allow', a.kind === 'question' ? 'Nobody is here to answer. Decide yourself and go on.' : undefined)
    for (const a of s.agents) if (a.stop && a.code === 'held') {
      if (++holds > 5) { await m.stopAgent(id, 'main'); return { holds, before, note: `Held six times. Last: ${a.stop.head}` } }
      await m.resolve(id, a.id, 'redirect', a.stop.draft ?? 'Try a different approach.')
    }
    if (code === 'failed') return { holds, before, note: s.agents.find((a) => a.stop)!.stop!.head }
    if (code === 'ready' || code === 'stopped') return { holds, before }
    await wait(150)
  }
}

export interface Plan { agent: 'claude' | 'codex'; model?: string; savings: string; run: number; task: Task; minutes: number }
/** One task from an empty folder to a checked answer. */
export async function once(p: Plan, base: string, info: Awaited<ReturnType<typeof inspect>>): Promise<Row & { fault?: string; /** Percent of the plan's limit in use. */ plan?: number }> {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(base, 'run '))), repo = path.join(work, 'shop'), began = Date.now()
  fs.mkdirSync(repo); make(p.task, repo)
  const m = new Manager(new Store(path.join(work, 'data')), () => {}, 5_000)
  try {
    m.agents = [info]; m.settings = { ...DEFAULTS, savings: savingsFor(p.savings), look: !p.savings.startsWith('nolook'), starts: p.savings.includes('=') ? { [p.agent]: p.savings.split('=')[1]! } : {} }
    // The person's own skills and servers are off in every run. Only the benchmark's own set differs.
    const mine = new Set([...SKILLS.map((n) => `skill:${n}`), 'tracker'])
    const isOurs = (k: { id: string; name: string; kind: string }) => mine.has(k.kind === 'mcp' ? k.name : k.id)
    const kit = (await m.catalog(repo, p.agent)).kit
    const ours = pick(p.task.prompt, kit.filter(isOurs).map((k) => ({ ...k, untrusted: undefined })), {}, {}, savingsFor(p.savings).pick)
    const { id } = await m.create({ repo, prompt: p.task.prompt, agent: p.agent, model: p.model, approvals: 'ask', setup: { copy: [], command: '' }, check: 'npm test', kit: [...ours, ...kit.filter((k) => !isOurs(k)).map((k) => ({ ...k, on: false, why: 'Benchmark' }))], remember: {} })
    const { note, holds, before } = await attend(m, id, began + p.minutes * 60_000)
    const s = m.store.sessions.get(id)!, r = check(p.task, s.dir, path.join(work, 'hidden')), cause = s.agents[0]!.stop?.cause
    // Whether moving up was needed: the hidden tests on the files as the cheaper part left them.
    let small: boolean | undefined
    if (before) { const then = path.join(work, 'before'); fs.mkdirSync(then); execFileSync('git', ['--work-tree', then, 'checkout', before, '--', '.'], { cwd: repo, env: { ...process.env, GIT_INDEX_FILE: path.join(work, 'before-index') }, stdio: 'pipe' }); small = check(p.task, then, path.join(work, 'hidden before')).pass }
    return { agent: p.agent, model: p.model, version: info.version, task: p.task.id, run: p.run, savings: p.savings, pass: r.pass, tokens: Math.round(spent(usedBy(s))), usage: Object.values(usedBy(s)).reduce((n, u) => add(n, u)), by: usedBy(s), why: r.pass ? undefined : missed(r.out), small, said: s.agents.find((a) => a.name === 'Second look')?.items.at(-1)?.text.slice(0, 1_500), look: s.agents.find((a) => a.name === 'Second look')?.now, level: s.level && (s.level.up ? 'up' : 'small'), seconds: Math.round((Date.now() - began) / 1000), holds, note, fault: cause && ['signedout', 'limit', 'network', 'start'].includes(cause) ? note : undefined, plan: m.limits.find((l) => l.agent === p.agent)?.percent }
  } finally { await m.close(); await wait(200); fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
}

async function main() {
  const { values: v } = parseArgs({ options: { agent: { type: 'string' }, model: { type: 'string' }, savings: { type: 'string', default: 'none,all' }, runs: { type: 'string', default: '3' }, tasks: { type: 'string' }, max: { type: 'string', default: '3000000' }, limit: { type: 'string' }, minutes: { type: 'string', default: '15' }, yes: { type: 'boolean' }, help: { type: 'boolean' } } })
  if (v.help || (v.agent !== 'claude' && v.agent !== 'codex')) { console.log(HELP); process.exit(v.help ? 0 : 1) }
  const agent = v.agent, names = v.savings!.split(','), chosen = v.tasks?.split(',').flatMap((t) => (t === 'long' ? LONG.map((x) => x.id) : t === 'hard' ? HARD.map((x) => x.id) : [t])), all = [...TASKS, ...LONG, ...HARD], dir = path.join(import.meta.dirname, 'results')
  names.forEach(savingsFor)
  const unknown = chosen?.filter((t) => !all.some((x) => x.id === t)); if (unknown?.length) throw new Error(`There is no task called ${unknown.join(', ')}.`)
  const now = code(), have = new Set(read(dir).filter((r) => r.agent === agent && r.model === v.model && r.code === now).map((r) => `${r.task} ${r.run} ${r.savings}`))
  // Settings take turns, so a slow hour or a changed model affects all of them alike. The order rotates, because a
  // later run can profit from what an earlier one left in the provider's prompt cache.
  const plans: Plan[] = []
  for (let run = 1; run <= +v.runs!; run++) for (const [n, task] of all.entries()) for (const savings of names.map((_, i) => names[(i + n + run) % names.length]!)) if ((chosen ? chosen.includes(task.id) : TASKS.includes(task)) && !have.has(`${task.id} ${run} ${savings}`)) plans.push({ agent, model: v.model, savings, run, task, minutes: +v.minutes! })
  console.log(`${plans.length} runs to do with ${agent}${v.model ? ` and ${v.model}` : ''}, ${have.size} already done. Stops after ${tokens(+v.max!)} cost-weighted tokens.`)
  if (!v.yes) { console.log('Nothing was started. Add --yes to start. This uses your plan or API key.'); return }
  const info = await inspect(agent, undefined, false)
  if (!info.found) throw new Error(info.error ?? `${agent} was not found.`)
  const base = path.join(os.homedir(), '.cache', 'vain-bench'); fs.mkdirSync(base, { recursive: true }); fs.mkdirSync(dir, { recursive: true })
  if (v.limit && agent !== 'codex') throw new Error('Only Codex says how much of the limit is used.')
  const file = path.join(dir, `${agent}-${(v.model ?? 'default').replace(/[^\w.-]/g, '-')}.jsonl`)
  let sum = 0
  for (const [i, p] of plans.entries()) {
    const { fault, plan, ...row } = await once(p, base, info)
    sum += row.tokens
    console.log(`${i + 1}/${plans.length} ${p.task.id} #${p.run} ${p.savings}: ${row.pass ? 'pass' : 'FAIL'}, ${tokens(row.tokens)}${row.level === 'up' ? `, moved up from ${row.small ? 'a right' : 'a wrong'} answer` : ''}${row.look ? `, second look: ${row.look.toLowerCase()}` : ''}${plan === undefined ? '' : `, limit ${plan}% used`}${row.note ? `, ${row.note}` : ''}`)
    // A run the agent never had a fair chance at says nothing about vain, so it is not kept.
    if (fault) { console.log(`Stopped: ${fault}. Start the same command again to go on.`); process.exitCode = 1; break }
    fs.appendFileSync(file, JSON.stringify({ ...row, code: now }) + '\n')
    if (v.limit && plan === undefined) { console.log('Stopped: Codex did not say how much of the limit is used.'); break }
    if (v.limit && plan! >= +v.limit) { console.log(`Stopped: ${plan}% of the limit is used.`); break }
    if (sum >= +v.max!) { console.log(`Stopped at ${tokens(sum)} cost-weighted tokens. Start the same command again to go on.`); break }
  }
  for (const l of compare(read(dir).filter((r) => r.code === now && r.agent === agent && r.model === v.model))) console.log(l)
  for (const [k, s] of Object.entries(summary(read(dir).filter((r) => r.code === now)))) console.log(`${k}: ${s.passed} of ${s.of} passed, ${s.before} without. ${s.fewer}% fewer tokens.`)
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename)) await main()
