import { useEffect, useState } from 'preact/hooks'
import type { Cat } from '../shared/events.ts'
import { bytes, clock, plural, tokens } from '../shared/format.ts'
import { dollars, rungName, spent, usedBy } from '../shared/models.ts'
import type { Proc } from '../shared/protocol.ts'
import { running, type SessionState } from '../shared/state.ts'
import { agentGlyph, Button, COL, Glyph, INK, Switch } from './bits.tsx'
import { Icon } from './icons.tsx'
import { app, attempt, call, set } from './store.ts'

/** How long an agent that should be working has shown nothing new, once that is long enough to mention. */
export function quietFor(a: SessionState['agents'][number], now: number): number | undefined { const last = a.items.at(-1), t = now - (last?.end ?? last?.t ?? a.from); return a.code === 'work' && t > app.settings.quietSeconds * 1000 ? t : undefined }
/** What runs behind the conversation. Everything here can be left closed: what needs the person is in the conversation. */
export function Details({ s, now, openAgent }: { s: SessionState; now: number; openAgent: (id: string) => void }) {
  const procs = app.procs.filter((p) => p.session === s.id), main = s.agents[0]!, subs = s.agents.slice(1), n = running(s)
  const pct = main.usage.window ? Math.round((main.usage.context / main.usage.window) * 100) : undefined
  if (app.side === 'context') return <aside class="side right" aria-label="Session details"><div class="bar-top"><Button onClick={() => set({ side: 'details' })}>Back to details</Button><span class="grow" /><Close /></div><div class="panel scroll"><Context s={s} pct={pct} used={spent(usedBy(s))} /></div></aside>
  return <aside class="side right" aria-label="Session details">
    <div class="bar-top"><h2>Details</h2><span class="grow" /><Close /></div>
    <div class="panel scroll">
      <section><h2>{subs.length ? `${n} of ${plural(subs.length, 'subagent')} working` : 'Subagents'}</h2>
        {!subs.length && <p class="hint">None yet. They appear when the agent splits up its work.</p>}
        {[...subs].sort((a, b) => Number(b.code === 'held') - Number(a.code === 'held') || Number(b.code === 'work') - Number(a.code === 'work') || b.from - a.from).map((a) => {
          const g = agentGlyph(a.code), quiet = quietFor(a, now)
          return <div class="row" key={a.id}><div><Glyph g={g} /><h3>{a.name}</h3><span class="num">{clock((a.to ?? now) - a.from)}</span></div>
            <div class="sub"><span style={{ color: quiet ? 'var(--need)' : INK[g] }}>{quiet ? `Quiet for ${clock(quiet)}: ${a.now}` : a.now}</span><Button aria-label={`Open ${a.name}`} onClick={() => openAgent(a.id)}>Open</Button>{['work', 'held', 'paused'].includes(a.code) && <Button aria-label={`Stop ${a.name}`} onClick={() => void attempt(() => call('agent.stop', { id: s.id, agent: a.id }))}>Stop</Button>}</div></div>
        })}</section>
      <section><h2>Running in the background</h2><Procs id={s.id} procs={procs} now={now} /></section>
      <section><h2>Context used</h2>
        {pct !== undefined && <div class="meter" aria-hidden="true"><div style={{ width: `${Math.min(100, pct)}%` }} /></div>}
        <p class="hint">{main.usage.context ? `${tokens(main.usage.context)}${main.usage.window ? ` of ${tokens(main.usage.window)}` : ''} tokens in the main conversation` : 'The agent has not reported its use yet.'}</p>
        <div class="acts"><Button kind="line" onClick={() => set({ side: 'context' })}>Context and tools</Button><Button kind="line" aria-pressed={app.lanes} onClick={() => set({ lanes: !app.lanes })}>Timeline</Button></div></section>
    </div>
  </aside>
}
const Close = () => <Button class="icon" aria-label="Close" onClick={() => set({ side: undefined })}><Icon n="close" /></Button>

function Procs({ id, procs, now }: { id: string; procs: Proc[]; now: number }) {
  const [log, setLog] = useState<Record<string, string>>({})
  const load = (p: Proc) => attempt(async () => { const t = (await call('proc.log', { id, proc: p.id })).text; setLog((l) => ({ ...l, [p.id]: t || 'Nothing written yet' })) })
  useEffect(() => { const t = setInterval(() => { for (const p of procs) if (p.state === 'running' && log[p.id] !== undefined) void load(p) }, 2_000); return () => clearInterval(t) })
  const live = procs.filter((p) => p.state === 'running'), mem = live.reduce((n, p) => n + (p.memory ?? 0), 0)
  return <>
    <p class="hint">{live.length ? `${live.length} running, ${bytes(mem)} of memory` : 'Nothing running. Dev servers, test runs and tool servers appear here.'}</p>
    {procs.map((p) => {
      const on = p.state === 'running', g = on ? 'work' : p.ok === false ? 'err' : p.ok ? 'done' : 'off'
      return <div class="row" key={p.id}><div><Glyph g={g} /><h3 class="mono">{p.command}</h3><span class="num">{clock((p.until ?? now) - p.since)}</span></div>
        <div class="sub"><span>{on ? `${p.kind === 'server' ? 'Tool server, ' : p.kind === 'helper' ? 'Started by the agent program itself, ' : ''}${p.cpu !== undefined && app.platform !== 'win32' ? `${p.cpu}% CPU, ` : ''}${bytes(p.memory ?? 0)}` : p.ok === false ? 'Ended with an error' : p.ok ? 'Finished' : 'Ended'}</span>
          {p.hasLog && <Button aria-expanded={log[p.id] !== undefined} aria-label={`Log of ${p.command}`} onClick={() => { if (log[p.id] === undefined) void load(p); else setLog(({ [p.id]: _, ...rest }) => rest) }}>Log</Button>}
          {on && <Button aria-label={`Stop ${p.command}`} onClick={() => void attempt(() => call('proc.stop', { id, proc: p.id }))}>Stop</Button>}</div>
        {log[p.id] !== undefined && <pre tabIndex={0} class="code scroll" aria-label={`Log of ${p.command}`}>{log[p.id]}</pre>}</div>
    })}
  </>
}

const NAMES: Record<Cat, string> = { files: 'Files read and changed', out: 'Command output', chat: 'Messages' }
function Context({ s, pct, used }: { s: SessionState; pct?: number; used: number }) {
  const [draft, setDraft] = useState<string>(), [busy, setBusy] = useState(false)
  const main = s.agents[0]!, paid = dollars(s), items = main.items.filter((i) => i.t >= s.handoverAt), sum = (c: Cat) => items.filter((i) => i.cat === c).reduce((n, i) => n + (i.sent ?? 0), 0)
  const parts = (['files', 'out', 'chat'] as const).map((c) => [NAMES[c], sum(c), COL[c]] as const), rest = Math.max(0, main.usage.context - parts.reduce((n, p) => n + p[1], 0)), rows = [['Instructions and tools', rest, 'var(--base)'] as const, ...parts], top = Math.max(1, ...rows.map((r) => r[1]))
  const saved = s.agents.flatMap((a) => a.items).reduce((n, i) => n + (i.raw && i.sent !== undefined ? i.raw - i.sent : 0), 0), idle = !s.agents.some((a) => ['work', 'held', 'paused'].includes(a.code))
  return <>
    <p class="hint">{main.usage.context ? `${tokens(main.usage.context)} tokens in the main conversation${pct !== undefined ? `, ${pct}% of the model's ${tokens(main.usage.window!)}` : ''}` : 'The agent has not reported its use yet.'}</p>
    {main.usage.context > 0 && <section aria-label="What fills the context">{rows.map(([n, v, c]) => <div class="bar" key={n}><div><span>{n}</span><span class="num">about {tokens(v)}</span></div><div aria-hidden="true"><div style={{ width: `${(v / top) * 100}%`, background: c }} /></div></div>)}</section>}
    <p class="hint">{[saved ? `Trimming kept about ${tokens(saved)} tokens out.` : '', used ? `All agents together used about ${tokens(used)} cost-weighted tokens${paid && app.settings.auth[s.agent] === 'key' ? `, about $${paid.toFixed(2)}` : ''}.` : ''].filter(Boolean).join(' ')}</p>
    {s.level && <section><h2>Started small</h2><p class="hint">{s.level.up ? `Moved up from ${rungName(s.level.small)} to ${rungName(s.level.full, 'your own setting')}.` : `Works on ${rungName(s.level.small)}. Moves up to ${rungName(s.level.full, 'your own setting')} if ${s.check} fails.`}</p>
      {!s.level.up && <div class="acts"><Button kind="line" onClick={() => void attempt(() => call('session.up', { id: s.id }))}>Move up now</Button></div>}</section>}
    {main.items.length > 1 && <><h2>New conversation</h2>
      {draft === undefined ? <div class="acts"><Button kind="line" disabled={!idle || busy} onClick={async () => { setBusy(true); const r = await attempt(() => call('session.handover', { id: s.id })); setBusy(false); if (r) setDraft(r.text) }}>Prepare a handover</Button><span class="hint">{idle ? 'Keeps the files, drops the long history.' : 'Available when the agents are not working.'}</span></div>
        : <><textarea class="handover" rows={12} aria-label="Handover for the new conversation" value={draft} onInput={(e) => setDraft(e.currentTarget.value)} /><div class="acts"><Button kind="go" disabled={!draft.trim() || busy} onClick={async () => { setBusy(true); const r = await attempt(() => call('session.fresh', { id: s.id, text: draft })); setBusy(false); if (r !== undefined) setDraft(undefined) }}>Start new conversation</Button><Button kind="line" onClick={() => setDraft(undefined)}>Cancel</Button></div></>}</>}
    <h2>Tools and skills</h2>
    <p class="hint">{s.kit.length ? 'A change applies from your next message.' : s.agent === 'antigravity' ? 'Antigravity loads all the tools and skills you gave it. It has no way for vain to leave some out.' : 'None are installed for this agent and folder.'}</p>
    {s.kit.map((k) => <Switch key={k.id} on={k.on} name={k.name} note={k.why} extra={k.tokens ? `about ${tokens(k.tokens)} tokens` : undefined} flip={() => void attempt(() => call('session.kit', { id: s.id, item: k.id, on: !k.on }))} />)}
  </>
}
