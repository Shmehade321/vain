import { describe, expect, test } from 'vitest'
import { explain } from '../../src/service/causes.ts'
import { Detector, signature } from '../../src/service/detector.ts'
import { launched } from '../../src/service/manager.ts'
import { firstAgent, pick, type Choice } from '../../src/shared/picker.ts'
import { plain, reveal } from '../../src/shared/format.ts'
import { clean, DEFAULTS } from '../../src/shared/settings.ts'

describe('loop detection', () => {
  const fail = (ms: number, tmp: string) => `\x1b[31mFAIL\x1b[0m checkout.spec.ts:42 (${ms}ms)\n  TimeoutError: waiting for #pay at 0x7f${ms}\n  log: /tmp/${tmp}/out.log not found`
  test('times, addresses and temporary paths do not matter', () => { expect(signature(fail(812, 'a1'))).toBe(signature(fail(9044, 'zz'))) })
  test('a different line or message does', () => { expect(signature('Error at a.ts:42')).not.toBe(signature('Error at a.ts:43')); expect(signature('Error: x')).not.toBe(signature('Error: y')) })
  test('three in a row, even with edits between', () => {
    const d = new Detector(3, 1e9)
    expect(d.failed('a', 'pnpm test', fail(1, 'x'))).toBeNull(); d.saw('a', 'f:1', 'Wait 15 s'); expect(d.failed('a', 'pnpm  test', fail(2, 'y'))).toBeNull()
    expect(d.failed('b', 'pnpm test', fail(3, 'y'))).toBeNull()
    expect(d.failed('a', 'pnpm test', fail(3, 'z'))).toMatchObject([{ command: 'pnpm test' }, { after: 'Wait 15 s' }, {}])
  })
  test('a pass or a new error starts over', () => {
    const d = new Detector(2, 1e9); d.failed('a', 't', 'Error 1'); d.passed('a', 't'); expect(d.failed('a', 't', 'Error 1')).toBeNull()
    expect(d.failed('a', 't', 'Error: other')).toBeNull(); expect(d.failed('a', 't', 'Error: other')).not.toBeNull()
  })
  test('an unrelated pass does not hide a loop', () => { const d = new Detector(2, 1e9); d.failed('a', 't', 'Error'); d.passed('a', 'ls'); expect(d.failed('a', 't', 'Error')).not.toBeNull() })
  test('the token limit resets on progress', () => {
    const d = new Detector(3, 100), u = { input: 60, cacheWrite: 0, cacheRead: 0, output: 0 }
    expect(d.used('a', u)).toBe(false); d.saw('a', 'read:x'); expect(d.used('a', u)).toBe(false); d.saw('a', 'read:x'); expect(d.used('a', u)).toBe(true)
  })
})

describe('causes', () => {
  const e = (x: object) => explain({ agent: 'claude', stderr: '', ...x })
  test.each([
    [{ stderr: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', code: 134 }, 'memory'],
    [{ signal: 'SIGKILL', memory: { free: 1e8, total: 16e9 } }, 'memory'],
    [{ signal: 'SIGKILL', memory: { free: 8e9, total: 16e9 } }, 'killed'],
    [{ code: 137 }, 'killed'],
    [{ reported: { kind: 'authentication_failed', message: 'x' } }, 'signedout'],
    [{ reported: { message: 'no', status: 401 } }, 'signedout'],
    [{ reported: { kind: 'rate_limit', message: 'x' } }, 'limit'],
    [{ reported: { message: 'Overloaded', status: 529 } }, 'network'],
    [{ stderr: 'connect ECONNREFUSED 1.1.1.1:443' }, 'network'],
    [{ code: 1, stderr: 'Something odd' }, 'exited'],
    [{}, 'unknown'],
  ])('%j is %s', (x, cause) => { const s = e(x); expect(s.cause).toBe(cause); expect(s.actions.length).toBeGreaterThan(0); expect(s.head).toContain('Claude') })
  test('admits when it does not know', () => { expect(e({}).text).toContain('cannot say why') })
  test('a reported reason beats words in the message', () => { expect(e({ reported: { kind: 'invalid_request', message: 'bad quota field' }, code: 1 }).cause).toBe('exited') })
})

describe('choosing tools', () => {
  test('starts with Claude Code unless it is known to be missing', () => {
    const a = (kind: 'claude' | 'codex' | 'antigravity', found = true) => ({ kind, found })
    expect(firstAgent([])).toBe('claude'); expect(firstAgent([a('antigravity')])).toBe('claude'); expect(firstAgent([a('claude'), a('codex')])).toBe('claude')
    expect(firstAgent([a('claude', false), a('codex', false), a('antigravity')])).toBe('antigravity'); expect(firstAgent([a('claude', false)])).toBe('claude')
  })
  const kit: Choice[] = [['playwright', 'Browser automation'], ['postgres', 'Query things'], ['figma', ''], ['release-notes', 'Write a changelog for a version'], ['invoice-pdf', 'Render customer invoice documents as PDF']].map(([name, desc]) => ({ id: 'x:' + name, kind: 'skill', name: name!, desc: desc! }))
  const on = (t: string, r = {}, n = {}) => pick(t, kit, r, n).filter((k) => k.on).map((k) => k.name)
  test('matches the task', () => {
    expect(on('fix the flaky checkout test')).toEqual(['playwright']); expect(on('Add a column to orders')).toEqual(['postgres'])
    expect(on('ship the new release')).toEqual(['release-notes']); expect(on('render the customer header')).toEqual(['invoice-pdf']); expect(on('rename a variable')).toEqual([])
  })
  test('common words do not load what has little to do with the task', () => {
    const more: Choice[] = [['legal:compliance-check', 'Check a plan against the rules'], ['legal:vendor-check', 'Check agreements and test terms'], ['chrome-devtools', 'Drive a page']].map(([name, desc]) => ({ id: 'y:' + name, kind: 'skill', name: name!, desc: desc! }))
    const names = (t: string) => pick(t, [...kit, ...more]).filter((k) => k.on).map((k) => k.name)
    expect(names('Fix the total in cart.js, then run npm test to check it')).toEqual([]); expect(names('run a compliance check')).toEqual(['legal:compliance-check']); expect(names('take a screenshot in the browser')).toEqual(['playwright', 'chrome-devtools'])
  })
  test('the name of a plugin alone brings all its skills, also when one of them repeats it', () => {
    const kit: Choice[] = ['chisle:chisle-audit', 'chisle:vendor-check'].map((name) => ({ id: 'z:' + name, kind: 'skill', name, desc: '' }))
    const on = (task: string) => pick(task, kit).filter((k) => k.on).map((k) => k.name)
    expect(on('Use chisle')).toEqual(['chisle:chisle-audit', 'chisle:vendor-check'])
    expect(on('Use chisle to audit this')).toEqual(['chisle:chisle-audit'])
  })
  test('one skill of a plugin does not bring the others', () => {
    const more: Choice[] = [['superpowers:systematic-debugging', 'Use when a test fails'], ['superpowers:brainstorming', 'Use before creative work'], ['chisle:chisle-audit', 'Audit a comment or line in src'], ['docs', 'Write a doc, comment or guide in npm projects']].map(([name, desc]) => ({ id: 'z:' + name, kind: 'skill', name: name!, desc: desc! }))
    const names = (t: string) => pick(t, more).filter((k) => k.on).map((k) => k.name)
    expect(names('Use superpowers:systematic-debugging on the cart')).toEqual(['superpowers:systematic-debugging']); expect(names('Use superpowers for the cart')).toEqual(['superpowers:systematic-debugging', 'superpowers:brainstorming'])
    expect(names('Add the comment "// checked" as the last line of src/cart.js, then run npm test')).toEqual([]); expect(names('update the docs')).toEqual(['docs'])
  })
  test('whole words only', () => { expect(on('enter the contest')).toEqual([]) })
  test('one weak word in a description is not enough', () => { expect(on('customer page title typo').includes('invoice-pdf')).toBe(false) })
  test('the person wins', () => {
    expect(on('x', { 'x:figma': true })).toEqual(['figma']); expect(on('figma design', { 'x:figma': false })).toEqual([]); expect(on('figma', { 'x:figma': false }, { 'x:figma': true })).toEqual(['figma'])
  })
  test('says why', () => { expect(pick('Flaky tests', kit)[0]!.why).toBe('You wrote “Flaky”'); expect(pick('', kit)[0]!.why).toContain('Left out') })
  test('is quick enough for every key press', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ ...kit[i % 5]!, id: String(i) })); const t = performance.now(); pick('fix the flaky checkout test '.repeat(40), many); expect(performance.now() - t).toBeLessThan(50)
  })
})

test('terminal codes are removed and hidden characters shown', () => {
  expect(plain('\x1b[31mred\x1b[0m \x1b]8;;http://x\x07link\x1b]8;;\x07\r\n10%\r50%\r100%\ndone\x07')).toBe('red link\n100%\ndone')
  expect(reveal('rm \u202ex')).toBe('rm [U+202E]x')
})
test('settings survive anything', () => {
  for (const x of [null, 5, 'a', [], { loopCount: 'x', savings: 3, recents: 7 }]) expect(clean(x)).toEqual(DEFAULTS)
  expect(clean({ loopCount: 0, budget: 1e99, savings: { trim: true } })).toMatchObject({ loopCount: 2, budget: 10_000_000, savings: { trim: true, pick: false, loop: true } })
})
test('a tool server is known by what the list of programs shows', () => {
  expect(launched('Yours: npx -y @playwright/mcp@latest --port 1')).toBe('@playwright/mcp@latest --port 1'); expect(launched('npx.cmd some-server')).toBe('some-server'); expect(launched('node /x/npx-thing.js')).toBe('node /x/npx-thing.js')
  expect(launched('C:\\tools\\npx.cmd --yes srv')).toBe('srv'); expect(launched('/usr/bin/uvx git')).toBe('/usr/bin/uvx git')
})
