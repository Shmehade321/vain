import { useState } from 'preact/hooks'
import { plural } from '../shared/format.ts'
import { CODE_NAME, sessionCode, type SessionState } from '../shared/state.ts'
import { Activity, quietFor } from './activity.tsx'
import { Button, INK, Mark, sessionGlyph } from './bits.tsx'
import { Dock } from './dock.tsx'
import { AgentTag, Branch, Folder } from './icons.tsx'
import { NewSession } from './new-session.tsx'
import { Settings } from './settings.tsx'
import { Sidebar } from './sidebar.tsx'
import { app, attempt, bridge, call, useApp, useNow, viewOf } from './store.ts'
import { Timeline } from './timeline.tsx'
import { Transcript } from './transcript.tsx'

const steps = new Map<string, string | undefined>()
let showLanes = true
function Session({ s, now }: { s: SessionState; now: number }) {
  const [, redraw] = useState(0)
  const a = s.agents.find((x) => x.id === viewOf.get(s.id)) ?? s.agents[0]!, step = steps.get(`${s.id} ${a.id}`), code = sessionCode(s)
  const open = (id: string) => { viewOf.set(s.id, id); redraw((n) => n + 1) }
  const setStep = (agent: string, id?: string) => { steps.set(`${s.id} ${agent}`, id); redraw((n) => n + 1) }
  const working = s.agents.some((x) => x.code === 'work'), paused = s.agents.some((x) => x.code === 'paused'), live = working || paused || s.agents.some((x) => x.code === 'held')
  return <>
    <main><div class="center">
      <header><h2 title={s.title}>{s.title}</h2><AgentTag k={s.agent} /><span class="place"><Folder /><span>{s.repoName}</span></span><span class="place" title={s.branch}><Branch /><span>{s.branch}</span></span><span class="grow" /><span role="status" class="state" style={{ color: INK[sessionGlyph(code)] }}>{CODE_NAME[code]}</span>
        {(working || paused) && <Button kind="line" onClick={() => void attempt(() => call(paused ? 'session.unpause' : 'session.pause', { id: s.id }))}>{paused ? 'Continue all' : 'Pause all'}</Button>}
        {live && <Button kind="line" onClick={() => void attempt(() => call('agent.stop', { id: s.id, agent: 'main' }))}>Stop all</Button>}</header>
      <section class="timeline" aria-label="Timeline">
        {showLanes && <Timeline s={s} now={live ? now : 0} view={a.id} step={step} open={open} pick={(agent, item) => { viewOf.set(s.id, agent); setStep(agent, steps.get(`${s.id} ${agent}`) === item && a.id === agent ? undefined : item) }} />}
        <div class="legend"><Button aria-expanded={showLanes} onClick={() => { showLanes = !showLanes; redraw((n) => n + 1) }}>{showLanes ? 'Hide timeline' : 'Show timeline'}</Button><span class="grow">{showLanes && 'Taller means more tokens'}</span>{showLanes && ([['Files', 'var(--files)'], ['Commands', 'var(--out)'], ['Failed', 'var(--bad)'], ['Trimmed', '']] as const).map(([n, c]) => <span key={n}><i style={c ? { background: c } : { border: '1px dashed var(--edge)' }} />{n}</span>)}</div>
      </section>
      <Transcript quiet={quietFor(a, now)} asking={s.asks.some((x) => x.agent === a.id)} session={s.id} k={s.agent} a={a} step={step} setStep={(id) => setStep(a.id, id)} back={a.id === 'main' ? undefined : () => open('main')} />
      <Dock s={s} a={a} openAgent={open} />
    </div></main>
    <Activity s={s} now={now} openAgent={open} />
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
    {s ? <Session key={s.id} s={s} now={now} /> : <main><div class="center">{app.view.at === 'settings' ? <Settings /> : <NewSession />}</div></main>}
    {app.toast && <div key={app.toast.n} class={`toast ${app.toast.bad ? 'bad' : ''}`} role={app.toast.bad ? 'alert' : 'status'}>{app.toast.text}</div>}
  </div>
}
const Old = ({ working, must }: { working: number; must: boolean }) => <div class="acts"><span>{must ? 'An older version of vain is still running your agents.' : 'Vain was updated. Its background service is still the older version.'}</span><Button kind="line" onClick={() => void bridge.restart()}>Restart it{working ? ` and stop ${plural(working, 'agent')}` : ''}</Button></div>
