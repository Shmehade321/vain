import { Icon } from './icons.tsx'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { AgentKind, Ask, StopAction } from '../shared/events.ts'
import { plural, tokens } from '../shared/format.ts'
import { rungName } from '../shared/models.ts'
import { type AgentState, sessionCode, type SessionState } from '../shared/state.ts'
import { Button, Markdown } from './bits.tsx'
import { AGENT, app, attempt, call, drafts, set, toast } from './store.ts'

const LABEL: Record<StopAction, string> = { continue: 'Let it continue', redirect: 'Give it a hint', undo: 'Undo its edits', resume: 'Resume', signin: 'Sign in', settings: 'Open Settings', 'ask-first': 'Ask me before commands instead', 'retry-setup': 'Try the setup again', 'skip-setup': 'Start without the setup' }

function AskCard({ s, ask, more }: { s: SessionState; ask: Ask; more: number }) {
  const [chosen, choose] = useState<Record<string, string[]>>({}), [other, setOther] = useState<Record<string, string>>({}), [note, setNote] = useState(''), [ready, setReady] = useState(false)
  // This card may have just taken the place of another one, so a second click meant for that one must not count here.
  useEffect(() => { const t = setTimeout(() => setReady(true), 500); return () => clearTimeout(t) }, [])
  const from = s.agents.find((a) => a.id === ask.agent)
  const reply = async (answer: 'allow' | 'always' | 'deny', text?: string, answers?: Record<string, string>) => { if (!ready) return; setReady(false); if ((await attempt(() => call('ask.answer', { id: s.id, ask: ask.id, answer, text, answers }))) === undefined) setReady(true) }
  const value = (q: string) => [...(chosen[q] ?? []), ...(other[q]?.trim() ? [other[q]!.trim()] : [])].join(', ')
  return <section class="card need" aria-label="Needs you">
    <h3>{ask.kind === 'question' ? (ask.questions!.length > 1 ? `${ask.questions!.length} questions for you` : 'A question for you') : ask.title}</h3>
    <p class="hint">{[from && from.id !== 'main' ? `Asked by ${from.name}` : '', more ? `${plural(more, 'more question')} after this` : ''].filter(Boolean).join('. ')}</p>
    {ask.kind === 'question' ? <>
      {ask.questions!.map((q) => <fieldset key={q.question}><legend>{q.question}</legend>
        {q.options.map((o) => { const on = (chosen[q.question] ?? []).includes(o.label); return <label key={o.label} class="option"><input type={q.multi ? 'checkbox' : 'radio'} name={ask.id + q.question} checked={on} onChange={() => choose({ ...chosen, [q.question]: q.multi ? (on ? chosen[q.question]!.filter((x) => x !== o.label) : [...(chosen[q.question] ?? []), o.label]) : [o.label] })} /><span><b>{o.label}</b>{o.description && <span class="hint"> {o.description}</span>}</span></label> })}
        <input type="text" aria-label={`Another answer to: ${q.question}`} placeholder="Or write another answer" value={other[q.question] ?? ''} onInput={(e) => setOther({ ...other, [q.question]: e.currentTarget.value })} />
      </fieldset>)}
      <div class="acts"><Button kind="go" disabled={!ready || ask.questions!.some((q) => !value(q.question))} onClick={() => reply('allow', undefined, Object.fromEntries(ask.questions!.map((q) => [q.question, value(q.question)])))}>Send answer</Button><Button kind="line" disabled={!ready} onClick={() => reply('deny')}>Let it decide</Button></div>
    </> : <>
      {ask.kind === 'plan' ? <div class="plan scroll" tabIndex={0}><Markdown text={ask.body} /></div> : <pre tabIndex={0} class="code scroll" aria-label="What it wants to run">{ask.body}</pre>}
      {ask.reason && <p class="hint">{ask.reason}</p>}
      {ask.note && <p role="status">{ask.note}</p>}
      <input type="text" class="why" aria-label="Message with your refusal" placeholder={ask.kind === 'plan' ? 'What should change?' : 'If you deny: say what to do instead (optional)'} value={note} onInput={(e) => setNote(e.currentTarget.value)} />
      <div class="acts">
        <Button kind={ask.risky ? 'line' : 'go'} disabled={!ready} onClick={() => reply('allow')}>{ask.kind === 'plan' ? 'Approve plan' : 'Allow once'}</Button>
        {ask.canAlways && <Button kind="line" disabled={!ready} onClick={() => reply('always')}>Allow for this session</Button>}
        <Button kind="line" disabled={!ready} onClick={() => reply('deny', note)}>{ask.kind === 'plan' ? 'Ask for changes' : 'Deny'}</Button>
      </div>
    </>}
  </section>
}

function StopCard({ s, a, redirect }: { s: SessionState; a: AgentState; redirect: (draft: string) => void }) {
  const stop = a.stop!, [busy, setBusy] = useState(false), [proof, setProof] = useState(a.code === 'failed')
  const act = async (x: StopAction) => {
    if (x === 'redirect') return redirect(stop.draft ?? '')
    if (x === 'settings') return set({ view: { at: 'settings' } })
    if (x === 'signin') return signIn(s.agent)
    setBusy(true)
    const r = await attempt(() => call('agent.resolve', { id: s.id, agent: a.id, action: x }))
    setBusy(false)
    if (x === 'undo' && r) toast(`${plural(r.restored?.length ?? 0, 'file')} put back${r.left?.length ? `, ${r.left.length} left as they are. The conversation says why` : ''}.`)
  }
  return <section class={`card ${a.code === 'failed' ? 'bad' : 'need'}`} aria-label="Needs you">
    <h3>{a.id === 'main' ? stop.head : `${a.name}: ${stop.head[0]!.toLowerCase()}${stop.head.slice(1)}`}</h3><p>{stop.text}</p>
    {proof && stop.proof.length > 0 && <div class="proof">{stop.proof.map((p, i) => <div key={i}><span>{p.a}</span><span>{p.b}</span></div>)}</div>}
    <div class="acts">{stop.actions.map((x, i) => <Button key={x} kind={i ? 'line' : 'go'} disabled={busy} onClick={() => void act(x)}>{x === 'undo' ? `Undo its ${plural(a.edits.length, 'edit')}` : LABEL[x]}</Button>)}{stop.proof.length > 0 && <><span class="grow" /><Button class="fold" aria-expanded={proof} onClick={() => setProof(!proof)}>What happened<Icon n="fold" size={12} /></Button></>}</div>
  </section>
}
export async function signIn(agent: AgentKind) {
  toast(`${AGENT[agent]} opens its own sign-in in your browser. Vain never sees it.`)
  const r = await attempt(() => call('agent.login', { agent }))
  if (r?.url) await attempt(() => window.vain.open(r.url!))
}

export function Dock({ s, a, openAgent }: { s: SessionState; a: AgentState; openAgent: (id: string) => void }) {
  const key = `${s.id} ${a.id}`, box = useRef<HTMLTextAreaElement>(null), [text, setText] = useState(drafts.get(key) ?? ''), [busy, setBusy] = useState(false)
  useEffect(() => { setText(drafts.get(key) ?? '') }, [key])
  const type = (t: string) => { drafts.set(key, t); setText(t) }
  const held = s.agents.filter((x) => x.stop), stop = a.stop ? a : held[0]
  const ask = s.asks.find((x) => x.agent === a.id) ?? s.asks[0]
  const label = a.stop && a.code === 'held' ? `Tell ${name(a)} what to do instead` : a.id === 'main' ? (a.code === 'work' ? 'Message the main agent. It reads this after its current step' : 'Message the main agent') : a.code === 'work' ? `Message ${a.name}. It reads this after its current step` : `Message ${a.name} through the main agent`
  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    const r = await attempt(() => call('session.send', { id: s.id, agent: a.id, text }))
    setBusy(false)
    if (r) { type(''); if (r.how === 'main') toast('Sent through the main agent.'); if (r.how === 'paused') toast('Everything is paused. The agent gets your message when you continue.') }
  }
  const ready = sessionCode(s) === 'ready' && s.snapshot.files > 0 && !s.committed && app.side !== 'changes'
  const on = s.kit.filter((k) => k.on).length
  const pct = s.agents[0]!.usage.window ? Math.round((s.agents[0]!.usage.context / s.agents[0]!.usage.window) * 100) : 0
  return <div class="dock">
    {ask ? <AskCard key={ask.id} s={s} ask={ask} more={s.asks.length - 1} /> : stop && <StopCard s={s} a={stop} redirect={(d) => { if (stop.id !== a.id) { drafts.set(`${s.id} ${stop.id}`, d); openAgent(stop.id) } else type(d); setTimeout(() => { const el = document.querySelector<HTMLTextAreaElement>('#reply'); el?.focus(); el?.setSelectionRange(el.value.length, el.value.length) }, 60) }} />}
    {!ask && held.length > 1 && <p class="hint more-held">{plural(held.length - 1, 'other agent')} also held. Open {held.length > 2 ? 'them' : 'it'} in Details.</p>}
    {!ask && !stop && app.settings.savings.handover && pct >= app.settings.handoverPercent && !['work', 'paused'].includes(s.agents[0]!.code) && <section class="card"><h3>This conversation fills {pct}% of the model's memory</h3><p>Every message now resends about {tokens(s.agents[0]!.usage.context)} tokens. A new conversation with a short handover costs less.</p><div class="acts"><Button kind="go" onClick={() => set({ side: 'context' })}>Prepare a handover</Button></div></section>}
    {!ask && !stop && ready && <section class="card done"><h3>{plural(s.snapshot.files, 'file')} changed</h3><div class="acts"><span class="count"><span class="plus">+{s.snapshot.plus}</span> <span class="minus">-{s.snapshot.minus}</span></span><Button kind="go" onClick={() => set({ side: 'changes' })}>Review changes</Button></div></section>}
    {a.id.startsWith('look-') ? <p class="hint">The second look takes no messages. <Button kind="line" onClick={() => openAgent('main')}>Write to the main agent</Button></p> : <div class="composer">
      <textarea id="reply" ref={box} rows={2} aria-label={label} placeholder={label} value={text} onInput={(e) => type(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send() } }} />
      <div class="foot">
        {s.approvals !== 'sandbox' && s.agent !== 'antigravity' && <Button class="mode" aria-pressed={s.approvals === 'auto'} title={s.approvals === 'auto' ? 'The agent’s own safety check looks at risky steps. Press to be asked instead.' : 'You are asked before commands. Press to let the agent’s own safety check decide.'} onClick={() => void attempt(async () => { const approvals = s.approvals === 'auto' ? 'ask' : 'auto'; await call('session.approvals', { id: s.id, approvals }); if (s.agent === 'codex' && s.agents.some((x) => x.code === 'work')) toast('Codex follows this from your next message on.') })}><Icon n={s.approvals === 'auto' ? 'shield' : 'hand'} size={14} />{s.approvals === 'auto' ? 'Safe auto' : 'Ask every time'}</Button>}
        <Button class="loaded" onClick={() => set({ side: 'context' })}>{on ? `${on} of ${s.kit.length} tools and skills loaded` : s.kit.length ? 'No extra tools loaded' : s.agent === 'antigravity' ? 'Loads all its own tools' : 'No tools to load'}</Button>
        <span class="grow" />{s.level && !s.level.up ? <span>{rungName(s.level.small, s.model ?? 'Usual model')}</span> : (s.model ?? s.level?.full.model) && <span>{s.model ?? s.level?.full.model}</span>}
        <Button kind="go" class="send" aria-label="Send" disabled={!text.trim() || busy} onClick={() => void send()}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" /></svg></Button>
      </div>
    </div>}
  </div>
}
const name = (a: AgentState) => (a.id === 'main' ? 'the main agent' : a.name)
