import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspect, loginEnv } from '../../src/service/find.ts'
import { Manager } from '../../src/service/manager.ts'
import { Store } from '../../src/service/store.ts'
import { spent, taken, usedBy } from '../../src/shared/models.ts'
import type { NewSession } from '../../src/shared/protocol.ts'
import { sessionCode } from '../../src/shared/state.ts'
import { anthropic, sh, type Fake, type Script } from '../fakes/anthropic.ts'
import { openai } from '../fakes/openai.ts'
import { env, until, world, type World } from '../fakes/world.ts'

let w: World, api: Fake, m: Manager
const saved = { ...process.env }
afterEach(async () => { await m.close(); api.close(); Object.assign(process.env, saved); w.clean() })
/** The check passes once cart.js says "right". */
const CHECK = `node -e "const ok = require('fs').readFileSync('cart.js', 'utf8').includes('right'); console.log(ok ? 'fine' : 'CHECKSAYS wrong total'); process.exit(ok ? 0 : 1)"`
async function open(agent: 'claude' | 'codex', starts = '') {
  w = world(`step ${agent}`); api = await (agent === 'claude' ? anthropic : openai)(() => ({ text: 'ok' }))
  const e = env(w, agent === 'claude' ? { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' } : { STUB_KEY: 'x' })
  for (const k of Object.keys(process.env)) delete process.env[k]
  Object.assign(process.env, e)
  if (agent === 'codex') fs.writeFileSync(path.join(w.home, '.codex/config.toml'), `model = "gpt-6.3-astra"\nmodel_reasoning_effort = "high"\nmodel_provider = "stub"\n[model_providers.stub]\nname = "stub"\nbase_url = "${api.url}"\nenv_key = "STUB_KEY"\nwire_api = "responses"\nrequest_max_retries = 1\nstream_max_retries = 1\n`)
  await loginEnv(true); m = new Manager(new Store(w.data), () => {}, 400); m.agents = [await inspect(agent, undefined, false)]
  m.settings = { ...m.settings, look: false, starts: starts ? { [agent]: starts } : {}, savings: { ...m.settings.savings, step: true } }
}
const s = (id: string) => m.store.sessions.get(id)!
const main = (id: string) => s(id).agents[0]!
const begin = async (agent: 'claude' | 'codex', script: Script, over: Partial<NewSession> = {}) => { api.script = script; return (await m.create({ repo: w.repo, prompt: 'MAINTASK fix the cart', agent, approvals: 'ask', setup: { copy: [], command: '' }, check: CHECK, kit: [], remember: {}, ...over })).id }
const finished = async (id: string) => {
  const t = setInterval(() => { for (const a of s(id)?.asks ?? []) m.answer(id, a.id, 'allow') }, 50)
  try { await until(() => sessionCode(s(id)) === 'ready', `the session to finish: ${JSON.stringify(main(id).stop)}`) } finally { clearInterval(t) }
}
const checks = (id: string) => main(id).items.filter((i) => i.verb === 'Checked with').map((i) => i.res)
const write = (agent: string, word: string) => (agent === 'claude' ? sh(`echo ${word} > cart.js`) : { name: 'exec_command', input: { cmd: `echo ${word} > cart.js` } })
const how = (b: any) => `${b.model} ${b.output_config?.effort ?? b.reasoning?.effort}`
/** Writes the wrong thing until it is told that the check failed. */
const script = (agent: string): Script => (b) => {
  const t = JSON.stringify(b.messages ?? b.input), told = t.includes('CHECKSAYS'), done = t.includes(`echo ${told ? 'right' : 'wrong'}`)
  return done ? { text: 'done' } : { tools: [write(agent, told ? 'right' : 'wrong')] }
}

describe.each(['claude', 'codex'] as const)('starting small with real %s', (agent) => {
  const model = agent === 'claude' ? 'claude-opus-5-6' : undefined
  const SMALL = agent === 'claude' ? 'claude-sonnet-5-6 medium' : 'gpt-6.1-terra high', FULL = agent === 'claude' ? 'claude-opus-5-6 medium' : 'gpt-6.3-astra high'

  it('moves up in the same conversation when the check fails', async () => {
    await open(agent); const id = await begin(agent, script(agent), { model }); await finished(id)
    expect(api.reqs.map(how)).toEqual([SMALL, SMALL, FULL, FULL])
    expect(JSON.stringify(api.reqs[2].messages ?? api.reqs[2].input)).toContain('echo wrong')
    expect(checks(id)).toEqual(['Exit code 1', 'Passed']); expect(s(id).level).toMatchObject({ up: true })
    const by = usedBy(s(id)); expect(Object.values(by).reduce((n, u) => n + u.output, 0)).toBe(80)
    if (agent === 'codex') { expect(Object.keys(by).sort()).toEqual(['gpt-6.1-terra', 'gpt-6.3-astra']); expect(by['gpt-6.1-terra']!.output).toBe(40) }
    expect(spent(by)).toBeGreaterThan(0)
  }, 60_000)
  it('stays small when the check passes, and asks nothing more of the model', async () => {
    await open(agent); const id = await begin(agent, (b) => (JSON.stringify(b.messages ?? b.input).includes('echo right') ? { text: 'done' } : { tools: [write(agent, 'right')] }), { model }); await finished(id)
    expect(api.reqs.map(how)).toEqual([SMALL, SMALL]); expect(checks(id)).toEqual(['Passed']); expect(s(id).level).toMatchObject({ up: false })
    // An answer without changes needs no check.
    api.script = () => ({ text: 'because' }); await m.send(id, 'main', 'Why?'); await until(() => main(id).items.at(-1)!.text === 'because', 'the answer'); await finished(id); expect(checks(id)).toHaveLength(1)
  }, 60_000)
  it('moves up instead of holding when it goes in circles', async () => {
    await open(agent); const bad = agent === 'claude' ? sh('echo "Error: broken"; exit 1') : { name: 'exec_command', input: { cmd: 'echo "Error: broken"; exit 1' } }
    const id = await begin(agent, (b) => { const t = JSON.stringify(b.messages ?? b.input); return !t.includes('failed 3 times') ? { tools: [bad] } : t.includes('echo right') ? { text: 'done' } : { tools: [write(agent, 'right')] } }, { model }); await finished(id)
    expect(how(api.reqs.at(-1))).toBe(FULL); expect(main(id).items.some((i) => i.text.includes('moved up'))).toBe(true); expect(checks(id)).toEqual(['Passed'])
    // The cheaper part ended without the program's own count, and must still be in the sum.
    const real = api.reqs.reduce((n: number, r: any) => n + JSON.stringify(r).length / 4, 0), count = taken(usedBy(s(id)))
    // Codex does not wait for vain, so the call it has just begun is cut off and never reported.
    expect(count / real).toBeGreaterThan(agent === 'claude' ? 0.85 : 0.65); expect(count / real).toBeLessThan(1.1)
  }, 60_000)
  it('stops after one move up, and says that the check still fails', async () => {
    await open(agent); const id = await begin(agent, (b) => { const t = JSON.stringify(b.messages ?? b.input); return t.includes('echo wrong') && (!t.includes('CHECKSAYS') || t.includes('echo worse')) ? { text: 'done' } : { tools: [write(agent, t.includes('CHECKSAYS') ? 'worse' : 'wrong')] } }, { model }); await finished(id)
    expect(checks(id)).toEqual(['Exit code 1', 'Exit code 1']); expect(main(id).items.at(-1)!.text).toContain('still fails')
  }, 60_000)
  it('uses the person\'s model from the start without a check, and the named start with one', async () => {
    await open(agent, agent === 'claude' ? 'sonnet low' : 'gpt-6.1-sol low')
    const ok: Script = () => ({ text: 'ok' }), a = await begin(agent, ok, { model, check: '' }); await finished(a); expect(how(api.reqs.at(-1))).toBe(FULL); expect(s(a).level).toBeUndefined()
    const b = await begin(agent, ok, { model }); await finished(b); expect(how(api.reqs.at(-1))).toBe(agent === 'claude' ? 'claude-sonnet-5-6 low' : 'gpt-6.1-sol low')
    await m.up(b); await m.send(b, 'main', 'Go on'); await until(() => api.reqs.length > 2, 'the next turn'); await finished(b); expect(how(api.reqs.at(-1))).toBe(FULL)
  }, 60_000)
  it('asks the person\'s model for one short look when the check passes, and the smaller one fixes what it finds', async () => {
    await open(agent); m.settings.look = true
    const looks = (b: any) => JSON.stringify(b.messages ?? b.input).includes('Another agent says it has finished')
    const id = await begin(agent, (b) => { const t = JSON.stringify(b.messages ?? b.input); return looks(b) ? { text: 'cart.js ignores LOOKSAYS discounts' } : t.includes('echo right2') || (t.includes('echo right') && !t.includes('LOOKSAYS')) ? { text: 'done' } : { tools: [write(agent, t.includes('LOOKSAYS') ? 'right2' : 'right')] } }, { model }); await finished(id)
    const asked = api.reqs.filter(looks); expect(asked).toHaveLength(1); expect(how(asked[0])).toBe(FULL)
    // It is a question, not an agent: most of an agent's start is left out.
    expect(JSON.stringify(asked[0]).length).toBeLessThan(agent === 'claude' ? 6_000 : 30_000)
    const q = JSON.stringify(asked[0].messages ?? asked[0].input); expect(q).toContain('MAINTASK'); expect(q).toContain('+right'); expect(q).not.toContain('echo right')
    expect(api.reqs.map(how)).toEqual([SMALL, SMALL, FULL, SMALL, SMALL]); expect(checks(id)).toEqual(['Passed', 'Passed']); expect(s(id).level).toMatchObject({ up: false })
    const by = usedBy(s(id)); expect(Object.values(by).reduce((n, u) => n + u.output, 0)).toBe(100)
    expect(s(id).agents.find((a) => a.name === 'Second look')).toMatchObject({ code: 'done', now: 'Found something' })
  }, 60_000)
  it('stays small when the second look finds nothing', async () => {
    await open(agent); m.settings.look = true
    const id = await begin(agent, (b) => { const t = JSON.stringify(b.messages ?? b.input); return t.includes('Another agent says') ? { text: 'OK.' } : t.includes('echo right') ? { text: 'done' } : { tools: [write(agent, 'right')] } }, { model }); await finished(id)
    expect(api.reqs.map(how)).toEqual([SMALL, SMALL, FULL]); expect(s(id).level).toMatchObject({ up: false })
    expect(Object.values(usedBy(s(id))).reduce((n, u) => n + u.output, 0)).toBe(60)
  }, 60_000)
})
it('stops a check that is still running, with the session', async () => {
  await open('claude'); const id = await begin('claude', script('claude'), { check: 'node -e "setTimeout(() => {}, 60000)"' })
  const t = setInterval(() => { for (const a of s(id)?.asks ?? []) m.answer(id, a.id, 'allow') }, 50)
  await until(() => main(id).items.some((i) => i.verb === 'Checked with'), 'the check'); clearInterval(t); expect(sessionCode(s(id))).toBe('work')
  await m.stopAgent(id, 'main'); expect(sessionCode(s(id))).toBe('stopped')
  await until(() => checks(id)[0] === 'Cut off', 'the check to end'); expect(s(id).level!.up).toBe(false)
}, 60_000)
it('can stop only the second look, or the whole session during it', async () => {
  await open('claude'); m.settings.look = true
  const slow: Script = async (b) => { const t = JSON.stringify(b.messages); if (t.includes('Another agent says')) { await new Promise((go) => setTimeout(go, 20_000)); return { text: 'OK' } } return t.includes('echo right') ? { text: 'done' } : { tools: [write('claude', 'right')] } }
  const during = async () => {
    const id = await begin('claude', slow), t = setInterval(() => { for (const a of s(id)?.asks ?? []) m.answer(id, a.id, 'allow') }, 50)
    await until(() => s(id).agents.some((a) => a.name === 'Second look'), 'the look'); clearInterval(t)
    expect(s(id).agents[0]!.now).toBe('Waiting for the second look')
    return { id, look: () => s(id).agents.find((a) => a.name === 'Second look')! }
  }
  const a = await during(); await expect(m.send(a.id, a.look().id, 'hello')).rejects.toThrow('takes no messages')
  await m.stopAgent(a.id, a.look().id); await finished(a.id); expect(a.look().code).toBe('stopped')
  const b = await during(); await m.stopAgent(b.id, 'main'); expect(sessionCode(s(b.id))).toBe('stopped'); await new Promise((go) => setTimeout(go, 500))
  expect(sessionCode(s(b.id))).toBe('stopped'); expect(b.look().code).toBe('stopped'); expect(s(b.id).level!.up).toBe(false)
}, 60_000)
it('looks again when a message cut the second look off, also without new changes', async () => {
  await open('claude'); m.settings.look = true; let n = 0
  const id = await begin('claude', async (b) => { const t = JSON.stringify(b.messages); if (t.includes('Another agent says')) { if (!n++) await new Promise((go) => setTimeout(go, 20_000)); return { text: 'OK' } } return t.includes('echo right') ? { text: 'done' } : { tools: [write('claude', 'right')] } })
  const t = setInterval(() => { for (const a of s(id)?.asks ?? []) m.answer(id, a.id, 'allow') }, 50)
  await until(() => n === 1, 'the look'); clearInterval(t); await m.send(id, 'main', 'Is it done?'); await finished(id)
  expect(n).toBe(2); expect(checks(id)).toEqual(['Passed']); expect(s(id).agents.filter((a) => a.name === 'Second look').map((a) => a.now)).toEqual(['Gave no answer', 'Found nothing wrong'])
  await m.send(id, 'main', 'Thanks'); await until(() => main(id).items.filter((i) => i.text === 'done').length === 3, 'the answer'); await finished(id); expect(n).toBe(2)
}, 60_000)
it.each([[undefined, {}, 'claude-opus-5-6', 'claude-sonnet-5-6 medium'], ['opus', {}, 'opus', 'claude-sonnet-5-6 medium'], [undefined, { model: 'haiku' }, 'claude-haiku-5-5', 'claude-haiku-5-5 low']])('asks Claude Code which model it would use, to start below it: %s %j', async (model, own, full, first) => {
  await open('claude'); fs.mkdirSync(path.join(w.home, '.claude'), { recursive: true }); fs.writeFileSync(path.join(w.home, '.claude/settings.json'), JSON.stringify(own))
  const id = await begin('claude', () => ({ text: 'ok' }), { model }); await finished(id)
  expect(api.reqs.map(how)).toEqual([first]); expect(s(id).level!.full.model).toBe(full)
}, 60_000)
it.each([undefined, 'sonnet low'])('moves up to the model that Claude Code uses when none was named, from %s', async (start) => {
  await open('claude', start); const id = await begin('claude', script('claude')); await finished(id)
  expect(api.reqs.map((r: any) => r.model)).toEqual(['claude-sonnet-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5-6']); expect(checks(id)).toEqual(['Exit code 1', 'Passed'])
}, 60_000)
it('reads the model from the settings of the folder, also where the copy has no such file', async () => {
  await open('claude'); fs.mkdirSync(path.join(w.repo, '.claude'), { recursive: true }); fs.writeFileSync(path.join(w.repo, '.claude/settings.local.json'), JSON.stringify({ model: 'haiku' })); fs.appendFileSync(path.join(w.repo, '.git/info/exclude'), '.claude\n')
  const id = await begin('claude', () => ({ text: 'ok' }), { trust: m.brings(w.repo).claude.print }); await finished(id)
  expect(fs.existsSync(path.join(s(id).dir, '.claude'))).toBe(false); expect(api.reqs.map(how)).toEqual(['claude-haiku-5-5 low'])
}, 60_000)
it('checks the work of a Codex subagent that finishes after the main agent, and counts it by its own model', async () => {
  await open('codex')
  const id = await begin('codex', (b) => {
    const t = JSON.stringify(b.input)
    if (t.includes('SUBTASK') && !t.includes('MAINTASK')) return t.includes('echo right') ? { text: 'sub done' } : { tools: [write('codex', 'right')], wait: 2_500 }
    return t.includes('function_call_output') ? { text: 'done' } : { tools: [{ name: 'spawn_agent', input: { task_name: 'fix', message: 'SUBTASK fix', model: 'gpt-6-luna', fork_turns: 'none' }, namespace: 'collaboration' }] }
  })
  await until(() => main(id).code === 'done', 'the main agent'); expect(s(id).agents[1]?.code).toBe('work'); expect(checks(id)).toEqual([])
  expect(s(id).agents[1]!.name).toBe('fix'); expect(main(id).items.find((i) => i.verb === 'Started subagent')).toMatchObject({ text: 'fix', ok: true, agents: [s(id).agents[1]!.id] })
  const t = setInterval(() => { for (const a of s(id)?.asks ?? []) m.answer(id, a.id, 'allow') }, 50)
  await until(() => checks(id)[0] === 'Passed', 'the check'); clearInterval(t); await finished(id)
  const ran = [...new Set(api.reqs.map((r: any) => r.model))].sort(); expect(Object.keys(usedBy(s(id))).sort()).toEqual(ran); expect(ran).toEqual(['gpt-6-luna', 'gpt-6.1-terra'])
}, 60_000)
it('keeps what earlier conversations used after a handover and a restart', async () => {
  await open('claude'); const id = await begin('claude', () => ({ text: 'ok' }), { check: '' }); await finished(id)
  const out = () => Object.values(usedBy(s(id))).reduce((n, u) => n + u.output, 0), one = out(), cost = main(id).usage.cost!; expect(one).toBeGreaterThan(0)
  await m.fresh(id, 'Go on'); await until(() => api.reqs.length > 1, 'the new conversation'); await finished(id); expect(out()).toBe(2 * one)
  await m.stopAgent(id, 'main'); await m.send(id, 'main', 'again'); await until(() => api.reqs.length > 2, 'the restart'); await finished(id)
  expect(out()).toBe(3 * one); expect(main(id).usage.cost! / cost).toBeGreaterThan(2.5)
}, 60_000)
