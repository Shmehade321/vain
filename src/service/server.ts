import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { addressFile, connect, proof, same } from '../app/client.ts'
import { type Method, type Params, PROTOCOL, type Push, type Result } from '../shared/protocol.ts'
import { privateDir } from './paths.ts'
import { all, end } from './procs.ts'

export type Handlers = { [M in Method]: (p: Params<M>) => Result<M> | Promise<Result<M>> }
const MAX_LINE = 20e6, MAX_WAITING = 64e6

const read = (f: string) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
/** Ends an earlier service that no longer answers, so two can never write the same files. */
async function retire(lock: string) {
  const pid = Number(read(lock))
  if (!pid || pid === process.pid) return
  try { process.kill(pid, 0) } catch { return }
  const old = (await all().catch(() => [])).find((p) => p.pid === pid)
  // The id may belong to something else by now.
  if (old && /service[\\/]main\.m?[jt]s/.test(old.args)) { console.error('ending an earlier service that does not answer', pid); await end([old]); await new Promise((r) => setTimeout(r, 300)) }
}

/** Accepts windows on a local socket. Nothing listens on the network. */
export class Server {
  readonly clients = new Set<net.Socket>()
  lastSeen = Date.now()
  private server = net.createServer((s) => this.greet(s))
  private secret = randomBytes(32).toString('hex')
  private address: string
  private folder?: string
  private mine = false
  constructor(readonly dir: string, readonly version: string, private handlers: Handlers, private working: () => number) {
    const name = `vain-${randomBytes(8).toString('hex')}`
    if (process.platform === 'win32') this.address = `\\\\.\\pipe\\${name}`
    else if (Buffer.byteLength(path.join(dir, name)) < 100) this.address = path.join(dir, name)
    // Unix allows only short socket paths. The temporary folder is the second choice, because systems clean it.
    else { this.folder = path.join(os.tmpdir(), name); this.address = path.join(this.folder, 's') }
  }

  /** Returns false when another service already runs for this data folder. */
  async listen(): Promise<boolean> {
    privateDir(this.dir)
    const lock = path.join(this.dir, 'service.lock'), file = addressFile(this.dir)
    for (let i = 0; ; i++) {
      try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); break } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
      const c = await connect(this.dir, 1_000)
      if (c) { c.close(); return false }
      // Nobody answers. Give a service that is just starting a moment, then take over from one that died.
      if (i >= 8) { await retire(lock); fs.rmSync(lock, { force: true }); fs.rmSync(file, { force: true }) }
      await new Promise((r) => setTimeout(r, 200 + Math.random() * 100))
    }
    if (this.folder) fs.mkdirSync(this.folder, { mode: 0o700 })
    await new Promise<void>((ok, no) => { this.server.once('error', no); this.server.listen(this.address, ok) })
    fs.writeFileSync(file, JSON.stringify({ address: this.address, secret: this.secret, pid: process.pid }), { mode: 0o600 })
    this.mine = true
    return true
  }

  private greet(s: net.Socket) {
    let step = 0, theirs = '', buffer = ''
    const mine = randomBytes(16).toString('hex'), send = (o: unknown) => { if (!s.destroyed) s.write(JSON.stringify(o) + '\n') }
    const late = setTimeout(() => s.destroy(), 5_000)
    s.setEncoding('utf8'); s.on('error', () => {})
    s.on('close', () => { clearTimeout(late); this.clients.delete(s); this.lastSeen = Date.now() })
    s.on('data', (d: string) => {
      buffer += d
      if (buffer.length > MAX_LINE) return s.destroy()
      const lines = buffer.split('\n'); buffer = lines.pop()!
      for (const l of lines) {
        let m: any
        try { m = JSON.parse(l) } catch { return s.destroy() }
        if (step === 0) { if (typeof m?.nonce !== 'string') return s.destroy(); theirs = m.nonce; step = 1; send({ nonce: mine, proof: proof(this.secret, 'service', theirs, mine) }) }
        else if (step === 1) { if (typeof m?.proof !== 'string' || !same(m.proof, proof(this.secret, 'window', theirs, mine))) return s.destroy(); step = 2; clearTimeout(late); this.clients.add(s); send({ protocol: PROTOCOL, version: this.version, working: this.working() }) }
        else void this.handle(m, send)
      }
    })
  }
  private async handle(m: { id: number; method: Method; params: any }, send: (o: unknown) => void) {
    try {
      if (!Object.hasOwn(this.handlers, m?.method)) throw new Error('unknown method')
      send({ id: m.id, result: (await (this.handlers[m.method] as (p: unknown) => unknown)(m.params ?? {})) ?? null })
    } catch (e) {
      const user = (e as Error).name === 'UserError'
      if (!user) console.error(m?.method, e)
      send({ id: m?.id, error: { message: user ? (e as Error).message : `Vain had a problem: ${(e as Error).message}`, code: user ? (e as { code: string }).code : 'fault' } })
    }
  }
  /** Tells every window. One that stops reading is dropped, and gets a fresh state when it comes back. */
  push(p: Push) { if (!this.clients.size) return; const l = JSON.stringify(p) + '\n'; for (const s of this.clients) { if (s.writableLength > MAX_WAITING) s.destroy(); else s.write(l) } }
  close() {
    for (const s of this.clients) s.end()
    this.server.close()
    // Another service may have taken over, and these files would be its own.
    const lock = path.join(this.dir, 'service.lock')
    if (this.mine && read(lock) === String(process.pid)) for (const f of [addressFile(this.dir), lock]) fs.rmSync(f, { force: true })
    if (process.platform !== 'win32') fs.rmSync(this.address, { force: true })
    if (this.folder) fs.rmSync(this.folder, { recursive: true, force: true })
  }
}
