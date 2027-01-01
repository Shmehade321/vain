import { ARMS } from './mark.ts'
import type { ComponentChildren, JSX } from 'preact'
import { memo } from 'preact/compat'
import { bridge } from './store.ts'
import type { AgentCode, Cat } from '../shared/events.ts'
import type { Code } from '../shared/state.ts'

type G = 'need' | 'err' | 'work' | 'done' | 'off' | 'pause'
const PATH: Record<G, string> = { need: 'M8 2L15 14H1z', err: 'M3 3l10 10M13 3L3 13', work: 'M8 2a6 6 0 1 1-6 6', done: 'M2.5 8.5l4 4L13.5 4', off: 'M3.5 3.5h9v9h-9z', pause: 'M5 2v12M11 2v12' }
export const INK: Record<G, string> = { need: 'var(--need)', err: 'var(--bad)', work: 'var(--live)', done: 'var(--ok)', off: 'var(--mute)', pause: 'var(--mute)' }
export const sessionGlyph = (c: Code): G => ({ ask: 'need', stuck: 'need', failed: 'err', work: 'work', paused: 'pause', ready: 'done', stopped: 'off' } as const)[c]
export const agentGlyph = (c: AgentCode): G => ({ work: 'work', held: 'need', paused: 'pause', done: 'done', stopped: 'off', failed: 'err' } as const)[c]
export const AGENT_STATE: Record<AgentCode, string> = { work: 'working', held: 'held, needs you', paused: 'paused', done: 'finished', stopped: 'stopped', failed: 'failed' }
export const COL: Record<Cat, string> = { files: 'var(--files)', out: 'var(--out)', chat: 'var(--chat)' }
export const Glyph = ({ g, size = 12 }: { g: G; size?: number }) => <svg class="glyph" aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={INK[g]} stroke-width="2.4"><path d={PATH[g]} /></svg>

const ARM = ['currentColor', 'var(--files)', 'var(--out)', 'var(--need)']
/** Vain's own sign, without the tile of the app icon, in the colors of the theme. */
export const Mark = ({ size }: { size: number }) => <svg class="mark" aria-hidden="true" width={size} height={size} viewBox="13 14 74 74">{ARMS.map((d, i) => <path key={d} d={d} fill={ARM[i]} stroke={ARM[i]} stroke-width="1.6" stroke-linejoin="round" />)}</svg>
export const Button = ({ kind = 'plain', ...p }: { kind?: 'plain' | 'go' | 'quiet' | 'line' } & JSX.IntrinsicElements['button']) => <button type="button" {...p} class={`b ${kind} ${typeof p.class === 'string' ? p.class : ''}`} />
export const Switch = ({ on, name, note, extra, flip, off }: { on: boolean; name: string; note?: ComponentChildren; extra?: string; flip: () => void; off?: boolean }) => (
  <button type="button" class="switch" role="switch" aria-checked={on} disabled={off} onClick={flip}>
    <span class="name">{name}</span><span class="note">{note}</span>{extra && <span class="num">{extra}</span>}
    <span class="track" aria-hidden="true"><span /></span>
  </button>
)

/** Agent text is untrusted. It becomes elements, never HTML, and links go through a question first. */
export const Markdown = memo(({ text }: { text: string }) => {
  const out: ComponentChildren[] = [], lines = text.split('\n')
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]!, fence = /^\s*(```+|~~~+)/.exec(l)
    if (fence) { const body: string[] = []; for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) body.push(lines[i]!); i++; out.push(<pre tabIndex={0} class="code">{body.join('\n')}</pre>); continue }
    if (!l.trim()) { i++; continue }
    const h = /^#{1,6}\s+(.*)$/.exec(l)
    if (h) { out.push(<p class="head">{inline(h[1]!)}</p>); i++; continue }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const items: ComponentChildren[] = [], ordered = /^\s*\d/.test(l)
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]!)
        if (!m) break
        let t = m[3]!; i++
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!)) t += ' ' + lines[i++]!.trim()
        items.push(<li style={{ marginLeft: `${Math.min(4, Math.floor(m[1]!.length / 2)) * 16}px` }}>{inline(t)}</li>)
      }
      out.push(ordered ? <ol>{items}</ol> : <ul>{items}</ul>); continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i]!.trim() && !/^\s*(```|~~~|#{1,6}\s|[-*+]\s|\d+[.)]\s)/.test(lines[i]!)) para.push(lines[i++]!)
    if (!para.length) para.push(lines[i++]!)
    out.push(<p>{inline(para.join('\n'))}</p>)
  }
  return <div class="md">{out}</div>
})
function inline(t: string): ComponentChildren[] {
  const out: ComponentChildren[] = [], re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^*\s][^*\n]*)\*(?![\w*])|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g
  let at = 0
  for (const m of t.matchAll(re)) {
    if (m.index > at) out.push(t.slice(at, m.index))
    at = m.index + m[0].length
    if (m[1]) out.push(<code>{m[1]}</code>)
    else if (m[2]) out.push(<strong>{m[2]}</strong>)
    else if (m[3]) out.push(<em>{m[3]}</em>)
    else { const url = m[5] ?? m[6]!, name = m[4] ?? url; out.push(/^https?:\/\//i.test(url) ? <button type="button" class="link" title={url} onClick={() => void bridge.open(url).catch(() => {})}>{name}</button> : `${name} (${url})`) }
  }
  if (at < t.length) out.push(t.slice(at))
  return out
}
