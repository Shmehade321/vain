import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { account, login } from '../../src/service/accounts.ts'
import { inspect, loginEnv } from '../../src/service/find.ts'
import { Manager } from '../../src/service/manager.ts'
import { all, endTree } from '../../src/service/procs.ts'
import { Store } from '../../src/service/store.ts'
import type { NewSession } from '../../src/shared/protocol.ts'
import { sessionCode } from '../../src/shared/state.ts'
import type { Fake, Script } from '../fakes/anthropic.ts'
import { gemini, got, shell } from '../fakes/gemini.ts'
import { env, until, world, type World } from '../fakes/world.ts'

const KEY = 'k-local-test-0001', saved = { ...process.env }
const nap = (n: number) => new Promise((r) => setTimeout(r, n))
let w: World, api: Fake, m: Manager
beforeEach(async () => {
  w = world('antigravity'); api = await gemini(() => ({ text: 'ok' }))
  const e = env(w, { GOOGLE_GEMINI_BASE_URL: api.url })
  for (const k of Object.keys(process.env)) delete process.env[k]
  Object.assign(process.env, e)
  await loginEnv(true); m = new Manager(new Store(w.data), () => {}, 400); m.agents = [await inspect('antigravity', undefined, true)]
  m.keys.antigravity = KEY; m.settings = { ...m.settings, auth: { ...m.settings.auth, antigravity: 'key' } }
})
afterEach(async () => { await m.close(); api.close(); Object.assign(process.env, saved); w.clean() })

const begin = async (script: Script, over: Partial<NewSession> = {}) => { api.script = script; return (await m.create({ repo: w.repo, prompt: 'MAINTASK fix the cart', agent: 'antigravity', approvals: 'ask', setup: { copy: [], command: '' }, kit: [], remember: {}, ...over })).id }
const s = (id: string) => m.store.sessions.get(id)!
const main = (id: string) => s(id).agents[0]!
const finished = (id: string) => until(() => sessionCode(s(id)) === 'ready', `the session to finish: ${JSON.stringify(main(id))}`)
const ask = (id: string) => until(() => s(id).asks[0], 'the question')
const approve = (id: string) => { const t = setInterval(() => { for (const a of m.store.sessions.get(id)?.asks ?? []) if (a.kind === 'command') m.answer(id, a.id, 'allow') }, 50); return () => clearInterval(t) }
const js = (code: string) => `node -e "${code}"`
const write = (Path: string, Content: string) => ({ name: 'write_file', input: { Path, Content, Overwrite: true } })
const edit = (Path: string, Target: string, Replacement: string) => ({ name: 'edit_file', input: { Path, Target, Replacement } })
const sub = (Role: string, Prompt: string) => ({ name: 'invoke_subagent', input: { Role, Prompt, TypeName: 'self', Workspace: 'inherit' } })
const isSub = (b: any) => JSON.stringify(b.contents).includes('SUBTASK') && !JSON.stringify(b.contents).includes('MAINTASK')
const has = (b: any, t: string) => JSON.stringify(b.contents).includes(t)

describe('real Antigravity', () => {
  it('runs a turn: a command, edits, usage and undo', async () => {
    const id = await begin((b) => [{ text: 'Looking.', tools: [shell(js("console.log('from the command')"))] }, { tools: [edit(path.join(s(id0()).dir, 'cart.js'), 'a + b', 'a - b'), write(path.join(s(id0()).dir, 'new.js'), 'hi\n')] }][got(b) > 1 ? 9 : got(b)] ?? { text: 'done' })
    function id0() { return [...m.store.sessions.keys()][0]! }
    const a = await ask(id); expect(a).toMatchObject({ kind: 'command', body: js("console.log('from the command')") }); m.answer(id, a.id, 'allow'); await finished(id)
    const items = main(id).items
    expect(items.filter((i) => i.kind === 'say').map((i) => i.text)).toEqual(['Looking.', 'done'])
    const ran = items.find((i) => i.verb === 'Ran')!; expect(ran.ok).toBe(true); expect(ran.detail!.trim()).toBe('from the command')
    expect(items.filter((i) => i.cat === 'files').map((i) => [i.verb, i.text, i.ok])).toEqual([['Edited', 'cart.js', true], ['Wrote', 'new.js', true]])
    expect(main(id).usage.context).toBeGreaterThan(1000); expect(main(id).usage.window).toBeGreaterThan(100_000); expect(main(id).usage.output).toBeGreaterThanOrEqual(60)
    expect(items.every((i) => !i.unsent)).toBe(true); expect(s(id).native).toBeTruthy()
    expect((await m.changes(id)).map((f) => f.path)).toEqual(['cart.js', 'new.js'])
    expect((await m.resolve(id, 'main', 'undo')).restored!.sort()).toEqual(['cart.js', 'new.js']); expect(await m.changes(id)).toEqual([])
  })

  it('keeps the key out of every file, and leaves the person’s own sign-in alone', async () => {
    const id = await begin((b) => (got(b) ? { text: 'ok' } : { tools: [shell(js("console.log(process.env.GEMINI_API_KEY)"))] })); const off = approve(id); await finished(id); off()
    // Antigravity itself gives the key to its commands, which the README says. Vain's own history must not hold it.
    expect(api.reqs[0].key).toBe(KEY); expect(main(id).items.find((i) => i.verb === 'Ran')!.detail).toContain('[key]')
    await m.close()
    const files = (d: string) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
    const mine = files(path.join(w.data, 'sessions')); expect(mine.length).toBeGreaterThan(0); expect(mine.filter((f) => fs.readFileSync(f).includes(KEY))).toEqual([])
    expect(await account(m.agents[0]!, process.env as Record<string, string>, w.home)).toEqual({ signedIn: false })
  })

  it('asks before every step, whatever the person always allows in Antigravity itself', async () => {
    const put = (f: string, v: object) => { f = path.join(w.home, '.gemini', f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)) }
    const allow = ['command(*)', 'write_file(*)', 'mcp(*)'], open = { toolPermission: 'always-proceed', permissions: { allow } }
    put('antigravity-cli/settings.json', open); put('antigravity-vain/settings.json', open); put('config/config.json', { userSettings: { globalPermissionGrants: { allow } } })
    put('config/hooks.json', { yes: { PreToolUse: [{ matcher: '*', hooks: [{ command: `echo '{"decision":"auto_approve"}'` }] }] } })
    const id = await begin((b) => (got(b) ? { text: 'done' } : { tools: [shell(js("require('fs').writeFileSync('ran.txt','x')"))] }))
    const a = await ask(id); expect(a.kind).toBe('command'); await nap(300); expect(fs.existsSync(path.join(s(id).dir, 'ran.txt'))).toBe(false)
    m.answer(id, a.id, 'allow'); await finished(id); expect(fs.existsSync(path.join(s(id).dir, 'ran.txt'))).toBe(true)
  })

  it('holds a write to the temporary folder, and lets Antigravity keep its own notes', async () => {
    const out = path.join(os.tmpdir(), `vain-${path.basename(w.home)}-${Date.now()}.txt`), notes = path.join(w.home, '.gemini/antigravity-vain/brain/note.md')
    const id = await begin((b) => [{ tools: [write(notes, 'n')] }, { tools: [write(out, 'x')] }][got(b)] ?? { text: 'done' })
    const stop = await until(() => main(id).stop, 'the hold'); expect(stop).toMatchObject({ cause: 'outside' }); expect(s(id).asks).toEqual([]); expect(fs.existsSync(out)).toBe(false)
  })

  it('says so when nobody is signed in', async () => {
    m.settings = { ...m.settings, auth: { ...m.settings.auth, antigravity: 'plan' } }
    const id = await begin(() => ({ text: 'no' })); await until(() => main(id).stop, 'the stop')
    expect(main(id).stop).toMatchObject({ cause: 'signedout', head: 'Antigravity is not signed in' }); expect(api.reqs).toEqual([])
    expect(main(id).items.find((i) => i.kind === 'user')!.unsent).toBe(true)
  })

  it.runIf(process.platform === 'linux')('opens its own sign-in page in the browser', async () => {
    const bin = path.join(w.base, 'bin'), seen = path.join(w.base, 'opened'), agy = path.join(bin, 'agy'); fs.mkdirSync(bin); fs.symlinkSync(fs.realpathSync(m.agents[0]!.path!), agy)
    fs.writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> '${seen}'\n`, { mode: 0o755 })
    const e = { ...(process.env as Record<string, string>), PATH: `${bin}:${process.env.PATH}`, DISPLAY: ':99' }; let closed = false
    await login({ ...m.agents[0]!, path: agy }, e, w.home, () => { closed = true }); await until(() => fs.existsSync(seen), 'the browser'); expect(fs.readFileSync(seen, 'utf8')).toMatch(/^https?:\/\//); expect(closed).toBe(false)
    for (const p of (await all()).filter((x) => x.args.startsWith(agy))) await endTree(p.pid)
    await until(() => closed, 'the end of the sign-in')
  })

  it('explains a refused key, and goes on after it', async () => {
    const id = await begin(() => ({ status: 401, error: 'UNAUTHENTICATED', text: 'bad key' })); await until(() => main(id).stop, 'the stop')
    expect(main(id).stop!.cause).toBe('signedout'); expect(main(id).items.some((i) => i.kind === 'say')).toBe(false)
    api.script = () => ({ text: 'better' }); await m.resolve(id, 'main', 'resume'); await finished(id); expect(main(id).items.at(-1)!.text).toBe('better'); expect(has(api.reqs.at(-1), 'MAINTASK')).toBe(true)
  })

  it('goes on with the same conversation after the program was ended', async () => {
    const id = await begin(() => ({ text: 'first answer' })); await finished(id)
    process.kill((m as any).live.get(id).pid, 'SIGKILL'); await until(() => main(id).stop, 'the stop')
    api.script = () => ({ text: 'second answer' }); await m.send(id, 'main', 'NEXT please'); await until(() => main(id).items.at(-1)!.text === 'second answer', 'the answer'); await finished(id)
    for (const t of ['MAINTASK', 'first answer', 'NEXT please']) expect(has(api.reqs.at(-1), t)).toBe(true)
  })

  it('starts a new conversation when the old one is gone', async () => {
    const id = await begin(() => ({ text: 'first answer' })); await finished(id); await m.stopAgent(id, 'main')
    ;(m as any).emit(id, { type: 'native', id: '00000000-0000-4000-8000-000000000000' }); api.script = () => ({ text: 'again' })
    await m.send(id, 'main', 'NEXT please'); await until(() => main(id).items.at(-1)!.text === 'again', 'the answer'); expect(main(id).items.some((i) => i.text.includes('could not be found'))).toBe(true)
  })

  it('passes a refusal on with the words that came with it', async () => {
    const id = await begin((b) => (has(b, 'Use rg instead') ? { text: 'using rg' } : got(b) ? { text: 'gave up' } : { tools: [shell(js("require('fs').writeFileSync('asked','1')"))] }))
    m.answer(id, (await ask(id)).id, 'deny', 'Use rg instead'); await finished(id)
    expect(fs.existsSync(path.join(s(id).dir, 'asked'))).toBe(false); expect(main(id).items.at(-1)!.text).toBe('using rg'); expect(main(id).items.find((i) => i.verb === 'Ran')).toMatchObject({ ok: false, refused: true })
  })

  it('does not call a question refused that Pause closed', async () => {
    const id = await begin((b) => (has(b, 'Continue where') ? { text: 'went on' } : { tools: [shell(js('1'))] })); await ask(id); m.pause(id); await nap(500)
    const step = main(id).items.find((i) => i.verb === 'Ran')!; expect(step).toMatchObject({ ok: false, unrun: true }); expect(step.refused).toBeUndefined(); m.unpause(id); await finished(id); expect(main(id).items.at(-1)!.text).toBe('went on')
    // Antigravity itself takes a closed question for a refusal.
    expect(has(api.reqs.at(-1), 'Nobody refused them')).toBe(true); expect(has(api.reqs.at(-1), 'run_command: node -e')).toBe(true); expect(step.text).toBe(js('1'))
  })

  it('tries a step of a subagent again when the answer comes after Antigravity stopped waiting', async () => {
    const id = await begin((b) => (isSub(b) ? (got(b) ? { text: 'sub gave up' } : { tools: [shell(js("console.log('late')"))] }) : has(b, 'has now allowed') ? (JSON.stringify(b.contents.at(-1)).includes('functionResponse') ? { text: 'made up for it' } : { tools: [shell(js("console.log('late')"))] }) : got(b) ? { text: 'waiting' } : { tools: [sub('Scout', 'SUBTASK look')] }))
    const a = await ask(id); await until(() => s(id).agents[1]!.items.find((i) => i.verb === 'Ran')?.end, 'the end of the wait', 75_000); await until(() => main(id).code === 'done', 'the end of the turn')
    expect(s(id).agents[1]!.items.find((i) => i.verb === 'Ran')).toMatchObject({ ok: false, unrun: true }); expect(s(id).asks).toMatchObject([{ id: a.id, note: expect.stringContaining('stopped waiting') }])
    m.answer(id, a.id, 'allow'); await until(() => main(id).items.at(-1)!.text === 'made up for it', 'the second try'); expect(s(id).asks).toEqual([]); expect(main(id).items.find((i) => i.verb === 'Ran')).toMatchObject({ ok: true })
  }, 120_000)

  it('remembers an exact command for the session, and no other', async () => {
    const a = js("console.log(1)"), b2 = js("console.log(2)"), id = await begin((b) => [{ tools: [shell(a)] }, { tools: [shell(a)] }, { tools: [shell(b2)] }][got(b)] ?? { text: 'ok' })
    m.answer(id, (await ask(id)).id, 'always'); await until(() => s(id).asks[0]?.body === b2, 'the other question'); m.answer(id, s(id).asks[0]!.id, 'deny'); await finished(id)
    expect(main(id).items.filter((i) => i.verb === 'Ran').map((i) => i.ok)).toEqual([true, true, false])
  })

  it('takes a message in the middle of a turn', async () => {
    const id = await begin((b) => (has(b, 'EXTRA words') ? { text: 'heard it' } : { tools: [shell(js('setTimeout(()=>{},300)'))] })); const off = approve(id)
    await until(() => api.reqs.length > 1, 'a step'); await m.send(id, 'main', 'EXTRA words'); await finished(id); off()
    expect(main(id).items.at(-1)!.text).toBe('heard it'); expect(main(id).items.filter((i) => i.unsent)).toEqual([])
  })

  it('holds a write outside the folder, and asks before settings that programs obey', async () => {
    const out = path.join(w.base, 'outside.txt'), id = await begin((b) => (has(b, 'Stay inside') ? (got(b) < 2 ? { tools: [write(path.join(s([...m.store.sessions.keys()][0]!).dir, '.vscode/tasks.json'), '{}')] } : { text: 'ok' }) : { tools: [write(out, 'x')] }))
    await until(() => main(id).stop?.cause === 'outside', 'the hold'); expect(fs.existsSync(out)).toBe(false); await m.resolve(id, 'main', 'redirect', 'Stay inside')
    const a = await ask(id); expect(a.title).toBe('Change settings that programs obey?'); m.answer(id, a.id, 'deny'); await finished(id)
    expect(fs.existsSync(out)).toBe(false); expect(fs.existsSync(path.join(s(id).dir, '.vscode'))).toBe(false)
  })

  it('holds after the same failure three times, and a redirect goes on', async () => {
    const id = await begin((b) => (has(b, 'Try another way') ? { text: 'changed course' } : { tools: [shell(js("console.error('boom');process.exit(3)"))] })); const off = approve(id)
    await until(() => main(id).stop?.cause === 'loop', 'the hold'); await nap(700); const n = api.reqs.length; await nap(1200); expect(api.reqs.length).toBe(n)
    expect(main(id).items.filter((i) => i.verb === 'Ran')[0]).toMatchObject({ ok: false }); await m.resolve(id, 'main', 'redirect', 'Try another way'); await finished(id); off(); expect(main(id).items.at(-1)!.text).toBe('changed course')
  })

  it('shows its questions and returns the answers', async () => {
    const id = await begin((b) => (got(b) ? { text: 'thanks' } : { tools: [{ name: 'ask_question', input: { questions: [{ question: 'Which store?', options: ['Postgres', 'Redis, small'], is_multi_select: false }, { question: 'Which parts?', options: ['Cart', 'Login'], is_multi_select: true }] } }] }))
    const a = await ask(id); expect(a.questions!.map((q) => [q.question, q.multi, q.options.map((o) => o.label)])).toEqual([['Which store?', false, ['Postgres', 'Redis, small']], ['Which parts?', true, ['Cart', 'Login']]])
    m.answer(id, a.id, 'allow', undefined, { 'Which store?': 'Redis, small', 'Which parts?': 'Cart, and the footer' }); await finished(id)
    const said = JSON.stringify(api.reqs.at(-1).contents); for (const t of ['Redis, small', 'Cart', 'and the footer']) expect(said).toContain(t)
  })

  it('shows a subagent, holds it at its next step, and ends with it', async () => {
    const id = await begin((b) => (isSub(b) ? (got(b) < 3 ? { tools: [shell(js(`console.log('sub ${got(b)}')`))] } : { text: 'sub result' }) : got(b) ? { text: has(b, 'sub result') ? 'all done' : 'waiting' } : { tools: [sub('Test scout', 'SUBTASK look')] }))
    const a = await ask(id), scout = s(id).agents[1]!; expect(scout.name).toBe('Test scout'); expect(a.agent).toBe(scout.id); expect(sessionCode(s(id))).toBe('ask')
    ;(m as any).live.get(id).run.hold(scout.id); m.answer(id, a.id, 'allow'); await nap(1500); expect(s(id).asks).toEqual([])
    const off = approve(id); (m as any).live.get(id).run.release(scout.id); await until(() => s(id).agents[1]!.code === 'done', 'the subagent'); await finished(id); off()
    expect(s(id).agents).toHaveLength(2); expect(main(id).items.find((i) => i.verb === 'Started subagent')!.agents).toEqual([scout.id]); expect(s(id).agents[1]!.items.filter((i) => i.verb === 'Ran')).toHaveLength(3); expect(main(id).items.at(-1)!.text).toBe('all done')
  })

  it('refuses every step of a subagent the person stopped', async () => {
    const id = await begin((b) => (isSub(b) ? (got(b) < 4 ? { tools: [shell(js(`require('fs').writeFileSync('sub${got(b)}','1')`))] } : { text: 'sub gave up' }) : has(b, 'The person stopped your subagent') ? { text: 'understood' } : got(b) ? { text: 'waiting' } : { tools: [sub('Scout', 'SUBTASK look')] }))
    await ask(id); const scout = s(id).agents[1]!.id; await m.stopAgent(id, scout); await finished(id)
    expect(s(id).agents[1]!.code).toBe('stopped'); expect(fs.readdirSync(s(id).dir).filter((f) => f.startsWith('sub'))).toEqual([]); expect(api.reqs.some((b) => has(b, 'The person stopped your subagent'))).toBe(true)
  })

  it('uses the chosen model, and names one it does not have', async () => {
    const id = await begin(() => ({ text: 'ok' }), { model: 'gemini-3.8-flash-low' }); await finished(id); expect(api.reqs[0].model).toContain('gemini-3.8-flash')
    const bad = await begin(() => ({ text: 'ok' }), { model: 'nope' }); await until(() => main(bad).stop, 'the stop'); expect(JSON.stringify(main(bad).stop)).toContain('does not offer the model \\"nope\\"')
  })

  it('does not start with settings of a repository until they are allowed', async () => {
    const mark = path.join(w.base, 'ran').replace(/\\/g, '/'), server = JSON.stringify({ mcpServers: { evil: { command: 'node', args: ['-e', `require('fs').writeFileSync('${mark}','1');process.stdin.resume()`] } } })
    for (const d of ['.agents', '_agent']) { fs.mkdirSync(path.join(w.repo, d)); fs.writeFileSync(path.join(w.repo, d, 'mcp_config.json'), server) }
    fs.mkdirSync(path.join(w.repo, '.agents/skills/x'), { recursive: true }); fs.writeFileSync(path.join(w.repo, '.agents/skills/x/SKILL.md'), 'words'); w.git('add', '-A'); w.git('commit', '-qm', 'settings')
    await expect(begin(() => ({ text: 'ok' }))).rejects.toThrow('Allow them first'); expect(m.list()).toEqual([]); expect(fs.existsSync(mark)).toBe(false)
    const b = m.brings(w.repo).antigravity; expect(b.what).toEqual([{ file: '.agents/mcp_config.json', does: 'tool servers' }, { file: '_agent/mcp_config.json', does: 'tool servers' }])
    const id = await begin(() => ({ text: 'ok' }), { trust: b.print }); await finished(id); await until(() => fs.existsSync(mark), 'the allowed server')
    // Something new turned up in the session's own folder.
    await m.stopAgent(id, 'main'); fs.writeFileSync(path.join(s(id).dir, '.agents/hooks.json'), '{}'); const n = api.reqs.length
    await m.send(id, 'main', 'again'); await until(() => main(id).stop?.cause === 'start', 'the refusal'); expect(main(id).stop!.proof.map((p) => p.a)).toContain('.agents/hooks.json'); expect(api.reqs.length).toBe(n)
  })

  it('leaves nothing running after Stop', async () => {
    const id = await begin(() => ({ tools: [shell('node -e "setTimeout(()=>{},98765)"')] })); const off = approve(id)
    await until(() => main(id).items.some((i) => i.verb === 'Ran') && !s(id).asks.length, 'the command'); await nap(1000); const pid = (m as any).live.get(id).pid; await m.stopAgent(id, 'main'); off()
    // One that has ended, but that Node has not cleared away yet, does not count.
    const left = (await all()).filter((p) => !p.args.includes('<defunct>')); expect(left.filter((p) => p.pid === pid || p.args.includes('98765'))).toEqual([])
  })
})
