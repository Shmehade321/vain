import { AgentIcon } from './icons.tsx'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { AGENTS, type AgentKind, type Approvals } from '../shared/events.ts'
import { plural, tokens } from '../shared/format.ts'
import { type Choice, firstAgent, pick } from '../shared/picker.ts'
import type { RepoInfo } from '../shared/protocol.ts'
import { Button, Switch } from './bits.tsx'
import { signIn } from './dock.tsx'
import { AGENT, app, attempt, bridge, call, PROGRAM, set } from './store.ts'

const MAKER: Record<AgentKind, string> = { claude: 'Anthropic', codex: 'OpenAI', antigravity: 'Google' }
/** What the person typed and chose, so that a look at Settings does not undo it. */
let kept: { text: string, folder?: string, agent?: AgentKind, approvals?: Approvals, ruled?: string } = { text: '' }
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p
export function NewSession() {
  const [text, setText] = useState(kept.text), [folder, setFolder] = useState(kept.folder ?? app.settings.recents[0] ?? ''), [repo, setRepo] = useState<RepoInfo>(), [problem, setProblem] = useState<string>()
  const [agent, setAgent] = useState<AgentKind>(kept.agent ?? 'claude'), [approvals, setApprovals] = useState<Approvals>(kept.approvals ?? 'ask'), [model, setModel] = useState('')
  const [command, setCommand] = useState(''), [copy, setCopy] = useState<string[]>([]), [kit, setKit] = useState<Choice[]>(), [now, setNow] = useState<Record<string, boolean>>({}), [busy, setBusy] = useState(false), [trust, setTrust] = useState(false), [look, setLook] = useState(0)
  const [check, setCheck] = useState('')
  const touched = useRef(!!kept.agent)
  /** The folder the person chose the permissions for. Looking at the folder takes a moment and must not undo that choice. */
  const ruled = useRef(kept.ruled)

  const toFolder = (p: string) => { kept.folder = p; setFolder(p) }

  useEffect(() => {
    if (!folder) return
    let on = true
    setRepo(undefined); setProblem(undefined)
    call('repo.check', { path: folder }).then((r) => {
      if (!on) return
      const p = app.settings.repos[r.root]
      setRepo(r); setCommand(r.setup.command); setCopy(r.setup.copy); setCheck(r.check)
      if (!touched.current) setAgent(p?.agent ?? firstAgent(app.agents))
      if (ruled.current !== folder) setApprovals(p?.approvals ?? 'ask')
    }, (e: Error) => on && setProblem(e.message))
    return () => { on = false }
  }, [folder, look])
  useEffect(() => { if (repo) setTrust(repo.brings[agent].allowed && repo.brings[agent].what.length > 0) }, [repo, agent])
  useEffect(() => { if (repo) setModel(app.settings.repos[repo.root]?.model?.[agent] ?? '') }, [repo, agent])
  useEffect(() => {
    if (!repo) return
    let on = true
    setKit(undefined); setNow({})
    call('catalog', { repo: repo.root, agent }).then((k) => on && setKit(k), () => on && setKit([]))
    return () => { on = false }
  }, [repo, agent])

  const chosen = useMemo(() => pick(text, kit ?? [], repo ? app.settings.repos[repo.root]?.kit : {}, now, app.settings.savings.pick), [text, kit, now, repo, app.settings])
  const sorted = useMemo(() => [...chosen].sort((a, b) => Number(b.on) - Number(a.on)), [chosen])
  const out = chosen.filter((k) => !k.on).reduce((n, k) => n + (k.tokens ?? 0), 0), info = app.agents.find((a) => a.kind === agent)
  const recents = [...new Set([folder, ...app.settings.recents].filter(Boolean))]
  const noSandbox = agent === 'antigravity' || (agent === 'claude' && app.platform === 'win32'), noAuto = agent === 'antigravity'
  const how: Approvals = (approvals === 'sandbox' && noSandbox) || (approvals === 'auto' && noAuto) ? 'ask' : approvals
  const small = app.settings.savings.step && agent !== 'antigravity'
  const mustKey = agent === 'claude' && !!info?.found && !info.hasKey && !info.envKey
  const mustAllow = agent === 'antigravity' && !!repo?.brings[agent].what.length && !trust
  const start = async () => {
    if (!repo || !text.trim() || busy || mustAllow || mustKey) return
    setBusy(true)
    const r = await attempt(() => call('session.create', { repo: repo.root, prompt: text, agent, model: model.trim() || undefined, approvals: how, setup: { copy, command: command.trim() }, check: check.trim(), kit: chosen, remember: now, trust: trust ? repo.brings[agent].print : undefined }).catch((e) => { if (e.code === 'changed') setLook((n) => n + 1); throw e }))
    setBusy(false)
    if (r) { kept = { text: '' }; set({ view: { at: 'session', id: r.id }, side: undefined }) }
  }
  return <div class="page scroll"><div class="narrow">
    <h2 class="big">What needs doing?</h2>
    <div class="ask"><textarea class="task" rows={4} autofocus aria-label="Task" placeholder="For example: fix the flaky checkout test, or add a column to the orders database" value={text} onInput={(e) => { kept.text = e.currentTarget.value; setText(kept.text) }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void start() } }} />
    <div class="line">
      {recents.length > 0 && <select aria-label="Folder" value={folder} onChange={(e) => toFolder(e.currentTarget.value)}>{recents.map((r) => <option value={r} key={r}>{base(r)}</option>)}</select>}
      <Button kind={folder ? 'line' : 'go'} onClick={async () => { const p = await attempt(() => bridge.pickFolder()); if (p) { toFolder(p); setLook((n) => n + 1) } }}>{folder ? 'Other folder' : 'Choose a folder'}</Button>
      <select aria-label="When it wants to run a command" value={how} onChange={(e) => { ruled.current = kept.ruled = folder; kept.approvals = e.currentTarget.value as Approvals; setApprovals(kept.approvals) }}>
        <option value="ask">Ask me first</option>
        <option value="auto" disabled={noAuto}>Safe auto{noAuto ? ' (not for Antigravity yet)' : ''}</option>
        <option value="sandbox" disabled={noSandbox}>Run in a sandbox{agent === 'antigravity' ? ' (not for Antigravity)' : noSandbox ? ' (not on Windows)' : ''}</option></select>
      <span class="grow" /><Button kind="go" disabled={!repo || !text.trim() || busy || mustAllow || mustKey || !info?.found} onClick={() => void start()}>{busy ? 'Starting' : 'Start session'}</Button>
    </div></div>
    <div role="group" aria-label="Agent" class="choose">{AGENTS.map((k) => <button type="button" key={k} aria-pressed={agent === k} onClick={() => { touched.current = true; kept.agent = k; setAgent(k) }}><AgentIcon k={k} size={30} /><span><b>{AGENT[k]}</b><span class="hint">By {MAKER[k]}</span></span></button>)}</div>
    <p class="hint">{how === 'auto' ? `${AGENT[agent]} works without asking about each step. Its own safety check looks at risky steps and blocks the dangerous ones, which uses some extra tokens. It can miss things.`
      : how === 'sandbox' ? `${AGENT[agent]} runs commands in its sandbox, and asks only when the sandbox blocks something.`
      : agent === 'antigravity' ? 'You are asked before each command, also those you always allow in Antigravity. What you forbid there stays forbidden.' : 'You are asked before commands. Edits inside its own copy go ahead, and your own agent rules still apply.'}</p>
    {problem && <div class="card bad" role="alert"><p>{problem}</p><div class="acts"><Button kind="line" onClick={() => setLook((n) => n + 1)}>Check again</Button></div></div>}
    {info && !info.found && <div class="card need"><h3>Vain cannot find {PROGRAM[agent]}</h3><p>{info.error ?? `Install it, or choose where it is in Settings.`}</p><div class="acts"><Button kind="line" onClick={() => set({ view: { at: 'settings' } })}>Open Settings</Button><Button kind="line" onClick={() => void attempt(() => call('agents.refresh', {}))}>Look again</Button></div></div>}
    {mustKey && <div class="card need"><h3>Claude needs an API key</h3><p>Anthropic does not let other apps use a Claude plan. Max, Ultra and Team plans include monthly API credits that can pay for a key.</p><div class="acts"><Button kind="go" onClick={() => set({ view: { at: 'settings' } })}>Add a key in Settings</Button></div></div>}
    {agent !== 'claude' && info?.found && info.signedIn === false && !info.hasKey && !info.envKey && <div class="card need"><h3>{AGENT[agent]} is not signed in</h3><p>Sign in with your own plan, or add an API key in Settings.</p><div class="acts"><Button kind="go" onClick={() => void signIn(agent)}>Sign in</Button><Button kind="line" onClick={() => set({ view: { at: 'settings' } })}>Use an API key</Button></div></div>}
    {repo && <p class="hint">Works in its own copy of {repo.name}, starting from the last commit on {repo.branch}.{repo.dirty ? ` ${plural(repo.dirty, 'uncommitted change')} in your folder will not be included.` : ''}{command.trim() ? <> First it runs <span class="mono">{command.trim()}</span>, which you can change below.</> : ''}{small ? (check.trim() ? <> It starts small, and moves up to your model if <span class="mono">{check.trim()}</span> fails. Vain runs that command without asking.</> : ' Add a test command below to start small and save tokens.') : ''}</p>}
    {repo && repo.brings[agent].what.length > 0 && <section class="card need"><h3>This repository brings its own {AGENT[agent]} settings</h3><p>They can run programs without asking you. Allow them only if you trust the people who wrote them.</p>
      <div class="proof">{repo.brings[agent].what.map((b) => <div key={b.file}><span class="mono">{b.file}</span><span>{b.does}</span></div>)}</div>
      <label class="option"><input type="checkbox" checked={trust} onChange={() => setTrust(!trust)} /><span><b>Allow them</b> <span class="hint">{agent === 'claude' ? 'Otherwise the agent gets the written instructions in CLAUDE.md, and nothing else from these settings or the repository’s skills.' : agent === 'codex' ? 'Otherwise Codex starts without them.' : 'Antigravity cannot leave them out, so the session starts only when you allow them.'} Vain asks again when they change.</span></span></label></section>}
    <details class="opts"><summary>Tools and skills <span class="hint" aria-live="polite">{kit === undefined ? (repo ? 'Looking for tools' : '') : kit.length ? `${chosen.filter((k) => k.on).length} of ${kit.length} loaded${out ? `, about ${tokens(out)} tokens left out` : ''}` : ''}</span></summary>
      <p class="hint">{kit?.length ? (app.settings.savings.pick ? 'Vain picks from your words as you type. Any switch you flip is remembered for this folder.' : 'Everything you gave this agent. Switch off what it does not need, and vain remembers that for this folder.') : agent === 'antigravity' ? 'Antigravity loads all the tools and skills you gave it, and starts its tool servers again for every session, which uses memory. It has no way for vain to leave some out.' : kit ? 'No extra tools or skills are installed for this agent. Its own file and command tools are always there.' : repo ? 'Reading the tools and skills this agent has.' : 'Choose a folder to see the tools and skills it can use.'}</p>
      {sorted.map((k) => <Switch key={k.id} on={k.on} name={k.name} note={<>{k.why}{k.kind === 'mcp' ? <span class="kind"> · Tool server</span> : null}</>} extra={k.tokens ? `about ${tokens(k.tokens)} tokens` : ''} flip={() => setNow({ ...now, [k.id]: !k.on })} />)}
    </details>
    {repo && <details class="opts"><summary>Setup and model</summary>
      <label class="field"><span>Setup command</span><input type="text" value={command} placeholder="None" onInput={(e) => setCommand(e.currentTarget.value)} /><span class="hint">Runs once in the new copy, before the agent starts.</span></label>
      {small && <label class="field"><span>Test command</span><input type="text" value={check} placeholder="None" onInput={(e) => setCheck(e.currentTarget.value)} /><span class="hint">Vain runs it, without asking, when the agent says it is finished. It decides whether your own model has to go on. Without one, the session starts on your own model.</span></label>}
      {[...new Set([...repo.setup.copy, ...copy])].map((f) => <label class="option" key={f}><input type="checkbox" checked={copy.includes(f)} onChange={() => setCopy(copy.includes(f) ? copy.filter((x) => x !== f) : [...copy, f])} /><span>Copy <span class="mono">{f}</span> <span class="hint">Git ignores this file, so the copy would not have it.</span></span></label>)}
      <label class="field"><span>Model</span><input type="text" value={model} placeholder={`${AGENT[agent]}'s own default`} onInput={(e) => setModel(e.currentTarget.value)} /></label>
    </details>}
  </div></div>
}
