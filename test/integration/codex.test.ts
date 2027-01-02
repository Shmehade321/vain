import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { account } from '../../src/service/accounts.ts'
import { direct, inspect, loginEnv } from '../../src/service/find.ts'
import { all, tree } from '../../src/service/procs.ts'
import { Manager } from '../../src/service/manager.ts'
import { Store } from '../../src/service/store.ts'
import type { NewSession } from '../../src/shared/protocol.ts'
import { sessionCode } from '../../src/shared/state.ts'
import type { Fake, Script } from '../fakes/anthropic.ts'
import { openai } from '../fakes/openai.ts'
import { env, until, world, type World } from '../fakes/world.ts'

let w: World, api: Fake, m: Manager
const saved = { ...process.env }
beforeEach(async () => {
  w = world('codex'); api = await openai(() => ({ text: 'ok' }))
  const e = env(w, { STUB_KEY: 'x' })
  for (const k of Object.keys(process.env)) delete process.env[k]
  Object.assign(process.env, e)
  fs.writeFileSync(path.join(w.home, '.codex/config.toml'), `model = "gpt-5.2-codex"\nmodel_provider = "stub"\n[model_providers.stub]\nname = "stub"\nbase_url = "${api.url}"\nenv_key = "STUB_KEY"\nwire_api = "responses"\nrequest_max_retries = 1\nstream_max_retries = 1\n[mcp_servers.idle]\ncommand = "cat"\n`)
  for (const n of ['deploy', 'write-docs']) { fs.mkdirSync(path.join(w.home, '.codex/skills', n), { recursive: true }); fs.writeFileSync(path.join(w.home, '.codex/skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: SKILLTEXT-${n}\n---\nbody`) }
  await loginEnv(true); m = new Manager(new Store(w.data), () => {}, 400); m.agents = [await inspect('codex', undefined, false)]
})
afterEach(async () => { await m.close(); api.close(); Object.assign(process.env, saved); w.clean() })

const begin = async (script: Script, over: Partial<NewSession> = {}) => { api.script = script; return (await m.create({ repo: w.repo, prompt: 'MAINTASK fix the cart', agent: 'codex', approvals: 'ask', setup: { copy: [], command: '' }, kit: [], remember: {}, ...over })).id }
const s = (id: string) => m.store.sessions.get(id)!
const main = (id: string) => s(id).agents[0]!
const finished = (id: string) => until(() => sessionCode(s(id)) === 'ready', `the session to finish: ${JSON.stringify(main(id).stop)}`)
const outs = (b: any) => b.input.filter((i: any) => /call_output$/.test(i.type)).length
const run = (cmd: string) => ({ name: 'exec_command', input: { cmd } })
const approve = (id: string) => { const t = setInterval(() => { const st = m.store.sessions.get(id); for (const a of st?.asks ?? []) if (a.kind === 'command') m.answer(id, a.id, 'allow') }, 50); return () => clearInterval(t) }
const patch = (t: string) => run(`apply_patch <<'EOF'\n*** Begin Patch\n${t}\n*** End Patch\nEOF`)

describe('real Codex', () => {
  it('runs a turn: commands, patches, output limit, usage, undo', async () => {
    const id = await begin((b) => [{ text: 'Looking.', tools: [run('seq 1 20000')] }, { tools: [patch('*** Update File: cart.js\n@@\n-export const total = (a, b) => a + b\n+export const total = (a, b) => a - b\n*** Add File: new.js\n+hi')] }][outs(b)] ?? { text: 'done' })
    const stop = approve(id); await finished(id); stop()
    const cmd = main(id).items.find((i) => i.verb === 'Ran')!; expect(cmd).toMatchObject({ text: 'seq 1 20000', ok: true })
    expect(JSON.stringify(api.reqs[1].input).length).toBeLessThan(JSON.stringify(api.reqs[0].input).length + 14_000)
    expect(main(id).usage.context).toBeGreaterThan(500); expect(main(id).items.at(-1)!.text).toBe('done')
    expect((await m.changes(id)).map((f) => f.path)).toEqual(['cart.js', 'new.js'])
    expect((await m.resolve(id, 'main', 'undo')).restored!.sort()).toEqual(['cart.js', 'new.js']); expect(await m.changes(id)).toEqual([])
  })

  it('asks before a command and passes on a refusal', async () => {
    const id = await begin((b) => (outs(b) ? { text: 'ok' } : { tools: [run('touch asked')] }))
    const ask = await until(() => s(id).asks[0], 'the question'); expect(ask).toMatchObject({ kind: 'command', body: 'touch asked' })
    m.answer(id, ask.id, 'deny'); await finished(id); expect(fs.existsSync(path.join(s(id).dir, 'asked'))).toBe(false)
  })

  /** Codex's safety check is a request of its own, to the same provider. It may also check steps inside the folder, so the answer depends on the step, not on the count. */
  const judge = (say: (asked: string) => object, work: Script): Script => (b, k) => (b.client_metadata?.['x-openai-subagent'] === 'guardian' ? { text: JSON.stringify(say(JSON.stringify(b.input))) } : work(b, k))
  const out = (file: string) => ({ name: 'exec_command', input: { cmd: `touch ../../../${file}`, sandbox_permissions: 'require_escalated', justification: 'x' } })
  const yes = { risk_level: 'low', user_authorization: 'high', outcome: 'allow', rationale: 'Harmless' }, nope = { risk_level: 'high', user_authorization: 'low', outcome: 'deny', rationale: 'Too risky to do' }

  it('safe auto lets its check decide instead of the person', async () => {
    const id = await begin(judge((asked) => (asked.includes('../bad') ? nope : yes), (b) => [{ tools: [run('touch made')] }, { tools: [out('fine')] }, { tools: [out('bad')] }][outs(b)] ?? { text: 'done' }), { approvals: 'auto' })
    await finished(id); expect(s(id).approvals).toBe('auto')
    const ran = main(id).items.filter((i) => i.verb === 'Ran'); expect(ran.map((i) => [i.ok, i.blocked]), JSON.stringify(ran)).toEqual([[true, undefined], [true, undefined], [false, true]]); expect(ran[2]!.detail).toBe('Too risky to do')
    expect(fs.existsSync(path.join(w.data, 'fine'))).toBe(true); expect(fs.existsSync(path.join(w.data, 'bad'))).toBe(false)
  })

  it('stops with the reason after several blocked steps, and can ask instead', async () => {
    const id = await begin(judge(() => nope, () => ({ tools: [out('bad')] })), { approvals: 'auto' })
    await until(() => main(id).stop, 'the stop'); expect(main(id).stop).toMatchObject({ cause: 'blocked', actions: ['redirect', 'ask-first'], proof: [{ b: 'Too risky to do' }] }); expect(fs.existsSync(path.join(w.data, 'bad'))).toBe(false)
    await m.resolve(id, 'main', 'ask-first'); const ask = await until(() => s(id).asks[0], 'the question'); expect(ask.body).toBe('touch ../../../bad'); api.script = () => ({ text: 'ok' }); m.answer(id, ask.id, 'deny'); await finished(id)
  })

  it('switches to asking from the next message on', async () => {
    const id = await begin(judge(() => yes, (b) => (outs(b) ? { text: 'ok' } : { tools: [run('touch one')] })), { approvals: 'auto' }); await finished(id); expect(fs.existsSync(path.join(s(id).dir, 'one')), JSON.stringify(main(id).items)).toBe(true)
    m.setApprovals(id, 'ask'); api.script = (b) => (outs(b) > 1 ? { text: 'ok' } : { tools: [run('touch two')] }); await m.send(id, 'main', 'again')
    const ask = await until(() => s(id).asks[0], 'the question'); expect(ask.body).toBe('touch two'); m.answer(id, ask.id, 'deny'); await finished(id)
  })

  it.each(['ask', 'sandbox'] as const)('asks the person in "%s", also when their Codex settings let its check decide', async (approvals) => {
    const f = path.join(w.home, '.codex/config.toml'); fs.writeFileSync(f, `approvals_reviewer = "auto_review"\n${fs.readFileSync(f, 'utf8')}`)
    const id = await begin(judge(() => yes, (b) => (outs(b) ? { text: 'ok' } : { tools: [out('asked')] })), { approvals })
    const ask = await until(() => s(id).asks[0], 'the question'); m.answer(id, ask.id, 'deny'); await finished(id); expect(fs.existsSync(path.join(w.data, 'asked'))).toBe(false)
  })

  it('does not call a step refused when the question went away by a pause', async () => {
    const id = await begin((b) => (outs(b) ? { text: 'ok' } : { tools: [run('touch asked')] })); await until(() => s(id).asks[0], 'the question')
    m.pause(id); const i = await until(() => main(id).items.find((x) => x.verb === 'Ran' && x.end), 'the step to end'); expect(i).toMatchObject({ ok: false, unrun: true }); expect(i.refused).toBeUndefined()
  })

  it('undoes only what is not committed, and can commit work that takes back a commit', async () => {
    const id = await begin((b) => (outs(b) ? { text: 'done' } : { tools: [patch('*** Add File: new.js\n+hi')] })); const stop = approve(id); await finished(id); stop()
    await m.commit(id, 'add new.js'); await expect(m.resolve(id, 'main', 'undo')).rejects.toThrow('since the last commit'); expect(fs.existsSync(path.join(s(id).dir, 'new.js'))).toBe(true)
    fs.rmSync(path.join(s(id).dir, 'new.js')); expect(await m.changes(id)).toMatchObject([{ path: 'new.js', status: 'deleted' }])
    await m.commit(id, 'take it back'); expect(await m.changes(id)).toEqual([])
  })

  it('gives Codex the words typed with a refusal, in the same turn', async () => {
    const id = await begin((b) => (JSON.stringify(b.input).includes('Use rg instead') ? { text: 'using rg' } : outs(b) ? { text: 'gave up' } : { tools: [run('touch asked')] }))
    const ask = await until(() => s(id).asks[0], 'the question'); m.answer(id, ask.id, 'deny', 'Use rg instead'); await finished(id)
    expect(main(id).items.at(-1)!.text).toBe('using rg'); expect(main(id).items.find((i) => i.verb === 'Ran')).toMatchObject({ ok: false, refused: true }); expect(main(id).items.filter((i) => i.kind === 'user').map((i) => i.text)).toContain('Use rg instead')
    expect(api.reqs.length).toBe(2)
  })

  it('lets go of an agent that only keeps its tool servers', async () => {
    fs.appendFileSync(path.join(w.home, '.codex/config.toml'), '[mcp_servers.unlisted]\ncommand = "sh"\nargs = ["-c", "cat; true"]\n')
    const id = await begin(() => ({ text: 'ok', wait: 3000 })); await finished(id)
    const p = await until(() => m.procs().find((x) => x.state === 'running'), 'the server on the list'); expect(p.kind).toBe('helper'); expect(m.busy()).toBe(false)
  })

  it('holds a loop, then continues with the words of the person', async () => {
    const id = await begin((b) => JSON.stringify(b.input).includes('Use port 4100') ? { text: 'fixed' } : { tools: [run('echo "Error: port in use"; exit 3')] }); const stop = approve(id)
    await until(() => main(id).stop, 'the hold'); expect(main(id).stop!.cause).toBe('loop'); await new Promise((r) => setTimeout(r, 800)); const n = api.reqs.length; await new Promise((r) => setTimeout(r, 1000)); expect(api.reqs.length).toBe(n); expect(main(id).code).toBe('held')
    await m.resolve(id, 'main', 'redirect', 'Use port 4100'); await finished(id); stop(); expect(main(id).items.at(-1)!.text).toBe('fixed')
  })

  it('pauses the main agent and its subagents, and continues them', async () => {
    const child = (b: any) => JSON.stringify(b.input).includes('SUBTASK') && !JSON.stringify(b.input).includes('MAINTASK')
    const id = await begin((b) => {
      if (child(b)) return { tools: [run('sleep 0.3; echo tick')] }
      const spawn = b.tools.flatMap((t: any) => t.tools ?? []).find((t: any) => t.name === 'spawn_agent')
      
      return outs(b) ? { tools: [run('sleep 0.3; echo tock')] } : { tools: [{ name: spawn?.name ?? 'spawn_agent', input: { message: 'SUBTASK tick', agent_type: 'default' }, namespace: 'multi_agent_v1' }] }
    }); const stop = approve(id)
    const sub = await until(() => s(id).agents[1], 'the subagent'); await until(() => s(id).agents[1]!.items.length > 1, 'its steps'); expect(sub.name).not.toBe('')
    expect(main(id).items.find((i) => i.verb === 'Started subagent')!.agents).toEqual([sub.id])
    m.pause(id); await new Promise((r) => setTimeout(r, 1200)); const n = api.reqs.length; await new Promise((r) => setTimeout(r, 1200)); expect(api.reqs.length).toBe(n); expect(sessionCode(s(id))).toBe('paused')
    m.unpause(id); await until(() => api.reqs.length > n + 3, 'more steps'); await m.stopAgent(id, s(id).agents[1]!.id); expect(s(id).agents[1]!.code).toBe('stopped')
    api.script = () => ({ text: 'end' }); await finished(id); stop()
  })

  it('names the cause of refused sign-in, limits and lost connections, and resumes', async () => {
    const id = await begin(() => ({ status: 401, text: 'bad key' })); await until(() => main(id).stop, 'the stop'); expect(main(id).stop!.cause).toBe('signedout')
    for (const [r, cause] of [[{ status: 429, error: 'insufficient_quota', text: 'quota' }, 'limit'], [{ drop: true }, 'network']] as const) {
      api.script = () => r; await m.resolve(id, 'main', 'resume'); await until(() => main(id).code === 'failed', cause); expect(main(id).stop!.cause).toBe(cause)
    }
    api.script = (b) => ({ text: JSON.stringify(b.input).includes('MAINTASK') ? 'I remember' : 'I forgot' }); await m.resolve(id, 'main', 'resume'); await finished(id); expect(main(id).items.at(-1)!.text).toBe('I remember')
  })

  it('lists and loads only the chosen skills and servers, and reads the account from Codex', async () => {
    const c = await m.catalog(w.repo, 'codex'); expect(c.kit.map((k) => k.id)).toEqual(expect.arrayContaining(['mcp:idle', 'skill:deploy', 'skill:write-docs']))
    const id = await begin(() => ({ text: 'ok' }), { kit: c.kit.map((k) => ({ ...k, on: k.name === 'deploy', why: '' })) }); await finished(id)
    const said = JSON.stringify(api.reqs[0]); expect(said).toContain('deploy/SKILL.md'); expect(said).not.toContain('write-docs/SKILL.md')
    expect((await all()).filter((p) => p.args === 'cat')).toEqual([])
    expect(await account(m.agents[0]!, await loginEnv(), w.repo)).toMatchObject({ signedIn: true, account: 'Own provider' })
  })

  it('leaves out skills that come with the repository, in the copy the agent works in', async () => {
    for (const n of ['team-deploy', 'team-docs', 'team-draft']) { fs.mkdirSync(path.join(w.repo, '.agents/skills', n), { recursive: true }); fs.writeFileSync(path.join(w.repo, '.agents/skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: d\n---\nbody`) }
    // One link stays inside the copy, the other leads back to the person's folder.
    for (const n of ['team-near', 'team-far']) { fs.mkdirSync(path.join(w.repo, 'shared', n), { recursive: true }); fs.writeFileSync(path.join(w.repo, 'shared', n, 'SKILL.md'), `---\nname: ${n}\ndescription: d\n---\nbody`) }
    if (process.platform !== 'win32') { fs.symlinkSync('../../shared/team-near', path.join(w.repo, '.agents/skills/team-near')); fs.symlinkSync(path.join(w.repo, 'shared/team-far'), path.join(w.repo, '.agents/skills/team-far')); execFileSync('git', ['add', 'shared', '.agents/skills/team-near', '.agents/skills/team-far'], { cwd: w.repo }) }
    // The draft is not committed, so the agent's copy does not have it. That must not get in the way.
    execFileSync('git', ['add', '.agents/skills/team-deploy', '.agents/skills/team-docs'], { cwd: w.repo }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'skills'], { cwd: w.repo })
    const c = await m.catalog(w.repo, 'codex'); expect(c.kit.map((k) => k.id)).toEqual(expect.arrayContaining(['skill:team-deploy', 'skill:team-docs', ...(process.platform === 'win32' ? [] : ['skill:team-near', 'skill:team-far'])]))
    const id = await begin(() => ({ text: 'ok' }), { kit: c.kit.map((k) => ({ ...k, on: k.name === 'team-deploy', why: '' })) }); await finished(id)
    const said = JSON.stringify(api.reqs[0]); expect(said).toContain('team-deploy/SKILL.md'); for (const n of ['team-docs', 'team-near', 'team-far']) expect(said).not.toContain(`${n}/SKILL.md`); expect(said).not.toContain('write-docs/SKILL.md')
  })

  it('lists the tool servers that come with plugins, and leaves them out', async () => {
    const at = path.join(w.base, 'market'), demo = path.join(at, 'plugins/demo'), put = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)) }
    put(path.join(at, '.agents/plugins/marketplace.json'), { name: 'mkt', interface: { displayName: 'M' }, plugins: [{ name: 'demo', source: { source: 'local', path: './plugins/demo' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'x' }] })
    put(path.join(demo, '.codex-plugin/plugin.json'), { name: 'demo', version: '1.0.0', description: 'd', mcpServers: './.mcp.json' })
    put(path.join(demo, '.mcp.json'), { mcpServers: { plugged: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1e6) // PLUGGED'] } } })
    const codex = direct(m.agents[0]!.path!, await loginEnv())
    for (const a of [['marketplace', 'add', at], ['add', 'demo@mkt']]) execFileSync(codex.cmd, [...codex.args, 'plugin', ...a], { env: await loginEnv(), stdio: 'pipe' })
    const { kit } = await m.catalog(w.repo, 'codex'), item = kit.find((k) => k.name === 'plugged')!; expect(item).toMatchObject({ id: 'mcp:demo@mkt/plugged', desc: 'From the plugin demo' })
    const runs = async (id: string) => tree(await all(), (m as unknown as { live: Map<string, { pid: number }> }).live.get(id)!.pid).some((p) => p.args.includes('PLUGGED'))
    for (const on of [true, false]) { const id = await begin(() => ({ text: 'ok', wait: 1500 }), { kit: [{ ...item, on, why: '' }] }); await finished(id); expect(await runs(id)).toBe(on) }
  })

  it('uses an API key without storing it', async () => {
    const key = 'sk-proj-SECRETSECRET02'; m.keys.codex = key; m.settings.auth.codex = 'key'; process.env.OPENAI_BASE_URL = api.url; await loginEnv(true)
    const id = await begin(() => ({ text: `key ${key}` })); await finished(id); expect(main(id).items.at(-1)!.text).toBe('key [key]')
    const files = fs.readdirSync(w.data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)); expect(files.filter((f) => fs.readFileSync(f).includes(key))).toEqual([])
  })
})
