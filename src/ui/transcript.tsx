import { memo } from 'preact/compat'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { AgentKind, Item } from '../shared/events.ts'
import { clock, tokens } from '../shared/format.ts'
import type { AgentState } from '../shared/state.ts'
import { Button, COL, Markdown, Mark } from './bits.tsx'
import { AgentIcon, StepIcon } from './icons.tsx'
import { AGENT, attempt, call } from './store.ts'

const PAGE = 40
const Step = memo(({ session, agent, i, open, toggle, wait }: { wait: boolean; session: string; agent: string; i: Item; open: boolean; toggle: (id: string) => void }) => {
  const [full, setFull] = useState(false), [text, setText] = useState<string>()
  const [got, setGot] = useState<string>()
  useEffect(() => { if (open && i.detail === undefined && i.end !== undefined && got === undefined) void attempt(async () => setGot((await call('item.detail', { id: session, agent, item: i.id })).text)) }, [open, i.end])
  useEffect(() => { if (open && full && text === undefined) void attempt(async () => setText((await call('item.output', { id: session, item: i.id })).text)) }, [open, full])
  const detail = i.detail ?? got
  const not = i.refused || i.blocked || i.unrun
  const verb = not && i.verb === 'Ran' ? 'Did not run' : wait && i.verb === 'Ran' ? 'Wants to run' : (i.verb ?? '')
  return <div class={`step ${open ? 'open' : ''} ${i.ok === false && !not ? 'failed' : ''}`} data-item={i.id}>
    <button type="button" aria-expanded={open} onClick={() => toggle(i.id)}>
      <span class="what" style={{ color: i.ok === false && !not ? 'var(--bad)' : COL[i.cat] }}><StepIcon verb={i.verb ?? ''} /></span>
      <span class="verb">{verb}</span><span class="text">{i.text}</span>
      <span class={`res ${i.ok === false && !not ? 'bad' : ''}`}>{not ? (i.refused ? 'Refused by you' : i.blocked ? 'Blocked by the safety check' : i.res) : i.ok === false ? `Failed${i.res && i.res !== 'Failed' ? `: ${i.res}` : ''}` : i.end === undefined ? (wait ? 'Waiting for you' : 'Running') : i.res}</span>
      <span class="cost" title={i.raw ? `Trimmed from about ${tokens(i.raw)} tokens` : 'Estimated tokens the agent received'}>{i.sent ? `${i.raw ? `${tokens(i.raw)} to ` : ''}${tokens(i.sent)} ${i.sent === 1 ? 'token' : 'tokens'}` : ''}</span>
    </button>
    {open && <div class="more">
      {i.text.length > 80 && <pre tabIndex={0} class="code scroll" aria-label="Complete command">{i.text}</pre>}
      <div class="tabs"><Button kind="line" aria-pressed={!full} onClick={() => setFull(false)}>What the agent got</Button>{i.full && <Button kind="line" aria-pressed={full} onClick={() => setFull(true)}>Complete output</Button>}{i.end !== undefined && <span class="hint">Took {clock(i.end - i.t)}</span>}</div>
      <pre tabIndex={0} class="code scroll" aria-label="Step output">{full ? (text ?? 'Loading') : i.end === undefined ? 'Still running' : detail === undefined ? 'Loading' : detail || 'No output'}</pre>
    </div>}
  </div>
})
/** `who` names the speaker at the start of a turn. `mark` shows only the sign, when the agent speaks again after its steps. */
const Row = memo(({ session, agent, i, open, toggle, wait, k, who, mark }: { k: AgentKind; who?: string; mark: boolean; wait: boolean; session: string; agent: string; i: Item; open: boolean; toggle: (id: string) => void }) => {
  if (i.kind === 'user') return <div class="user"><span class="from">You</span><p>{i.text}</p>{(i.unsent || i.res) && <span class="hint">{i.unsent ? 'Not received yet' : i.res}</span>}</div>
  if (i.kind === 'say') return <div class={`say ${k}`}>{who && <span class="from">{who}</span>}{mark && <span class="sign"><AgentIcon k={k} size={13} /></span>}<Markdown text={i.text} /></div>
  if (i.kind === 'note') return <p class="notice"><Mark size={14} /><span><b>Vain</b> {i.text}</span></p>
  return <Step session={session} agent={agent} i={i} open={open} toggle={toggle} wait={wait} />
})

/** True for the first words after the person's message. */
const first = (l: Item[], n: number) => { for (let i = n - 1; i >= 0; i--) { if (l[i]!.kind === 'user') return true; if (l[i]!.kind === 'say') return false } return true }

export function Transcript({ session, k, a, quiet, step, setStep, back, asking }: { asking: boolean; quiet?: number; session: string; k: AgentKind; a: AgentState; step?: string; setStep: (id?: string) => void; back?: () => void }) {
  const box = useRef<HTMLDivElement>(null), stick = useRef(true), [more, setMore] = useState(PAGE)
  const from = Math.max(0, a.items.length - more), list = a.items.slice(from)
  const toggle = useRef((_id: string) => {}); toggle.current = (id) => setStep(step === id ? undefined : id)
  const flip = useRef((id: string) => toggle.current(id)).current
  useEffect(() => { stick.current = true; setMore(PAGE) }, [session, a.id])
  useLayoutEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight })
  useEffect(() => {
    if (!step) return
    const n = a.items.findIndex((i) => i.id === step); if (n >= 0 && n < from) setMore(a.items.length - n + 20)
    requestAnimationFrame(() => { const el = box.current?.querySelector(`[data-item="${CSS.escape(step)}"]`); if (el && !el.contains(document.activeElement)) { stick.current = false; el.scrollIntoView({ block: 'nearest' }) } })
  }, [step])
  return <div class="talk scroll" ref={box} tabIndex={0} role="log" aria-label={`Conversation with ${a.name}`} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
    <div class="col">
      {back && <div class="crumb"><Button kind="line" onClick={back}>Back to main agent</Button><span>Subagent: {a.name}</span></div>}
      {from > 0 && <Button kind="line" onClick={() => { stick.current = false; setMore(more + PAGE) }}>Show {Math.min(PAGE, from)} earlier entries</Button>}
      {list.map((i, n) => <Row key={i.id} k={k} who={i.kind === 'say' && first(list, n) ? (a.parent ? a.name : AGENT[k]) : undefined} mark={list[n - 1]?.kind !== 'say'} session={session} agent={a.id} i={i} open={i.id === step} toggle={flip} wait={asking && i.end === undefined && i === a.items.at(-1)} />)}
      {a.code === 'work' && a.now && <p class="now"><span class="breathe" aria-hidden="true" />{asking ? 'Waiting for your answer' : quiet ? `Nothing new for ${clock(quiet)}. Last known: ${a.now}. You can stop it or send a message.` : a.items.at(-1)?.end === undefined && a.items.at(-1)?.kind === 'tool' ? 'Waiting for this step to finish' : a.now}</p>}
      {!a.items.length && <p class="hint">Nothing here yet.</p>}
    </div>
  </div>
}
