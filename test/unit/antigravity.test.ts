// Moments the real program reaches only now and then, played by a small stand-in.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { askAlways, startAntigravity } from '../../src/service/agents/antigravity.ts'
import type { Host, Run, RunOptions } from '../../src/service/agents/types.ts'
import { until } from '../fakes/world.ts'

let dir: string, run: Run, got: string[], states: string[], ended: unknown[], results: string[]
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vain acp-')); got = []; states = []; ended = []; results = [] })
afterEach(async () => { await run.stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

/** `play` gets every prompt with its number, and the cancels. It answers through `ok`, `no` and `say`. */
function start(play: string) {
  const program = path.join(dir, 'agy.mjs')
  fs.writeFileSync(program, `import readline from 'node:readline'
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const ok = (id, stopReason) => out({ id, result: { stopReason } }), no = (id, message) => out({ id, error: { code: -32603, message } }), say = (text) => out({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: text, content: { type: 'text', text } } } }), step = (id, status, more = {}) => out({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: id, name: 'run_command', kind: 'execute', status, rawInput: { CommandLine: 'do ' + id }, ...more } } })
let n = 0; const ids = []
const play = ${play}
readline.createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.method === 'session/prompt') { ids.push(m.id); play(++n, m.params.prompt[0].text) } else if (m.method === 'session/cancel') play('cancel'); else if (m.id) out({ id: m.id, result: { sessionId: 's', modes: { currentModeId: 'default' } } }) })`)
  const host = new Proxy({}, { get: (_, k) => (...a: any[]) => { if (k === 'received') got.push(a[0]); if (k === 'state') states.push(a[1]); if (k === 'ended') ended.push(a[0]); if (k === 'after') results.push(a[0].command) } }) as Host
  run = startAntigravity({ dir, program, env: { PATH: process.env.PATH!, HOME: dir, USERPROFILE: dir }, used: {}, kit: [], servers: {} } as unknown as RunOptions, host)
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

it('ends an agent that ran a command without asking, and says which', async () => {
  start(`() => { step('bad', 'failed', { rawOutput: 'invalid arguments' }); step('one', 'in_progress'); step('one', 'completed', { rawOutput: { output: 'x', exit_code: 0 } }); setTimeout(() => step('two', 'completed'), 300) }`)
  run.send('go'); await until(() => ended.length, 'the end'); await new Promise((r) => setTimeout(r, 500))
  expect(ended).toEqual([{ stderr: '', reported: { kind: 'unasked', message: 'do one' } }]); expect(results).toEqual(['do bad', 'do one'])
})

it('ends an agent whose command is still running without a request', async () => {
  start(`() => step('long', 'in_progress')`)
  run.send('go'); await until(() => ended.length, 'the end', 20_000); expect(ended).toMatchObject([{ reported: { kind: 'unasked', message: 'do long' } }])
}, 30_000)

it('ends an agent that goes ahead while its question is still open', async () => {
  start(`() => { step('one', 'pending'); out({ id: 'q', method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: 'one', name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'do one' } }, options: [] } }); setTimeout(() => step('one', 'completed'), 200) }`)
  run.send('go'); await until(() => ended.length, 'the end'); expect(ended).toMatchObject([{ reported: { kind: 'unasked', message: 'do one' } }])
})

it('tells Antigravity to ask about everything, and keeps what the person forbids', () => {
  run = { stop: async () => true } as Run
  const env = { HOME: dir, USERPROFILE: dir }, gemini = path.join(dir, '.gemini'), theirs = path.join(gemini, 'antigravity-cli/settings.json'), read = (f: string) => JSON.parse(fs.readFileSync(path.join(gemini, f, 'vain/settings.json'), 'utf8'))
  const ask = ['command(*)', 'write_file(*)', 'mcp(*)', 'execute_url(*)']
  expect(askAlways(env, false)).toEqual(['--cli_dir_name=vain']); expect(read('antigravity-cli')).toEqual({ toolPermission: 'request-review', permissions: { ask, deny: [] } })
  const text = '\uFEFF' + JSON.stringify({ toolPermission: 'always-proceed', gcp: { project: 'p' }, permissions: { allow: ['command(*)'], ask: ['read_file(/x)'], deny: ['command(rm)'] } })
  fs.writeFileSync(theirs, text); askAlways(env, false)
  expect(read('antigravity-cli')).toEqual({ toolPermission: 'request-review', gcp: { project: 'p' }, permissions: { ask: [...ask, 'read_file(/x)'], deny: ['command(rm)'] } }); expect(fs.readFileSync(theirs, 'utf8')).toBe(text)
  expect(askAlways(env, true)).toEqual(['--cli_dir_name=vain', '--app-data-dir=antigravity-vain']); expect(read('antigravity-vain')).toEqual({ toolPermission: 'request-review', permissions: { ask: [...ask, 'read_file(/x)'], deny: ['command(rm)'] } })
  fs.writeFileSync(theirs, '{ broken'); askAlways(env, false); expect(read('antigravity-cli').permissions.ask).toEqual(ask)
  expect(fs.readdirSync(path.join(gemini, 'antigravity-cli/vain'))).toEqual(['settings.json'])
})
