import { useState } from 'preact/hooks'
import { plural } from '../shared/format.ts'
import { CODE_NAME, sessionCode, type SessionState } from '../shared/state.ts'
import { Details, quietFor } from './activity.tsx'
import { Button, INK, Mark, sessionGlyph } from './bits.tsx'
import { Changes } from './changes.tsx'
import { Dock } from './dock.tsx'
import { AgentTag, Icon } from './icons.tsx'
import { NewSession } from './new-session.tsx'
import { Settings } from './settings.tsx'
import { Sidebar } from './sidebar.tsx'
import { app, attempt, bridge, call, set, useApp, useNow, viewOf } from './store.ts'
import { Timeline } from './timeline.tsx'
import { Transcript } from './transcript.tsx'

const steps = new Map<string, string | undefined>()
function Session({ s, now }: { s: SessionState; now: number }) {
  const [, redraw] = useState(0)
  const a = s.agents.find((x) => x.id === viewOf.get(s.id)) ?? s.agents[0]!, step = steps.get(`${s.id} ${a.id}`), code = sessionCode(s)
  const open = (id: string) => { viewOf.set(s.id, id); redraw((n) => n + 1) }
  const setStep = (agent: string, id?: string) => { steps.set(`${s.id} ${agent}`, id); redraw((n) => n + 1) }
  const working = s.agents.some((x) => x.code === 'work'), paused = s.agents.some((x) => x.code === 'paused'), live = working || paused || s.agents.some((x) => x.code === 'held')
  const details = app.side === 'details' || app.side === 'context'
  return <>
    <main>
      <header><div class="what"><h2 title={s.title}>{s.title}</h2><span class="place"><AgentTag k={s.agent} size={16} /><span class="where" title={`${s.repoName}, ${s.branch}`}>in {s.repoName}</span></span><span role="status" class="state" style={{ color: INK[sessionGlyph(code)] }}>{CODE_NAME[code]}</span></div>
        {(working || paused) && <Button onClick={() => void attempt(() => call(paused ? 'session.unpause' : 'session.pause', { id: s.id }))}>{paused ? 'Continue all' : 'Pause all'}</Button>}
        {live && <Button onClick={() => void attempt(() => call('agent.stop', { id: s.id, agent: 'main' }))}>Stop all</Button>}
        <Button kind="line" aria-pressed={app.side === 'changes'} onClick={() => set({ side: app.side === 'changes' ? undefined : 'changes' })}><Icon n="changes" />Changes{s.snapshot.files > 0 && <span class="count"><span class="plus">+{s.snapshot.plus}</span> <span class="minus">-{s.snapshot.minus}</span></span>}</Button>
        <Button kind="line" aria-pressed={details} onClick={() => set({ side: details ? undefined : 'details' })}><Icon n="details" />Details</Button></header>
      {app.lanes && <section class="timeline" aria-label="Timeline">
        <Timeline s={s} now={live ? now : 0} view={a.id} step={step} open={open} pick={(agent, item) => { viewOf.set(s.id, agent); setStep(agent, steps.get(`${s.id} ${agent}`) === item && a.id === agent ? undefined : item) }} />
        <div class="legend"><Button onClick={() => set({ lanes: false })}>Hide timeline</Button><span class="grow">Taller means more tokens</span>{([['Files', 'var(--files)'], ['Commands', 'var(--out)'], ['Failed', 'var(--bad)'], ['Trimmed', '']] as const).map(([n, c]) => <span key={n}><i style={c ? { background: c } : { border: '1px dashed var(--edge)' }} />{n}</span>)}</div>
      </section>}
      <Transcript quiet={quietFor(a, now)} asking={s.asks.some((x) => x.agent === a.id)} session={s.id} k={s.agent} a={a} agents={s.agents} open={open} step={step} setStep={(id) => setStep(a.id, id)} back={a.id === 'main' ? undefined : () => open('main')} />
      <Dock s={s} a={a} openAgent={open} />
    </main>
    {app.side === 'changes' ? <Changes key={s.id} s={s} /> : app.side && <Details s={s} now={now} openAgent={open} />}
  </>
}

export function App() {
  useApp()
  const s = app.view.at === 'session' ? app.sessions.get(app.view.id) : undefined, now = useNow()
  const l = app.link
  if (!app.loaded) return <div class="blank" role="status"><div><Mark size={56} />{l.state === 'failed' ? <div class="card bad"><h3>Vain could not start its background service</h3><p>{l.message}</p><div class="acts"><Button kind="go" onClick={() => void bridge.restart()}>Try again</Button></div></div> : l.state === 'old' ? <Old working={l.working} must /> : <><p>Connecting</p>{l.state === 'connecting' && l.keychain && <p class="hint">Your saved API key is in the macOS Keychain. If macOS asks whether vain may use it, choose Always Allow.</p>}</>}</div></div>
  return <div class="app">
    {l.state === 'connecting' && <div class="banner" role="status">Reconnecting to vain's background service. Your work is saved.</div>}
    {l.state === 'old' && <div class="banner"><Old working={l.working} must={false} /></div>}
    <Sidebar now={now} />
    {s ? <Session key={s.id} s={s} now={now} /> : <main>{app.view.at === 'settings' ? <Settings /> : <NewSession />}</main>}
    {app.toast && <div key={app.toast.n} class={`toast ${app.toast.bad ? 'bad' : ''}`} role={app.toast.bad ? 'alert' : 'status'}>{app.toast.text}</div>}
  </div>
}
const Old = ({ working, must }: { working: number; must: boolean }) => <div class="acts"><span>{must ? 'An older version of vain is still running your agents.' : 'Vain was updated. Its background service is still the older version.'}</span><Button kind="line" onClick={() => void bridge.restart()}>Restart it{working ? ` and stop ${plural(working, 'agent')}` : ''}</Button></div>
