import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from './exec.ts'

const HEAD = 20, TAIL = 40, AROUND = 2, MAX_MATCHES = 120, WIDE = 2_000, EDGE = 1_000
const SIGNS = ['error', 'fail', 'fatal', 'panic', 'exception', 'traceback', 'warning:', '✗']

/** Keeps the start, the end, and every line that reports a problem with the lines around it. Mirrors trimmer/src. */
export function trimText(text: string): string {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const keep = new Uint8Array(lines.length)
  keep.fill(1, 0, HEAD)
  keep.fill(1, Math.max(0, lines.length - TAIL))
  let found = 0
  for (let i = 0; i < lines.length && found < MAX_MATCHES; i++) {
    const low = asciiLower(lines[i]!)
    if (!SIGNS.some((s) => low.includes(s))) continue
    found++
    keep.fill(1, Math.max(0, i - AROUND), Math.min(lines.length, i + AROUND + 1))
  }
  const out: string[] = []
  for (let i = 0; i < lines.length; ) {
    if (keep[i]) { out.push(narrow(lines[i]!)); i++; continue }
    let j = i
    while (j < lines.length && !keep[j]) j++
    out.push(`[... ${j - i} lines left out ...]`)
    i = j
  }
  return out.join('\n') + '\n'
}
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32))
/** Works on UTF-8 bytes, like the Blood program, and never splits a character. */
function narrow(line: string): string {
  const b = Buffer.from(line)
  if (b.length <= WIDE) return line
  let a = EDGE, z = b.length - EDGE
  while (a > 0 && (b[a]! & 0xc0) === 0x80) a--
  while (z < b.length && (b[z]! & 0xc0) === 0x80) z++
  return `${b.subarray(0, a)}[... ${z - a} bytes left out ...]${b.subarray(z)}`
}

/** Commands whose whole point is showing a file or a change. Cutting these makes agents read again. */
const SHOWS = /^\s*(?:cd\s+\S+\s*&&\s*)?(cat|bat|sed|head|tail|less|more|nl|jq|diff|git\s+(?:-C\s+\S+\s+|-\S+\s+)*(?:diff|show|blame|cat-file))\b/
export const mayTrim = (command: string) => !SHOWS.test(command)

export function bloodTrimmer(): string | undefined {
  if (process.env.VAIN_TRIMMER !== undefined) return process.env.VAIN_TRIMMER || undefined
  const here = path.dirname(fileURLToPath(import.meta.url)), name = `vain-trim-${process.platform}-${process.arch}`
  return [path.join(here, name), path.join(here, '../../trimmer/bin', name)].map((p) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep)).find((p) => fs.existsSync(p))
}

/** Trims long output. Whatever goes wrong, the agent still gets the original. */
export async function trim(text: string, over: number, saved: string, bin = bloodTrimmer()): Promise<{ text: string; trimmed: boolean }> {
  if (text.length <= over) return { text, trimmed: false }
  let out = ''
  if (bin) {
    try { const r = await run(bin, [], { input: text, timeout: 3_000 }); if (r.code === 0) out = r.out } catch { /* use the TypeScript version */ }
  }
  try { if (!out) out = trimText(text) } catch { return { text, trimmed: false } }
  const note = `\n[Vain shortened this output. The complete text is in ${saved}]\n`
  return out && out.length + note.length < text.length * 0.9 ? { text: out + note, trimmed: true } : { text, trimmed: false }
}
