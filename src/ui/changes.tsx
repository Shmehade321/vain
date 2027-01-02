import { useEffect, useMemo, useState } from 'preact/hooks'
import { plural } from '../shared/format.ts'
import type { FileDiff } from '../shared/protocol.ts'
import { sessionCode, type SessionState } from '../shared/state.ts'
import { lines } from '../shared/view.ts'
import { Button } from './bits.tsx'
import { Icon } from './icons.tsx'
import { app, attempt, bridge, call, set, toast } from './store.ts'

const MOST = 1_500
const MARK = { added: 'New', changed: '', deleted: 'Deleted', renamed: 'Renamed' }
export function Changes({ s }: { s: SessionState }) {
  const [files, setFiles] = useState<FileDiff[]>(), [message, setMessage] = useState(s.title.replace(/…$/, '')), [sure, setSure] = useState<string>(), [busy, setBusy] = useState(false), [include, setInclude] = useState<string[]>([])
  useEffect(() => { let on = true; const t = setTimeout(() => void attempt(async () => { const f = await call('session.changes', { id: s.id }); if (on) setFiles(f) }), files ? 400 : 0); return () => { on = false; clearTimeout(t) } }, [s.id, s.snapshot.n, s.committed])
  const skipped = s.snapshot.skipped ?? [], some = !!files && (files.length > 0 || skipped.length > 0)
  const c = sessionCode(s), idle = c === 'ready' || c === 'stopped' || c === 'failed'
  const archive = async (force: boolean) => { setBusy(true); try { await call('session.archive', { id: s.id, force }); toast('Archived. The branch is still in your repository.') } catch (e) { if ((e as { code: string }).code === 'uncommitted') setSure((e as Error).message); else toast((e as Error).message, true) } setBusy(false) }
  const committed = !!s.committed && !include.length
  const shown = files?.find((f) => f.path === app.file) ?? files?.[0], rows = useMemo(() => (shown ? lines(shown.hunks) : []), [shown])
  return <aside class="side right wide" aria-label="Code changes">
    <div class="bar-top"><h2>{files === undefined ? 'Loading' : files.length ? `${plural(files.length, 'file')} changed` : 'No files changed yet'}</h2><span class="hint mono">{s.branch}</span><span class="grow" /><Button class="icon" aria-label="Close" onClick={() => set({ side: undefined })}><Icon n="close" /></Button></div>
    {!!files?.length && <div class="files scroll" role="group" aria-label="Changed files">{files.map((f) => { const at = f.path.lastIndexOf('/') + 1; return <button type="button" key={f.path} aria-pressed={f === shown} title={f.old ? `${f.old} to ${f.path}` : f.path} onClick={() => set({ file: f.path })}>
      <span class="name">{f.path.slice(at)}</span><span class="dir">{f.path.slice(0, at)}</span>{MARK[f.status] && <span class="dir">{MARK[f.status]}</span>}{f.binary ? <span class="dir">Binary</span> : <span class="count"><span class="plus">+{f.plus}</span> <span class="minus">-{f.minus}</span></span>}</button> })}</div>}
    {shown && <div class="diff scroll" tabIndex={0} role="region" aria-label={`Changes in ${shown.path}`}>{shown.binary ? <p class="hint">This file is not text, so its changes cannot be shown.</p> : rows.slice(0, MOST).map((l, i) => <div key={i} class={l.kind}><span class="n" aria-hidden="true">{l.n}</span><span>{l.text}</span></div>)}{(shown.cut || rows.length > MOST) && <p class="hint">The rest is not shown. Open the file in your editor.</p>}</div>}
    <div class="after scroll">
    {skipped.length > 0 && <fieldset class="skipped"><legend>Left out of the commit</legend><p class="hint">These look like secrets, are over 5 MB, or are Git repositories of their own. Vain cannot restore them. Tick what you want to commit.</p>
      {skipped.slice(0, 50).map((f) => <label class="option" key={f}><input type="checkbox" disabled={f.endsWith('/')} checked={include.includes(f)} onChange={() => setInclude(include.includes(f) ? include.filter((x) => x !== f) : [...include, f])} /><span class="mono">{f}</span></label>)}{skipped.length > 50 && <p class="hint">And {skipped.length - 50} more.</p>}</fieldset>}
    {some && !committed && <div class="finish"><input type="text" aria-label="Commit message" value={message} onInput={(e) => setMessage(e.currentTarget.value)} /><Button kind="go" disabled={!idle || busy || !message.trim() || (!files.length && !include.length)} onClick={async () => { setBusy(true); const r = await attempt(() => call('session.commit', { id: s.id, message, include })); setBusy(false); if (r) setInclude([]) }}>Commit</Button></div>}
    {some && !idle && <p class="hint">You can commit when the agents have finished.</p>}
    {committed && <div class="card"><h3>Committed to {s.branch}</h3><p>To bring it into {s.baseBranch}, run this in your repository:</p><pre class="code" tabIndex={0}>git merge {s.branch}</pre><div class="acts"><Button kind="line" onClick={() => { void bridge.copy(`git merge ${s.branch}`); toast('Copied.') }}>Copy command</Button></div></div>}
    {sure ? <div class="card need"><p>{sure}</p><div class="acts"><Button kind="line" disabled={busy} onClick={() => void archive(true)}>Archive anyway</Button><Button kind="go" onClick={() => setSure(undefined)}>Keep the session</Button></div></div>
      : <div class="acts"><Button kind="line" disabled={busy} onClick={() => void archive(false)}>Archive session</Button><span class="hint">Deletes its folder and history. Keeps the branch.</span></div>}
    </div>
  </aside>
}
