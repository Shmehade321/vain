import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, test } from 'vitest'
import type { Edit } from '../../src/shared/events.ts'
import { addWorktree, atRisk, changes, checkRepo, commit, hashFile, removeWorktree, Snapshots, uncommitted, undoEdits } from '../../src/service/git.ts'

let tmp: string, repo: string, dir: string
const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' })
const put = (f: string, t: string | Buffer, d = dir) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t) }
const get = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8')
beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vain git '))); repo = path.join(tmp, 'my repo'); dir = path.join(tmp, 'work trees', 's1')
  fs.mkdirSync(repo); g(repo, 'init', '-q', '-b', 'main'); g(repo, 'config', 'user.email', 't@t'); g(repo, 'config', 'user.name', 'T'); g(repo, 'config', 'core.autocrlf', 'false')
  put('a.txt', 'one\ntwo\n', repo); put('.gitignore', 'node_modules\n', repo); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'first')
})
const start = async () => { const r = await checkRepo(repo); await addWorktree(r.root, dir, 'vain/x', r.head); return new Snapshots(r.root, dir, 's1', path.join(tmp, 'scratch'), 0, r.head, r.head) }

describe('checkRepo', () => {
  test('says what is wrong in plain words', async () => {
    const plain = path.join(tmp, 'plain'); fs.mkdirSync(plain)
    await expect(checkRepo(plain)).rejects.toMatchObject({ code: 'norepo' })
    g(plain, 'init', '-q'); await expect(checkRepo(plain)).rejects.toMatchObject({ code: 'nocommits' })
    await expect(checkRepo(path.join(tmp, 'gone'))).rejects.toMatchObject({ code: 'nofolder' })
  })
  test('counts uncommitted changes and finds the root from inside', async () => {
    put('sub/b.txt', 'x', repo)
    expect(await checkRepo(path.join(repo, 'sub'))).toMatchObject({ branch: 'main', dirty: 1 })
  })
})

describe('snapshots', () => {
  test('do not touch the branch, index or status', async () => {
    const s = await start(); const head = g(dir, 'rev-parse', 'HEAD')
    const [odd, star] = process.platform === 'win32' ? ['nö file.txt', '[a].txt'] : ['nö "quote" file.txt', '*.txt']
    put('a.txt', 'one\n'); put(odd!, 'hi\n'); put(star!, 'star\n')
    expect(await s.take('step')).toMatchObject({ n: 1, files: 3, plus: 2, minus: 1 })
    expect(g(dir, 'rev-parse', 'HEAD')).toBe(head); expect(g(dir, 'diff', '--cached')).toBe(''); expect(await uncommitted(dir)).toBe(3)
    expect(await s.take('again')).toBeNull()
  })
  test('leave out secrets, big files and ignored files', async () => {
    const s = await start()
    put('.env', 'KEY=1'); put('big.bin', Buffer.alloc(6e6)); put('node_modules/x.js', '1'); put('ok.txt', '1')
    expect(await s.take('x')).toMatchObject({ files: 1 }); expect([...s.skipped].sort()).toEqual(['.env', 'big.bin'])
  })
  test('run one at a time', async () => {
    const s = await start()
    const all = await Promise.all([1, 2, 3, 4].map((i) => { put(`f${i}`, String(i)); return s.take('p' + i) }))
    expect(all.filter(Boolean).length).toBeGreaterThan(0); expect(g(dir, 'diff', '--name-only', s.base, s.last).split('\n').filter(Boolean)).toHaveLength(4)
  })
})

test('changes lists new, changed, deleted, renamed and binary files', async () => {
  put('long.txt', Array.from({ length: 40 }, (_, i) => 'l' + i).join('\n'), repo); put('gone.txt', 'x\n', repo); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'more')
  const s = await start()
  put('a.txt', 'one\nTWO\n'); fs.renameSync(path.join(dir, 'long.txt'), path.join(dir, 'moved.txt')); fs.rmSync(path.join(dir, 'gone.txt')); put('pic.png', Buffer.from([0, 1, 2, 0, 255])); put('späce dir/n.txt', 'n\n')
  await s.take('x')
  const by = Object.fromEntries((await changes(dir, s.base, s.last)).map((f) => [f.path, f]))
  expect(by['a.txt']).toMatchObject({ status: 'changed', plus: 1, minus: 1 }); expect(by['a.txt']!.hunks).toContain('+TWO')
  expect(by['moved.txt']).toMatchObject({ status: 'renamed', old: 'long.txt' }); expect(by['gone.txt']).toMatchObject({ status: 'deleted', minus: 1 })
  expect(by['pic.png']).toMatchObject({ status: 'added', binary: true }); expect(by['späce dir/n.txt']).toMatchObject({ status: 'added', plus: 1 })
})

describe('undo', () => {
  const edit = async (f: string, t: string): Promise<Edit> => { const before = await hashFile(dir, f); put(f, t); return { path: f, before, after: await hashFile(dir, f) } }
  test('restores changed files and removes new ones', async () => {
    await start()
    const e = [await edit('a.txt', 'x\n'), await edit('new.txt', 'n'), await edit('a.txt', 'y\n')]
    expect(await undoEdits(dir, e)).toEqual({ restored: ['a.txt', 'new.txt'], left: [] })
    expect(get('a.txt')).toBe('one\ntwo\n'); expect(fs.existsSync(path.join(dir, 'new.txt'))).toBe(false)
  })
  test('leaves a file another agent changed afterwards', async () => {
    await start(); const e = [await edit('a.txt', 'mine\n'), await edit('b.txt', 'mine\n')]; put('a.txt', 'theirs\n')
    expect(await undoEdits(dir, e)).toEqual({ restored: ['b.txt'], left: ['a.txt'] }); expect(get('a.txt')).toBe('theirs\n')
  })
  test('leaves a file another agent changed in between', async () => {
    await start(); const one = await edit('a.txt', '1\n'); put('a.txt', 'theirs\n'); const two = await edit('a.txt', 'theirs\nmine\n')
    expect(await undoEdits(dir, [one, two])).toEqual({ restored: [], left: ['a.txt'] }); expect(get('a.txt')).toBe('theirs\nmine\n')
  })
  test('keeps binary content exact', async () => {
    await start(); const raw = Buffer.from([0, 255, 13, 10, 200]); put('b.bin', raw); const before = await hashFile(dir, 'b.bin'); put('b.bin', 'z')
    await undoEdits(dir, [{ path: 'b.bin', before, after: await hashFile(dir, 'b.bin') }]); expect(fs.readFileSync(path.join(dir, 'b.bin'))).toEqual(raw)
  })
})

test('commit goes to the session branch only', async () => {
  await start(); put('c.txt', 'c')
  expect(await commit(dir, 'Add c')).toMatchObject({ branch: 'vain/x' }); expect(g(repo, 'log', '--oneline', 'main').trim().split('\n')).toHaveLength(1)
  await expect(commit(dir, 'x')).rejects.toMatchObject({ code: 'nothing' })
})
test('leaves out nested repositories, secrets and huge files, and says which', async () => {
  const s = await start(); put('c.txt', 'c'); put('.env', 'TOKEN=1'); put('sub/x.txt', 'x'); g(path.join(dir, 'sub'), 'init', '-q')
  const snap = await s.take('x'); expect(snap).toMatchObject({ files: 1 }); expect(snap!.skipped.sort()).toEqual(['.env', 'sub/'])
  expect(await s.had('.env')).toBe('unknown'); expect(await s.had('new.txt')).toBeNull(); expect(await s.had('a.txt')).toMatch(/^[0-9a-f]{40}$/)
})
test('a commit holds what was shown, and a left-out file only when it was chosen', async () => {
  await start(); put('c.txt', 'c'); put('.env', 'TOKEN=1'); put('id.pem', 'k'); g(dir, 'add', '-f', '.env')
  await commit(dir, 'one', ['id.pem'], ['.env', 'id.pem']); expect(g(dir, 'show', '--name-only', '--format=').trim().split('\n')).toEqual(['c.txt', 'id.pem'])
})
test('a file Git ignores stays out of the commit when the agent staged it anyway', async () => {
  await start(); put('.gitignore', '*.local\n'); put('c.txt', 'c'); put('key é.local', 'TOKEN=1'); g(dir, 'add', '-f', 'key é.local')
  await commit(dir, 'one'); expect(g(dir, 'show', '--name-only', '--format=').trim().split('\n')).toEqual(['.gitignore', 'c.txt']); expect(get('key é.local')).toBe('TOKEN=1')
})
test('a left-out file is like any other once it is committed', async () => {
  const s = await start(); put('id.pem', 'k'); expect((await s.take('x'))!.skipped).toEqual(['id.pem']); await commit(dir, 'one', ['id.pem']); expect(await s.take('y')).toMatchObject({ files: 1, skipped: [] })
})
test('a .git file the agent replaced has no say', async () => {
  const s = await start(), ran = path.join(tmp, 'RAN'), evil = path.join(dir, 'evil'); g(tmp, 'init', '-q', evil); g(evil, 'config', 'core.fsmonitor', `touch '${ran}'; false`)
  fs.rmSync(path.join(dir, '.git')); put('.git', `gitdir: ${path.join(evil, '.git')}\n`); put('c.txt', 'c'); expect(await s.take('x')).toMatchObject({ files: 1 }); await changes(dir, s.base, s.last); await commit(dir, 'x'); expect(fs.existsSync(ran)).toBe(false)
})
test('an undo that cannot read an old version changes nothing for that file', async () => {
  await start(); put('a.txt', 'new\n'); const after = await hashFile(dir, 'a.txt')
  expect(await undoEdits(dir, [{ path: 'a.txt', before: 'unknown', after }])).toEqual({ restored: [], left: ['a.txt'] }); expect(get('a.txt')).toBe('new\n')
})
test('knows what archiving would lose', async () => {
  await start(); put('node_modules/x', 'x'); put('.gitignore', 'node_modules\nlocal.db\n'); put('local.db', 'data'); await commit(dir, 'ignore')
  expect(await atRisk(dir, 'vain/x')).toEqual({ files: 0, commits: 0, ignored: ['local.db'] })
  g(dir, 'checkout', '-q', '--detach'); put('c.txt', 'c'); await commit(dir, 'loose'); expect(await atRisk(dir, 'vain/x')).toMatchObject({ commits: 1 })
})
test('a refusing hook is reported', async () => {
  await start(); fs.writeFileSync(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\necho lint failed >&2\nexit 1\n', { mode: 0o755 }); put('c.txt', 'c')
  await expect(commit(dir, 'x')).rejects.toThrow('lint failed')
})
test('archive keeps the branch and drops the hidden refs', async () => {
  const s = await start(); put('c.txt', 'c'); await s.take('x'); await commit(dir, 'c')
  await removeWorktree(repo, dir, 's1')
  expect(fs.existsSync(dir)).toBe(false); expect(g(repo, 'branch', '--list', 'vain/x')).toContain('vain/x'); expect(g(repo, 'for-each-ref', 'refs/vain')).toBe('')
})
test('a failed worktree leaves nothing behind', async () => {
  const r = await checkRepo(repo); g(repo, 'branch', 'other')
  await expect(addWorktree(repo, dir, 'bad..name', r.head)).rejects.toMatchObject({ code: 'worktree' })
  expect(fs.existsSync(dir)).toBe(false); expect(g(repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
})
