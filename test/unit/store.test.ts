import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import type { Body } from '../../src/shared/events.ts'
import { Store } from '../../src/service/store.ts'
import { inside } from '../../src/service/paths.ts'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vain-store-')) })
const created: Body = { type: 'created', schema: 1, id: 's1', title: 'T', repo: '/r', repoName: 'r', dir: '/w', branch: 'b', base: 'a', baseBranch: 'main', agent: 'codex', approvals: 'ask', kit: [], prompt: 'p' }
const file = () => path.join(dir, 'sessions/s1/events.jsonl')

test('state survives a restart', () => {
  const a = new Store(dir); a.append('s1', created); a.append('s1', { type: 'now', agent: 'main', now: 'Reading ünïcode' }); a.close()
  const b = new Store(dir); b.load()
  expect(b.sessions.get('s1')).toEqual(a.sessions.get('s1'))
  expect(b.append('s1', { type: 'archived' }).seq).toBe(3)
})
test('half a line left by a crash is dropped', () => {
  const a = new Store(dir); a.append('s1', created); a.close()
  fs.appendFileSync(file(), '{"type":"now","agent":"ma')
  const b = new Store(dir); b.load(); b.append('s1', { type: 'now', agent: 'main', now: 'ok' }); b.close()
  const c = new Store(dir); c.load()
  expect(c.broken).toEqual([]); expect(c.sessions.get('s1')!.agents[0]!.now).toBe('ok')
})
test('a damaged line in the middle costs only that line', () => {
  const a = new Store(dir); a.append('s1', created); a.append('s1', { type: 'now', agent: 'main', now: 'kept' }); a.close()
  const lines = fs.readFileSync(file(), 'utf8').split('\n'); fs.writeFileSync(file(), [lines[0], '{"broken', lines[1], ''].join('\n'))
  const b = new Store(dir); b.load(); expect(b.sessions.get('s1')!.agents[0]!.now).toBe('kept'); expect(b.broken).toMatchObject([{ id: 's1', usable: true }]); expect(fs.existsSync(`${file()}.damaged`)).toBe(true)
  const c = new Store(dir); c.load(); expect(c.broken).toEqual([])
})
test('forgetting a session deletes its history', () => { const a = new Store(dir); a.append('s1', created); a.saveOutput('s1', 'o', 'x'); a.forget('s1'); expect(fs.existsSync(path.join(dir, 'sessions/s1'))).toBe(false) })
test('one damaged session does not stop the others', () => {
  const a = new Store(dir); a.append('s1', created); a.append('s2', { ...created, id: 's2' } as Body); a.close()
  fs.writeFileSync(file(), 'garbage\n')
  const b = new Store(dir); b.load()
  expect([...b.sessions.keys()]).toEqual(['s2']); expect(b.broken[0]!.id).toBe('s1')
})
test('keys are never written', () => {
  const a = new Store(dir); a.secrets = () => ['sk-very-secret-1']
  a.append('s1', created); a.append('s1', { type: 'now', agent: 'main', now: 'echo sk-very-secret-1' }); a.saveOutput('s1', 'o', 'x sk-very-secret-1 y')
  expect(fs.readFileSync(file(), 'utf8')).not.toContain('very-secret'); expect(a.readOutput('s1', 'o')).toBe('x [key] y')
  expect(a.sessions.get('s1')!.agents[0]!.now).toBe('echo [key]')
})
test.skipIf(process.platform === 'win32')('files are private', () => {
  const a = new Store(dir); a.append('s1', created); a.saveOutput('s1', 'o', 'x')
  expect(fs.statSync(file()).mode & 0o777).toBe(0o600); expect(fs.statSync(path.join(dir, 'sessions/s1')).mode & 0o777).toBe(0o700)
})
test('ids cannot leave the data folder', () => {
  const a = new Store(dir)
  for (const bad of ['../x', 'a/b', '', '..', 'a\0']) { expect(() => a.readOutput('s1', bad)).toThrow('bad id'); expect(() => a.sessionDir(bad)).toThrow('bad id') }
})
test('inside follows links and rejects neighbours', () => {
  const w = path.join(dir, 'work'), out = path.join(dir, 'work-2'); fs.mkdirSync(w); fs.mkdirSync(out)
  expect(inside(w, 'a/new/file')).toBe(true); expect(inside(w, w)).toBe(true); expect(inside(w, '..foo')).toBe(true)
  expect(inside(w, '../work-2/x')).toBe(false); expect(inside(w, path.join(out, 'x'))).toBe(false)
  if (process.platform !== 'win32') { fs.symlinkSync(out, path.join(w, 'link')); expect(inside(w, 'link/x')).toBe(false) }
})
