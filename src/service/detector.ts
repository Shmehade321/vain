import type { Counts } from '../shared/events.ts'
import { plain } from '../shared/format.ts'
import { weighted } from '../shared/models.ts'

const BAD = /error|fail|fatal|panic|exception|timed? ?out|not found|cannot|denied|undefined|✗|×/i
const NOISE: [RegExp, string][] = [
  [/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?Z?/g, '<time>'],
  [/\b0x[0-9a-f]+\b/gi, '<addr>'],
  [/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '<id>'],
  [/\b[0-9a-f]{12,64}\b/gi, '<id>'],
  [/(\/private)?\/(tmp|var\/folders)\/\S+/g, '<tmp>'],
  [/[A-Z]:\\\S*\\Temp\\\S+/gi, '<tmp>'],
  [/\b\d+(\.\d+)?\s?(ms|s|sec|secs|seconds|m|min|minutes)\b/gi, '<took>'],
  [/\b(pid|port)[ =:]+\d+/gi, '$1 <n>'],
  [/\b(localhost|127\.0\.0\.1):\d+/g, '<host>'],
]
/** Reduces an error to the part that stays the same when only times, addresses and temporary names differ. */
export function signature(output: string): string {
  const all = plain(output).split('\n').map((l) => l.trim()).filter(Boolean)
  const lines = all.filter((l) => BAD.test(l))
  return (lines.length ? lines : all).slice(-8).map((l) => NOISE.reduce((t, [re, to]) => t.replace(re, to), l).replace(/\s+/g, ' ').slice(0, 300)).join('\n')
}
export const sameCommand = (c: string) => c.replace(/\s+/g, ' ').replace(/^cd \S+ && /, '').trim()

export interface Failure { command: string; error: string; after?: string }
interface Track { sig: string; run: Failure[]; seen: Set<string>; failed: Set<string>; spent: number; edit?: string }

/** Notices an agent going in circles. Knows nothing about sessions or processes. */
export class Detector {
  private agents = new Map<string, Track>()
  constructor(public loopCount: number, public budget: number) {}
  private at(a: string): Track { let t = this.agents.get(a); if (!t) this.agents.set(a, (t = { sig: '', run: [], seen: new Set(), failed: new Set(), spent: 0 })); return t }

  failed(agent: string, command: string, output: string): Failure[] | null {
    const t = this.at(agent), sig = sameCommand(command) + '\n' + signature(output)
    if (sig !== t.sig) { t.sig = sig; t.run = [] }
    t.failed.add(sameCommand(command))
    t.run.push({ command, error: signature(output).split('\n').filter((l) => !/^exit code \d+$/i.test(l)).slice(0, 2).join(' · '), after: t.edit })
    t.edit = undefined
    return t.run.length >= this.loopCount ? t.run : null
  }
  passed(agent: string, command: string) { const t = this.at(agent), c = sameCommand(command); if (t.failed.delete(c)) { t.spent = 0 } if (t.sig.startsWith(c + '\n')) { t.sig = ''; t.run = [] } }
  /** A file now has this content, or was read for the first time. */
  saw(agent: string, key: string, edit?: string) { const t = this.at(agent); if (!t.seen.has(key)) { t.seen.add(key); t.spent = 0 } if (edit) t.edit = edit }
  used(agent: string, u: Counts, model?: string): boolean { const t = this.at(agent); t.spent += weighted(u, model); return t.spent >= this.budget }
  reset(agent: string) { const t = this.at(agent); t.sig = ''; t.run = []; t.spent = 0 }
}
