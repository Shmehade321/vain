import { Fragment } from 'preact'
import { memo } from 'preact/compat'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { AgentKind, Item } from '../shared/events.ts'
import { clock, tokens } from '../shared/format.ts'
import type { AgentState } from '../shared/state.ts'
import { parts, runs, skipped, SUB, summary, verbOf } from '../shared/view.ts'
import { agentGlyph, Button, COL, Glyph, INK, Markdown, Mark } from './bits.tsx'
import { AgentIcon, Icon, StepIcon } from './icons.tsx'
import { AGENT, attempt, call, set } from './store.ts'

const PAGE = 40
const Step = memo(({ session, agent, i, open, toggle, wait }: { wait: boolean; session: string; agent: string; i: Item; open: boolean; toggle: (id: string) => void }) => {
  const [full, setFull] = useState(false), [text, setText] = useState<string>()
  const [got, setGot] = useState<string>()
  useEffect(() => { if (open && i.detail === undefined && i.end !== undefined && got === undefined) void attempt(async () => setGot((await call('item.detail', { id: session, agent, item: i.id })).text)) }, [open, i.end])
  useEffect(() => { if (open && full && text === undefined) void attempt(async () => setText((await call('item.output', { id: session, item: i.id })).text)) }, [open, full])
  const detail = i.detail ?? got
  const not = skipped(i), verb = verbOf(i, wait)
  return <div class={`step ${open ? 'open' : ''} ${i.ok === false && !not ? 'failed' : ''}`} data-item={i.id}>
    <button type="button" aria-expanded={open} onClick={() => toggle(i.id)}>
      <span class="what" style={{ color: i.ok === false && !not ? 'var(--bad)' : COL[i.cat] }}><StepIcon verb={i.verb ?? ''} /></span>
      <span class="verb">{verb}</span><span class="text">{i.text}</span>
      <span class={`res ${i.ok === false && !not ? 'bad' : ''}`}>{not ? (i.refused ? 'Refused by you' : i.blocked ? 'Blocked by the safety check' : i.res) : i.ok === false ? `Failed${i.res && i.res !== 'Failed' ? `: ${i.res}` : ''}` : i.end === undefined ? (wait ? 'Waiting for you' : 'Running') : i.res}</span>
    </button>
    {open && <div class="more">
      {i.text.length > 80 && <pre tabIndex={0} class="code scroll" aria-label="Complete command">{i.text}</pre>}
      <div class="tabs"><Button kind="line" aria-pressed={!full} onClick={() => setFull(false)}>What the agent got</Button>{i.full && <Button kind="line" aria-pressed={full} onClick={() => setFull(true)}>Complete output</Button>}{/^(Edited|Wrote)/.test(i.verb ?? '') && !not && <Button kind="line" onClick={() => set({ side: 'changes', file: i.text })}>See the changes</Button>}{i.end !== undefined && <span class="hint">Took {clock(i.end - i.t)}{i.sent ? `, about ${tokens(i.sent)} ${i.sent === 1 ? 'token' : 'tokens'}${i.raw ? `, trimmed from ${tokens(i.raw)}` : ''}` : ''}</span>}</div>
      <pre tabIndex={0} class="code scroll" aria-label="Step output">{full ? (text ?? 'Loading') : i.end === undefined ? 'Still running' : detail === undefined ? 'Loading' : detail || 'No output'}</pre>
    </div>}
  </div>
})
/** `who` names the speaker at the start of a turn. */
const Row = memo(({ session, agent, i, open, toggle, wait, k, who }: { k: AgentKind; who?: string; wait: boolean; session: string; agent: string; i: Item; open: boolean; toggle: (id: string) => void }) => {
  if (i.kind === 'user') return <div class="user"><span class="from">You</span><p>{i.text}</p>{(i.unsent || i.res) && <span class="hint">{i.unsent ? 'Not received yet' : i.res}</span>}</div>
  if (i.kind === 'say') return <div class="say">{who && <span class="from"><AgentIcon k={k} size={18} />{who}</span>}<Markdown text={i.text} /></div>
  if (i.kind === 'note') return <p class="notice"><Mark size={14} /><span><b>Vain</b> {i.text}</span></p>
  return <Step session={session} agent={agent} i={i} open={open} toggle={toggle} wait={wait} />
})

/** The subagents that one run of steps started, with what each is doing now. */
const Parts = ({ list, all, agents, open }: { list: Item[]; all: Item[]; agents: AgentState[]; open: (id: string) => void }) => <div class="parts">{parts(list, agents, all).map(({ key, name, a, i }) => {
  const g = a ? agentGlyph(a.code) : i.ok === false ? 'err' : i.end === undefined ? 'work' : 'done'
  return <button type="button" key={key} disabled={!a} onClick={() => a && open(a.id)}><Glyph g={g} /><span class="name">{name}</span><span class="to" style={{ color: g === 'need' || g === 'err' ? INK[g] : undefined }}>{a ? (a.code === 'held' ? 'Needs you' : a.code === 'done' ? 'Done' : a.now) : i.ok === false ? 'Did not start' : i.end === undefined ? 'Starting' : 'Started'}</span></button>
})}</div>

/** True for the first words after the person's message. */
const first = (l: Item[], n: number) => { for (let i = n - 1; i >= 0; i--) { if (l[i]!.kind === 'user') return true; if (l[i]!.kind === 'say') return false } return true }

export function Transcript({ session, k, a, quiet, step, setStep, back, asking, agents, open }: { agents: AgentState[]; open: (id: string) => void; asking: boolean; quiet?: number; session: string; k: AgentKind; a: AgentState; step?: string; setStep: (id?: string) => void; back?: () => void }) {
  const box = useRef<HTMLDivElement>(null), stick = useRef(true), [more, setMore] = useState(PAGE)
  const from = Math.max(0, a.items.length - more), list = a.items.slice(from), [shown, show] = useState<string[]>([])
  const toggle = useRef((_id: string) => {}); toggle.current = (id) => setStep(step === id ? undefined : id)
  const flip = useRef((id: string) => toggle.current(id)).current
  useEffect(() => { stick.current = true; setMore(PAGE) }, [session, a.id])
  useLayoutEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight })
  useEffect(() => {
    if (!step) return
    const n = a.items.findIndex((i) => i.id === step); if (n >= 0 && n < from) setMore(a.items.length - n + 20)
    requestAnimationFrame(() => { const el = box.current?.querySelector(`[data-item="${CSS.escape(step)}"]`); if (el && !el.contains(document.activeElement)) { stick.current = false; el.scrollIntoView({ block: 'nearest' }) } })
  }, [step])
  const row = (i: Item) => <Row key={i.id} k={k} who={i.kind === 'say' && first(list, list.indexOf(i)) ? (a.parent ? a.name : AGENT[k]) : undefined} session={session} agent={a.id} i={i} open={i.id === step} toggle={flip} wait={asking && i.end === undefined && i === a.items.at(-1)} />
  return <div class="talk scroll" ref={box} tabIndex={0} role="log" aria-label={`Conversation with ${a.name}`} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
    <div class="col">
      {back && <div class="crumb"><Button kind="line" onClick={back}>Back to main agent</Button><span>Subagent: {a.name}</span></div>}
      {from > 0 && <Button kind="line" onClick={() => { stick.current = false; setMore(more + PAGE) }}>Show {Math.min(PAGE, from)} earlier entries</Button>}
      {runs(list).map((r) => {
        if (!Array.isArray(r)) return row(r)
        const id = r[0]!.id, picked = r.some((i) => i.id === step), bad = r.filter((i) => i.ok === false && !i.refused && !i.unrun).length
        if (r[0]!.verb === SUB) return <Fragment key={id}><Parts all={a.items} list={r} agents={agents} open={open} />{picked && r.filter((i) => i.id === step).map(row)}</Fragment>
        const on = picked || shown.includes(id)
        return <div class="run" key={id}><button type="button" class="sum" aria-expanded={on} onClick={() => { stick.current = false; if (picked) setStep(undefined); show(on ? shown.filter((x) => x !== id) : [...shown, id]) }}><Icon n="fold" size={12} /><span>{summary(r)}</span>{bad > 0 && <span class="bad">{bad} failed</span>}</button>{on && r.map(row)}</div>
      })}
      {a.code === 'work' && a.now && <p class="now"><span class="breathe" aria-hidden="true" />{asking ? 'Waiting for your answer' : quiet ? `Nothing new for ${clock(quiet)}. Last known: ${a.now}. You can stop it or send a message.` : a.items.at(-1)?.end === undefined && a.items.at(-1)?.kind === 'tool' ? 'Waiting for this step to finish' : a.now}</p>}
      {!a.items.length && <p class="hint">Nothing here yet.</p>}
    </div>
  </div>
}
