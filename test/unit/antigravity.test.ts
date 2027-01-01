// Moments the real program reaches only now and then, played by a small stand-in.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { startAntigravity } from '../../src/service/agents/antigravity.ts'
import type { Host, Run, RunOptions } from '../../src/service/agents/types.ts'
import { until } from '../fakes/world.ts'

let dir: string, run: Run, got: string[], states: string[], ended: unknown[]
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vain acp-')); got = []; states = []; ended = [] })
afterEach(async () => { await run.stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

/** `play` gets every prompt with its number, and the cancels. It answers through `ok`, `no` and `say`. */
function start(play: string) {
  const program = path.join(dir, 'agy.mjs')
  fs.writeFileSync(program, `import readline from 'node:readline'
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const ok = (id, stopReason) => out({ id, result: { stopReason } }), no = (id, message) => out({ id, error: { code: -32603, message } }), say = (text) => out({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: text, content: { type: 'text', text } } } })
let n = 0; const ids = []
const play = ${play}
readline.createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.method === 'session/prompt') { ids.push(m.id); play(++n, m.params.prompt[0].text) } else if (m.method === 'session/cancel') play('cancel'); else if (m.id) out({ id: m.id, result: { sessionId: 's', modes: { currentModeId: 'default' } } }) })`)
  const host = new Proxy({}, { get: (_, k) => (...a: any[]) => { if (k === 'received') got.push(a[0]); if (k === 'state') states.push(a[1]); if (k === 'ended') ended.push(a[0]) } }) as Host
  run = startAntigravity({ dir, program, env: { PATH: process.env.PATH! }, used: {}, kit: [], servers: {} } as unknown as RunOptions, host)
}

it('sends words again that were turned down because the turn was being cancelled', async () => {
  start(`(k, t) => { if (k === 1) say('working'); if (k === 2) no(ids[1], "Can't add this prompt to session s: the running prompt is being cancelled"); if (k === 'cancel') setTimeout(() => ok(ids[0], 'cancelled'), 200); if (k === 3) { say('heard ' + t); ok(ids[2], 'end_turn') } }`)
  run.send('first'); await until(() => got.includes('first'), 'the first words'); run.send('EXTRA'); await new Promise((r) => setTimeout(r, 20)); run.hold('main'); await new Promise((r) => setTimeout(r, 500)); expect(got).toEqual(['first'])
  run.release('main'); await until(() => states.at(-1) === 'done', 'the end'); expect(got).toEqual(['first', 'EXTRA']); expect(ended).toEqual([])
})

it('does not wait forever when the last words on their way are turned down', async () => {
  start(`(k, t) => { if (k === 1) say('working'); if (k === 2) { ok(ids[0], 'end_turn'); setTimeout(() => no(ids[1], "Can't add this prompt to session s: the running prompt is waiting for a permission or question answer"), 50) } if (k === 3) { say('heard ' + t); ok(ids[2], 'end_turn') } }`)
  run.send('first'); await until(() => got.includes('first'), 'the first words'); run.send('EXTRA'); await until(() => states.at(-1) === 'done', 'the end'); expect(got).toEqual(['first', 'EXTRA']); expect(ended).toEqual([])
})
