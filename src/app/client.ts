import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import readline from 'node:readline'
import { type Method, type Params, PROTOCOL, type Push, type Result, UserError } from '../shared/protocol.ts'

export const proof = (secret: string, who: 'service' | 'window', a: string, b: string) => createHmac('sha256', secret).update(`${who}\n${a}\n${b}`).digest('hex')
export const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }
export interface Ready { protocol: number; version: string; working: number }
export const addressFile = (dir: string) => path.join(dir, 'service.json')

/** One connection to the background service. Both sides prove they know the secret; neither sends it. */
export class Client {
  private n = 0
  private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
  onPush: (p: Push) => void = () => {}
  onClose: () => void = () => {}
  constructor(private socket: net.Socket, readonly ready: Ready) {
    socket.on('close', () => { for (const w of this.waiting.values()) w.no(new UserError('The background service closed.', 'closed')); this.waiting.clear(); this.onClose() })
  }
  take(l: string) {
    const m = JSON.parse(l)
    if (m.push) return this.onPush(m)
    const w = this.waiting.get(m.id); this.waiting.delete(m.id)
    if (m.error) w?.no(new UserError(m.error.message, m.error.code)); else w?.ok(m.result)
  }
  call<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    const id = ++this.n
    return new Promise((ok, no) => { if (this.socket.destroyed) return no(new UserError('The background service closed.', 'closed')); this.waiting.set(id, { ok, no }); this.socket.write(JSON.stringify({ id, method, params }) + '\n') })
  }
  close() { this.socket.destroy() }
}

/** Connects to a running service, or returns undefined when there is none. */
export async function connect(dir: string, timeout = 3_000): Promise<Client | undefined> {
  let at: { address: string; secret: string }
  try { at = JSON.parse(fs.readFileSync(addressFile(dir), 'utf8')) } catch { return undefined }
  return new Promise((resolve) => {
    const s = net.connect(at.address), mine = randomBytes(16).toString('hex')
    let step = 0, client: Client | undefined
    const give = (c?: Client) => { clearTimeout(t); if (!c) s.destroy(); resolve(c) }
    const t = setTimeout(give, timeout)
    s.on('error', () => give()); s.on('close', () => { if (!client) give() })
    s.on('connect', () => s.write(JSON.stringify({ nonce: mine }) + '\n'))
    readline.createInterface({ input: s }).on('error', () => {}).on('line', (l) => {
      try {
        if (client) return client.take(l)
        const m = JSON.parse(l)
        if (step++ === 0) { if (!same(m.proof ?? '', proof(at.secret, 'service', mine, m.nonce))) return give(); s.write(JSON.stringify({ proof: proof(at.secret, 'window', mine, m.nonce) }) + '\n') }
        else { client = new Client(s, m); give(client) }
      } catch { give() }
    })
  })
}
export const compatible = (r: Ready) => r.protocol === PROTOCOL
