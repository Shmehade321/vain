import { Fragment } from 'preact'
import { AgentTag } from './icons.tsx'
import { useState } from 'preact/hooks'
import type { AgentKind } from '../shared/events.ts'
import type { AgentInfo } from '../shared/protocol.ts'
import type { Savings, Settings as S } from '../shared/settings.ts'
import { Button, Switch } from './bits.tsx'
import { signIn } from './dock.tsx'
import { AGENT, app, attempt, bridge, call, saveSettings, toast } from './store.ts'

declare const __BENCH__: Record<string, { passed: number; before: number; of: number; fewer: number }>
const measured = (k: string) => { const r = __BENCH__[k]; return k === 'handover' ? 'Only a suggestion' : k === 'loop' && !r ? 'Asks you first' : r ? `${r.fewer}% fewer tokens, ${r.passed} of ${r.of} tasks passed (${r.before} without)` : 'Experimental' }
const SAVING: [keyof Savings, string, string][] = [
  ['step', 'Start small, move up when tests fail', 'Starts on a cheaper setting. Vain runs the test command of the folder, and if it fails, your own model goes on. Folders without a test command are not affected.'],
  ['pick', 'Choose tools for each task', 'Leaves out skills and tool servers the task does not mention.'],
  ['trim', 'Trim long command output', 'Keeps the start, the end and every error. The complete output stays available.'],
  ['loop', 'Hold agents that go in circles', 'Stops an agent before it repeats the same failure, and asks you.'],
  ['handover', 'Suggest a new conversation', 'Offers a short handover when a conversation gets long.'],
]
export function Settings() {
  const s = app.settings, put = (p: Partial<S>) => void saveSettings({ ...s, ...p })
  return <div class="page scroll"><div class="narrow">
    <h2 class="big">Settings</h2>
    {app.agents.map((a) => <Agent key={a.kind} a={a} s={s} put={put} />)}
    <div class="acts"><Button kind="line" onClick={() => void attempt(async () => { await call('agents.refresh', {}); toast('Looked again.') })}>Look for the programs again</Button></div>
    <section><h3>Saving tokens</h3><p class="hint">{Object.keys(__BENCH__).length ? 'Measured on 30 small coding tasks, three times each.' : 'Starting Claude on Sonnet instead of Opus cost 59% less in eight easy test pairs, and all passed. Starting Codex on a smaller model cost 64% less in six pairs, but one task failed, and a ChatGPT plan saved almost nothing. Harder work is not measured yet. Choosing tools and trimming saved very little in our first 16 longer test sessions. So vain promises no number and leaves the experimental ones off.'} Changes apply when an agent starts next.</p>
      {SAVING.map(([k, n, note]) => <Fragment key={k}><Switch on={s.savings[k]} name={n} note={note} extra={measured(k)} flip={() => put({ savings: { ...s.savings, [k]: !s.savings[k] } })} />{k === 'step' && s.savings.step && <Switch on={s.look} name="Let your own model look once before it finishes" note="When your tests pass, your model reads only the request and the changes. If it finds a mistake, it takes over." extra="Not measured yet" flip={() => put({ look: !s.look })} />}</Fragment>)}
      {s.savings.step && (['claude', 'codex'] as const).map((k) => <label class="field" key={k}><span>Start {AGENT[k]} on</span><input type="text" value={s.starts[k] ?? ''} placeholder={k === 'claude' ? 'Sonnet at medium effort, when your model is Opus or Fable' : s.auth.codex === 'key' ? 'gpt-6.2-sol, when your model is GPT Astra' : 'Nothing smaller'} onChange={(e) => put({ starts: { ...s.starts, [k]: e.currentTarget.value } })} /><span class="hint">A model, an effort, or both, such as {k === 'claude' ? 'sonnet medium' : 'gpt-6.2-sol high'}.{k === 'codex' && s.auth.codex === 'plan' ? ' A ChatGPT plan allows about as many messages with GPT-6.2 Sol as with GPT-6.3 Astra, so that start saves nothing on a plan.' : ''}</span></label>)}</section>
    <section><h3>Limits</h3>
      <Num label="Hold after this many identical failures" value={s.loopCount} min={2} max={20} set={(loopCount) => put({ loopCount })} />
      <Num label="Hold after this many cost-weighted tokens without progress" value={s.budget} min={20_000} max={10_000_000} step={10_000} set={(budget) => put({ budget })} />
      <Num label="Trim command output longer than this many characters" value={s.trimOver} min={2_000} max={200_000} step={1_000} set={(trimOver) => put({ trimOver })} />
      <Num label="Call an agent quiet after this many seconds" value={s.quietSeconds} min={10} max={3_600} set={(quietSeconds) => put({ quietSeconds })} />
      <Num label="Suggest a new conversation at this percentage of the model's memory" value={s.handoverPercent} min={20} max={95} set={(handoverPercent) => put({ handoverPercent })} /></section>
  </div></div>
}
function Num({ label, value, set, ...r }: { label: string; value: number; min: number; max: number; step?: number; set: (n: number) => void }) {
  return <label class="field row"><span>{label}</span><input type="number" value={value} {...r} onChange={(e) => { const n = Number(e.currentTarget.value); if (Number.isFinite(n) && n) set(Math.min(r.max, Math.max(r.min, Math.round(n)))) }} /></label>
}
const Out = ({ to, children }: { to: string; children: string }) => <a href={to} onClick={(e) => { e.preventDefault(); void attempt(() => bridge.open(to)) }}>{children}</a>
function Agent({ a, s, put }: { a: AgentInfo; s: S; put: (p: Partial<S>) => void }) {
  const [key, setKey] = useState(''), k: AgentKind = a.kind, byKey = s.auth[k] === 'key'
  const save = async (v: string | null) => { const bad = await bridge.setKey(k, v); if (bad) return toast(bad, true); setKey(''); toast(v ? 'Key saved, encrypted by your computer.' : 'Key removed.'); put({ auth: { ...s.auth, [k]: v || k === 'claude' ? 'key' : 'plan' } }) }
  return <section class="agent"><h3><AgentTag k={k} /></h3>
    <p class={a.found && !a.tooOld ? '' : 'bad'}>{a.found ? (a.tooOld ? `Version ${a.version} is too old. Vain needs ${a.tooOld} or newer.` : `Version ${a.version}`) : (a.error ?? 'Not found on this computer.')}{a.path && <span class="hint mono"> {a.path}</span>}</p>
    {a.found && k !== 'claude' && <p>{a.signedIn === undefined ? 'Checking the sign-in' : a.signedIn ? `Signed in: ${a.account}` : 'Not signed in'}</p>}
    {a.envKey && !byKey && <p class="hint">An API key is set in your computer's environment. {AGENT[k]} may bill that key instead of your plan.</p>}
    {k === 'claude' ? <>
      <p>{a.hasKey ? 'Pays with the API key saved on this computer, encrypted.' : a.envKey ? "Pays with the API key or cloud provider set in your computer's environment." : 'Needs an API key. Anthropic does not let other apps use a Claude plan.'}</p>
      <p class="hint">Create a key in the <Out to="https://platform.claude.com/settings/keys">Claude Console</Out>. Max, Ultra and Team plans include <Out to="https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers">monthly API credits</Out> that can pay for it.</p>
      <p class="hint">The first time you choose Claude, vain downloads Anthropic's Agent SDK from npm. <Out to="https://code.claude.com/docs/en/legal-and-compliance">Anthropic's terms</Out> apply to it.</p></>
    : <fieldset><legend>Pay with</legend>
      <label class="option"><input type="radio" name={`auth-${k}`} checked={!byKey} onChange={() => put({ auth: { ...s.auth, [k]: 'plan' } })} /><span><b>{AGENT[k]}'s own sign-in</b> <span class="hint">Your plan or account. Vain never reads it.</span></span></label>
      <label class="option"><input type="radio" name={`auth-${k}`} checked={byKey} onChange={() => put({ auth: { ...s.auth, [k]: 'key' } })} /><span><b>An API key</b> <span class="hint">{a.hasKey ? 'Saved on this computer, encrypted.' : 'None saved.'}</span></span></label></fieldset>}
    {byKey && <div class="finish"><input type="password" autocomplete="off" aria-label={`API key for ${AGENT[k]}`} placeholder={a.hasKey ? 'Paste a new key to replace it' : 'Paste your API key'} value={key} onInput={(e) => setKey(e.currentTarget.value)} /><Button kind="go" disabled={!key.trim()} onClick={() => void save(key)}>Save key</Button>{a.hasKey && <Button kind="line" onClick={() => void save(null)}>Remove</Button>}</div>}
    <div class="acts">{a.found && k !== 'claude' && <Button kind="line" onClick={() => void signIn(k)}>{a.signedIn ? 'Sign in again' : 'Sign in'}</Button>}<Button kind="line" onClick={async () => { const p = await attempt(() => bridge.pickFile()); if (p) put({ paths: { ...s.paths, [k]: p } }) }}>Choose program</Button>{s.paths[k] && <Button kind="line" onClick={() => { const { [k]: _, ...paths } = s.paths; put({ paths }) }}>Find it automatically</Button>}</div>
  </section>
}
