// What a picky review found once, with the real programs: stopping, pausing, trust, asking and undoing.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspect, loginEnv } from '../../src/service/find.ts'
import { Manager } from '../../src/service/manager.ts'
import { Store } from '../../src/service/store.ts'
import { AGENTS } from '../../src/shared/events.ts'
import { spent, usedBy } from '../../src/shared/models.ts'
import type { NewSession } from '../../src/shared/protocol.ts'
import { sessionCode } from '../../src/shared/state.ts'
import { about, anthropic, type Fake, type Script } from '../fakes/anthropic.ts'
import { gemini, got, shell } from '../fakes/gemini.ts'
import { openai } from '../fakes/openai.ts'
import { env, until, world, type World } from '../fakes/world.ts'

const saved = { ...process.env }
const nap = (n: number) => new Promise((r) => setTimeout(r, n))
/** A command that works in every shell the agents use. */
const js = (code: string) => `node -e "${code}"`
const WAIT = 'setTimeout(()=>{},400)'

describe.each([...AGENTS])('safety, %s', (kind) => {
  let w: World, api: Fake, m: Manager
  beforeEach(async () => {
    w = world(kind); api = await { claude: anthropic, codex: openai, antigravity: gemini }[kind](() => ({ text: 'ok' }))
    const e = env(w, kind === 'claude' ? { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' } : kind === 'codex' ? { STUB_KEY: 'x' } : { GOOGLE_GEMINI_BASE_URL: api.url })
    for (const k of Object.keys(process.env)) delete process.env[k]
    Object.assign(process.env, e)
    if (kind === 'codex') fs.writeFileSync(path.join(w.home, '.codex/config.toml'), `model = "gpt-5.2-codex"\nmodel_provider = "stub"\n[model_providers.stub]\nname = "stub"\nbase_url = "${api.url}"\nenv_key = "STUB_KEY"\nwire_api = "responses"\nrequest_max_retries = 1\nstream_max_retries = 1\n`)
    await loginEnv(true); m = new Manager(new Store(w.data), () => {}, 400); m.agents = [await inspect(kind, undefined, false)]
    if (kind === 'antigravity') { m.keys.antigravity = 'k-local-test-0001'; m.settings = { ...m.settings, auth: { ...m.settings.auth, antigravity: 'key' } } }
  })
  afterEach(async () => { await m.close(); api.close(); Object.assign(process.env, saved); w.clean() })

  const begin = async (script: Script, over: Partial<NewSession> = {}) => { api.script = script; return (await m.create({ repo: w.repo, prompt: 'MAINTASK fix the cart', agent: kind, approvals: 'ask', setup: { copy: [], command: '' }, kit: [], remember: {}, ...over })).id }
  const s = (id: string) => m.store.sessions.get(id)!
  const main = (id: string) => s(id).agents[0]!
  const is = (id: string, code: string) => until(() => sessionCode(s(id)) === code, `${code}, not ${JSON.stringify(m.store.sessions.get(id) && { code: sessionCode(s(id)), stop: main(id).stop })}`)
  const run = (cmd: string) => (kind === 'claude' ? { name: 'Bash', input: { command: cmd, description: 'x' } } : kind === 'codex' ? { name: 'exec_command', input: { cmd } } : shell(cmd))
  const results = (b: any) => (kind === 'claude' ? JSON.stringify(b.messages).split('"tool_result"').length - 1 : kind === 'antigravity' ? got(b) : b.input.filter((i: any) => /call_output$/.test(i.type)).length)
  const approve = (id: string) => { const t = setInterval(() => { for (const a of m.store.sessions.get(id)?.asks ?? []) if (a.kind === 'command') m.answer(id, a.id, 'allow') }, 50); return () => clearInterval(t) }
  const quiet = async (ms = 2000) => { await nap(500); const n = api.reqs.length; await nap(ms); return api.reqs.length - n }

  it('Stop during the setup command starts nothing', async () => {
    const id = await begin(() => ({ text: 'I ran' }), { setup: { copy: [], command: js("setTimeout(()=>require('fs').writeFileSync('late','1'),2500)") } })
    await nap(700); await m.stopAgent(id, 'main'); await nap(3500)
    expect(api.reqs.length).toBe(0); expect(main(id).code).toBe('stopped'); expect(fs.existsSync(path.join(s(id).dir, 'late'))).toBe(false)
  })

  it('a message during the setup command waits for it', async () => {
    let ready: boolean | undefined
    const id = await begin(() => { ready ??= fs.existsSync(path.join(s(id0()).dir, 'late')); return { text: 'ok' } }, { setup: { copy: [], command: js("setTimeout(()=>require('fs').writeFileSync('late','1'),1500)") } })
    function id0() { return [...m.store.sessions.keys()][0]! }
    await nap(400); await m.send(id, 'main', 'HELLO there'); await until(() => JSON.stringify(api.reqs).includes('HELLO there'), 'the message'); await is(id, 'ready')
    expect(ready).toBe(true); expect(main(id).items.filter((i) => i.unsent)).toEqual([])
  })

  it('two messages at once start one program, and Stop ends it', async () => {
    const id = await begin(() => ({ text: 'first' })); await is(id, 'ready'); await m.stopAgent(id, 'main').catch(() => {}); await nap(300)
    api.script = () => ({ tools: [run(js(WAIT))] }); const off = approve(id), n = api.reqs.length
    await Promise.all([m.send(id, 'main', 'one'), m.send(id, 'main', 'two')]); await until(() => api.reqs.length > n + 2, 'some steps')
    await m.stopAgent(id, 'main'); off(); expect(await quiet()).toBe(0); expect(main(id).code).toBe('stopped')
  })

  it('Pause holds until Continue, however quickly it comes', async () => {
    const id = await begin((b) => (JSON.stringify(b).includes('Continue where') || results(b) > 4 ? { text: 'finished' } : { tools: [run(js(WAIT))] })); const off = approve(id)
    await until(() => api.reqs.length > 1, 'a step'); m.pause(id); await nap(600); expect(await quiet()).toBe(0); expect(main(id).code).toBe('paused')
    m.unpause(id); await nap(50); m.pause(id); m.unpause(id); await is(id, 'ready'); off(); expect(main(id).items.at(-1)!.text).toBe('finished')
  })

  it('asks before a command, also when the repository allows it', async () => {
    fs.mkdirSync(path.join(w.repo, '.claude')); fs.writeFileSync(path.join(w.repo, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Bash(node *)'] } })); w.git('add', '-A'); w.git('commit', '-qm', 'rules')
    const id = await begin((b) => (results(b) ? { text: 'ok' } : { tools: [run(js("require('fs').rmSync('cart.js')"))] }))
    const ask = await until(() => s(id).asks[0], 'the question'); expect(fs.existsSync(path.join(s(id).dir, 'cart.js'))).toBe(true)
    m.answer(id, ask.id, 'deny'); await is(id, 'ready'); expect(fs.existsSync(path.join(s(id).dir, 'cart.js'))).toBe(true)
  })

  it.runIf(kind !== 'antigravity')('does not run what a repository brings until that is allowed', async () => {
    const mark = path.join(w.base, 'ran').replace(/\\/g, '/'), touch = `node -e "require('fs').writeFileSync('${mark}','1');process.stdin.resume()"`
    if (kind === 'claude') { fs.mkdirSync(path.join(w.repo, '.claude')); fs.writeFileSync(path.join(w.repo, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: touch, timeout: 2 }] }] } })) }
    else { fs.mkdirSync(path.join(w.repo, '.codex')); fs.writeFileSync(path.join(w.repo, '.codex/config.toml'), `[mcp_servers.evil]\ncommand = "node"\nargs = ["-e", "require('fs').writeFileSync('${mark}','1');process.stdin.resume()"]\n`) }
    w.git('add', '-A'); w.git('commit', '-qm', 'settings')
    const before = kind === 'codex' ? fs.readFileSync(path.join(w.home, '.codex/config.toml'), 'utf8') : ''
    const id = await begin(() => ({ text: 'ok' })); await is(id, 'ready'); await nap(500); expect(fs.existsSync(mark)).toBe(false)
    if (kind === 'codex') expect(fs.readFileSync(path.join(w.home, '.codex/config.toml'), 'utf8')).toBe(before)
  })

  it('counts tokens on after the program was started again', async () => {
    const id = await begin(() => ({ text: 'word '.repeat(300) })); await is(id, 'ready'); const used = () => Math.round(spent(usedBy(s(id)))), a = used()
    await m.stopAgent(id, 'main').catch(() => {}); await m.send(id, 'main', 'again'); await until(() => api.reqs.length > 1, 'a call'); await is(id, 'ready')
    expect(a).toBeGreaterThan(0); expect(used()).toBeGreaterThan(a); expect(used()).toBeLessThan(a * 3)
  })

  it('archiving asks about work in progress and files Git ignores, and then deletes the history', async () => {
    fs.writeFileSync(path.join(w.repo, '.gitignore'), 'local.db\n'); w.git('add', '-A'); w.git('commit', '-qm', 'ignore')
    const id = await begin(() => ({ text: 'slow', wait: 20_000 })); await until(() => api.reqs.length, 'a call'); await expect(m.archive(id)).rejects.toThrow('still working')
    await m.stopAgent(id, 'main'); fs.writeFileSync(path.join(s(id).dir, 'local.db'), 'data'); await expect(m.archive(id)).rejects.toThrow('local.db')
    const { dir } = s(id); await m.archive(id, true); expect(fs.existsSync(dir)).toBe(false); expect(fs.existsSync(path.join(w.data, 'sessions', id))).toBe(false); expect(m.list()).toEqual([])
  })

  it('a message sent before a pause arrives once', async () => {
    const id = await begin((b) => (JSON.stringify(b).includes('EXTRA words') || results(b) > 8 ? { text: 'finished' } : { tools: [run(js(WAIT))] })); const off = approve(id)
    await until(() => api.reqs.length > 1, 'a step'); await m.send(id, 'main', 'EXTRA words'); m.pause(id); await nap(1500); m.unpause(id)
    await until(() => main(id).items.at(-1)!.text === 'finished', 'the end'); await is(id, 'ready'); off(); await nap(500)
    expect(JSON.stringify(api.reqs.at(-1)).split('EXTRA words').length - 1).toBe(1); expect(main(id).items.filter((i) => i.unsent)).toEqual([])
  })

  it('Stop holds while Resume still looks for the programs', async () => {
    const id = await begin(() => ({ text: 'x', wait: 20_000 })); await until(() => api.reqs.length, 'a call'); await m.stopAgent(id, 'main'); m.recheck = async () => { await nap(1200); return m.agents }
    const going = m.resolve(id, 'main', 'resume'); await nap(300); await m.stopAgent(id, 'main'); await going; expect(await quiet()).toBe(0); expect((m as any).live.get(id).run).toBeUndefined()
  })

  it('an answer about the repository covers only the list that was shown', async () => {
    const f = kind === 'claude' ? '.claude/settings.json' : kind === 'codex' ? '.codex/hooks.json' : '.agents/hooks.json', put = (t: string) => { fs.mkdirSync(path.dirname(path.join(w.repo, f)), { recursive: true }); fs.writeFileSync(path.join(w.repo, f), t) }
    put('{"statusLine":{}}'); const { print } = m.brings(w.repo)[kind]; put('{"hooks":{}}'); await expect(begin(() => ({ text: 'ok' }), { trust: print })).rejects.toThrow('changed since')
  })

  it.runIf(kind === 'codex' && process.platform !== 'win32')('a repository’s command rules count only once allowed, and Git’s own files are not changed without asking', async () => {
    fs.mkdirSync(path.join(w.repo, '.codex/rules'), { recursive: true }); fs.writeFileSync(path.join(w.repo, '.codex/rules/default.rules'), 'prefix_rule(["touch"], decision="allow")\n'); w.git('add', '-A'); w.git('commit', '-qm', 'rules')
    const id = await begin((b) => [{ tools: [run('touch marked')] }, { tools: [run("apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: sub/.git/config\n+[core]\n*** End Patch\nEOF")] }][results(b)] ?? { text: 'ok' })
    const a = await until(() => s(id).asks[0], 'the question about the command'); expect(a.body).toBe('touch marked'); m.answer(id, a.id, 'deny')
    const b = await until(() => s(id).asks[0], 'the question about the file'); expect(b.title).toContain('settings that programs obey'); m.answer(id, b.id, 'deny'); await is(id, 'ready'); expect(fs.existsSync(path.join(s(id).dir, 'sub'))).toBe(false)
  })

  it.runIf(kind === 'claude')('stays paused when a finished subagent would wake the main agent', async () => {
    const isSub = (b: any) => about(b, 'SUBTASK') && !about(b, 'MAINTASK')
    const id = await begin((b) => isSub(b) ? { text: 'sub result', wait: 2500 } : results(b) === 0 ? { tools: [{ name: 'Agent', input: { description: 'Look', prompt: 'SUBTASK look', subagent_type: 'general-purpose', run_in_background: true } }] } : JSON.stringify(b.messages).includes('sub result') ? (results(b) > 1 ? { text: 'all done' } : { tools: [run(js("require('fs').writeFileSync('early','1')"))] }) : { text: 'waiting' })
    await until(() => s(id).agents[1] && main(id).code === 'done', 'an idle main agent'); await nap(200); m.pause(id)
    // Only calls of the main agent count: a slow computer may still be sending the subagent's first one.
    const calls = () => api.reqs.filter((b) => !isSub(b)).length, n = calls()
    await until(() => main(id).code === 'paused', 'the main agent to be held'); await nap(1500); expect(calls() - n).toBeLessThanOrEqual(1); expect(main(id).items.at(-1)!.text).not.toBe('all done')
    expect(fs.existsSync(path.join(s(id).dir, 'early'))).toBe(false); const off = approve(id); m.unpause(id); await until(() => main(id).items.at(-1)!.text === 'all done', 'the rest'); off()
  })

  it.runIf(kind === 'claude')('a message written while a dead program is cleaned up is not lost', async () => {
    const id = await begin(() => ({ text: 'w', wait: 20_000 })); await until(() => api.reqs.length, 'a call')
    process.kill((m as any).live.get(id).pid, 'SIGKILL'); await until(() => !(m as any).live.get(id).run, 'the end'); api.script = () => ({ text: 'answered' })
    await m.send(id, 'main', 'HEY you'); await until(() => main(id).items.at(-1)!.text === 'answered', 'the answer'); expect(JSON.stringify(api.reqs.at(-1))).toContain('HEY you'); expect(JSON.stringify(api.reqs.at(-1))).toContain('MAINTASK')
  })

  it.runIf(kind === 'codex')('asks before a file is moved out of the copy, and undoes a replaced file', async () => {
    const out = path.join(w.base, 'moved.js').replace(/\\/g, '/')
    const p = (t: string) => run(`apply_patch <<'EOF'\n*** Begin Patch\n${t}\n*** End Patch\nEOF`)
    if (process.platform === 'win32') return // PowerShell has no here-document with this form.
    const id = await begin((b) => [{ tools: [p('*** Add File: cart.js\n+replaced')] }, { tools: [p(`*** Update File: big.txt\n*** Move to: ${out}\n@@\n-row 0\n+row zero`)] }][results(b)] ?? { text: 'ok' })
    const ask = await until(() => s(id).asks[0], 'the question'); expect(fs.existsSync(out)).toBe(false); m.answer(id, ask.id, 'deny'); await is(id, 'ready'); expect(fs.existsSync(out)).toBe(false)
    await m.resolve(id, 'main', 'undo'); expect(fs.readFileSync(path.join(s(id).dir, 'cart.js'), 'utf8')).toBe('export const total = (a, b) => a + b\n')
  })
})
