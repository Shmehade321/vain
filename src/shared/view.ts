import type { Item } from './events.ts'
import { plural } from './format.ts'

/** How the window tells things. Kept apart from the window so it can be tested alone. */
export const SUB = 'Started subagent'
const count = (l: Item[], r: RegExp) => l.filter((i) => r.test(i.verb ?? '')).length
/** Says in one line what a run of steps did, such as "Read 2 files, ran 3 commands". */
export function summary(l: Item[]): string {
  const read = count(l, /^Read/), wrote = count(l, /^(Edited|Wrote)/), ran = count(l, /^Ran/), looked = count(l, /^(Searched|Opened)/), rest = l.length - read - wrote - ran - looked
  const t = [read && `read ${plural(read, 'file')}`, looked && `searched ${looked === 1 ? 'once' : `${looked} times`}`, wrote && `made ${plural(wrote, 'edit')}`, ran && `ran ${plural(ran, 'command')}`, rest && `took ${plural(rest, read + wrote + ran + looked ? 'other step' : 'step')}`].filter(Boolean).join(', ')
  return t[0]!.toUpperCase() + t.slice(1)
}
/** Puts the steps between two messages together. The running step stays on its own, and so does one that stands alone. */
export function runs(items: Item[]): (Item | Item[])[] {
  const out: (Item | Item[])[] = []
  for (const i of items) {
    const last = out.at(-1), fold = i.kind === 'tool' && i.end !== undefined && i.verb !== SUB
    if (i.verb === SUB) { if (Array.isArray(last) && last[0]!.verb === SUB) last.push(i); else out.push([i]) }
    else if (fold && Array.isArray(last) && last[0]!.verb !== SUB) last.push(i)
    else out.push(fold ? [i] : i)
  }
  return out.map((r) => (Array.isArray(r) && r.length === 1 && r[0]!.verb !== SUB ? r[0]! : r))
}

/** Gives each line of a patch its number: the old one for a removed line, the new one for the rest. A gap is shown as dots. */
export function lines(hunks: string): { kind: 'plus' | 'minus' | 'at' | ''; n: number | ''; text: string }[] {
  let was = 0, is = 0
  const starts = /^@@ -[01](,\d+)? .*\n/ // nothing is left out above the first line
  return hunks.replace(starts, (at) => { const [a, b] = /-(\d+).* \+(\d+)/.exec(at)!.slice(1); was = Number(a); is = Number(b); return '' }).replace(/\n$/, '').split('\n').map((text) => {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(text)
    if (at) { was = Number(at[1]); is = Number(at[2]); return { kind: 'at', n: '', text: `⋯ ${at[3]!.trim()}`.trim() } }
    if (text[0] === '+') return { kind: 'plus', n: is++, text }
    if (text[0] === '-') return { kind: 'minus', n: was++, text }
    if (text[0] === '\\' || !is) return { kind: 'at', n: '', text: text || ' ' }
    was++; return { kind: '', n: is++, text: text || ' ' }
  })
}
