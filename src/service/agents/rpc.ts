import { spawn, type ChildProcess } from 'node:child_process'
import readline from 'node:readline'
import { direct } from '../find.ts'

/**
 * Tells Codex whether a repository's own settings count. Without this, Codex notes the folder as trusted in the
 * person's configuration as soon as a session starts there.
 */
export const trust = (allowed: boolean, ...dirs: string[]) => `projects={${[...new Set(dirs)].map((d) => `${JSON.stringify(d)}={trust_level="${allowed ? 'trusted' : 'untrusted'}"}`).join(',')}}`

type Msg = { id?: number | string; method?: string; params?: any; result?: any; error?: { message: string; code?: number } }
export interface Ears { note(m: string, p: any): void; ask(m: string, p: any): Promise<unknown>; exit(code: number | null, signal: string | null, err?: string): void }
/** A refusal from the program, with its number. */
export class RpcError extends Error { constructor(message: string, readonly code?: number) { super(message) } }
/** Talks to an agent program over its own protocol: one JSON object per line, in both directions. */
export class Lines {
  readonly child: ChildProcess
  stderr = ''
  private n = 0
  private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
  /** `stamp` is added to every message, for programs that insist on a protocol version. */
  constructor(private name: string, program: string, args: string[], env: Record<string, string>, cwd: string, private on: Ears, private stamp: object = {}) {
    const d = direct(program, env)
    this.child = spawn(d.cmd, [...d.args, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.child.stderr!.on('data', (b: Buffer) => { this.stderr = (this.stderr + b.toString('utf8')).slice(-20_000) })
    this.child.stdin!.on('error', () => {})
    const gone = (code: number | null, signal: string | null, err?: string) => { for (const w of this.waiting.values()) w.no(new Error(`${name} closed`)); this.waiting.clear(); on.exit(code, signal, err) }
    this.child.on('error', (e) => gone(null, null, e.message))
    this.child.on('close', (c, s) => gone(c, s))
    readline.createInterface({ input: this.child.stdout! }).on('line', (l) => { let m: Msg; try { m = JSON.parse(l) } catch { return } this.take(m) })
  }
  private take(m: Msg) {
    if (m.method && m.id !== undefined) {
      const id = m.id
      this.on.ask(m.method, m.params).then((result) => this.write({ id, result }), (e: Error) => this.write({ id, error: { code: -32601, message: e.message } }))
    } else if (m.method) this.on.note(m.method, m.params)
    else if (typeof m.id === 'number') { const w = this.waiting.get(m.id); this.waiting.delete(m.id); if (m.error) w?.no(new RpcError(m.error.message, m.error.code)); else w?.ok(m.result) }
  }
  private write(m: Msg) { if (this.child.stdin!.writable) this.child.stdin!.write(JSON.stringify({ ...this.stamp, ...m }) + '\n') }
  tell(method: string, params?: unknown) { this.write({ method, ...(params === undefined ? {} : { params }) }) }
  /** A timeout of 0 waits for as long as it takes. */
  call(method: string, params: unknown, timeout = 60_000): Promise<any> {
    const id = ++this.n
    return new Promise((ok, no) => {
      const t = timeout ? setTimeout(() => { this.waiting.delete(id); no(new Error(`${this.name} did not answer "${method}" in ${timeout / 1000} seconds`)) }, timeout) : undefined
      this.waiting.set(id, { ok: (v) => { clearTimeout(t); ok(v) }, no: (e) => { clearTimeout(t); no(e) } })
      this.write({ id, method, params })
    })
  }
}
/** `codex app-server`. */
export class Rpc extends Lines {
  constructor(program: string, env: Record<string, string>, cwd: string, settings: string[], on: Ears) { super('Codex', program, [...settings.flatMap((s) => ['-c', s]), 'app-server'], env, cwd, on) }
  async hello() { await this.call('initialize', { clientInfo: { name: 'vain', title: 'Vain', version: '0.1.0' }, capabilities: { experimentalApi: true } }); this.tell('initialized') }
}
/** `agy acp`, which speaks the Agent Client Protocol. Google names it as a supported way for other apps to run Antigravity. */
export class Acp extends Lines {
  constructor(program: string, env: Record<string, string>, cwd: string, args: string[], on: Ears) { super('Antigravity', program, ['acp', ...args], env, cwd, on, { jsonrpc: '2.0' }) }
  async hello() { await this.call('initialize', { protocolVersion: 1, clientInfo: { name: 'vain', title: 'Vain', version: '0.1.0' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } } }) }
}
