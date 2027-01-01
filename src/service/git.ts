import fs from 'node:fs'
import path from 'node:path'
import type { Edit } from '../shared/events.ts'
import { UserError, type FileDiff } from '../shared/protocol.ts'
import { run } from './exec.ts'
import { inside, privateDir, real } from './paths.ts'

let ENV: NodeJS.ProcessEnv = {}
/** Git runs hooks, filters and signing programs, so it needs the PATH a terminal has. */
export function useEnv(env: NodeJS.ProcessEnv) {
  ENV = { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete ENV[k]
}
useEnv(process.env)

/** Session folders, and the repository each was made from. */
const FOLDERS = new Map<string, { root: string; at?: Promise<string> }>()
/**
 * From now on Git reads the settings of the repository `root` when it works in `dir`. The `.git` file in `dir` is
 * within reach of the agent, and whoever controls it can make Git run programs.
 */
export function pin(root: string, dir: string) { if (FOLDERS.get(dir)?.root !== root) FOLDERS.set(dir, { root }) }
export const unpin = (dir: string) => { FOLDERS.delete(dir) }
async function pinned(cwd: string): Promise<NodeJS.ProcessEnv> {
  const f = FOLDERS.get(cwd)
  if (!f) return {}
  f.at ??= (async () => {
    const all = path.join(path.resolve(f.root, (await git(f.root, ['rev-parse', '--git-common-dir'])).trim()), 'worktrees'), want = path.join(real(cwd), '.git')
    for (const n of fs.readdirSync(all)) try { if (path.join(real(path.dirname(path.resolve(all, n, fs.readFileSync(path.join(all, n, 'gitdir'), 'utf8').trim()))), '.git') === want) return path.join(all, n) } catch { /* another folder, half gone */ }
    throw new Error(`not a git repository: ${f.root} no longer knows this session's folder`)
  })()
  f.at.catch(() => { f.at = undefined })
  return { GIT_DIR: await f.at, GIT_WORK_TREE: cwd }
}

export async function git(cwd: string, args: string[], o: { env?: NodeJS.ProcessEnv; input?: string | Buffer; ok?: number[]; timeout?: number } = {}): Promise<string> {
  if (!fs.existsSync(cwd)) unpin(cwd)
  let r
  try { r = await run('git', ['-c', 'core.quotepath=off', ...args], { cwd, env: { ...ENV, ...(await pinned(cwd)), ...o.env }, input: o.input, timeout: o.timeout ?? 60_000 }) }
  catch (e) { throw (e as NodeJS.ErrnoException).code === 'ENOENT' && fs.existsSync(cwd) ? new UserError('Git is not installed, or vain cannot find it. Install it from git-scm.com and try again.', 'nogit') : e }
  if (r.code !== 0 && !o.ok?.includes(r.code ?? -1)) throw new Error(`git ${args[0]} failed: ${(r.err || r.out).trim().slice(0, 600) || r.signal}`)
  return r.out
}

export async function checkRepo(p: string): Promise<{ root: string; head: string; branch: string; dirty: number }> {
  if (!path.isAbsolute(p) || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new UserError('That folder does not exist any more.', 'nofolder')
  let root: string
  try { root = (await git(p, ['rev-parse', '--show-toplevel'])).trim() } catch (e) { if (e instanceof UserError) throw e; throw new UserError('That folder is not a Git repository. Vain needs Git so every agent can work in its own copy. Run "git init" there, make a first commit, and choose it again.', 'norepo') }
  let head: string
  try { head = (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim() } catch { throw new UserError('That repository has no commits yet. Make a first commit, then choose it again.', 'nocommits') }
  const branch = (await git(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { ok: [1] })).trim() || head.slice(0, 8)
  const dirty = (await git(root, ['status', '--porcelain', '-z'])).split('\0').filter(Boolean).length
  return { root: path.normalize(root), head, branch, dirty }
}

export async function addWorktree(root: string, dir: string, branch: string, base: string) {
  privateDir(path.dirname(dir))
  try { await git(root, ['worktree', 'add', '--no-track', '-b', branch, dir, base], { timeout: 600_000 }) }
  catch (e) {
    fs.rmSync(dir, { recursive: true, force: true })
    await git(root, ['worktree', 'prune']).catch(() => {})
    await git(root, ['branch', '-D', branch]).catch(() => {})
    throw new UserError(`Vain could not make a separate copy of the repository. ${(e as Error).message}`, 'worktree')
  }
}

export async function removeWorktree(root: string, dir: string, id: string) {
  if (fs.existsSync(dir)) await git(root, ['worktree', 'remove', '--force', dir], { timeout: 600_000 }).catch(() => fs.rmSync(dir, { recursive: true, force: true }))
  if (!fs.existsSync(root)) return // The repository was moved or deleted.
  await git(root, ['worktree', 'prune']).catch(() => {})
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', `refs/vain/${id}/`])).split('\n').filter(Boolean)
  if (refs.length) await git(root, ['update-ref', '--stdin'], { input: refs.map((r) => `delete ${r}\n`).join('') })
}

const SECRET = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|ed25519|ecdsa).*|credentials(\.json)?|\.npmrc|\.netrc)$/i
const BIG = 5e6

/** New files, and which of them vain leaves out until the person decides: secrets, big files and other repositories. */
async function untracked(dir: string, env: NodeJS.ProcessEnv = {}): Promise<{ add: string[]; skip: string[] }> {
  const fresh = (await git(dir, ['ls-files', '--others', '--exclude-standard', '-z'], { env })).split('\0').filter(Boolean)
  const skip = fresh.filter((f) => { try { return f.endsWith('/') || SECRET.test(f) || fs.lstatSync(path.join(dir, f)).size > BIG } catch { return true } })
  return { add: fresh.filter((f) => !skip.includes(f)), skip }
}
const addAll = async (dir: string, files: string[], env: NodeJS.ProcessEnv = {}) => { if (files.length) await git(dir, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { env: { ...env, GIT_LITERAL_PATHSPECS: '1' }, input: files.join('\0') }) }

/** Saves the state of a worktree as Git objects, without touching the person's index, branch or status. */
export class Snapshots {
  private chain: Promise<unknown> = Promise.resolve()
  private index: string
  skipped: string[] = []
  constructor(readonly root: string, readonly dir: string, readonly id: string, private scratch: string, public n: number, public last: string, readonly base: string) {
    this.index = path.join(scratch, 'index')
    pin(root, dir)
  }
  /** Runs one thing at a time, because agents share the worktree. */
  lock<T>(f: () => Promise<T>): Promise<T> { const p = this.chain.then(f, f); this.chain = p.catch(() => {}); return p }

  take(label: string) { return this.lock(() => this.takeNow(label)) }
  private async takeNow(label: string): Promise<{ n: number; commit: string; files: number; plus: number; minus: number; skipped: string[] } | null> {
    const env = { GIT_INDEX_FILE: this.index }
    if (!fs.existsSync(this.index)) { privateDir(this.scratch); await git(this.dir, ['read-tree', this.last], { env }) }
    const fresh = await untracked(this.dir, env)
    // Once a left-out file is committed, it is like any other.
    const known = new Set(fresh.skip.length ? (await git(this.dir, ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...fresh.skip.slice(0, 500)], { env: { GIT_LITERAL_PATHSPECS: '1' } })).split('\0') : [])
    const add = [...fresh.add, ...fresh.skip.filter((f) => known.has(f))], skip = fresh.skip.filter((f) => !known.has(f)), same = skip.join('\0') === this.skipped.join('\0')
    this.skipped = skip
    await git(this.dir, ['add', '-u'], { env })
    await addAll(this.dir, add, env)
    const tree = (await git(this.dir, ['write-tree'], { env })).trim()
    if (tree === (await git(this.dir, ['rev-parse', `${this.last}^{tree}`])).trim()) return same ? null : { n: this.n, commit: this.last, ...(await this.totals()), skipped: skip }
    const who = { GIT_AUTHOR_NAME: 'vain', GIT_AUTHOR_EMAIL: 'vain@localhost', GIT_COMMITTER_NAME: 'vain', GIT_COMMITTER_EMAIL: 'vain@localhost' }
    const commit = (await git(this.dir, ['commit-tree', '--no-gpg-sign', tree, '-p', this.last, '-m', label], { env: who })).trim()
    const n = this.n + 1
    await git(this.dir, ['update-ref', `refs/vain/${this.id}/${n}`, commit])
    this.n = n; this.last = commit
    return { n, commit, ...(await this.totals()), skipped: skip }
  }
  /** What a file held at the last snapshot. Null means it did not exist, `unknown` that snapshots do not cover it. */
  async had(file: string): Promise<string | null> {
    const ignored = (await git(this.dir, ['check-ignore', '--', file], { ok: [1] })).trim() !== ''
    if (ignored || this.skipped.includes(file)) return 'unknown'
    return (await git(this.dir, ['ls-tree', '--format=%(objectname)', this.last, '--', file], { env: { GIT_LITERAL_PATHSPECS: '1' } })).trim() || null
  }
  private async totals() {
    const rows = (await git(this.dir, ['diff', '--numstat', '--no-renames', '-z', this.base, this.last])).split('\0').filter(Boolean)
    let plus = 0, minus = 0
    for (const r of rows) { const [a, b] = r.split('\t'); plus += Number(a) || 0; minus += Number(b) || 0 }
    return { files: rows.length, plus, minus }
  }
}

export async function changes(dir: string, base: string, to: string): Promise<FileDiff[]> {
  const names = (await git(dir, ['diff', '--name-status', '-M', '-z', base, to])).split('\0').filter(Boolean)
  const nums = (await git(dir, ['diff', '--numstat', '-M', '-z', base, to])).split('\0')
  const count = new Map<string, [string, string]>()
  for (let i = 0; i < nums.length; i++) {
    const m = /^(\S+)\t(\S+)\t([\s\S]*)$/.exec(nums[i]!)
    if (!m) continue
    if (m[3]) count.set(m[3], [m[1]!, m[2]!]); else { count.set(nums[i + 2]!, [m[1]!, m[2]!]); i += 2 }
  }
  const files: FileDiff[] = []
  for (let i = 0; i < names.length; ) {
    const k = names[i++]![0]!
    const old = k === 'R' || k === 'C' ? names[i++] : undefined
    const file = names[i++]!
    const [plus, minus] = count.get(file) ?? ['0', '0']
    files.push({ path: file, old, status: k === 'A' ? 'added' : k === 'D' ? 'deleted' : k === 'R' ? 'renamed' : 'changed', plus: Number(plus) || 0, minus: Number(minus) || 0, binary: plus === '-', hunks: '', cut: false })
  }
  const LIMIT = 60_000
  await Promise.all(files.slice(0, 200).filter((f) => !f.binary).map(async (f) => {
    const text = await git(dir, ['diff', '-M', '--no-color', '--no-ext-diff', base, to, '--', ...(f.old ? [f.old] : []), f.path], { env: { GIT_LITERAL_PATHSPECS: '1' } })
    const at = text.indexOf('\n@@')
    const body = at < 0 ? '' : text.slice(at + 1)
    f.hunks = body.slice(0, LIMIT); f.cut = body.length > LIMIT
  }))
  return files
}

/** Commits what the person was shown. Files vain left out go in only when they are named in `include`. */
export async function commit(dir: string, message: string, include: string[] = [], out: string[] = []): Promise<{ commit: string; branch: string }> {
  const { add, skip } = await untracked(dir), drop = out.filter((f) => !include.includes(f))
  await git(dir, ['add', '-u'])
  await addAll(dir, [...add, ...skip.filter((f) => include.includes(f))])
  // The agent may have staged a file the person was not shown. One that Git ignores is on no list at all.
  const fresh = await git(dir, ['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=A', '-z', 'HEAD'])
  if (fresh) drop.push(...(await git(dir, ['check-ignore', '--no-index', '--stdin', '-z'], { input: fresh, ok: [1] })).split('\0').filter((f) => f && !include.includes(f) && !drop.includes(f)))
  if (drop.length) await git(dir, ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], { env: { GIT_LITERAL_PATHSPECS: '1' }, input: drop.join('\0') })
  try { await git(dir, ['commit', '-m', message], { env: { GIT_EDITOR: 'true', SSH_ASKPASS_REQUIRE: 'never', GPG_TTY: '' }, timeout: 120_000 }) }
  catch (e) {
    const t = (e as Error).message
    if (/tell me who you are|empty ident|user\.email/i.test(t)) throw new UserError('Git does not know your name and email yet. Set them with "git config --global user.name" and "git config --global user.email", then commit again.', 'identity')
    if (/nothing (added )?to commit/i.test(t)) throw new UserError('There is nothing new to commit.', 'nothing')
    if (/SIGKILL/.test(t)) throw new UserError('Git did not finish within two minutes. It may be waiting for a signing password or a slow commit hook. Commit from a terminal instead.', 'hung')
    throw new UserError(`Git refused the commit. ${t}`, 'commit')
  }
  return { commit: (await git(dir, ['rev-parse', 'HEAD'])).trim(), branch: (await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { ok: [1] })).trim() || (await git(dir, ['rev-parse', 'HEAD'])).trim() }
}
export const uncommitted = async (dir: string) => (await git(dir, ['status', '--porcelain', '-z'])).split('\0').filter(Boolean).length

const REMADE = /^(node_modules|dist|build|out|\.next|\.nuxt|\.turbo|\.cache|coverage|target|\.venv|venv|__pycache__|\.pytest_cache|\.gradle|Pods|\.DS_Store)\/?$/
/** What would be gone for good when a worktree is deleted. */
export async function atRisk(dir: string, branch: string): Promise<{ files: number; commits: number; ignored: string[] }> {
  const ignored = (await git(dir, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).split('\0').filter((f) => f && !REMADE.test(path.basename(f)))
  const kept = (await git(dir, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`], { ok: [1] })).trim()
  const commits = Number((await git(dir, ['rev-list', '--count', 'HEAD', '--not', ...(kept ? [kept] : []), '--branches', '--tags', '--remotes'])).trim())
  return { files: await uncommitted(dir), commits, ignored }
}

/** The Git object id of a file as it is now, or null when it does not exist. */
export async function hashFile(dir: string, file: string): Promise<string | null> {
  const full = path.resolve(dir, file)
  try { if (!fs.lstatSync(full).isFile()) return null } catch { return null }
  return (await git(dir, ['hash-object', '-w', '--no-filters', '--', full])).trim()
}

/**
 * Puts back the files one agent edited. `edits` is that agent's edits in order.
 * A file is left alone when any link in the chain of hashes is broken, because then something else changed it too.
 */
export async function undoEdits(dir: string, edits: Edit[]): Promise<{ restored: string[]; left: string[] }> {
  const by = new Map<string, Edit[]>()
  for (const e of edits) by.set(e.path, [...(by.get(e.path) ?? []), e])
  const restored: string[] = [], left: string[] = [], ready: { file: string; full: string; content: Buffer | null }[] = []
  for (const [file, list] of by) {
    const chained = list.every((e, i) => i === 0 || e.before === list[i - 1]!.after)
    if (!inside(dir, file) || !chained || (await hashFile(dir, file)) !== list.at(-1)!.after) { left.push(file); continue }
    // Everything is read before anything is written, so a problem cannot leave half of it undone.
    try { const b = list[0]!.before; ready.push({ file, full: path.resolve(dir, file), content: b === null ? null : await runRaw(dir, b) }) } catch { left.push(file) }
  }
  for (const { file, full, content } of ready) {
    if (content === null) fs.rmSync(full, { force: true })
    else {
      const mode = fs.existsSync(full) ? fs.statSync(full).mode : undefined
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, content, mode === undefined ? {} : { mode })
    }
    restored.push(file)
  }
  return { restored, left }
}
async function runRaw(dir: string, blob: string): Promise<Buffer> {
  const env = { ...ENV, ...(await pinned(dir)) }
  const { execFile } = await import('node:child_process')
  return new Promise((ok, no) => execFile('git', ['cat-file', 'blob', blob], { cwd: dir, env, encoding: 'buffer', maxBuffer: 1e9 }, (e, out) => (e ? no(e) : ok(out))))
}

/** The content a file had before a unified diff was applied to it, stored as a Git object. */
export async function beforeDiff(dir: string, file: string, diff: string): Promise<string | null> {
  const lines = fs.readFileSync(path.resolve(dir, file), 'utf8').split('\n'), out: string[] = []
  let at = 0
  for (const h of diff.split(/^(?=@@ )/m)) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(h)
    if (!m) continue
    const start = Number(m[1]) - (m[2] === '0' ? 0 : 1)
    out.push(...lines.slice(at, start)); at = start
    for (const l of h.split('\n').slice(1)) {
      if (l[0] === '-') out.push(l.slice(1))
      else if (l[0] === '+' || l[0] === ' ') { if (lines[at] !== l.slice(1)) return null; if (l[0] === ' ') out.push(lines[at]!); at++ }
    }
  }
  out.push(...lines.slice(at))
  return (await git(dir, ['hash-object', '-w', '--stdin', '--no-filters'], { input: out.join('\n') })).trim()
}
