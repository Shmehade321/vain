import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Question } from '../../shared/events.ts'
import { estimate, oneLine, plain, reveal } from '../../shared/format.ts'
import { hashFile } from '../git.ts'
import { inside, own, privateDir } from '../paths.ts'
import { endTree } from '../procs.ts'
import { Acp, RpcError } from './rpc.ts'
import type { Host, Run, RunOptions, Step } from './types.ts'

/**
 * Where Antigravity keeps its things when vain gives it an API key, under ~/.gemini. Signing in with a key switches
 * the folder it happens in over to that key for good, so it must not be the one the person signed in to.
 */
export const KEY_FOLDER = 'antigravity-vain'
const CONTINUE = 'Continue where you left off. Anything that was running in the background, and every subagent, has ended.'
/** The folder inside Antigravity's own that holds the settings of sessions vain starts. */
export const SETTINGS_FOLDER = 'vain'
/** Everything that runs a program or changes a file. */
const ASK = ['command(*)', 'write_file(*)', 'mcp(*)', 'execute_url(*)']
type Input = Record<string, any>
type Counts = { input: number; cacheWrite: number; cacheRead: number; output: number }
const NONE: Counts = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/**
 * Makes Antigravity ask before every command and change. Rules the person keeps for working in Antigravity itself can
 * let steps through without a word, and so can their hooks and rules shared with other Google apps. An "ask" rule wins
 * over all of these, so vain starts Antigravity with settings of its own. What the person forbids stays forbidden.
 */
export function askAlways(env: Record<string, string>, key: boolean): string[] {
  const home = process.platform === 'win32' ? env.USERPROFILE : env.HOME
  if (!home) throw new Error('Vain cannot find your home folder, which holds the settings of Antigravity.')
  const at = (folder: string) => path.join(home, '.gemini', folder), list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
  let theirs: Input = {}
  // Antigravity, too, goes on with its defaults when it cannot read them.
  try { const v = JSON.parse(fs.readFileSync(path.join(at('antigravity-cli'), 'settings.json'), 'utf8').replace(/^\uFEFF/, '')); if (v && typeof v === 'object' && !Array.isArray(v)) theirs = v } catch {}
  const permissions = { ask: [...new Set([...ASK, ...list(theirs.permissions?.ask)])], deny: list(theirs.permissions?.deny) }
  // With a key, the rest of their settings belongs to another account.
  const mine = { ...(key ? {} : theirs), toolPermission: theirs.toolPermission === 'strict' ? 'strict' : 'request-review', permissions }
  const file = path.join(privateDir(path.join(at(key ? KEY_FOLDER : 'antigravity-cli'), SETTINGS_FOLDER)), 'settings.json'), fresh = `${file}.${randomBytes(4).toString('hex')}`
  // Another session may be reading it.
  try { fs.writeFileSync(fresh, JSON.stringify(mine, null, 2), { mode: 0o600 }); fs.renameSync(fresh, file) } catch (e) { fs.rmSync(fresh, { force: true }); throw new Error(`Vain could not write the settings that make Antigravity ask first: ${(e as Error).message}`) }
  return [`--cli_dir_name=${SETTINGS_FOLDER}`, ...(key ? [`--app-data-dir=${KEY_FOLDER}`] : [])]
}

export function describe(tool: string, i: Input, dir: string, title = ''): { verb: string; text: string; cat: 'files' | 'out' | 'chat' } {
  const file = () => { const r = path.relative(dir, str(i.Path)); return i.Path && !r.startsWith('..') && !path.isAbsolute(r) ? r || '.' : str(i.Path) }
  switch (tool) {
    case 'run_command': return { verb: 'Ran', text: str(i.CommandLine), cat: 'out' }
    case 'read_file': return { verb: 'Read', text: file(), cat: 'files' }
    case 'write_file': return { verb: 'Wrote', text: file(), cat: 'files' }
    case 'edit_file': return { verb: 'Edited', text: file(), cat: 'files' }
    case 'search_web': return { verb: 'Searched the web for', text: str(i.query), cat: 'out' }
    case 'invoke_subagent': return { verb: 'Started subagent', text: roles(i).join(', '), cat: 'chat' }
    case 'call_mcp_tool': return { verb: `Used ${str(i.ServerName)}`, text: str(i.ToolName), cat: 'out' }
    case 'ask_question': return { verb: 'Asked you', text: str(i.questions?.[0]?.question), cat: 'chat' }
    case 'update_steps': return { verb: 'Updated its plan', text: '', cat: 'chat' }
  }
  return { verb: 'Used', text: title && !title.startsWith('Run ') ? `${tool}: ${title}` : tool, cat: 'out' }
}
const roles = (i: Input): string[] => (Array.isArray(i.Subagents) ? i.Subagents : [i]).map((s: Input) => str(s.Role) || str(s.TypeName) || 'Subagent')

/** Antigravity puts a sentence about the exit code before what a command printed. */
export const printed = (t: string) => t.replace(/^(?:Command exited with code -?\d+\.|Command was terminated by signal or canceled\.)\s*(?:Command output:\n|No output from the command\.\s*$)/, '')

/** A turn that fails still counts as ended for the protocol. What went wrong is in its last message, behind this sign. */
export function failure(text: string): { message: string; kind?: string; status?: number } | undefined {
  const m = /^\s*⚠ ([\s\S]+)$/.exec(text)
  if (!m) return undefined
  const message = m[1]!.trim().replace(/^agent executor error: (?:generating and executing: )?/, ''), status = Number(/\bError (\d{3})\b/.exec(message)?.[1]) || undefined
  return { message, status, ...(/API key not valid|UNAUTHENTICATED|Authentication required/i.test(message) ? { kind: 'unauthorized' } : {}) }
}

/** The form Antigravity shows for its questions: q1, q2 and so on, each with a field for other words. */
export function questionsOf(schema: any): { key: string; q: Question; ids: Map<string, string> }[] {
  const p = (schema?.properties ?? {}) as Record<string, any>
  return Object.entries(p).filter(([k, v]) => `${k}_other` in p && (v.oneOf || v.items?.anyOf)).map(([key, v]) => {
    const list = (v.oneOf ?? v.items.anyOf) as { const: string; title: string }[]
    return { key, q: { question: str(v.title), multi: v.type === 'array', options: list.map((o) => ({ label: o.title })) }, ids: new Map(list.map((o) => [o.title, o.const])) }
  })
}
/** Turns the words from the card back into the form. Words that are no option go into the field for other words. */
export function fill(form: ReturnType<typeof questionsOf>, answers: Record<string, string>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const { key, q, ids } of form) {
    const answer = (answers[q.question] ?? '').trim(), one = ids.get(answer)
    if (!q.multi) { if (one) out[key] = one; else if (answer) out[`${key}_other`] = answer; continue }
    const hit: string[] = []
    let left = `, ${answer}, `
    // Longest first, because an option may hold a comma.
    for (const label of [...ids.keys()].sort((x, y) => y.length - x.length)) if (left.includes(`, ${label}, `)) { hit.push(ids.get(label)!); left = left.replace(`, ${label}, `, () => ', ') }
    if (hit.length) out[key] = hit.sort()
    const other = left.replace(/^, |, $/g, '').trim()
    if (other) out[`${key}_other`] = other
  }
  return out
}

export function startAntigravity(o: RunOptions, host: Host): Run {
  let session = '', stopping = false, ended = false, waiting = true
  /** True while a cancelled turn still ends. */
  let cut = false
  /** True when the last answer of the main agent's turn was a no. */
  let refusal = false
  /** What a release has to do when the turn ended during a hold. */
  let then: 'go on' | 'finish' | undefined
  /** Prompts on their way. A second one takes over from the first, so the turn is over when none is left. */
  const flight: { words?: string; seen: boolean }[] = []
  /** How many of its questions are open. Antigravity takes no words until they are answered. */
  let open = 0
  /** Words that wait for that, or for a cancelled turn to end, so that the cancel cannot hit them too. */
  const next: [string, string | undefined][] = []
  /** What a pause closed the question of. Antigravity takes that for a refusal, so it is told otherwise. */
  const lost: string[] = []
  const held = new Set<string>(), stopped = new Set<string>(), owed: string[] = [], always = new Set<string>()
  const gates = new Map<string, { wait: Promise<void>; open: () => void }>()
  const steps = new Map<string, { agent: string; step: Step; daemon: boolean }>(), before = new Map<string, string | null>(), done = new Set<string>()
  /** Subagents by the id vain gave them. `of` is their conversation, known once one of their steps needs a yes. */
  const subs = new Map<string, { name: string; of?: string; live: boolean }>()
  let said: { id: string; text: string } | undefined, trouble: ReturnType<typeof failure>, tail: Promise<unknown> = Promise.resolve()
  const u = o.used.main, totals: Counts = u ? { input: u.input, cacheWrite: u.cacheWrite, cacheRead: u.cacheRead, output: u.output } : { ...NONE }
  let turn: Counts = { ...NONE }

  const rpc = new Acp(o.program, o.env, o.dir, askAlways(o.env, !!o.key), {
    note: (m, p) => { if (!stopping && !broke && m === 'session/update' && p.sessionId === session) update(p.update) }, ask,
    exit: (code, signal, err) => { if (!broke) finish({ code, signal, stderr: err ?? rpc.stderr }) },
  })
  if (rpc.child.pid) host.pid(rpc.child.pid)
  /** Steps it asked about, and timers for the ones it has not. */
  const asked = new Set<string>(), granted = new Set<string>(), unasked = new Map<string, NodeJS.Timeout>()
  const calm = (id: string) => { clearTimeout(unasked.get(id)); unasked.delete(id) }
  let broke = false
  /** The last line of defense: it went ahead without a request. Nothing more may run, and the person has to know. */
  function halt(step: Step) {
    if (broke || stopping || ended) return
    broke = true
    if (rpc.child.pid) void endTree(rpc.child.pid)
    // What the step did is still written down first, so that it can be undone.
    void Promise.race([tail, new Promise((r) => setTimeout(r, 3_000))]).then(() => finish({ stderr: '', reported: { kind: 'unasked', message: reveal(step.command ?? step.writes ?? step.key) } }))
  }
  const finish = (e: { code?: number | null; signal?: string | null; stderr: string; reported?: { kind?: string; message: string; status?: number } }) => { if (ended || stopping) return; ended = true; for (const id of unasked.keys()) calm(id); for (const g of gates.values()) g.open(); host.ended(e) }
  const report = (e: unknown) => { if (broke) return; const x = e as RpcError; finish({ stderr: rpc.stderr, reported: { message: x.message, ...(x.code === -32000 ? { kind: 'unauthorized' } : {}) } }) }

  const ready = (async () => {
    await rpc.hello()
    // Antigravity does not save a key it gets this way. It does hand it on to the commands it runs.
    if (o.key) await rpc.call('authenticate', { methodId: 'gemini-api-key', _meta: { apiKey: o.key } })
    const base = { cwd: o.dir, mcpServers: [] }
    session = o.resume ?? ''
    const r = o.resume ? await rpc.call('session/resume', { sessionId: o.resume, ...base }) : await rpc.call('session/new', base)
    session = o.resume ?? r.sessionId
    // The person's own default may let edits through without telling vain first, which would hide what a file held before.
    if (r.modes?.currentModeId !== 'default') await rpc.call('session/set_mode', { sessionId: session, modeId: 'default' })
    if (o.model) {
      const m = o.model, full = (r.models?.availableModels ?? []).some((x: any) => x.modelId === m)
      await (full ? rpc.call('session/set_model', { sessionId: session, modelId: m }) : rpc.call('session/set_config_option', { sessionId: session, configId: 'model', value: m }))
        .catch((e: Error) => { throw new Error(`Antigravity does not offer the model "${m}": ${e.message}`) })
    }
    host.native(session)
  })()
  // Let the program's own exit speak first, because it says more.
  ready.catch((e) => setTimeout(() => report(e), 300))

  // ---- the turn

  /** `words` is missing for what vain itself has to say. */
  function prompt(text: string, words?: string) {
    if (cut || open) { next.push([text, words]); return }
    if (!flight.length) { turn = { ...NONE }; trouble = undefined }
    if (lost.length) text = `While you were paused, the questions about these steps were closed, so they did not run. Nobody refused them. If you still need them, do them again:\n${lost.splice(0).map((x) => `- ${x}`).join('\n')}\n\n${text}`
    const mine = { words, seen: false }
    flight.push(mine); waiting = true
    host.state('main', 'work', 'Thinking')
    rpc.call('session/prompt', { sessionId: session, prompt: [{ type: 'text', text }] }, 0).then((r) => over(mine, r), (e) => {
      if (stopping || ended) return
      if (!/Can't add this prompt/.test(e.message)) return report(e)
      // A question opened, or the turn was cancelled, while the words were on their way. They wait for their next chance.
      next.unshift([text, words]); mine.seen = true
      if (flight.length > 1) { flight.splice(flight.indexOf(mine), 1); setTimeout(drain, 100) } else over(mine, { stopReason: 'cancelled' })
    })
  }
  function drain() { if (!cut && !open && !stopping && !ended && !held.has('main')) for (const [t, w] of next.splice(0)) prompt(t, w) }
  const got = (f: { words?: string; seen: boolean } | undefined) => { if (f && !f.seen) { f.seen = true; if (f.words !== undefined) host.received(f.words) } }
  function over(f: (typeof flight)[number], r: any) {
    if (stopping || ended) return
    got(f)
    flight.splice(flight.indexOf(f), 1)
    if (flight.length) { turn = { ...NONE }; return }
    flush()
    for (const [id, s] of steps) {
      steps.delete(id); calm(id)
      if (s.daemon) host.itemDone(s.agent, id, { ok: true, res: 'Runs in the background' })
      else if (closed.delete(id)) host.itemDone(s.agent, id, { ok: false, unrun: true, res: 'Stopped before it ran' })
      else host.itemDone(s.agent, id, { ok: false, res: r.stopReason === 'cancelled' ? 'Stopped' : 'Antigravity did not say how it ended' })
    }
    // Antigravity ends a turn only when every subagent has ended, and ends them all when it is cancelled.
    const cancelled = r.stopReason === 'cancelled', wasCut = cut
    for (const [id, s] of subs) if (s.live) { s.live = false; gates.get(id)?.open(); gates.delete(id); held.delete(id); if (!stopped.has(id)) host.state(id, cancelled ? 'stopped' : 'done', cancelled ? 'Ended together with the turn' : 'Finished') }
    host.unask('main')
    const no = refusal
    refusal = false
    // Files of the last steps are still being compared.
    void tail.then(() => {
      if (stopping || ended || flight.length) return
      cut = false
      if (trouble) return finish({ stderr: '', reported: trouble })
      if (r.stopReason !== 'end_turn' && !cancelled) host.item('main', { id: `end-${Date.now()}`, kind: 'note', cat: 'chat', end: Date.now(), text: r.stopReason === 'refusal' ? 'The model declined to go on.' : `Antigravity ended the turn early (${oneLine(str(r.stopReason), 60)}).` })
      if (held.has('main')) { then = cancelled ? 'go on' : 'finish'; return }
      const go = next.splice(0)
      if (go.length) { for (const [t, w] of go) prompt(t, w); return }
      if (no) host.item('main', { id: `refused-${Date.now()}`, kind: 'note', cat: 'chat', end: Date.now(), text: 'Antigravity ends its turn when you refuse a step. Write what it should do instead.' })
      // Continue was pressed before the turn had ended.
      if (cancelled && wasCut) { prompt(CONTINUE); return }
      if (cancelled) { host.state('main', 'stopped', 'Stopped'); return }
      host.state('main', 'done', 'Finished')
    })
  }
  function begin(text: string, words?: string) {
    host.state('main', 'work', 'Thinking')
    ready.then(() => { if (stopping || ended) return; if (held.has('main')) { owed.push(text); if (words !== undefined) host.received(words); return } prompt(text, words) }, () => {})
  }
  const cancel = () => { if (flight.length) { cut = true; rpc.tell('session/cancel', { sessionId: session }) } }

  // ---- what it reports

  function flush() {
    const s = said
    said = undefined
    if (!s?.text.trim()) return
    trouble = failure(s.text)
    if (!trouble) host.item('main', { id: `${s.id}-${Date.now()}`, kind: 'say', text: plain(s.text).trim(), cat: 'chat', sent: estimate(s.text), end: Date.now() })
  }
  /** Steps of a subagent carry its conversation in front of their own id. */
  function agentOf(call: string): string {
    const of = /^([\w-]+):/.exec(call)?.[1]
    if (!of) return 'main'
    const have = [...subs].find(([, s]) => s.of === of)
    if (have) return have[0]
    const open = [...subs].filter(([, s]) => s.live && !s.of)
    // Nothing says which of several is meant, so vain stops claiming to know their names.
    if (open.length > 1) for (const [i, [id, s]] of open.entries()) { s.name = `Subagent ${i + 1} of ${open.length}`; host.agent(id, s.name, 'main') }
    if (open[0]) { open[0][1].of = of; return open[0][0] }
    subs.set(of, { name: 'Subagent', of, live: true }); host.agent(of, 'Subagent', 'main')
    return of
  }
  function update(x: any) {
    // The first prompt has arrived when something comes back. Later ones have when the turn before them hands over.
    if (x.sessionUpdate !== 'usage_update' && x.sessionUpdate !== 'available_commands_update') got(flight[0])
    switch (x.sessionUpdate) {
      case 'agent_message_chunk': {
        if (x.content?.type !== 'text') return
        const id = str(x.messageId) || 'say'
        if (said && said.id !== id) flush()
        said = { id, text: (said?.text ?? '') + x.content.text }
        if (waiting) { waiting = false; host.now('main', 'Writing') }
        return
      }
      case 'agent_thought_chunk': flush(); host.now('main', 'Thinking'); return
      case 'usage_update': return usage(x)
      case 'tool_call': case 'tool_call_update': return tool(x)
    }
  }
  function usage(x: any) {
    const t = x._meta?.antigravity?.turnUsage
    if (!t) return
    const now: Counts = { input: t.inputTokens ?? 0, cacheWrite: t.cachedWriteTokens ?? 0, cacheRead: t.cachedReadTokens ?? 0, output: (t.outputTokens ?? 0) + (t.thoughtTokens ?? 0) }
    const keys = Object.keys(NONE) as (keyof Counts)[], fresh = keys.some((k) => now[k] < turn[k]), delta = { ...NONE }
    for (const k of keys) { delta[k] = now[k] - (fresh ? 0 : turn[k]); totals[k] += delta[k] }
    turn = now
    host.usage('main', { context: x.used ?? 0, window: x.size || undefined, ...totals }, delta)
  }
  function tool(x: any) {
    flush()
    const id = str(x.toolCallId), i = (x.rawInput ?? {}) as Input, name = str(x.name)
    if (!id || done.has(id)) return
    const agent = agentOf(id), have = steps.get(id)
    if (agent !== 'main' && !stopped.has(agent)) host.state(agent, 'work')
    if (!have) {
      const d = describe(name, i, o.dir, str(x.title)), command = name === 'run_command' ? str(i.CommandLine) : undefined
      const file = x.kind === 'edit' ? str(i.Path) || str(x.locations?.[0]?.path) : ''
      steps.set(id, { agent, daemon: i.IsDaemon === true, step: { agent, id, tool: name, command, writes: file ? path.resolve(o.dir, file) : undefined, reads: name === 'read_file' ? str(i.Path) : undefined, key: command ?? `${name} ${JSON.stringify(i).slice(0, 2_000)}` } })
      host.item(agent, { id, kind: 'tool', ...d, text: reveal(d.text) })
      // The request follows a step at once. One that stays away this long is not coming.
      if (x.kind === 'execute' || x.kind === 'edit') unasked.set(id, setTimeout(() => { if (!asked.has(id)) halt(steps.get(id)?.step ?? { agent, id, tool: name, key: name }) }, 10_000))
      // It woke up by itself, for instance because a background command ended. A hold covers that too.
      if (held.has('main')) rpc.tell('session/cancel', { sessionId: session })
    }
    if (x.status !== 'completed' && x.status !== 'failed') return
    const s = steps.get(id)!
    // Over while its question is still open.
    if (x.status === 'failed') expiry.get(id)?.()
    steps.delete(id); done.add(id); calm(id)
    if (agent === 'main') { waiting = true; host.now('main', 'Thinking') }
    if (name === 'invoke_subagent' && x.status === 'completed') {
      const all = roles(i).map((role, n) => { const sub = `${id}-${n}`; subs.set(sub, { name: role, live: true }); host.agent(sub, role, 'main'); return sub })
      host.itemDone(s.agent, id, { agents: all })
    }
    tail = tail.then(() => completed(s.agent, s.step, x)).catch((e) => console.error('a step of Antigravity could not be recorded', e))
    // A step with wrong arguments fails before it asks. One that failed by itself has an exit code.
    if ((x.kind === 'execute' || x.kind === 'edit') && !granted.has(id) && (x.status === 'completed' || typeof x.rawOutput?.exit_code === 'number')) halt(s.step)
  }
  async function completed(agent: string, step: Step, x: any) {
    const raw = x.rawOutput, text = plain(typeof raw === 'string' ? raw : str(raw?.output) || (x.content ?? []).map((c: any) => str(c.content?.text)).filter(Boolean).join('\n'))
    const ok = x.status === 'completed' && !(typeof raw?.exit_code === 'number' && raw.exit_code !== 0)
    if (step.writes && inside(o.dir, step.writes)) {
      const file = path.relative(o.dir, step.writes), asked = before.has(step.id)
      const was = asked ? before.get(step.id)! : x.status === 'completed' ? await host.had(file) : null, after = await hashFile(o.dir, step.writes)
      before.delete(step.id)
      if (x.status === 'completed' && was !== after) host.edited(agent, file, was, after)
    }
    if (refused.delete(step.id)) { host.itemDone(agent, step.id, { ok: false, refused: true }); return }
    if (closed.delete(step.id)) { host.itemDone(agent, step.id, { ok: false, unrun: true, res: 'Stopped before it ran' }); return }
    if (late.delete(step.id)) { host.itemDone(agent, step.id, { ok: false, unrun: true, res: 'Waited too long for an answer' }); return }
    if (cut && !ok) { host.itemDone(agent, step.id, { ok: false, res: 'Stopped' }); return }
    const output = step.command !== undefined ? printed(text) : text
    await host.after(step, { ok, output, sent: output })
  }

  // ---- what it asks

  const refused = new Set<string>()
  /** Steps whose question vain closed itself, such as for a pause. */
  const closed = new Set<string>()
  /** Steps Antigravity went on without, because the answer took too long. It gives a subagent's question 60 seconds. */
  const late = new Set<string>(), expiry = new Map<string, () => void>()
  /** Questions that are still on the screen after that, by step. A step that is asked about again waits for the same answer. */
  const cards = new Map<string, { answer: Promise<boolean | undefined>; live: number }>()
  /** Steps with a late yes. It counts for one more try. */
  const owing = new Set<string>()
  const exact = (t: any) => `${str(t.name)} ${str(t.name) === 'run_command' ? str(t.rawInput?.CommandLine) : JSON.stringify(t.rawInput ?? {})}`
  async function decide(agent: string, t: any): Promise<boolean | undefined> {
    const id = str(t.toolCallId), what = exact(t), old = cards.get(what), card = old ?? { answer: allowed(agent, t), live: 0 }
    card.live++
    const gone = new Promise<'late'>((r) => expiry.set(id, () => { if (!silent(agent)) late.add(id); r('late') }))
    const yes = await Promise.race([card.answer, gone])
    card.live--; expiry.delete(id)
    if (yes !== 'late') return yes
    if (old || silent(agent)) return undefined
    cards.set(what, card)
    host.askNote(id, 'Antigravity stopped waiting and went on without this. If you allow it, vain asks Antigravity to try again.')
    host.item(agent, { id: `late-${id}`, kind: 'note', cat: 'chat', end: Date.now(), text: 'Antigravity stopped waiting for your answer and went on without this step. You can still answer. If you allow the step, vain asks Antigravity to do it again.' })
    void card.answer.then((y) => {
      const again = !card.live
      cards.delete(what)
      if (!y || !again || silent(agent)) return
      owing.add(what)
      begin(`The person has now allowed a step${agent === 'main' ? '' : ` of your subagent "${subs.get(agent)?.name ?? 'Subagent'}"`} that had waited too long for an answer. Do it now, exactly like this, and go on from there:\n${what.replace(' ', ': ')}`)
    })
    return undefined
  }
  const silent = (agent: string) => stopping || ended || stopped.has(agent) || held.has('main')
  async function gate(agent: string) { await gates.get(agent)?.wait }
  async function ask(m: string, p: any): Promise<unknown> {
    open++
    // After a refusal the turn ends at once, and the words that wait start the next one.
    try { return await reply(m, p) } finally { open--; setTimeout(drain, 100) }
  }
  async function reply(m: string, p: any): Promise<unknown> {
    if (m === 'session/request_permission') {
      const t = p.toolCall ?? {}
      asked.add(str(t.toolCallId)); calm(str(t.toolCallId))
      tool({ ...t, status: 'pending' })
      const agent = agentOf(str(t.toolCallId)), yes = await decide(agent, t)
      const option = (p.options ?? []).find((x: any) => (yes ? x.kind === 'allow_once' : /^reject/.test(x.kind)))
      if (!silent(agent) && agent === 'main') refusal = yes === false
      if (yes) granted.add(str(t.toolCallId))
      if (yes === undefined && !late.has(str(t.toolCallId))) closed.add(str(t.toolCallId))
      if (yes === undefined && held.has('main')) lost.push(exact(t).replace(' ', ': '))
      if (yes === false && !silent(agent)) refused.add(str(t.toolCallId))
      return { outcome: option && !(held.has('main') || stopping) ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
    }
    if (m === 'elicitation/create') {
      const agent = agentOf(str(p.toolCallId)), form = questionsOf(p.requestedSchema)
      await gate(agent)
      if (silent(agent)) return { action: 'cancel' }
      if (form.length) {
        const a = await host.ask({ agent, kind: 'question', title: form[0]!.q.question || 'The agent has a question', body: '', questions: form.map((f) => f.q), canAlways: false })
        if (!a.allow && held.has('main')) lost.push(`ask_question: ${form[0]!.q.question}`)
        return a.allow ? { action: 'accept', content: fill(form, a.answers ?? {}) } : { action: silent(agent) ? 'cancel' : 'decline' }
      }
      unsupported(agent, m)
      return { action: 'decline' }
    }
    unsupported('main', m)
    throw new Error('Not supported by vain')
  }
  const unsupported = (agent: string, m: string) => host.item(agent, { id: `declined-${Date.now()}`, kind: 'note', text: `Vain declined a request it does not support (${m}). Antigravity was told and can go on.`, cat: 'chat', end: Date.now() })

  /** Undefined when nobody said no, but the question is closed all the same. */
  async function allowed(agent: string, t: any): Promise<boolean | undefined> {
    const i = (t.rawInput ?? {}) as Input, name = str(t.name), id = str(t.toolCallId)
    // A subagent cannot be held from outside, but it can wait for its answer.
    await gate(agent)
    if (silent(agent)) return undefined
    // Antigravity takes no words with a refusal, so they follow it. An agent that is being stopped needs none.
    const say = async (text?: string) => { await new Promise(setImmediate); if (text && !silent(agent)) prompt(agent === 'main' ? text : `About your subagent "${subs.get(agent)?.name}": ${text} Pass this on with send_message.`) }
    const again = owing.delete(exact(t))
    if (t.kind === 'edit') {
      const file = path.resolve(o.dir, str(i.Path) || str(t.locations?.[0]?.path)), v = again ? { allow: true } : await host.before({ agent, id, tool: name, writes: file, key: `${name} ${file}` })
      if (v.deny !== undefined) { await say(v.deny); return false }
      const free = own(o.dir, file) || v.allow || always.has(`edit ${file}`)
      if (!free) {
        const a = await host.ask({ agent, step: id, kind: 'tool', title: inside(o.dir, file) ? 'Change settings that programs obey?' : 'Change files outside the session folder?', body: reveal(file), canAlways: true })
        if (!a.allow) { if (!a.person) return undefined; await say(a.text?.trim() && `I refused that change. ${a.text.trim()}`); return false }
        if (a.always) always.add(`edit ${file}`)
      }
      if (inside(o.dir, file)) before.set(id, await hashFile(o.dir, file))
      return !silent(agent)
    }
    const command = name === 'run_command', d = describe(name, i, o.dir, str(t.title)), key = command ? `run ${str(i.CommandLine)}` : name === 'call_mcp_tool' ? `mcp ${str(i.ServerName)} ${str(i.ToolName)}` : `${name} ${JSON.stringify(i)}`
    // Antigravity offers only a single yes, so vain remembers the exact command.
    if (again || always.has(key)) return true
    const a = await host.ask({ agent, step: id, kind: command ? 'command' : 'tool', title: command ? 'Run this command?' : `Allow "${d.verb} ${oneLine(reveal(d.text), 80)}"?`, body: reveal(command ? str(i.CommandLine) : JSON.stringify(i, null, 2)), reason: reveal(oneLine(str(i.toolSummary))) || undefined, canAlways: true })
    if (!a.allow) { if (!a.person) return undefined; await say(a.text?.trim() && `I refused that step. ${a.text.trim()}`); return false }
    if (a.always) always.add(key)
    return !silent(agent)
  }

  const ungate = (agent: string) => { gates.get(agent)?.open(); gates.delete(agent) }
  return {
    send: (t) => begin(t, t),
    tell(agent, t) { begin(`The person sent this message to your subagent "${subs.get(agent)?.name ?? 'Subagent'}". Pass it on with send_message, word for word:\n\n${t}`); return 'main' },
    hold(agent) {
      if (held.has(agent)) return
      held.add(agent)
      if (agent === 'main') { host.unask('main'); for (const id of subs.keys()) { host.unask(id); ungate(id) } cancel(); return }
      let free = () => {}
      const wait = new Promise<void>((r) => { free = r })
      gates.set(agent, { wait, open: free })
    },
    release(agent, t) {
      if (!held.delete(agent)) return
      if (agent !== 'main') { ungate(agent); if (t) begin(`The person stopped a step of your subagent "${subs.get(agent)?.name ?? 'Subagent'}" and has this to say. Pass it on with send_message, word for word:\n\n${t}`); return }
      const late = next.splice(0), again = [...owed.splice(0), ...late.map(([x]) => x), ...(t ? [t] : [])], words = late.flatMap(([, x]) => x ?? [])
      // What it was sent before the cut is still part of the conversation, so it is not repeated.
      const was = then
      then = undefined
      if (again.length) begin(again.join('\n\n'), words.length ? words.join('\n\n') : undefined)
      else if (was === 'go on') begin(CONTINUE)
      // The turn ended by itself in the moment before it was held.
      else if (was === 'finish') host.state('main', 'done', 'Finished')
    },
    async stopAgent(agent) {
      const s = subs.get(agent)
      stopped.add(agent); held.delete(agent); ungate(agent)
      host.state(agent, 'stopped', 'Stopped by you')
      if (!s?.live) return
      s.live = false
      if (flight.length && !held.has('main')) prompt(`The person stopped your subagent "${s.name}". End it now with manage_subagents, action kill${s.of ? `, conversation ${s.of}` : ''}, and go on without it.`)
      host.item(agent, { id: `stop-${Date.now()}`, kind: 'note', cat: 'chat', end: Date.now(), text: 'Antigravity has no way for vain to end one subagent, so vain told the main agent to end it. Until then it can still read, but vain refuses every step it asks for.' })
    },
    async stop() { if (stopping) return true; stopping = true; for (const id of unasked.keys()) calm(id); for (const g of gates.values()) g.open(); return !rpc.child.pid || rpc.child.exitCode !== null || rpc.child.signalCode !== null || endTree(rpc.child.pid) },
  }
}
