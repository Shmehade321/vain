import { memo } from 'preact/compat'
import type { Item } from '../shared/events.ts'
import { clip, oneLine, tokens } from '../shared/format.ts'
import type { AgentState, SessionState } from '../shared/state.ts'
import { verbOf } from '../shared/view.ts'
import { AGENT_STATE, agentGlyph, COL, Glyph } from './bits.tsx'

const LAST = 80
/** Height grows with the square root, so one huge step does not flatten the rest. */
const height = (n: number) => Math.max(3, Math.min(22, Math.round(Math.sqrt(n / 5_000) * 22)))
const live = (a: AgentState) => a.code === 'work'

/** Maps time to a position, with long quiet stretches made shorter so the busy parts stay readable. */
export function scale(s: SessionState, now: number): { at: (t: number) => number; cut: boolean } {
  const steps = s.agents.map((a) => a.items.filter((i) => i.kind === 'tool'))
  const start = Math.max(s.t0, ...steps.map((l) => (l.length > LAST ? l.at(-LAST)!.t : 0)))
  const spans: [number, number][] = [[start, start]]
  for (const a of s.agents) for (const i of a.items) if (i.t >= start) spans.push([i.t, i.end ?? (live(a) ? now : i.t)])
  if (s.agents.some(live)) spans.push([now, now])
  spans.sort((a, b) => a[0] - b[0])
  const QUIET = 20_000, marks: [number, number][] = [[start, 0]]
  let to = start, x = 0
  for (const [a, b] of spans) {
    if (a > to) { x += Math.min(a - to, QUIET); marks.push([a, x]); to = a }
    if (b > to) { x += b - to; marks.push([b, x]); to = b }
  }
  const total = Math.max(x, 5_000)
  return { cut: start > s.t0, at: (t) => { if (t <= start) return 0; let l = 0, r = marks.length - 1; while (l < r) { const m = (l + r + 1) >> 1; if (marks[m]![0] <= t) l = m; else r = m - 1 } const p = marks[l]!, n = marks[l + 1]; return ((p[1] + (n ? (t - p[0]) / (n[0] - p[0]) * (n[1] - p[1]) : 0)) / total) * 100 } }
}

export const stepLabel = (i: Item) => `${verbOf(i)} ${clip(oneLine(i.text, 300), 120)}`
const cost = (i: Item) => (i.sent === undefined ? '' : `, about ${tokens(i.sent)} tokens${i.raw ? `, trimmed from ${tokens(i.raw)}` : ''}`)

export const Timeline = memo(({ s, now, view, step, open, pick }: { s: SessionState; now: number; view: string; step?: string; open: (agent: string) => void; pick: (agent: string, item: string) => void }) => {
  const { at, cut } = scale(s, now)
  const move = (e: KeyboardEvent) => {
    const el = e.currentTarget as HTMLElement
    const to = e.key === 'ArrowRight' ? el.nextElementSibling : e.key === 'ArrowLeft' ? el.previousElementSibling : e.key === 'Home' ? el.parentElement!.querySelector('button') : e.key === 'End' ? el.parentElement!.lastElementChild : null
    if (to instanceof HTMLButtonElement) { e.preventDefault(); to.focus() }
  }
  return <>
    <div class="lanes scroll">{s.agents.map((a) => {
      const on = a.id === view, list = a.items.filter((i) => i.kind === 'tool').slice(-LAST), sel = on ? list.findIndex((i) => i.id === step) : -1
      const from = at(a.from), end = at(live(a) || a.code === 'held' || a.code === 'paused' ? now : (a.to ?? now))
      return <div class={`lane ${on ? 'on' : ''}`} key={a.id}>
        <button type="button" class="who" aria-pressed={on} title={`${a.name}, ${AGENT_STATE[a.code]}`} style={{ paddingLeft: a.parent ? 18 : 6 }} onClick={() => open(a.id)}><Glyph g={agentGlyph(a.code)} size={10} /><span>{a.name}</span></button>
        <div class="track" role="group" aria-label={`Steps of ${a.name}`}>
          <span class="line" aria-hidden="true" style={{ left: `${from}%`, width: `${Math.max(0, end - from)}%` }} />
          {list.map((i, n) => {
            const x = at(i.t), w = at(i.end ?? (live(a) ? now : i.t)) - x, h = height(i.sent ?? 0)
            const label = `${stepLabel(i)}${cost(i)}${i.refused ? ', refused by you' : i.blocked ? ', blocked by the safety check' : i.unrun ? ', stopped before it ran' : i.ok === false ? `, failed: ${i.res ?? ''}` : i.end === undefined ? ', running' : ''}`
            return <button type="button" key={i.id} class={`block ${i.id === step && on ? 'sel' : ''}`} style={{ left: `min(${x}%, 100% - 7px)`, width: `${w}%` }} tabIndex={n === (sel < 0 ? list.length - 1 : sel) ? 0 : -1} aria-label={`${a.name}: ${label}`} title={label} aria-pressed={i.id === step && on} onClick={() => pick(a.id, i.id)} onKeyDown={move}>
              {i.raw ? <span class="ghost" style={{ height: Math.max(0, height(i.raw) - h) }} /> : null}
              <span class={i.end === undefined && live(a) ? 'breathe' : ''} style={{ height: h, background: i.refused || i.blocked || i.unrun ? 'var(--mute)' : i.ok === false ? 'var(--bad)' : COL[i.cat] }} />
            </button>
          })}
        </div>
      </div>
    })}</div>
    {cut && <p class="hint">Showing the last {LAST} steps of each agent</p>}
  </>
})
