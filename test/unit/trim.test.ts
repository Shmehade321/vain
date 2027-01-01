import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { cases } from '../../trimmer/cases.ts'
import { bloodTrimmer, mayTrim, trim, trimText } from '../../src/service/trim.ts'

const blood = bloodTrimmer()
const big = (extra = '') => Array.from({ length: 5000 }, (_, i) => `row ${i} ${'.'.repeat(10)}`).join('\n') + extra

describe('trimText', () => {
  test('keeps the start, the end and a count', () => {
    const t = trimText(cases.long!)
    expect(t).toContain('line 19\n[... 440 lines left out ...]\nline 460\n')
  })
  test('keeps an error with two lines each side', () => {
    expect(trimText(cases['an error in the middle']!)).toContain('ok 148\nok 149\n  TypeError: x is not a function\nok 151\nok 152\n[...')
  })
  test('never splits a character', () => { expect(trimText(cases['a huge line of wide characters']!)).not.toContain('\ufffd') })
})

describe.skipIf(!blood)('the Blood program gives the same answer', () => {
  for (const [name, text] of Object.entries(cases)) test(name, () => {
    const r = spawnSync(blood!, [], { input: text })
    expect(r.status).toBe(0)
    expect(r.stdout.toString()).toBe(text === '' ? '' : trimText(text))
  })
})

describe('trim', () => {
  test('leaves short output alone', async () => { expect(await trim('ok', 8000, '/x')).toEqual({ text: 'ok', trimmed: false }) })
  test('names the saved file', async () => {
    const r = await trim(big(), 8000, '/data/out put.txt')
    expect(r.trimmed).toBe(true); expect(r.text).toContain('/data/out put.txt'); expect(r.text.length).toBeLessThan(3000)
  })
  const win = process.platform === 'win32'
  test.each([['missing', '/nope/x'], ...(win ? [] : [['failing', 'false'], ['silent', 'true']])])('a %s trimmer falls back', async (_n, bin) => {
    const r = await trim(big('\nerror: last'), 8000, '/x', bin)
    expect(r.trimmed).toBe(true); expect(r.text).toContain('error: last')
  })
  test.skipIf(win)('a hanging trimmer is given up on', async () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vain-hang-')), 'hang.sh'); fs.writeFileSync(f, '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
    const t = Date.now(); const r = await trim(big(), 8000, '/x', f)
    expect(r.trimmed).toBe(true); expect(Date.now() - t).toBeLessThan(5000)
  }, 10_000)
  test('output that would barely shrink is left alone', async () => {
    const all = Array.from({ length: 100 }, (_, i) => `error ${i} ${'y'.repeat(100)}`).join('\n')
    expect(await trim(all, 8000, '/x')).toEqual({ text: all, trimmed: false })
  })
})

test('commands that show files are never trimmed', () => {
  for (const c of ['cat src/a.ts', 'cd web && cat a', 'sed -n 1,900p a', 'git diff', 'git --no-pager show HEAD', 'git -C x diff']) expect(mayTrim(c), c).toBe(false)
  for (const c of ['pnpm test', 'git log', 'npm run cat', 'grep -rn x .']) expect(mayTrim(c), c).toBe(true)
})
