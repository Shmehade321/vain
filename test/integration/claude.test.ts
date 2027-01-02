import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { direct, inspect, loginEnv } from '../../src/service/find.ts'
import { all } from '../../src/service/procs.ts'
import { Manager } from '../../src/service/manager.ts'
import { Store } from '../../src/service/store.ts'
import type { NewSession } from '../../src/shared/protocol.ts'
import { sessionCode } from '../../src/shared/state.ts'
import { about, anthropic, lastText, sh, type Fake, type Script } from '../fakes/anthropic.ts'
import { env, until, world, type World } from '../fakes/world.ts'

let w: World, api: Fake, m: Manager
const saved = { ...process.env }
const make = async () => { const x = new Manager(new Store(w.data), () => {}, 400); x.agents = [await inspect('claude', undefined, false)]; return x }
beforeEach(async () => {
  w = world('claude'); api = await anthropic(() => ({ text: 'ok' }))
  const e = env(w, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' })
  for (const k of Object.keys(process.env)) delete process.env[k]
  Object.assign(process.env, e)
  await loginEnv(true); m = await make()
})
afterEach(async () => { await m.close(); api.close(); Object.assign(process.env, saved); w.clean() })

const begin = async (script: Script, over: Partial<NewSession> = {}) => { api.script = script; return (await m.create({ repo: w.repo, prompt: 'MAINTASK fix the cart', agent: 'claude', approvals: 'ask', setup: { copy: [], command: '' }, kit: [], remember: {}, ...over })).id }
const s = (id: string) => m.store.sessions.get(id)!
const main = (id: string) => s(id).agents[0]!
const sub = (id: string) => s(id).agents[1]!
const finished = (id: string) => until(() => sessionCode(s(id)) === 'ready', 'the session to finish: ' + JSON.stringify(m.store.sessions.get(id)?.agents[0]?.stop))
const isSub = (b: any) => about(b, 'SUBTASK') && !about(b, 'MAINTASK')
const nap = (n: number) => new Promise((r) => setTimeout(r, n))
const results = (b: any) => JSON.stringify(b.messages).split('"tool_result"').length - 1
/** Without a sandbox on the test machine, approve every command as a person would. */
const approve = (id: string) => { const t = setInterval(() => { const st = m.store.sessions.get(id); for (const a of st?.asks ?? []) if (a.kind === 'command') m.answer(id, a.id, 'allow') }, 50); return () => clearInterval(t) }

describe('real Claude Code', () => {
  it('runs a turn: commands, edits, trimming, snapshot, usage', async () => {
    m.settings = { ...m.settings, savings: { ...m.settings.savings, trim: true } }
    const id = await begin((b) => [{ text: 'Looking.', tools: [sh('seq 1 9000')] }, { tools: [{ name: 'Write', input: { file_path: path.join(s(id).dir, 'new.js'), content: 'hi\n' } }] }][results(b)] ?? { text: 'All **done**' }, { approvals: 'ask' })
    const stop = approve(id); await finished(id); stop()
    const [user, say, cmd, wrote, end] = main(id).items
    expect(user).toMatchObject({ kind: 'user', unsent: false }); expect(say!.text).toBe('Looking.')
    expect(cmd).toMatchObject({ verb: 'Ran', text: 'seq 1 9000', ok: true, full: true }); expect(cmd!.raw!).toBeGreaterThan(cmd!.sent! * 5)
    expect(wrote).toMatchObject({ verb: 'Wrote', text: 'new.js', ok: true }); expect(end!.text).toBe('All **done**')
    expect(JSON.stringify(api.reqs[1].messages)).toContain('lines left out'); expect(m.output(id, cmd!.id).text).toContain('\n4500\n')
    expect(main(id).usage.context).toBeGreaterThan(1000); expect(main(id).edits).toHaveLength(1)
    expect(await m.changes(id)).toMatchObject([{ path: 'new.js', status: 'added', plus: 1 }])
    const c = await m.commit(id, 'Add new'); expect(w.git('log', '--format=%s', '-1', c.branch).trim()).toBe('Add new')
    await m.archive(id); expect(fs.existsSync(s(id).dir)).toBe(false); expect(w.git('for-each-ref', 'refs/vain')).toBe('')
  })

  it('asks before a command, and tells the agent when the person says no', async () => {
    const id = await begin((b) => [{ tools: [sh('node -e 1 && touch asked')] }][results(b)] ?? { text: 'ok' }, { approvals: 'ask' })
    const ask = await until(() => s(id).asks[0], 'the question')
    expect(ask).toMatchObject({ kind: 'command', body: 'node -e 1 && touch asked' }); expect(sessionCode(s(id))).toBe('ask')
    m.answer(id, ask.id, 'deny', 'Not now, use the test folder'); await finished(id)
    expect(lastText(api.reqs[1])).toContain('Not now, use the test folder'); expect(fs.existsSync(path.join(s(id).dir, 'asked'))).toBe(false)
    expect(main(id).items.find((i) => i.verb === 'Ran')).toMatchObject({ ok: false, refused: true })
  })

  const loop = (more: Script): Script => (b, n) => {
    if (isSub(b)) return results(b) < 3 ? { tools: [results(b) === 0 ? { name: 'Write', input: { file_path: path.join(dirOf(), 'sub.js'), content: 'x\n' } } : sh('echo "Error: port in use"; exit 3')] } : results(b) < 4 ? { tools: [sh('echo "Error: port in use"; exit 3')] } : more(b, n)
    return results(b) ? { text: 'main waits' } : { tools: [{ name: 'Agent', input: { description: 'Check the port', prompt: 'SUBTASK check', subagent_type: 'general-purpose' } }] }
  }
  const dirOf = () => m.list()[0]!.dir

  it('holds a looping subagent, then redirects it with the words the person wrote', async () => {
    const id = await begin(loop(() => ({ text: 'sub done' })), { approvals: 'ask' }); const stop = approve(id)
    await until(() => s(id).agents.some((a) => a.code === 'held'), 'the hold')
    expect(sub(id)).toMatchObject({ name: 'Check the port', stop: { cause: 'loop' } }); expect(sessionCode(s(id))).toBe('stuck'); expect(sub(id).stop!.proof.filter((p) => p.a.startsWith('Try'))).toHaveLength(3)
    const calls = api.reqs.filter(isSub).length; await new Promise((r) => setTimeout(r, 1500)); expect(api.reqs.filter(isSub).length).toBe(calls)
    const u = await m.resolve(id, sub(id).id, 'undo'); expect(u.restored).toEqual(['sub.js']); expect(fs.existsSync(path.join(s(id).dir, 'sub.js'))).toBe(false); expect(sub(id).stop!.actions).not.toContain('undo')
    await m.resolve(id, sub(id).id, 'redirect', 'Use port 4100 instead'); await finished(id); stop()
    expect(JSON.stringify(api.reqs.filter(isSub).at(-1))).toContain('Use port 4100 instead'); expect(sub(id).code).toBe('done')
  })

  it('pauses and continues, and stops one subagent without the others', async () => {
    const id = await begin((b) => isSub(b) ? { tools: [sh('sleep 0.3; echo tick')] } : results(b) ? { text: 'main ok' } : { tools: [{ name: 'Agent', input: { description: 'Tick', prompt: 'SUBTASK tick', subagent_type: 'general-purpose' } }] }, { approvals: 'ask' }); const stop = approve(id)
    await until(() => sub(id)?.items.length > 1, 'steps'); m.pause(id); await new Promise((r) => setTimeout(r, 1200))
    const n = api.reqs.length; await new Promise((r) => setTimeout(r, 1200)); expect(api.reqs.length).toBe(n); expect(sessionCode(s(id))).toBe('paused')
    m.unpause(id); await until(() => api.reqs.length > n + 1, 'more steps'); expect(sessionCode(s(id))).toBe('work')
    await m.stopAgent(id, sub(id).id); expect(sub(id).code).toBe('stopped'); await finished(id); stop()
  })

  it('holds a write outside the folder before it happens', async () => {
    const out = path.join(w.base, 'outside.txt')
    const id = await begin((b) => [{ tools: [{ name: 'Write', input: { file_path: out, content: 'x' } }] }, { tools: [{ name: 'Write', input: { file_path: out, content: 'yes' } }] }][results(b)] ?? { text: 'ok' })
    await until(() => main(id).stop?.cause === 'outside', 'the hold'); expect(fs.existsSync(out)).toBe(false)
    await m.resolve(id, 'main', 'redirect', 'Keep it inside'); await until(() => results(api.reqs.at(-1)) === 1 && main(id).stop, 'the second hold')
    expect(lastText(api.reqs.at(-1))).toContain('Keep it inside'); expect(fs.existsSync(out)).toBe(false); expect(main(id).items.find((i) => i.kind === 'tool')).toMatchObject({ ok: false, refused: true })
    await m.resolve(id, 'main', 'continue'); await finished(id); expect(fs.readFileSync(out, 'utf8')).toBe('yes')
  })

  it('names the cause when the sign-in is refused, and resumes', async () => {
    const id = await begin(() => ({ status: 401, error: 'authentication_error', text: 'invalid x-api-key' }))
    await until(() => main(id).stop, 'the stop'); expect(main(id).stop).toMatchObject({ cause: 'signedout' }); expect(sessionCode(s(id))).toBe('failed')
    api.script = () => ({ text: 'back' }); await m.resolve(id, 'main', 'resume'); await finished(id); expect(main(id).items.at(-1)!.text).toBe('back')
  })

  it('explains a killed agent and continues its conversation', async () => {
    const id = await begin((b) => results(b) ? { text: 'resumed fine' } : { text: 'REMEMBERED', tools: [sh('sleep 60')] }, { approvals: 'ask' }); const stop = approve(id)
    const proc = await until(() => m.procs().find((p) => p.command.includes('sleep 60')), 'the process'); expect(proc).toMatchObject({ state: 'running', kind: 'command' }); expect(proc.memory).toBeGreaterThan(0)
    const pid = (m as any).live.get(id).pid as number
    process.kill(pid, 'SIGKILL'); await until(() => main(id).stop, 'the stop'); expect(main(id).stop).toMatchObject({ cause: process.platform === 'win32' ? 'exited' : 'killed' }); expect(main(id).stop!.proof).toContainEqual({ a: 'Last command', b: 'sleep 60' })
    await nap(1000); expect((await all()).filter((p) => /^\S*sleep(\.exe"?)? +60/.test(p.args))).toEqual([])
    api.script = (b) => ({ text: JSON.stringify(b).includes('REMEMBERED') ? 'I remember' : 'I forgot' }); await m.resolve(id, 'main', 'resume'); await finished(id); stop(); expect(main(id).items.at(-1)!.text).toBe('I remember')
  })

  it('shows and ends a program that cut itself loose from its command', async () => {
    const loose = 'node -e "setTimeout(()=>{},71000)"'
    const id = await begin((b) => results(b) ? { text: 'x', wait: 20_000 } : { tools: [sh(process.platform === 'win32' ? `(${loose} &) ; sleep 5` : `(${loose} > /dev/null 2>&1 &) ; echo started`)] }, { approvals: 'ask' }); const stop = approve(id), left = async () => (await all()).filter((p) => /^\S*node.*71000/.test(p.args))
    await until(() => api.reqs.some((b) => results(b) > 0), 'the command to end'); await until(() => m.procs().map((p) => p.command).join().includes('71000'), 'the loose program to be shown'); await m.stopAgent(id, 'main'); stop(); await nap(500); expect(await left()).toEqual([])
  })

  it('loads only the chosen skills and servers', async () => {
    for (const n of ['deploy', 'write-docs']) { fs.mkdirSync(path.join(w.home, '.claude/skills', n), { recursive: true }); fs.writeFileSync(path.join(w.home, '.claude/skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: SKILLTEXT-${n}\n---\nbody`) }
    fs.writeFileSync(path.join(w.home, '.claude.json'), JSON.stringify({ mcpServers: { slow: { command: 'cat' } } }))
    const c = await m.catalog(w.repo, 'claude'); expect(c.kit.map((k) => k.id).sort()).toEqual(['mcp:slow', 'skill:deploy', 'skill:write-docs'])
    const id = await begin(() => ({ text: 'ok' }), { kit: c.kit.map((k) => ({ ...k, on: k.name === 'deploy', why: '' })) }); await finished(id)
    const all = JSON.stringify(api.reqs[0]); expect(all).toContain('SKILLTEXT-deploy'); expect(all).not.toContain('SKILLTEXT-write-docs')
    m.setKit(id, 'skill:write-docs', true); await m.send(id, 'main', 'again'); await until(() => api.reqs.length > 1 && sessionCode(s(id)) === 'ready', 'the second turn'); expect(JSON.stringify(api.reqs.at(-1))).toContain('SKILLTEXT-write-docs')
  })

  it('leaves out the skills of plugins too, and keeps the ones that come with Claude Code', async () => {
    const at = path.join(w.base, 'market'), demo = path.join(at, 'plugins/demo'), put = (f: string, v: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v) }
    put(path.join(at, '.claude-plugin/marketplace.json'), JSON.stringify({ name: 'mkt', owner: { name: 'T' }, plugins: [{ name: 'demo', source: './plugins/demo' }] }))
    put(path.join(demo, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }))
    for (const n of ['one', 'two']) put(path.join(demo, 'skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: PLUGTEXT-${n}\n---\nBODY-${n}`)
    const claude = direct(m.agents[0]!.path!, await loginEnv())
    for (const a of [['marketplace', 'add', at], ['install', 'demo@mkt']]) execFileSync(claude.cmd, [...claude.args, 'plugin', ...a], { env: await loginEnv(), stdio: 'pipe' })
    const c = await m.catalog(w.repo, 'claude'); expect(c.kit.map((k) => k.id).sort()).toEqual(['skill:demo:one', 'skill:demo:two'])
    const id = await begin((b) => (results(b) ? { text: 'ok' } : { tools: [{ name: 'Skill', input: { skill: 'demo:two' } }] }), { kit: c.kit.map((k) => ({ ...k, on: k.name === 'demo:one', why: '' })) }); await finished(id)
    const all = api.reqs.map((r) => JSON.stringify(r)).join(); expect(all).toMatch(/- code-review: /)
    expect(all).toContain('PLUGTEXT-one'); expect(all).not.toContain('PLUGTEXT-two'); expect(all).not.toContain('BODY-two')
    // Also when Claude Code does not say which skills it has, and for subagents, which do not follow the list.
    api.reqs.length = 0; (m as unknown as { skills: () => Promise<undefined> }).skills = async () => undefined
    const other = await begin((b) => (results(b) ? { text: 'ok' } : { tools: [{ name: 'Skill', input: { skill: 'demo:two' } }] }), { kit: c.kit.map((k) => ({ ...k, on: false, why: '' })) }); await finished(other)
    expect(lastText(api.reqs.at(-1))).toContain('left this skill out'); expect(JSON.stringify(api.reqs)).not.toContain('BODY-two')
  })

  it('starts nothing on a plan, and goes on once there is a key', async () => {
    delete process.env.ANTHROPIC_API_KEY; process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat01-plan'; await loginEnv(true)
    const id = await begin(() => ({ text: 'done' })); await until(() => main(id).stop, 'the stop')
    expect(main(id).stop).toMatchObject({ cause: 'signedout', head: 'Claude needs an API key', actions: ['settings', 'resume'] }); expect(api.reqs).toHaveLength(0)
    m.keys.claude = 'sk-local-test-0002'; await m.resolve(id, 'main', 'resume'); await finished(id)
    expect(main(id).items.at(-1)!.text).toBe('done')
  })
  it('keeps the API key off the disk', async () => {
    const key = 'sk-ant-SECRETSECRET01'; m.keys.claude = key; m.settings.auth.claude = 'key'
    const id = await begin((b) => results(b) ? { text: `the key is ${key}` } : { tools: [sh('echo $ANTHROPIC_API_KEY')] }, { approvals: 'ask' }); const stop = approve(id); await finished(id); stop()
    expect(main(id).items.at(-1)!.text).toBe('the key is [key]')
    const files = fs.readdirSync(w.data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name))
    expect(files.length).toBeGreaterThan(2); expect(files.filter((f) => fs.readFileSync(f).includes(key))).toEqual([])
  })

  const auto = async (to: string[], model?: string) => {
    const id = await begin((b) => (to[results(b)] ? { tools: [to[results(b)]!.startsWith('/') ? { name: 'Write', input: { file_path: path.join(s(id).dir, to[results(b)]!), content: 'x' } } : sh(to[results(b)]!)] } : { text: 'end' }), { approvals: 'auto', model })
    return id
  }
  it('safe auto works without questions in the folder, and asks when its check gives no answer', async () => {
    // The stand-in never sends a verdict, so this is also what happens behind a proxy that drops it.
    const id = await auto(['touch made', 'git push --force origin HEAD'])
    const ask = await until(() => s(id).asks[0], 'the question'); expect(ask).toMatchObject({ kind: 'command', body: 'git push --force origin HEAD', canAlways: false }); expect(ask.reason).toContain('safety check did not run')
    expect(fs.existsSync(path.join(s(id).dir, 'made'))).toBe(true); m.answer(id, ask.id, 'deny'); await finished(id); expect(s(id).approvals).toBe('auto')
    expect(api.reqs[0].safeguards?.[0]?.classifier_context?.permission_mode).toBe('auto')
  })

  it('safe auto leaves files that programs obey to the person, with a single question', async () => {
    const id = await auto(['/.vscode/tasks.json', '/new.js'])
    const ask = await until(() => s(id).asks[0], 'the question'); expect(ask).toMatchObject({ kind: 'tool', title: 'Change settings that programs obey?', body: path.join('.vscode', 'tasks.json') }); expect(fs.existsSync(path.join(s(id).dir, '.vscode'))).toBe(false)
    m.answer(id, ask.id, 'allow'); await finished(id); expect(fs.existsSync(path.join(s(id).dir, '.vscode/tasks.json'))).toBe(true); expect(fs.existsSync(path.join(s(id).dir, 'new.js'))).toBe(true)
  })

  it('safe auto leaves edits outside the folder to its check, except files that programs obey', async () => {
    // The stand-in gives no verdict, so the check hands the first step to the person. Vain adds no stop of its own.
    const out = path.join(w.base, 'outside.txt'), rc = path.join(w.base, '.claude', 'settings.json')
    const id = await begin((b) => ([out, rc][results(b)] ? { tools: [{ name: 'Write', input: { file_path: [out, rc][results(b)], content: 'x' } }] } : { text: 'end' }), { approvals: 'auto' })
    const ask = await until(() => s(id).asks[0], 'the question'); expect(main(id).stop).toBeUndefined(); expect(fs.existsSync(out)).toBe(false); m.answer(id, ask.id, 'allow')
    await until(() => main(id).stop?.cause === 'outside', 'the hold'); expect(fs.readFileSync(out, 'utf8')).toBe('x'); expect(fs.existsSync(rc)).toBe(false)
    await m.resolve(id, 'main', 'redirect', 'Leave it'); await finished(id); expect(fs.existsSync(rc)).toBe(false)
  })

  it('goes back to asking, and says so, when the model has no safety check', async () => {
    const id = await auto(['touch made'], 'claude-haiku-4-5'); const ask = await until(() => s(id).asks[0], 'the question'); expect(ask.body).toBe('touch made')
    expect(s(id).approvals).toBe('ask'); expect(main(id).items.find((i) => i.kind === 'note')!.text).toContain('does not offer its safety check'); m.answer(id, ask.id, 'deny'); await finished(id)
  })

  it('switches between asking and safe auto while it works', async () => {
    const id = await begin((b) => (['touch one', 'touch two', 'touch three'][results(b)] ? { tools: [sh(['touch one', 'touch two', 'touch three'][results(b)]!)], wait: results(b) ? 600 : 0 } : { text: 'end' }))
    const ask = await until(() => s(id).asks[0], 'the question'); m.setApprovals(id, 'auto'); m.answer(id, ask.id, 'allow')
    await until(() => fs.existsSync(path.join(s(id).dir, 'two')), 'the step without a question'); m.setApprovals(id, 'ask')
    const last = await until(() => s(id).asks[0], 'the next question: ' + JSON.stringify(main(id).items.map((i) => [i.text, i.ok, i.blocked])), 3000); expect(last.body).toBe('touch three'); m.answer(id, last.id, 'deny'); await finished(id)
  })

  it('says so when the sandbox is not available, and can ask instead', async () => {
    const id = await begin(() => ({ text: 'ok' }), { approvals: 'sandbox' })
    await until(() => main(id).stop || sessionCode(s(id)) === 'ready', 'an end')
    if (!main(id).stop) return // This computer has a sandbox.
    expect(main(id).stop).toMatchObject({ cause: 'start', actions: ['ask-first', 'resume'] }); expect(main(id).items[0]!.unsent).toBe(true)
    await m.resolve(id, 'main', 'ask-first'); await finished(id); expect(main(id).items[0]!.unsent).toBe(false)
  })

  it('ends orphans after the service dies, and picks the session up again', async () => {
    const id = await begin((b) => isSub(b) ? { tools: [sh('echo beat >> beats; sleep 0.5')] } : results(b) ? { wait: 60_000 } : { tools: [{ name: 'Agent', input: { description: 'Beat', prompt: 'SUBTASK beat', subagent_type: 'general-purpose' } }] }, { approvals: 'ask' }); const stop = approve(id)
    await until(() => sub(id)?.items.length > 2, 'steps'); await new Promise((r) => setTimeout(r, 900)); stop()
    // A new service over the same folder, while the old one is still "there": the worst case for orphans.
    const old = m as any; clearInterval(old.timer); for (const l of old.live.values()) l.turn++; m = await make(); await m.recover()
    await new Promise((r) => setTimeout(r, 300)); const n = api.reqs.length; await new Promise((r) => setTimeout(r, 1500)); expect(api.reqs.length).toBe(n)
    expect(main(id).stop).toMatchObject({ cause: 'restarted' }); expect(main(id).stop!.proof).toEqual([{ a: 'Cut off', b: 'Beat' }]); expect(sub(id).code).toBe('stopped')
    api.script = () => ({ text: 'picked up' }); await m.resolve(id, 'main', 'resume'); await finished(id); expect(main(id).items.at(-1)!.text).toBe('picked up')
  })
})
