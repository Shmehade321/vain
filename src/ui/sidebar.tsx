import { AgentIcon, Icon } from './icons.tsx'
import { useMemo, useState } from 'preact/hooks'
import { ago } from '../shared/format.ts'
import { CODE_NAME, group, type Group, statusLine } from '../shared/state.ts'
import { Button, Mark, INK, sessionGlyph } from './bits.tsx'
import { AGENT, app, flipTheme, set, shown } from './store.ts'

const NAMES: Record<Group, string> = { needs: 'Needs you', working: 'Working', ready: 'Ready to review' }
export function Sidebar({ now }: { now: number }) {
  const [query, setQuery] = useState('')
  const all = useMemo(() => shown(app.sessions), [app.sessions]), q = query.trim().toLowerCase()
  const list = q ? all.filter(({ s }) => `${s.title} ${s.repoName} ${s.branch} ${AGENT[s.agent]}`.toLowerCase().includes(q)) : all
  const repos = new Set(all.map(({ s }) => s.repoName)).size > 1
  return <nav class="side" aria-label="Sessions">
    <div class="top"><h1><Mark size={20} />vain</h1>
      <Button class="icon" aria-label={app.theme === 'dark' ? 'Use light theme' : 'Use dark theme'} title={app.theme === 'dark' ? 'Use light theme' : 'Use dark theme'} onClick={flipTheme}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" /></svg></Button></div>
    <Button kind="go" class="new" aria-current={app.view.at === 'new' ? 'page' : undefined} onClick={() => set({ view: { at: 'new' } })}><Icon n="plus" />New session</Button>
    {all.length > 3 && <input type="text" aria-label="Filter sessions" placeholder="Filter sessions" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />}
    <div class="groups scroll">
      {(['needs', 'working', 'ready'] as const).map((g) => {
        const rows = list.filter((x) => group(x.code) === g)
        return rows.length > 0 && <section key={g}><h2>{NAMES[g]}<span> {rows.length}</span></h2>{rows.map(({ s, code }) => {
          const on = app.view.at === 'session' && app.view.id === s.id
          return <button type="button" key={s.id} class="session" aria-current={on ? 'true' : undefined} title={`${s.title}\n${AGENT[s.agent]} in ${s.repoName}, started ${ago(now - s.t0)} ago`} onClick={() => set({ view: { at: 'session', id: s.id } })}>
            <AgentIcon k={s.agent} /><span class="sr">{AGENT[s.agent]}: </span><span class="name">{s.title}</span>
            <span class="status" style={{ color: g === 'needs' ? INK[sessionGlyph(code)] : undefined }}><span class="sr">{CODE_NAME[code]}: </span>{repos && `${s.repoName}: `}{statusLine(s)}</span></button>
        })}</section>
      })}
      {!list.length && <p class="hint">{q ? 'No session matches that filter.' : 'Your sessions will be listed here.'}</p>}
    </div>
    <div class="accounts">{app.agents.map((a) => { const l = app.limits.find((x) => x.agent === a.kind); return <div key={a.kind}><AgentIcon k={a.kind} size={16} /><span>{AGENT[a.kind]}</span><span class="grow" /><span>{!a.found ? 'Not found' : app.settings.auth[a.kind] === 'key' ? (a.hasKey ? 'API key' : a.kind === 'claude' && a.envKey ? 'Key in environment' : 'Needs a key') : a.signedIn === undefined ? 'Checking' : a.signedIn ? (l?.percent !== undefined ? `${100 - l.percent}% left${l.resets ? `, resets ${new Date(l.resets).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}` : a.account) : a.envKey ? 'Key in environment' : 'Not signed in'}</span></div> })}
      <Button onClick={() => set({ view: { at: 'settings' } })} aria-current={app.view.at === 'settings' ? 'page' : undefined}>Settings</Button></div>
  </nav>
}
