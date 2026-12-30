import fs from 'node:fs'
import os from 'node:os'
import { run } from './exec.ts'

export interface P { pid: number; ppid: number; cpu: number; memory: number; start: string; args: string }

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
  return (Array.isArray(v) ? v : [v]).filter((x) => x && typeof x.ProcessId === 'number').map((x) => ({ pid: x.ProcessId, ppid: x.ParentProcessId, cpu: 0, memory: Number(x.WorkingSetSize) || 0, start: String(x.CreationDate ?? ''), args: String(x.CommandLine ?? x.Name ?? '') }))
}
const PSH = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,@{n='CreationDate';e={$_.CreationDate.ToFileTimeUtc().ToString()}},CommandLine,Name | ConvertTo-Json -Compress"

export async function all(): Promise<P[]> {
  if (process.platform === 'win32') return parseWindows((await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PSH], { timeout: 15_000 })).out)
  return parsePs((await run('ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,lstart=,command='], { timeout: 10_000, env: { ...process.env, LC_ALL: 'C', COLUMNS: '4000' } })).out)
}

/** A process and everything under it, parents first. */
export function tree(list: P[], root: number): P[] {
  const kids = new Map<number, P[]>()
  for (const p of list) if (p.pid !== p.ppid) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p])
  const out = list.filter((p) => p.pid === root)
  for (let i = 0; i < out.length; i++) for (const c of kids.get(out[i]!.pid) ?? []) if (!out.includes(c)) out.push(c)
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
/** Ends a process and everything it started. */
export async function endTree(pid: number, also: Mark[] = []): Promise<void> {
  const list = await all()
  const t = tree(list, pid)
  await end([...t, ...also], list)
  // Something may have started while the list was read.
  const again = await all()
  await end(t.flatMap((p) => tree(again, p.pid)), again)
}

/** Free and total memory. macOS keeps little memory "free", so there vain asks the system whether it is under pressure. */
export async function memory(): Promise<{ free: number; total: number }> {
  const total = os.totalmem()
  if (process.platform !== 'darwin') return { free: os.freemem(), total }
  try { return { free: (await run('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2_000 })).out.trim() === '4' ? 0 : total, total } } catch { return { free: total, total } }
}

const SHELL = /^(\S*\/)?-?(ba|z|da|fi)?sh(\.exe)?(\s|$)|^\S*(cmd|powershell|pwsh)(\.exe)?"?(\s|$)/i
/** The part of a tree a person would recognize: the first program that is not a shell. */
export function label(t: P[]): string {
  const p = t.find((x) => !SHELL.test(x.args)) ?? t[0]
  return p ? p.args.replace(os.homedir(), '~') : ''
}
export const readTail = (file: string, max = 200_000): string => {
  const fd = fs.openSync(file, 'r')
  try { const size = fs.fstatSync(fd).size, n = Math.min(size, max), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n); return b.toString('utf8') } finally { fs.closeSync(fd) }
}
