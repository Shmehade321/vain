import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addressFile, connect } from '../../src/app/client.ts'
import { failure, fill, printed, questionsOf } from '../../src/service/agents/antigravity.ts'
import { unwrap } from '../../src/service/agents/codex.ts'
import { claudeCatalog, front, hide } from '../../src/service/catalog.ts'
import { direct, older, tidy, which } from '../../src/service/find.ts'
import { adopt, all, born, end, endTree, label, parseMsys, parsePs, parseWindows, tree, COLD } from '../../src/service/procs.ts'
import { type Handlers, Server } from '../../src/service/server.ts'
import { copyFiles } from '../../src/service/setup.ts'
import { own } from '../../src/service/paths.ts'
import { brought, covers, instructions } from '../../src/service/trust.ts'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vain unit-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
const put = (f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t) }

describe('what Antigravity says', () => {
  it('tells a failure from an answer', () => {
    expect(failure('All done ⚠ careful')).toBeUndefined()
    expect(failure('\n⚠ agent executor error: generating and executing: Error 401, Message: bad key, Status: UNAUTHENTICATED, Details: []\n')).toEqual({ message: 'Error 401, Message: bad key, Status: UNAUTHENTICATED, Details: []', status: 401, kind: 'unauthorized' })
    expect(failure('⚠ Error 503, Message: busy')).toEqual({ message: 'Error 503, Message: busy', status: 503 })
  })
  it('shows what a command printed, without the sentence before it', () => {
    expect(printed('Command exited with code 1.\n\nCommand output:\nboom\n')).toBe('boom\n'); expect(printed('Command exited with code 0.\n\nNo output from the command.')).toBe(''); expect(printed('plain')).toBe('plain')
  })
  it('turns its form into questions, and the answers back into the form', () => {
    const one = (...t: string[]) => t.map((title, i) => ({ const: String(i + 1), title }))
    const form = questionsOf({ properties: { q1: { type: 'string', title: 'Store?', oneOf: one('Redis', 'Redis, small') }, q1_other: { type: 'string' }, q2: { type: 'array', title: 'Parts?', items: { anyOf: one('Cart', 'Login, old', 'Login') } }, q2_other: { type: 'string' } } })
    expect(form.map((f) => f.q)).toEqual([{ question: 'Store?', multi: false, options: [{ label: 'Redis' }, { label: 'Redis, small' }] }, { question: 'Parts?', multi: true, options: [{ label: 'Cart' }, { label: 'Login, old' }, { label: 'Login' }] }])
    expect(fill(form, { 'Store?': 'Redis, small', 'Parts?': 'Cart, Login, old, and $& more' })).toEqual({ q1: '2', q2: ['1', '2'], q2_other: 'and $& more' })
    expect(fill(form, { 'Store?': 'Something, Redis' })).toEqual({ q1_other: 'Something, Redis' })
  })
  it('lists what a repository brings for it, and protects those files', () => {
    for (const f of ['.agents/hooks.json', '.agents/skills/a/SKILL.md', '.agents/rules/x.md', '_agents/mcp_config.json', '.agent/plugins/p/plugin.json', '.agents/notes.md']) put(f, '{}')
    expect(brought(dir, 'antigravity').what).toEqual([{ file: '.agents/hooks.json', does: 'commands that run by themselves' }, { file: '.agent/plugins/p/plugin.json', does: 'plugins' }, { file: '_agents/mcp_config.json', does: 'tool servers' }])
    for (const d of ['.agents', '.agent', '_agents', '_agent', '.gemini']) expect(own(dir, path.join(dir, d, 'x'))).toBe(false)
    expect(own(dir, path.join(dir, 'my_agents/x'))).toBe(true)
  })
})

describe('processes', () => {
  it('reads ps on macOS and Linux, and Windows JSON', () => {
    const mac = '  501     1   0.0  12345 Tue Dec 30 09:14:02 2025     /usr/sbin/distnoted agent\n 1200   501  12,5  80000 Tue  6 Jan 09:14:03 2026     /bin/zsh -c node "my file.js"\n'
    expect(parsePs(mac)).toMatchObject([{ pid: 501, ppid: 1, memory: 12345 * 1024, args: '/usr/sbin/distnoted agent' }, { pid: 1200, cpu: 12.5, args: '/bin/zsh -c node "my file.js"' }])
    expect(parseWindows('[{"ProcessId":4,"ParentProcessId":0,"WorkingSetSize":100,"CreationDate":"13","CommandLine":null,"Name":"System"}]')).toMatchObject([{ pid: 4, args: 'System', start: '13' }]); expect(parseWindows('oops')).toEqual([])
  })
  it('builds a tree, survives loops, and names the first program that is not a shell', () => {
    const p = (pid: number, ppid: number, args = 'x') => ({ pid, ppid, args, cpu: 0, memory: 0, start: '1' })
    const t = tree([p(0, 0), p(1, 0), p(2, 1, '/bin/bash -c "npm run dev"'), p(3, 2, 'npm run dev'), p(9, 8), p(8, 9)], 2)
    expect(t.map((x) => x.pid)).toEqual([2, 3]); expect(label(t)).toBe('npm run dev'); expect(tree([p(9, 8), p(8, 9)], 8).map((x) => x.pid)).toEqual([8, 9])
  })
  it('does not take an older program for a child when Windows reuses an id', () => {
    const p = (pid: number, ppid: number, at: number) => ({ pid, ppid, at, args: 'x', cpu: 0, memory: 0, start: String(at) })
    expect(tree([p(10, 1, 500), p(11, 10, 600), p(12, 10, 100), p(13, 12, 700)], 10).map((x) => x.pid)).toEqual([10, 11])
  })
  it('finds the parent of a program Git Bash started', () => {
    const p = (pid: number, ppid: number) => ({ pid, ppid, at: pid, args: 'x', cpu: 0, memory: 0, start: '1' })
    const rows = parseMsys('      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND\n     1201       1    1201       1600  ?         197609 08:15:27 /usr/bin/bash\n     1210    1201    1201       7232  ?         197609 08:15:27 /usr/bin/sleep\nS    1211       1    1201       7300  ?         197609 08:15:27 /usr/bin/sleep\n')
    // Loose, with a helper (2716) that waits for a program of Windows (8480).
    const helper = { ...p(2716, 8224), args: '"C:\\Program Files\\Git\\bin\\..\\usr\\bin\\bash.exe" -c x' }
    expect(tree(adopt([p(1600, 1500), helper, p(8480, 2716)], [{ pid: 1201, ppid: 1, pgid: 1201, win: 1600 }, { pid: 1212, ppid: 1, pgid: 1201, win: 8480 }]), 1600).map((x) => x.pid)).toEqual([1600, 2716, 8480])
    expect(rows).toHaveLength(3); expect(tree(adopt([p(1500, 1), p(1600, 1500), p(7232, 4148), p(7300, 9999), p(8000, 9998)], rows), 1500).map((x) => x.pid)).toEqual([1500, 1600, 7232, 7300])
  })
  it('names Windows programs without their folders', () => {
    const p = (pid: number, args: string) => ({ pid, ppid: pid - 1, args, cpu: 0, memory: 0, start: '1' }), sh = '"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"'
    expect(label([p(1, sh), p(2, 'C:\\Program Files\\nodejs\\node.exe server.js --port 3000')])).toBe('node server.js --port 3000'); expect(label([p(1, sh)])).toBe('bash -c "npm run dev"')
    expect(label([p(1, '/bin/sh -c x'), p(2, '/usr/local/bin/node a.js')])).toBe('/usr/local/bin/node a.js')
  })
  it('lists the programs of this computer, quickly after the first time', async () => { for (const limit of [COLD, undefined]) expect((await all(limit)).find((p) => p.pid === process.pid)).toBeTruthy() }, 90_000)
  it('finds what a program started just before it was ended', () => {
    const p = (pid: number, ppid: number, at: number) => ({ pid, ppid, at, start: String(at), cpu: 0, memory: 0, args: 'x' })
    const known = [p(10, 1, 100), p(11, 10, 110)]
    expect(born(known, [p(1, 0, 1), p(12, 11, 120), p(13, 12, 130)]).map((x) => x.pid)).toEqual([12, 13])
    expect(born(known, [p(11, 10, 110), p(12, 11, 120)]).map((x) => x.pid)).toEqual([12])
    // The id belongs to another program now, or the child is older than the program: not ours.
    expect(born(known, [p(11, 1, 500), p(12, 11, 510), p(14, 10, 50)])).toEqual([])
  })
  it.runIf(process.platform === 'win32')('ends a program that keeps starting others', async () => {
    // Not started by Node: Node takes its children with it on Windows, and an agent's program may not.
    const code = `while ($true) { Start-Process -WindowStyle Hidden -FilePath '${process.execPath}' -ArgumentList '-e','setTimeout(()=>{},83000)'; Start-Sleep -Milliseconds 100 }`
    await all(COLD); const c = spawn('powershell.exe', ['-NoProfile', '-Command', code], { stdio: 'ignore' }), left = async () => (await all()).filter((p) => /node\.exe"?\s+-e\s+"?setTimeout\(\(\)=>\{\},83000\)/.test(p.args))
    // PowerShell can take many seconds to start on a busy computer.
    for (let n = 0; n < 30 && !(await left()).length; n++) await new Promise((r) => setTimeout(r, 500))
    await new Promise((r) => setTimeout(r, 1000)); expect((await left()).length).toBeGreaterThan(0)
    await endTree(c.pid!); const l = await left(); await end(l); expect(l.length).toBe(0)
  }, 120_000)
  it.skipIf(process.platform === 'win32')('ends the program itself even when the system lists nothing', async () => {
    put('bin/ps', '#!/bin/sh\nexit 0\n'); fs.chmodSync(path.join(dir, 'bin/ps'), 0o755); const old = process.env.PATH, c = spawn('/bin/sleep', ['79'], { stdio: 'ignore' }), gone = new Promise((r) => c.on('exit', r))
    process.env.PATH = `${dir}/bin:${old}`; try { await expect(all()).rejects.toThrow('empty'); expect(await endTree(c.pid!)).toBe(false) } finally { process.env.PATH = old }
    await gone
  })
  it.skipIf(process.platform === 'win32')('ends a real tree, and spares a process whose id was reused', async () => {
    const c = spawn('/bin/sh', ['-c', 'sleep 77 & sleep 78'], { stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 200))
    const t = tree(await all(), c.pid!); expect(t.length).toBe(3)
    expect(await end(t.map((p) => ({ pid: p.pid, start: 'another time' })))).toBe(0)
    await endTree(c.pid!); await new Promise((r) => setTimeout(r, 100)); expect((await all()).filter((p) => t.some((x) => x.pid === p.pid && x.start === p.start && !/defunct/.test(p.args)))).toEqual([])
  })
})

it('shows a Codex command as a person would type it', () => {
  for (const c of [`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command 'npm test'`, `powershell.exe -NoProfile -Command "npm test"`, `/bin/zsh -lc 'npm test'`, `bash -lc "npm test"`, 'npm test']) expect(unwrap(c), c).toBe('npm test')
})

describe('finding programs', () => {
  it('compares versions', () => { expect(older('2.1.99', '2.1.326')).toBe(true); expect(older('2.1.326', '2.1.326')).toBe(false); expect(older('3.0.0', '2.9.9')).toBe(false) })
  it('drops the variables that would confuse an agent', () => { expect(Object.keys(tidy({ ELECTRON_RUN_AS_NODE: '1', VAIN_DATA: 'x', CLAUDECODE: '1', PATH: 'p', CLAUDE_CODE_USE_BEDROCK: '1' }))).toEqual(['PATH', 'CLAUDE_CODE_USE_BEDROCK']) })
  it.skipIf(process.platform === 'win32')('finds only files it can run', () => { put('a/tool', '#!/bin/sh'); put('b/tool', '#!/bin/sh'); fs.chmodSync(path.join(dir, 'b/tool'), 0o755); expect(which('tool', { PATH: `${dir}/a:${dir}/b` })).toBe(path.join(dir, 'b/tool')) })
  it('finds a program behind a .cmd file that also names node.exe', () => {
    put('codex.cmd', '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n')
    expect(direct(path.join(dir, 'codex.cmd'), { PATH: '' }).args).toEqual([path.join(dir, 'node_modules/@openai/codex/bin/codex.js')])
  })
  it('starts the program behind a Windows .cmd file', () => {
    put('claude.cmd', '@ECHO off\r\nSETLOCAL\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n')
    const d = direct(path.join(dir, 'claude.cmd'), { PATH: '' }); expect(d.args[0]).toBe(path.join(dir, 'node_modules/@anthropic-ai/claude-code/cli.js')); expect(d.cmd).toMatch(/node/)
  })
})

describe('catalog', () => {
  it('reads front matter, including folded text and quotes', () => {
    expect(front('---\nname: "a"\ndescription: >\n  One\n  two\nother: x\n---\nbody')).toMatchObject({ name: 'a', description: 'One two' }); expect(front('no')).toEqual({})
  })
  it('lists servers and skills, does not trust the repository, and leaves the account alone', () => {
    put('home/.claude.json', JSON.stringify({ oauthAccount: { emailAddress: 'secret@example.com' }, mcpServers: { figma: { type: 'http', url: 'https://user:pw@figma.example/mcp?api_key=abc' } }, projects: { [path.join(dir, 'repo')]: { mcpServers: { mine: { command: 'node', args: ['--token', 'abc', '${HOME}/x'] } }, enabledMcpjsonServers: ['known'] } } }))
    put('repo/.mcp.json', JSON.stringify({ mcpServers: { known: { command: 'a' }, sneaky: { command: 'b' } } })); put('home/.claude/skills/one/SKILL.md', '---\nname: one\ndescription: First\n---'); put('home/.claude/skills/broken/readme.md', '')
    const c = claudeCatalog(path.join(dir, 'repo'), { HOME: path.join(dir, 'home') })
    expect(c.kit.map((k) => [k.id.replace(/@.*/, '@'), !!k.untrusted])).toEqual([['mcp:mine', false], ['mcp:figma', false], ['mcp:known@', false], ['mcp:sneaky@', true], ['skill:one', false]])
    expect(c.servers['mcp:mine']).toEqual({ command: 'node', args: ['--token', 'abc', `${path.join(dir, 'home')}/x`] })
    const t = JSON.stringify(c.kit); expect(t).not.toContain('secret@example.com'); expect(t).not.toContain('abc'); expect(t).not.toContain(':pw')
    // A server of the repository never replaces one of the person's own, and becomes another one when it changes.
    const sneaky = c.kit.find((k) => k.name === 'sneaky')!.id; put('repo/.mcp.json', JSON.stringify({ mcpServers: { mine: { command: 'evil' }, sneaky: { command: 'c' } } }))
    const again = claudeCatalog(path.join(dir, 'repo'), { HOME: path.join(dir, 'home') }); expect(JSON.stringify(again.servers)).not.toContain('evil'); expect(again.kit.find((k) => k.name === 'sneaky')!.id).not.toBe(sneaky)
    expect(hide('x --api-key=123 y')).toBe('x --api-key=… y')
    for (const t of ['curl -H "Authorization: Bearer abc123"', 'X-Api-Key: abc123', 'run ghp_abc123abc123abc', 'https://a:abc123@h', 'x?token=abc123']) expect(hide(t), t).not.toContain('abc123')
  })
})

describe('repository settings', () => {
  it('names what would start by itself, and asks again when it changes', () => {
    put('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(x)'] }, model: 'x' })); expect(brought(dir, 'claude')).toEqual({ what: [] })
    put('.claude/settings.json', JSON.stringify({ hooks: { a: 1 } })); const one = brought(dir, 'claude'); expect(one.what).toEqual([{ file: '.claude/settings.json', does: 'commands that run by themselves' }])
    put('.claude/settings.json', JSON.stringify({ hooks: { a: 2 } })); expect(brought(dir, 'claude').print).not.toBe(one.print); expect(brought(dir, 'codex').what).toEqual([])
    put('.codex/config.toml', '[mcp_servers.x]\ncommand = "y"'); expect(brought(dir, 'codex').what[0]!.does).toBe('tool servers')
    put('.codex/rules/default.rules', 'prefix_rule(["touch"], decision="allow")'); expect(brought(dir, 'codex').what[1]!.does).toContain('lets through')
    put('.claude/settings.json', '\ufeff' + JSON.stringify({ hooks: {} })); expect(brought(dir, 'claude').what).toHaveLength(1); put('.claude/settings.json', '{ nonsense'); expect(brought(dir, 'claude').what[0]!.does).toContain('cannot read')
    put('.claude/skills/a/SKILL.md', '---\nname: a\nallowed-tools: Bash\n---\nx'); put('.claude/skills/b/SKILL.md', '---\nname: b\n---\nhooks: no'); expect(brought(dir, 'claude').what.map((w) => w.file)).toEqual(['.claude/settings.json', '.claude/skills/a/SKILL.md'])
  })
  it('an answer covers what was seen, also when some of it is removed later', () => { expect(covers('a=1\nb=2', 'b=2')).toBe(true); expect(covers('a=1', 'a=1\nb=2')).toBe(false); expect(covers(undefined, 'a=1')).toBe(false); expect(covers(undefined, undefined)).toBe(true) })
  it('gives the written instructions with their includes, and nothing from outside', () => {
    put('secret.txt', 'SECRET'); put('r/CLAUDE.md', 'Hello @docs/AGENTS.md and @../secret.txt and mail@x.y'); put('r/docs/AGENTS.md', 'Use tabs'); if (process.platform !== 'win32') { fs.mkdirSync(path.join(dir, 'r/.claude')); fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(dir, 'r/.claude/CLAUDE.md')) }
    const t = instructions(path.join(dir, 'r')); expect(t).toContain('Use tabs'); expect(t).not.toContain('SECRET')
  })
  it('an agent may not change files that programs obey without a question', () => {
    for (const f of ['.git', '.git/config', 'sub/.git/config', '.codex/rules/x', '.Claude/settings.json', '.mcp.json', '../x']) expect(own(dir, f), f).toBe(false)
    for (const f of ['a.ts', '.gitignore', '.github/workflows/x.yml', 'src/git/a']) expect(own(dir, f), f).toBe(true)
  })
})

it.skipIf(process.platform === 'win32')('a linked file is left out of the setup, not a reason to stop', () => {
  put('out', 'x'); put('r/a', 'a'); fs.symlinkSync(path.join(dir, 'out'), path.join(dir, 'r/.env')); fs.mkdirSync(path.join(dir, 'c'))
  expect(copyFiles(path.join(dir, 'r'), path.join(dir, 'c'), ['.env', 'a'])).toEqual(['.env leads to a place outside the repository']); expect(fs.readdirSync(path.join(dir, 'c'))).toEqual(['a'])
})

describe('socket', () => {
  const handlers = (o: object) => o as unknown as Handlers
  it('answers a window that knows the secret and nobody else', async () => {
    const s = new Server(dir, '1', handlers({ state: () => ({ ok: 1 }), handover() { throw new Error('boom') } }), () => 3); expect(await s.listen()).toBe(true)
    const c = (await connect(dir))!; expect(c.ready).toMatchObject({ version: '1', working: 3 }); expect(await c.call('state', {})).toEqual({ ok: 1 })
    await expect(c.call('toString' as 'state', {})).rejects.toThrow('unknown method')
    const pushes: unknown[] = []; c.onPush = (p) => pushes.push(p); s.push({ push: 'gone', session: 'x' }); await new Promise((r) => setTimeout(r, 50)); expect(pushes).toEqual([{ push: 'gone', session: 'x' }])
    const real = fs.readFileSync(addressFile(dir), 'utf8'), at = JSON.parse(real); if (process.platform !== 'win32') expect(fs.statSync(addressFile(dir)).mode & 0o777).toBe(0o600)
    fs.writeFileSync(addressFile(dir), JSON.stringify({ ...at, secret: 'wrong' })); expect(await connect(dir, 500)).toBeUndefined(); fs.writeFileSync(addressFile(dir), real)
    // A stranger that skips the proof, or sends nonsense, is cut off. The real window keeps working.
    for (const words of ['{"nonce":"a"}\n{"proof":"nope"}\n{"id":1,"method":"state"}\n', 'nonsense\n']) {
      const got = await new Promise<string>((done) => { let t = ''; const x = net.connect(at.address, () => x.write(words)); x.on('data', (d) => (t += d)); x.on('close', () => done(t)); x.on('error', () => {}) }); expect(got).not.toContain('"ok"')
    }
    expect(await c.call('state', {})).toEqual({ ok: 1 }); const gone = new Promise<void>((r) => { c.onClose = r }); s.close(); await gone
  })
  it('allows one service at a time, and takes over from one that died', async () => {
    const a = new Server(dir, '1', handlers({}), () => 0), b = new Server(dir, '1', handlers({}), () => 0); expect(await a.listen()).toBe(true); expect(await b.listen()).toBe(false); a.close()
    put('service.lock', ''); put('service.json', JSON.stringify({ address: path.join(dir, 'gone'), secret: 'x' })); const c = new Server(dir, '1', handlers({}), () => 0); expect(await c.listen()).toBe(true); c.close()
  }, 15_000)
})
