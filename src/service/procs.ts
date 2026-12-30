import fs from 'node:fs'
import os from 'node:os'
import { run } from './exec.ts'

export interface P { pid: number; ppid: number; cpu: number; memory: number; start: string; /** Start time as a number, on Windows. */ at?: number; args: string }

/** Reads `ps -axo pid=,ppid=,pcpu=,rss=,lstart=,command=` from macOS or Linux. */
export function parsePs(text: string): P[] {
  const out: P[] = []
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.,]+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4}|\w{3}\s+\d+\s+\w{3}\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(l)
    if (m) out.push({ pid: +m[1]!, ppid: +m[2]!, cpu: Number(m[3]!.replace(',', '.')), memory: +m[4]! * 1024, start: m[5]!.replace(/\s+/g, ' '), args: m[6]! })
  }
  return out
}
/** Reads the JSON that PowerShell prints for Win32_Process. */
export function parseWindows(json: string): P[] {
  let v: unknown
  try { v = JSON.parse(json) } catch { return [] }
  return (Array.isArray(v) ? v : [v]).filter((x) => x && typeof x.ProcessId === 'number').map((x) => ({ pid: x.ProcessId, ppid: x.ParentProcessId, cpu: 0, memory: Number(x.WorkingSetSize) || 0, start: String(x.CreationDate ?? ''), at: Number(x.CreationDate) || undefined, args: String(x.CommandLine ?? x.Name ?? '') }))
}
const PSH = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,@{n='CreationDate';e={$_.CreationDate.ToFileTimeUtc().ToString()}},CommandLine,Name | ConvertTo-Json -Compress"

/** Reads what `ps.exe -e` of Git Bash prints: its own ids, and the Windows id of each program. */
export function parseMsys(text: string): { pid: number; ppid: number; pgid: number; win: number }[] {
  return text.split('\n').flatMap((l) => { const m = /^\s*[A-Z]?\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(l); return m ? [{ pid: +m[1]!, ppid: +m[2]!, pgid: +m[3]!, win: +m[4]! }] : [] })
}
const MSYS = /^"?[^"]*\\usr\\bin\\[^\\"]+\.exe/i
/** Git Bash starts its programs in two steps, so Windows no longer knows their parent. Git Bash itself still does. */
export function adopt(list: P[], rows: ReturnType<typeof parseMsys>): P[] {
  const byPid = new Map(rows.map((r) => [r.pid, r])), here = new Map(list.map((p) => [p.pid, p]))
  const parent = (p: P) => { const up = here.get(p.ppid); return up && !(p.at && up.at && p.at < up.at) ? up : undefined }
  const to = new Map<number, number>()
  for (const r of rows) {
    // For a program that is not its own, Git Bash names the program and not the helper that waits for it.
    let top = here.get(r.win)
    for (let up = top && parent(top), n = 0; up && MSYS.test(up.args) && n < 20; up = parent(up), n++) top = up
    if (!top || parent(top)) continue
    const own = top.pid, by = [byPid.get(r.ppid), byPid.get(r.pgid)].find((x) => x && x.win !== r.win && x.win !== own && here.has(x.win))
    if (by) to.set(own, by.win)
  }
  return list.map((p) => (to.has(p.pid) ? { ...p, ppid: to.get(p.pid)! } : p))
}
async function windows(limit: number): Promise<P[]> {
  const list = parseWindows((await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PSH], { timeout: limit })).out)
  const from = new Set(list.map((p) => /^"?([^"]*\\usr\\bin)\\[^\\"]+\.exe/i.exec(p.args)?.[1]).filter((d): d is string => !!d).map((d) => d.replace(/\\bin\\\.\.\\/i, '\\')))
  const rows = await Promise.all([...from].map((d) => run(`${d}\\ps.exe`, ['-e'], { timeout: 5_000 }).then((r) => parseMsys(r.out), () => [])))
  return rows.length ? adopt(list, rows.flat()) : list
}

/** The first list on Windows can take much longer than later ones, because PowerShell is not in memory yet. */
export const COLD = 60_000
/** Every process on the computer. Throws when the system does not answer, because "none" is never true. */
export async function all(limit = 15_000): Promise<P[]> {
  const list = process.platform === 'win32' ? await windows(limit)
    : parsePs((await run('ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,lstart=,command='], { timeout: 10_000, env: { ...process.env, LC_ALL: 'C', COLUMNS: '4000' } })).out)
  if (!list.length) throw new Error('The list of running programs is empty')
  return list
}

/**
 * A process and everything under it, parents first. Windows keeps the id of a parent that has ended and gives it to
 * other programs, so there a child that is older than its parent is not a child.
 */
export function tree(list: P[], root: number): P[] {
  const kids = new Map<number, P[]>()
  for (const p of list) if (p.pid !== p.ppid) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p])
  const out = list.filter((p) => p.pid === root)
  for (let i = 0; i < out.length; i++) for (const c of kids.get(out[i]!.pid) ?? []) if (!out.includes(c) && !(c.at && out[i]!.at && c.at < out[i]!.at!)) out.push(c)
  return out
}

/** What the given programs started and still runs, also when they themselves have ended. Only Windows keeps that link. */
export function born(known: P[], list: P[]): P[] {
  const by = new Map(list.map((p) => [p.pid, p])), was = new Set(known.map((p) => `${p.pid} ${p.start}`))
  const roots = known.filter((p) => { const x = by.get(p.pid); return !x || x.start === p.start })
  const both = [...list, ...roots.filter((p) => !by.has(p.pid))]
  return [...new Set(roots.flatMap((p) => tree(both, p.pid)))].filter((p) => by.get(p.pid) === p && !was.has(`${p.pid} ${p.start}`))
}

const asked = new Map<string, string | undefined>()
/**
 * Programs whose parent has ended, with the `VAIN_RUN` they inherited from the agent that started them. macOS and
 * Linux give such a program to the system, so nothing else tells whose it is. Each program is looked at once.
 */
export async function strays(list: P[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  if (process.platform === 'win32') return out
  const by = new Map(list.map((p) => [p.pid, p])), key = (p: P) => `${p.pid} ${p.start}`
  const alone = list.filter((p) => p.pid !== process.pid && (p.ppid === 1 || !by.has(p.ppid) || /\bsystemd\b.*--user/.test(by.get(p.ppid)!.args)))
  const fresh = alone.filter((p) => !asked.has(key(p)))
  for (let i = 0; i < fresh.length; i += 200) {
    const some = fresh.slice(i, i + 200), text = (await run('ps', ['eww', '-o', 'pid=,command=', '-p', some.map((p) => p.pid).join(',')], { timeout: 10_000 }).catch(() => undefined))?.out
    if (text === undefined) break
    const found = new Map(text.split('\n').map((l) => [Number(/^\s*(\d+)/.exec(l)?.[1]), /\sVAIN_RUN=([0-9a-f]+)/.exec(l)?.[1]]))
    for (const p of some) asked.set(key(p), found.get(p.pid))
  }
  const now = new Set(alone.map(key)); for (const k of asked.keys()) if (!now.has(k)) asked.delete(k)
  for (const p of alone) { const v = asked.get(key(p)); if (v) out.set(p.pid, v) }
  return out
}

export type Mark = Pick<P, 'pid' | 'start'>
/** Ends processes, but only if each id still belongs to the same process as when it was noted. */
export async function end(marks: Mark[], list?: P[]): Promise<number> {
  if (!marks.length) return 0
  const now = new Map((list ?? (await all())).map((p) => [p.pid, p.start]))
  let n = 0
  for (const m of marks) if (m.pid !== process.pid && now.get(m.pid) === m.start) { try { process.kill(m.pid, 'SIGKILL'); n++ } catch { /* already gone */ } }
  return n
}
/**
 * Ends a process that is known to run, and everything it started. The process itself is ended even when the system
 * cannot list the others; then the answer is false.
 */
export async function endTree(pid: number): Promise<boolean> {
  try {
    let list = await all()
    const known = tree(list, pid)
    await end(known, list)
    // Something may have started while the list was read, which takes seconds on Windows.
    for (let i = 0; i < 4; i++) {
      list = await all()
      const more = born(known, list)
      if (!more.length) break
      await end(more, list); known.push(...more)
    }
    return true
  } catch (e) {
    console.error('listing processes failed', e)
    const swept = process.platform === 'win32' && (await run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 10_000 }).then((r) => r.code === 0, () => false))
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    return swept
  }
}

/** Free and total memory. macOS keeps little memory "free", so there vain asks the system whether it is under pressure. */
export async function memory(): Promise<{ free: number; total: number }> {
  const total = os.totalmem()
  if (process.platform !== 'darwin') return { free: os.freemem(), total }
  try { return { free: (await run('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2_000 })).out.trim() === '4' ? 0 : total, total } } catch { return { free: total, total } }
}

const SHELL = /^-?((ba|z|da|fi)?sh|cmd|powershell|pwsh|conhost)$/i
/** Splits a command line into the program and the rest. Windows gives the program with its whole path, often quoted. */
function program(args: string): { name: string; rest: string; windows: boolean } {
  const m = /^"([^"]+)"([\s\S]*)$/.exec(args) ?? /^([A-Za-z]:\\.*?\.exe)(?=\s|$)([\s\S]*)$/i.exec(args) ?? /^(\S+)([\s\S]*)$/.exec(args)
  return m ? { name: m[1]!.replace(/^.*[\\/]/, '').replace(/\.exe$/i, ''), rest: m[2]!.trim(), windows: /\\|\.exe$/i.test(m[1]!) } : { name: args, rest: '', windows: false }
}
/** The part of a tree a person would recognize: the first program that is not a shell. */
export function label(t: P[]): string {
  const p = t.find((x) => !SHELL.test(program(x.args).name)) ?? t[0]
  if (!p) return ''
  const w = program(p.args)
  return (w.windows ? `${w.name} ${w.rest}`.trim() : p.args).replace(os.homedir(), '~')
}
export const readTail = (file: string, max = 200_000): string => {
  const fd = fs.openSync(file, 'r')
  try { const size = fs.fstatSync(fd).size, n = Math.min(size, max), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n); return b.toString('utf8') } finally { fs.closeSync(fd) }
}
