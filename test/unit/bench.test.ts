import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { check, make, SKILLS, solve } from '../../bench/fixture.ts'
import { compare, summary, type Row } from '../../bench/summary.ts'
import { finish, PLANTED } from '../../bench/look.ts'
import { HARD } from '../../bench/hard.ts'
import { LONG, TASKS } from '../../bench/tasks.ts'
import { claudeCatalog } from '../../src/service/catalog.ts'
import { pick } from '../../src/shared/picker.ts'

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vain-bench-')))
afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

test('there are thirty different tasks', () => expect(new Set(TASKS.map((t) => t.id)).size).toBe(30))
describe('every task fails first and passes with its answer', () => {
  test.each([...TASKS, ...LONG, ...HARD].map((t) => [t.id, t] as const))('%s', async (id, t) => {
    const dir = path.join(base, id); fs.mkdirSync(dir); make(t, dir)
    expect(check(t, dir, path.join(base, 'hidden'), 8000).pass).toBe(false)
    solve(t, dir)
    const after = check(t, dir, path.join(base, 'hidden')); expect(after.pass, after.out).toBe(true)
    const own = spawnSync('node', ['scripts/test.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } }); expect(own.status, own.stdout.slice(-3000)).toBe(0)
  }, 120_000)
})
describe('every planted mistake passes the tests in the folder and fails a hidden one', () => {
  test.each(PLANTED.map((p) => [p.what, p] as const))('%s', async (_, p) => {
    const dir = fs.mkdtempSync(path.join(base, 'planted-')), t = HARD.find((x) => x.id === p.task)!; make(t, dir); finish(t, dir, p)
    const own = spawnSync('node', ['scripts/test.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } }); expect(own.status, own.stdout.slice(-2000)).toBe(0)
    expect(check(t, dir, path.join(base, 'hidden planted')).pass).toBe(false)
  }, 120_000)
})
test('no task names a tool it does not need', () => {
  const dir = path.join(base, 'kit'); fs.mkdirSync(dir); make(TASKS[0]!, dir)
  const { kit } = claudeCatalog(dir, { HOME: path.join(base, 'nobody') })
  expect(kit.length).toBe(SKILLS.length + 1)
  for (const t of [...TASKS, ...LONG, ...HARD]) expect(pick(t.prompt, kit).filter((k) => k.on).map((k) => `${t.id}: ${k.name}, ${k.why}`)).toEqual([])
}, 60_000) // Writes and commits 120 skill files, which is slow on Windows.

describe('results', () => {
  const rows = (savings: string, pass: (i: number) => boolean, tokens: number, agent: 'claude' | 'codex' = 'claude'): Row[] => Array.from({ length: 90 }, (_, i) => ({ agent, task: TASKS[i % 30]!.id, run: Math.floor(i / 30) + 1, savings, pass: pass(i), tokens, commit: 'x' }) as Row)
  test('counts passes and tokens', () => {
    const s = summary([...rows('none', (i) => i > 9, 1000), ...rows('trim', (i) => i > 8, 700)])
    expect(s.trim).toMatchObject({ passed: 81, before: 80, of: 90, fewer: 30, ok: true })
  })
  test('compares any number of runs with the same tasks without savings', () => {
    const row = (savings: string, task: string, tokens: number, more: Partial<Row> = {}): Row => ({ agent: 'codex', task, run: 1, savings, pass: true, tokens, ...more })
    expect(compare([row('none', 'a', 1000), row('none', 'b', 3000), row('step', 'a', 400, { level: 'small' }), row('step', 'b', 1600, { level: 'up', pass: false }), row('step', 'c', 9000)])).toEqual(['step: 1 of 2 passed, 2 without. 2k instead of 4k, 50.0% less. 1 moved up, 1 of them from a wrong answer.'])
  })
  test('runs of another version of a saving, or more than three, do not count', () => { const r = rows('trim', () => true, 700); expect(summary([...rows('none', () => true, 1000), ...r.map((x) => ({ ...x, run: x.run + 3 }))]).trim).toBeUndefined() })
  test('longer tasks do not count among the thirty', () => expect(summary([...rows('none', () => true, 1000), ...rows('trim', () => true, 700), { ...rows('trim', () => false, 9)[0]!, task: LONG[0]!.id }]).trim).toMatchObject({ passed: 90, of: 90, fewer: 30 }))
  test('one task fewer is not enough', () => expect(summary([...rows('none', () => true, 1000), ...rows('trim', (i) => i > 0, 10)]).trim!.ok).toBe(false))
  test('an unfinished run gives no result', () => expect(summary([...rows('none', () => true, 1000), ...rows('trim', () => true, 10).slice(1)]).trim).toBeUndefined())
  test('agents are compared with themselves', () => expect(summary([...rows('none', () => true, 1000), ...rows('trim', () => true, 10, 'codex')]).trim).toBeUndefined())
  test('a saving must hold for every agent that was measured', () => expect(summary([...rows('none', () => true, 9), ...rows('trim', () => true, 9), ...rows('none', () => true, 9, 'codex'), ...rows('trim', () => false, 9, 'codex')]).trim!.ok).toBe(false))
})
