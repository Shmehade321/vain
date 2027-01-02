import { expect, test } from 'vitest'
import type { Item } from '../../src/shared/events.ts'
import { verbOf, lines, runs, summary } from '../../src/shared/view.ts'

let n = 0
const step = (verb: string, more: Partial<Item> = {}): Item => ({ id: String(++n), kind: 'tool', t: 0, end: 1, verb, text: 'x', cat: 'files', ...more })
const say = (): Item => ({ id: String(++n), kind: 'say', t: 0, text: 'Hello', cat: 'chat' })

test('a run of steps is told in one line', () => {
  expect(summary([step('Read'), step('Read'), step('Ran'), step('Edited')])).toBe('Read 2 files, made 1 edit, ran 1 command')
  expect(summary([step('Searched for'), step('Searched for'), step('Used github')])).toBe('Searched 2 times, took 1 other step')
  expect(summary([step('Loaded skill'), step('Used github')])).toBe('Took 2 steps')
})

test('runs keep messages, running steps, lone steps and subagents apart', () => {
  const live = step('Ran', { end: undefined }), lone = step('Read'), shape = (l: Item[]) => runs(l).map((r) => (Array.isArray(r) ? r.length : r.kind))
  expect(shape([say(), step('Read'), step('Ran'), live])).toEqual(['say', 2, 'tool'])
  expect(shape([say(), lone, say()])).toEqual(['say', 'tool', 'say'])
  expect(shape([step('Read'), step('Started subagent'), step('Started subagent', { end: undefined }), step('Read'), step('Ran')])).toEqual(['tool', 2, 2])
  expect(shape([step('Read'), step('Ran', { blocked: true }), step('Read'), step('Ran')])).toEqual(['tool', 'tool', 2])
  expect(shape([step('Started subagent')])).toEqual([1])
})

test('a step that was not carried out does not claim to be', () => {
  expect([step('Wrote', { refused: true }), step('Ran', { blocked: true }), step('Edited', { unrun: true }), step('Wrote')].map((i) => verbOf(i))).toEqual(['Did not write', 'Did not run', 'Did not edit', 'Wrote'])
  expect(verbOf(step('Edited', { end: undefined }), true)).toBe('Wants to edit')
  expect(runs([step('Read'), step('Wrote', { refused: true }), step('Read')])).toHaveLength(3)
})

test('lines of a patch get the number they have in the file', () => {
  expect(lines('@@ -12,3 +12,4 @@ f()\n a\n-b\n+c\n+d\n e\n').map((l) => [l.kind, l.n || l.text])).toEqual([['at', '⋯ f()'], ['', 12], ['minus', 13], ['plus', 13], ['plus', 14], ['', 15]])
  expect(lines('@@ -1 +0,0 @@\n-gone\n\\ No newline at end of file').map((l) => [l.kind, l.n])).toEqual([['minus', 1], ['at', '']])
})
