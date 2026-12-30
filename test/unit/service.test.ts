import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addressFile, connect } from '../../src/app/client.ts'
import { claudeCatalog, front, hide } from '../../src/service/catalog.ts'
import { direct, older, tidy, which } from '../../src/service/find.ts'
import { all, end, endTree, label, parsePs, parseWindows, tree } from '../../src/service/procs.ts'
import { type Handlers, Server } from '../../src/service/server.ts'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vain unit-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
const put = (f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t) }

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
  it.skipIf(process.platform === 'win32')('ends a real tree, and spares a process whose id was reused', async () => {
    const c = spawn('/bin/sh', ['-c', 'sleep 77 & sleep 78'], { stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 200))
    const t = tree(await all(), c.pid!); expect(t.length).toBe(3)
    expect(await end(t.map((p) => ({ pid: p.pid, start: 'another time' })))).toBe(0)
    await endTree(c.pid!); await new Promise((r) => setTimeout(r, 100)); expect((await all()).filter((p) => t.some((x) => x.pid === p.pid && x.start === p.start && !/defunct/.test(p.args)))).toEqual([])
  })
})

describe('finding programs', () => {
  it('compares versions', () => { expect(older('2.1.99', '2.1.326')).toBe(true); expect(older('2.1.326', '2.1.326')).toBe(false); expect(older('3.0.0', '2.9.9')).toBe(false) })
  it('drops the variables that would confuse an agent', () => { expect(Object.keys(tidy({ ELECTRON_RUN_AS_NODE: '1', VAIN_DATA: 'x', CLAUDECODE: '1', PATH: 'p', CLAUDE_CODE_USE_BEDROCK: '1' }))).toEqual(['PATH', 'CLAUDE_CODE_USE_BEDROCK']) })
  it.skipIf(process.platform === 'win32')('finds only files it can run', () => { put('a/tool', '#!/bin/sh'); put('b/tool', '#!/bin/sh'); fs.chmodSync(path.join(dir, 'b/tool'), 0o755); expect(which('tool', { PATH: `${dir}/a:${dir}/b` })).toBe(path.join(dir, 'b/tool')) })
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
    expect(c.kit.map((k) => [k.id, !!k.untrusted])).toEqual([['mcp:mine', false], ['mcp:known', false], ['mcp:sneaky', true], ['mcp:figma', false], ['skill:one', false]])
    expect(c.servers.mine).toEqual({ command: 'node', args: ['--token', 'abc', `${path.join(dir, 'home')}/x`] })
    const t = JSON.stringify(c.kit); expect(t).not.toContain('secret@example.com'); expect(t).not.toContain('abc'); expect(t).not.toContain(':pw')
    expect(hide('x --api-key=123 y')).toBe('x --api-key=… y')
  })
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
