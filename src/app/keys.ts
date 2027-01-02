import { safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentKind } from '../shared/events.ts'
import { UserError } from '../shared/protocol.ts'

/** API keys, encrypted with the operating system's credential store. Only this process can read them back. */
export class Keys {
  private file: string
  constructor(dir: string) { this.file = path.join(dir, 'keys.json') }
  private read(): Partial<Record<AgentKind, string>> { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { return {} } }
  any() { return Object.keys(this.read()).length > 0 }
  private safe() { return safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text') }
  get(k: AgentKind): string | undefined { const v = this.read()[k]; if (!v || !this.safe()) return undefined; try { return safeStorage.decryptString(Buffer.from(v, 'base64')) } catch { return undefined } }
  set(k: AgentKind, key: string | null) {
    const all = this.read()
    if (key) {
      if (!this.safe()) throw new UserError("This computer has no credential store that vain can use, so it will not save the key. Set the key as an environment variable for the agent instead.", 'nostore')
      all[k] = safeStorage.encryptString(key).toString('base64')
    } else delete all[k]
    fs.writeFileSync(this.file, JSON.stringify(all), { mode: 0o600 })
  }
}
