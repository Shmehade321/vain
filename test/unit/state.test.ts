import { expect, test } from 'vitest'
import type { Body, Created, Stop, VainEvent } from '../../src/shared/events.ts'
import { alive, group, reduce, sessionCode, statusLine, type SessionState } from '../../src/shared/state.ts'

const created: Created = { id: 's', title: 'T', repo: '/r', repoName: 'r', dir: '/w', branch: 'vain/t', base: 'abc', baseBranch: 'main', agent: 'claude', approvals: 'ask', kit: [], prompt: 'go' }
const loop: Stop = { cause: 'loop', head: 'Same failure 3 times', text: '', proof: [], actions: ['continue'] }
const freeze = <T>(x: T): T => { if (x && typeof x === 'object') { Object.values(x).forEach(freeze); Object.freeze(x) } return x }
function play(...bodies: Body[]): SessionState {
  let s: SessionState | undefined
  ;[{ type: 'created', schema: 1, ...created } as Body, ...bodies].forEach((b, i) => { s = freeze(reduce(s, { ...b, seq: i + 1, t: i * 1000 } as VainEvent)) })
  return s!
}
const sub = (id: string): Body => ({ type: 'agent', id, name: 'Sub ' + id, parent: 'main' })
const g = (s: SessionState) => group(sessionCode(s))

test('one held subagent needs the person while others work', () => {
  const s = play(sub('a'), sub('b'), { type: 'stop', agent: 'a', stop: loop })
  expect(g(s)).toBe('needs'); expect(statusLine(s)).toBe('Sub a: same failure 3 times')
  expect(s.agents.find((a) => a.id === 'b')!.code).toBe('work'); expect(alive(s)).toBe(true)
})
test('clearing the stop returns it to working', () => {
  const s = play(sub('a'), { type: 'stop', agent: 'a', stop: loop }, { type: 'cleared', agent: 'a', how: 'Continuing' })
  expect(g(s)).toBe('working'); expect(s.agents[1]!.stop).toBeUndefined()
})
test('not ready while a subagent still runs', () => {
  const s = play(sub('a'), { type: 'agentState', agent: 'main', code: 'done' })
  expect(sessionCode(s)).toBe('work')
  expect(sessionCode(reduce(s, { type: 'agentState', agent: 'a', code: 'done', seq: 9, t: 9 }))).toBe('ready')
})
test('a question needs the person until it is answered', () => {
  const ask: Body = { type: 'ask', ask: { id: 'q', agent: 'main', kind: 'command', title: 'Run rm', body: 'rm x', canAlways: true } }
  expect(g(play(ask))).toBe('needs'); expect(g(play(ask, { type: 'answered', id: 'q', answer: 'allow' }))).toBe('working')
})
test('a crash of the main agent keeps its reason', () => {
  const s = play({ type: 'stop', agent: 'main', stop: { ...loop, cause: 'memory', head: 'Claude Code ran out of memory' } })
  expect(sessionCode(s)).toBe('failed'); expect(alive(s)).toBe(false); expect(statusLine(s)).toBe('Claude Code ran out of memory')
})
test('updates for unknown steps and agents are ignored', () => {
  const s = play({ type: 'itemDone', agent: 'main', id: 'nope', patch: { ok: true } }, { type: 'now', agent: 'ghost', now: 'x' })
  expect(s.agents).toHaveLength(1); expect(s.agents[0]!.items).toEqual([])
})
test('steps keep their start time and gain an end', () => {
  const s = play({ type: 'item', agent: 'main', item: { id: 'i', kind: 'tool', verb: 'Ran', text: 'ls', cat: 'out' } }, { type: 'itemDone', agent: 'main', id: 'i', patch: { ok: true, sent: 5 } })
  expect(s.agents[0]!.items[0]).toMatchObject({ t: 1000, end: 2000, ok: true, sent: 5 })
})
test('stopping a held agent leaves only its undo, until the files are put back or committed', () => {
  const stop = { cause: 'loop', head: 'Loop', text: 'x', proof: [{ a: '1', b: '2' }], actions: ['redirect', 'continue', 'undo'] } as const
  const held = play({ type: 'edit', agent: 'main', edit: { path: 'a', before: null, after: 'x' } }, { type: 'stop', agent: 'main', stop: { ...stop, proof: [...stop.proof], actions: [...stop.actions] } }, { type: 'agentState', agent: 'main', code: 'stopped' })
  expect(held.agents[0]!.stop).toMatchObject({ head: 'Stopped', actions: ['undo'] })
  for (const e of [{ type: 'undone', agent: 'main' }, { type: 'committed', commit: 'c' }] as const) expect(reduce(held, { ...e, seq: 9, t: 9 }).agents[0]!.stop).toBeUndefined()
  expect(play({ type: 'stop', agent: 'main', stop: { ...stop, proof: [], actions: ['redirect', 'continue'] } }, { type: 'agentState', agent: 'main', code: 'stopped' }).agents[0]!.stop).toBeUndefined()
})
