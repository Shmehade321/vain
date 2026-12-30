import { spawn } from 'node:child_process'

export interface Ran { code: number | null; signal: string | null; out: string; err: string }

/** Runs a program without a shell and never waits on hidden input. */
export function run(cmd: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string | Buffer; timeout?: number; max?: number; verbatim?: boolean; started?: (pid: number) => void; /** Ends the program after a timeout. */ kill?: (pid: number) => unknown } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: o.cwd, env: o.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: o.verbatim })
    if (p.pid) o.started?.(p.pid)
    const out: Buffer[] = [], err: Buffer[] = []
    let size = 0
    const max = o.max ?? 64e6
    const done = (code: number | null, signal: string | null) => { clearTimeout(timer); resolve({ code, signal, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8') }) }
    // Its own children may keep the pipes open, so a timeout does not wait for them.
    const timer = o.timeout ? setTimeout(async () => { if (o.kill && p.pid) await o.kill(p.pid); p.kill('SIGKILL'); p.stdout.destroy(); p.stderr.destroy(); done(null, 'SIGKILL') }, o.timeout) : undefined
    p.stdout.on('data', (d: Buffer) => { size += d.length; if (size <= max) out.push(d) })
    p.stderr.on('data', (d: Buffer) => { size += d.length; if (size <= max) err.push(d) })
    p.on('error', (e) => { clearTimeout(timer); reject(e) })
    p.on('close', done)
    p.stdin.on('error', () => {})
    p.stdin.end(o.input)
  })
}
