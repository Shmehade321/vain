import { afterEach, beforeEach, expect, it } from 'vitest'
import { once } from '../../bench/run.ts'
import { ask, PLANTED } from '../../bench/look.ts'
import { HARD } from '../../bench/hard.ts'
import { TASKS } from '../../bench/tasks.ts'
import { inspect, loginEnv } from '../../src/service/find.ts'
import { anthropic, sh, type Fake } from '../fakes/anthropic.ts'
import { env, world, type World } from '../fakes/world.ts'

let w: World, api: Fake
const saved = { ...process.env }, task = TASKS.find((t) => t.id === 'zero')!
beforeEach(async () => {
  w = world('bench'); api = await anthropic(() => ({ text: 'ok' }))
  const e = env(w, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' })
  for (const k of Object.keys(process.env)) delete process.env[k]
  Object.assign(process.env, e); await loginEnv(true)
})
afterEach(() => { api.close(); Object.assign(process.env, saved); w.clean() })
const go = async (savings: string) => once({ agent: 'claude', savings, run: 1, task, minutes: 1 }, w.base, await inspect('claude', undefined, false))
const results = (b: any) => JSON.stringify(b.messages).split('"tool_result"').length - 1
const main = () => api.reqs.filter((r: any) => JSON.stringify(r.messages).includes('A quantity of 0'))
const write = sh(`cat > src/form.js <<'EOF'\n${task.answer['src/form.js']}EOF`)

it('checks a right and a wrong answer', async () => {
  api.script = (b) => (results(b) ? { text: 'done' } : { tools: [write] })
  expect(await go('none')).toMatchObject({ pass: true, savings: 'none', holds: 0, note: undefined, fault: undefined })
  api.script = () => ({ text: 'I did nothing' })
  const r = await go('all'); expect(r).toMatchObject({ pass: false, savings: 'all' }); expect(r.tokens).toBeGreaterThan(0)
}, 60_000)
it('loads the unneeded tools only without savings', async () => {
  await go('none'); const none = JSON.stringify(main().at(-1)); api.reqs.length = 0
  await go('pick'); const some = JSON.stringify(main().at(-1))
  expect(none).toContain('kubernetes-rollout'); expect(none).toContain('tracker'); expect(some).not.toContain('kubernetes-rollout'); expect(some).not.toContain('mcp__tracker')
  expect(some.length).toBeLessThan(none.length)
}, 60_000)
it('takes the suggested way out of a loop', async () => {
  api.script = (b) => (JSON.stringify(b.messages).includes('try a different approach') ? (results(b) > 3 ? { text: 'done' } : { tools: [write] }) : { tools: [sh('echo "Error: broken"; exit 1')] })
  expect(await go('loop')).toMatchObject({ pass: true, holds: 1 })
}, 60_000)
it('starts small, and goes on with the full setting when npm test fails', async () => {
  api.script = (b) => (JSON.stringify(b.messages).includes('it failed') ? (results(b) > 1 ? { text: 'done' } : { tools: [sh(`rm test/bad.test.js; ${write.input.command}`)] }) : results(b) ? { text: 'done' } : { tools: [sh("echo 'throw 1' > test/bad.test.js")] })
  const r = await go('step'); expect(r).toMatchObject({ pass: true, level: 'up', holds: 0, small: false }); expect(main().map((q: any) => q.model)).toEqual(['claude-sonnet-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5-6'])
}, 60_000)
it('keeps what the second look said, and lets the smaller start answer it', async () => {
  api.script = (b) => { const t = JSON.stringify(b.messages); return t.includes('Another agent says') ? { text: 'The total is wrong' } : t.includes('A reviewer who saw only') || results(b) ? { text: 'done' } : { tools: [write] } }
  expect(await go('step')).toMatchObject({ pass: true, level: 'small', said: 'The total is wrong', look: 'Found something' })
}, 60_000)
it('asks the second look about work with and without a planted mistake', async () => {
  api.script = (b) => ({ text: JSON.stringify(b.messages).includes('at <= h.end') ? 'It ends too late' : 'OK' })
  const info = await inspect('claude', undefined, false), stock = HARD.find((t) => t.id === 'hard-stock')!, c = { agent: 'claude' as const, model: 'claude-opus-5-6', task: stock }
  expect(await ask({ ...c, planted: PLANTED[0] }, w.base, info.path!)).toMatchObject({ found: true, said: 'It ends too late' }); expect((await ask(c, w.base, info.path!)).tokens).toBeGreaterThan(100)
  expect(await ask(c, w.base, info.path!)).toMatchObject({ found: false, planted: undefined })
}, 60_000)
it('does not count a run that never had a chance', async () => {
  api.script = () => ({ status: 401 } as never)
  const r = await go('none'); expect(r.fault).toBeTruthy()
}, 60_000)
