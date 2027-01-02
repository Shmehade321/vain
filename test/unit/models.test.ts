import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { failed, inconclusive } from '../../src/service/step.ts'
import { suggestCheck } from '../../src/service/setup.ts'
import { dollars, rung, rungName, smaller, spent, usedBy, weighted } from '../../src/shared/models.ts'
import type { SessionState } from '../../src/shared/state.ts'

const u = (input = 0, cacheWrite = 0, cacheRead = 0, output = 0) => ({ input, cacheWrite, cacheRead, output })
test('weighs tokens by the price of each model', () => {
  expect(weighted(u(100, 100, 100, 100), 'claude-opus-5-6')).toBeCloseTo(100 + 125 + 5 + 500); expect(weighted(u(100, 0, 0, 100), 'claude-sonnet-5-6')).toBeCloseTo(300)
  expect(weighted(u(100, 0, 100, 100), 'gpt-6.3-astra')).toBeCloseTo(605); expect(weighted(u(100, 0, 100, 100), 'gpt-6.2-sol')).toBeCloseTo(605 / 4)
  expect(weighted(u(100, 100, 100, 100), 'something-new')).toBeCloseTo(735)
})
test('adds up a session by model, with the program\'s own count first', () => {
  const s = (...usage: object[]) => ({ agents: usage.map((x) => ({ usage: { context: 0, ...u(5), ...x } })) }) as unknown as SessionState
  expect(usedBy(s({ by: { a: u(1) } }, { by: { a: u(2), b: u(3) } }, {}))).toEqual({ a: u(3), b: u(3), '': u(5) })
  expect(usedBy(s({ exactBy: { a: u(10) }, since: { a: u(1), b: u(2) } }, { by: { c: u(9) } }))).toEqual({ a: u(11), b: u(2) }); expect(spent({ x: u(1), y: u(2) })).toBe(3)
  expect(dollars(s({ cost: 0.11 }, {}, { cost: 0.05 }))).toBeCloseTo(0.16); expect(dollars(s({}, {}))).toBe(0)
})
test('reads and names where to start', () => {
  expect(rung('sonnet low')).toEqual({ model: 'sonnet', effort: 'low' }); expect(rung(' low ')).toEqual({ effort: 'low' }); expect(rung('gpt-6.2-sol')).toEqual({ model: 'gpt-6.2-sol' }); expect(rung('  ')).toBeUndefined()
  expect(rungName({ effort: 'low' })).toBe('the usual model at low effort'); expect(smaller('codex', 'gpt-6.3-astra')).toEqual({ model: 'gpt-6.1-terra' }); expect(smaller('codex', 'gpt-6.2-sol')).toBeUndefined(); expect(smaller('antigravity', 'x')).toBeUndefined()
  expect(smaller('claude', 'claude-opus-5-6')).toEqual({ model: 'claude-sonnet-5-6', effort: 'medium' }); expect(smaller('claude', 'sonnet')).toEqual({ effort: 'low' }); expect(smaller('claude', '')).toEqual({ effort: 'low' })
  expect(smaller('claude', 'opus')).toEqual({ model: 'claude-sonnet-5-6', effort: 'medium' }); expect(smaller('claude', 'us.anthropic.claude-opus-5-6')).toEqual({ effort: 'low' })
})
test('sends only the end of a failed check, and knows when a check says nothing', () => {
  const t = failed('npm test', Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n')); expect(t).toContain('line 4999'); expect(t).not.toContain('line 4900\n'); expect(t.length).toBeLessThan(4600)
  const r = (code: number | null, signal: string | null = null) => inconclusive({ code, signal, out: '', err: '' }); expect([r(1), r(127), r(null, 'SIGKILL')]).toEqual([false, true, true])
})
test('suggests how to test a repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vain-check-')), put = (f: string, t: string) => fs.writeFileSync(path.join(dir, f), t)
  expect(suggestCheck(dir)).toBe(''); put('go.mod', ''); expect(suggestCheck(dir)).toBe('go test ./...')
  put('package.json', JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } })); expect(suggestCheck(dir)).toBe('go test ./...')
  put('package.json', JSON.stringify({ scripts: { test: 'vitest' } })); expect(suggestCheck(dir)).toBe('npm test'); put('pnpm-lock.yaml', ''); expect(suggestCheck(dir)).toBe('pnpm test')
  fs.rmSync(dir, { recursive: true })
})
