import fs from 'node:fs'
import path from 'node:path'
import type { Body, VainEvent } from '../shared/events.ts'
import { reduce, type SessionState } from '../shared/state.ts'
import { privateDir, safeId } from './paths.ts'

/** Keeps each session as an append-only list of events, one JSON object per line. */
export class Store {
  readonly sessions = new Map<string, SessionState>()
  readonly broken: { id: string; error: string; usable?: boolean }[] = []
  private files = new Map<string, number>()
  secrets: () => string[] = () => []

  constructor(readonly dir: string) { privateDir(path.join(dir, 'sessions')) }

  sessionDir(id: string) { return path.join(this.dir, 'sessions', safeId(id)) }
  outputs(id: string) { return privateDir(path.join(this.sessionDir(id), 'outputs')) }

  load() {
    for (const id of fs.readdirSync(path.join(this.dir, 'sessions'))) {
      try { const s = this.read(id); if (s) this.sessions.set(id, s) } catch (e) { this.broken.push({ id, error: String(e) }) }
    }
    return this.sessions
  }

  private read(id: string): SessionState | undefined {
    const file = path.join(this.sessionDir(id), 'events.jsonl')
    if (!fs.existsSync(file)) return undefined
    const raw = fs.readFileSync(file)
    const end = raw.lastIndexOf(10) + 1
    // A crash can leave half a line. Drop it so the next event starts cleanly.
    if (end < raw.length) fs.truncateSync(file, end)
    let s: SessionState | undefined
    const good: string[] = []
    let bad = 0
    for (const line of raw.subarray(0, end).toString('utf8').split('\n')) if (line) {
      try { s = reduce(s, JSON.parse(line) as VainEvent); good.push(line) } catch (e) { if (!s) throw e; bad++ }
    }
    if (s?.archived) { this.forget(id); return undefined }
    if (bad) {
      // Keep the damaged file for whoever wants to look, and go on with what could be read.
      fs.copyFileSync(file, `${file}.damaged`); fs.writeFileSync(file, good.join('\n') + '\n', { mode: 0o600 })
      this.broken.push({ id, error: `${bad} damaged ${bad === 1 ? 'line' : 'lines'}`, usable: true })
    }
    return s
  }

  /** Removes known keys from anything about to be stored or shown. */
  redact(text: string): string { for (const k of this.secrets()) if (k.length >= 8) text = text.split(k).join('[key]'); return text }

  append(id: string, body: Body): VainEvent {
    const cur = this.sessions.get(id)
    const line = this.redact(JSON.stringify({ ...body, seq: (cur?.seq ?? 0) + 1, t: Date.now() }))
    const event = JSON.parse(line) as VainEvent
    // Its history is deleted. A late event must not bring the folder back.
    if (cur?.archived) return event
    const next = reduce(cur, event)
    let fd = this.files.get(id)
    if (fd === undefined) { privateDir(this.sessionDir(id)); fd = fs.openSync(path.join(this.sessionDir(id), 'events.jsonl'), 'a', 0o600); this.files.set(id, fd) }
    const b = Buffer.from(line + '\n'), at = fs.fstatSync(fd).size
    // A full disk can take half a line. Take it back, or the next event would be glued to it.
    try { for (let n = 0; n < b.length; ) n += fs.writeSync(fd, b, n) } catch (e) { try { fs.ftruncateSync(fd, at) } catch { /* the original problem says more */ } throw e }
    this.sessions.set(id, next)
    return event
  }

  /** Deletes everything stored about a session. */
  forget(id: string) {
    const fd = this.files.get(id)
    if (fd !== undefined) { fs.closeSync(fd); this.files.delete(id) }
    fs.rmSync(this.sessionDir(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }

  saveOutput(id: string, item: string, text: string): string {
    const file = path.join(this.outputs(id), safeId(item) + '.txt')
    fs.writeFileSync(file, this.redact(text), { mode: 0o600 })
    return file
  }
  readOutput(id: string, item: string): string { return fs.readFileSync(path.join(this.sessionDir(id), 'outputs', safeId(item) + '.txt'), 'utf8') }

  readJson(name: string): unknown { try { return JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')) } catch { return undefined } }
  writeJson(name: string, value: unknown) {
    const file = path.join(this.dir, name), tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
  }
  close() { for (const fd of this.files.values()) fs.closeSync(fd); this.files.clear() }
}
