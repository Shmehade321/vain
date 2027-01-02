import fs from 'node:fs'
import path from 'node:path'
import type { Question } from '../../shared/events.ts'
import { add, smaller, type Level } from '../../shared/models.ts'
import { estimate, oneLine, plain, reveal } from '../../shared/format.ts'
import { beforeDiff, git, hashFile } from '../git.ts'
import { inside, own } from '../paths.ts'
import { endTree } from '../procs.ts'
import { Rpc, trust } from './rpc.ts'
import type { Answer, Host, Run, RunOptions, Step } from './types.ts'

/** Codex reports commands wrapped in a shell call. People want to see what they would type. */
export function unwrap(c: string): string {
  // Windows: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command 'npm test'
  const w = /^(?:"[^"]*|\S*)(?:pwsh|powershell)(?:\.exe)?"?(?: -(?!c(?:ommand)?\b)\w+)* -c(?:ommand)? ([\s\S]*)$/i.exec(c)
  if (w) { const q = /^(['"])([\s\S]*)\1$/.exec(w[1]!); return q ? (q[1] === "'" ? q[2]!.replace(/'\\''|''/g, "'") : q[2]!.replace(/\\(["\\$`])/g, '$1')) : w[1]! }
  const m = /^\S*(?:ba|z|da)?sh(?:\.exe)? -l?c (['"]?)([\s\S]*)\1$/.exec(c)
  return m ? (m[1] === "'" ? m[2]!.replace(/'\\''/g, "'") : m[1] === '"' ? m[2]!.replace(/\\(["\\$`])/g, '$1') : m[2]!) : c
}
export const kindOf = (e: unknown): { kind: string; status?: number } => {
  if (typeof e === 'string') return { kind: e }
  const k = e && typeof e === 'object' ? Object.keys(e)[0] : undefined
  return k ? { kind: k, status: (e as Record<string, { httpStatusCode?: number }>)[k]?.httpStatusCode ?? undefined } : { kind: '' }
}
const key = (k: string) => (/^[\w@-]+$/.test(k) ? k : JSON.stringify(k))
const text = (t: string) => [{ type: 'text', text: t, text_elements: [] }]

/** Codex knows a skill by its file. One that comes with the repository has another path in the copy the agent works in, unless a link there leads back. */
export function inCopy(file: string, root: string, dir: string): string {
  const real = (p: string) => { try { return fs.realpathSync.native(p) } catch { return p } }
  const rel = path.relative(real(root), real(file))
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(real(dir), rel) : file
}

export function startCodex(o: RunOptions, host: Host): Run {
  let main = '', stopping = false, ended = false, level = o.step?.level, model = o.model ?? ''
  let mode = o.approvals
  /** Always named, because Codex otherwise lets its own reviewer decide for many accounts, also where vain says that the person is asked. */
  const rules = () => ({ approvalPolicy: mode === 'ask' ? 'untrusted' : 'on-request', approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user' })
  const by = new Map(Object.entries(o.used).map(([a, u]) => [a, { ...u.by }]))
  /** What the main agent runs on from its next turn. Codex keeps the last choice, so both sides are always named. */
  const now = (l: Level) => (l.up ? l.full : { ...l.full, ...l.small })
  const turns = new Map<string, string>(), cut = new Set<string>(), before = new Map<string, Map<string, Buffer | null>>(), names = new Map<string, string>(), held = new Set<string>(), steered = new Map<string, string[]>(), stopped = new Set<string>(), totals = new Map<string, any>()
  const refused = new Set<string>()
  /** What its safety check said no to, with the reason, and the last no in each running turn. */
  const blocked = new Map<string, string>(), no = new Map<string, string>()
  /** Finished steps whose file changes vain is still writing down. */
  const noting = new Map<string, Set<Promise<void>>>()
  /** The newest turn of each thread, also after it has ended. */
  const newest = new Map<string, string>()
  /** What each subagent runs on, where Codex says so. It may differ from the main agent's model. */
  const models = new Map<string, string>()
  const steps = new Map<string, Step>(), files = new Map<string, { path: string; kind: { type: string; move_path?: string | null }; diff: string }[]>()
  const agentOf = (thread: string) => (thread === main ? 'main' : thread)
  const threadOf = (agent: string) => (agent === 'main' ? main : agent)
  const known = (id: string, name?: string) => { if (id === 'main' || (names.has(id) && !name)) return; names.set(id, name ?? 'Subagent'); host.agent(id, names.get(id)!, 'main') }
  const limit = o.trimOver > 0 ? Math.ceil(o.trimOver / 4) : 0

  const rpc = new Rpc(o.program, { ...o.env, ...(o.key ? { VAIN_CODEX_KEY: o.key } : {}) }, o.dir, [trust(o.trust, o.root, o.dir)], {
    note: (m, p) => { if (!stopping) note(m, p) }, ask,
    exit: (code, signal, err) => finish({ code, signal, stderr: err ?? rpc.stderr }),
  })
  if (rpc.child.pid) host.pid(rpc.child.pid)
  const finish = (e: { code?: number | null; signal?: string | null; stderr: string; reported?: { kind?: string; message: string; status?: number } }) => { if (ended || stopping) return; ended = true; host.ended(e) }

  const config: Record<string, unknown> = {
    ...(o.bare ? { web_search: 'disabled', project_doc_max_bytes: 0, 'skills.include_instructions': false, include_permissions_instructions: false, include_apps_instructions: false, include_collaboration_mode_instructions: false, include_environment_context: false, ...Object.fromEntries(['multi_agent', 'multi_agent_v2', 'apps', 'goals', 'image_generation', 'shell_tool', 'code_mode_host'].map((f) => [`features.${f}`, false])) } : {}),
    ...(limit ? { tool_output_token_limit: limit } : {}),
    ...Object.fromEntries(o.kit.filter((k) => k.kind === 'mcp' && !k.on).map((k) => { const from = /^mcp:(.+@.+)\/[^/]*$/.exec(k.id)?.[1]; return [`${from ? `plugins.${key(from)}.` : ''}mcp_servers.${key(k.name)}.enabled`, false] })),
    'skills.config': o.kit.filter((k) => k.kind === 'skill' && !k.on && o.servers[k.id]).flatMap((k) => { const at = String(o.servers[k.id]); return [...new Set([at, inCopy(at, o.root, o.dir)])].map((path) => ({ path, enabled: false })) }),
    ...(o.key ? { 'model_providers.vain': { name: 'OpenAI', base_url: o.env.OPENAI_BASE_URL || 'https://api.openai.com/v1', env_key: 'VAIN_CODEX_KEY', wire_api: 'responses' } } : {}),
  }
  const ready = (async () => {
    await rpc.hello()
    // Codex otherwise lets its own reviewer decide for many accounts, so each call names who decides.
    const base = { cwd: o.dir, ...rules(), sandbox: 'workspace-write', config, ...(level?.full.model || o.model ? { model: level?.full.model ?? o.model } : {}), ...(o.key ? { modelProvider: 'vain' } : {}), ...(o.bare ? { baseInstructions: o.bare, environments: [], ephemeral: true } : {}) }
    const r = o.resume ? await rpc.call('thread/resume', { threadId: o.resume, ...base }) : await rpc.call('thread/start', base)
    main = r.thread.id; model = r.model ?? model
    if (mode === 'auto' && r.approvalsReviewer !== 'auto_review') { mode = 'ask'; host.approvals('ask', 'Codex does not offer its safety check here, so vain asks you instead.') }
    if (o.step && !level) {
      const small = o.step.start ?? smaller('codex', model)
      // Not every plan has every model.
      const offered = small?.model ? await rpc.call('model/list', { limit: 200 }).then((x) => x.data.some((m: any) => m.model === small.model || m.id === small.model), () => false) : true
      if (small && offered) { level = { small, full: { model, ...(r.reasoningEffort ? { effort: r.reasoningEffort } : {}) }, up: false }; host.level(level) }
    }
    host.native(main)
  })()
  ready.catch((e: Error) => setTimeout(() => finish({ stderr: rpc.stderr, reported: { message: e.message } }), 300))

  async function begin(agent: string, words: string) {
    await ready
    stopped.delete(agent)
    host.state(agent, 'work', 'Thinking')
    const id = threadOf(agent), t = turns.get(id)
    if (t) { try { await rpc.call('turn/steer', { threadId: id, input: text(words), expectedTurnId: t }); steered.set(agent, [...(steered.get(agent) ?? []), words]); return } catch { /* the turn just ended, so start a new one */ } }
    newest.delete(id) // A turn that is still writing down its edits must not report the end of this one.
    const r = await rpc.call('turn/start', { threadId: id, input: text(words), ...rules(), ...(agent === 'main' && level ? now(level) : {}) })
    if (agent === 'main' && level) model = now(level).model ?? model
    turns.set(id, r.turn.id)
    if (agent === 'main') host.received(words)
  }
  const go = (agent: string, words: string) => { begin(agent, words).catch((e: Error) => { if (!ended && !stopping) { if (agent === 'main') finish({ stderr: rpc.stderr, reported: { message: e.message } }); else host.state(agent, 'failed', oneLine(e.message, 160)) } }) }
  const interrupt = async (thread: string) => { const t = turns.get(thread); if (t) await rpc.call('turn/interrupt', { threadId: thread, turnId: t }, 10_000).catch(() => {}) }

  /** The content of a file right now, or null. Read at once, because Codex does not wait for vain. */
  const peek = (f: string): Buffer | null => { try { return fs.readFileSync(f) } catch { return null } }

  const nameOf = (i: any) => oneLine(String(i.agentPath ?? '').split('/').at(-1)!.replaceAll('_', ' ') || 'Subagent', 60)
  function show(p: any): { verb: string; text: string; cat: 'files' | 'out' | 'chat' } | undefined {
    const i = p.item
    switch (i.type) {
      case 'commandExecution': return { verb: 'Ran', text: reveal(unwrap(i.command)), cat: 'out' }
      case 'fileChange': return { verb: i.changes.every((c: any) => c.kind.type === 'add') ? 'Wrote' : 'Edited', text: i.changes.map((c: any) => path.relative(o.dir, path.resolve(o.dir, c.path))).join(', '), cat: 'files' }
      case 'mcpToolCall': return { verb: `Used ${i.server}`, text: i.tool, cat: 'out' }
      case 'webSearch': return { verb: 'Searched the web for', text: i.query ?? '', cat: 'out' }
      case 'collabAgentToolCall': return i.tool === 'spawnAgent' ? { verb: 'Started subagent', text: oneLine(i.prompt ?? '', 80), cat: 'chat' } : undefined
      // Newer models start subagents this way. The agent's path ends with the name the main agent gave it.
      case 'subAgentActivity': return i.kind === 'started' ? { verb: 'Started subagent', text: nameOf(i), cat: 'chat' } : undefined
    }
    return undefined
  }

  function note(m: string, p: any) {
    if (m === 'thread/started') { const t = p.thread; if (main && t.id !== main && t.parentThreadId) { if (t.model) models.set(t.id, t.model); known(t.id, t.agentNickname ?? t.name ?? undefined) } return }
    if (m === 'account/rateLimits/updated') { limits(p.rateLimits, host); return }
    if (!p?.threadId || !main) return
    const agent = agentOf(p.threadId)
    if (agent !== 'main') known(agent)
    if (m === 'item/autoApprovalReview/started') host.now(agent, 'Its safety check looks at this step')
    else if (m === 'item/autoApprovalReview/completed') {
      if (p.review.status === 'approved') { no.delete(p.threadId); return }
      const why = oneLine(p.review.rationale ?? (p.review.status === 'timedOut' ? 'The safety check took too long' : 'The safety check gave no answer'), 400)
      no.set(p.threadId, why)
      if (p.targetItemId) blocked.set(p.targetItemId, why)
      else host.item(agent, { id: `blocked-${p.reviewId}`, kind: 'note', text: `Codex's safety check blocked ${p.action?.type === 'networkAccess' ? `a connection to ${reveal(oneLine(String(p.action.host), 200))}` : 'a step'}: ${why}`, cat: 'chat', end: Date.now() })
    } else if (m === 'turn/started') { no.delete(p.threadId); turns.set(p.threadId, p.turn.id); newest.set(p.threadId, p.turn.id); stopped.delete(agent); if (held.has(agent)) { cut.add(agent); void interrupt(p.threadId) } else { host.state(agent, 'work', 'Thinking'); host.now(agent, 'Thinking') } }
    else if (m === 'item/started') {
      const d = show(p), i = p.item
      if (!d) return
      if (i.type === 'subAgentActivity' && (names.get(i.agentThreadId) ?? 'Subagent') === 'Subagent') known(i.agentThreadId, nameOf(i))
      const step: Step = { agent, id: i.id, tool: i.type, command: i.type === 'commandExecution' ? unwrap(i.command) : undefined, key: i.type === 'commandExecution' ? unwrap(i.command) : `${d.verb} ${d.text}` }
      steps.set(i.id, step)
      if (i.type === 'fileChange') { files.set(i.id, i.changes); before.set(i.id, new Map(i.changes.map((c: any) => [c.path, peek(path.resolve(o.dir, c.path))]))) }
      host.item(agent, { id: i.id, kind: 'tool', ...d })
    } else if (m === 'item/completed') {
      const all = noting.get(agent) ?? new Set(), one = completed(agent, p).finally(() => all.delete(one))
      noting.set(agent, all.add(one))
    }
    else if (m === 'thread/tokenUsage/updated') {
      const last = p.tokenUsage.last, t = p.tokenUsage.total
      const cut = (u: any) => ({ input: Math.max(0, u.inputTokens - u.cachedInputTokens - (u.cacheWriteInputTokens ?? 0)), cacheWrite: u.cacheWriteInputTokens ?? 0, cacheRead: u.cachedInputTokens, output: u.outputTokens })
      // A resumed conversation goes on from its old total, and Codex may report that total again before anything new.
      const all = cut(t), u = o.resume ? o.used[agent] : undefined, was = totals.get(agent) ?? (u && all.output >= u.output ? u : undefined), old = was ?? { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
      totals.set(agent, all)
      const delta = was || !o.resume ? { input: all.input - old.input, cacheWrite: all.cacheWrite - old.cacheWrite, cacheRead: all.cacheRead - old.cacheRead, output: all.output - old.output } : cut(last)
      const ran = models.get(agent) ?? model, mine = { ...by.get(agent) }; mine[ran] = add(mine[ran], delta); by.set(agent, mine)
      host.usage(agent, { context: last.inputTokens, window: p.tokenUsage.modelContextWindow ?? undefined, ...all, by: mine }, delta, ran)
    } else if (m === 'error' && p.willRetry) host.now(agent, `Waiting to try again. ${oneLine(p.error.message, 120)}`)
    else if (m === 'turn/completed') {
      turns.delete(p.threadId)
      host.unask(agent)
      if (p.turn.status === 'completed') cut.delete(agent)
      // The turn is over only when its edits are written down, or Undo would miss them. By then a newer turn may have begun, or the person may have stopped it.
      const left = noting.get(agent), quiet = held.has(agent)
      if (left?.size) void Promise.allSettled(left).then((done) => {
        for (const d of done) if (d.status === 'rejected') console.error('Writing down an edit failed', d.reason)
        if (!stopping && !turns.has(p.threadId) && newest.get(p.threadId) === p.turn.id && !stopped.has(agent)) over(agent, p.turn, quiet)
      })
      else over(agent, p.turn, quiet)
    }
  }
  function over(agent: string, turn: any, quiet: boolean) {
    if (turn.status === 'completed') host.state(agent, 'done', 'Finished')
    else if (turn.status === 'failed') {
      const e = turn.error, reported = { message: e?.message ?? 'The turn failed', ...kindOf(e?.codexErrorInfo) }
      if (agent === 'main') finish({ stderr: '', reported }); else host.state(agent, 'failed', oneLine(reported.message, 160))
    } else if (!quiet) {
      // Codex ends the turn by itself after several blocked steps in a row.
      const why = stopped.has(agent) ? undefined : no.get(threadOf(agent))
      if (why && agent === 'main') finish({ stderr: '', reported: { kind: 'blocked', message: why } })
      else host.state(agent, 'stopped', why ? 'Stopped after its safety check blocked several steps' : 'Stopped')
    }
  }

  async function completed(agent: string, p: any) {
    if (p.item.type === 'userMessage') {
      // Only now has the turn taken in what was sent while it ran.
      const said = (p.item.content ?? []).map((c: any) => c.text ?? '').join('\n'), left = (steered.get(agent) ?? []).filter((w) => !said.includes(w))
      steered.set(agent, left)
      if (agent === 'main') host.received(said)
      return
    }
    const i = p.item, step = steps.get(i.id), early = before.get(i.id)
    steps.delete(i.id); before.delete(i.id)
    if (i.type === 'agentMessage') { if (i.text.trim()) host.item(agent, { id: i.id, kind: 'say', text: plain(i.text), cat: 'chat', sent: estimate(i.text), end: Date.now() }); return }
    if (i.type === 'contextCompaction') { host.item(agent, { id: i.id, kind: 'note', text: 'Codex summarized the conversation to make room', cat: 'chat', end: Date.now() }); return }
    if (i.type === 'collabAgentToolCall' && i.tool === 'spawnAgent') for (const t of i.receiverThreadIds ?? []) { if (i.model) models.set(t, i.model); if (names.get(t) === undefined || names.get(t) === 'Subagent') known(t, oneLine(i.prompt ?? 'Subagent', 60)) }
    if (step && i.type === 'collabAgentToolCall' && i.receiverThreadIds?.length) host.itemDone(agent, i.id, { agents: i.receiverThreadIds })
    if (i.agentThreadId && i.model) models.set(i.agentThreadId, i.model)
    if (!step) return
    if (i.type === 'subAgentActivity') { host.itemDone(agent, i.id, { ok: true, agents: [i.agentThreadId] }); return }
    const ok = i.status === 'completed' && !(typeof i.exitCode === 'number' && i.exitCode !== 0)
    const why = blocked.get(i.id)
    if (why !== undefined) { blocked.delete(i.id); host.itemDone(agent, i.id, { ok: false, blocked: true, detail: why }); return }
    if (i.status === 'declined') { host.itemDone(agent, i.id, refused.delete(i.id) ? { ok: false, refused: true } : { ok: false, unrun: true, res: 'Stopped before it ran' }); return }
    if (i.type === 'fileChange' && i.status === 'completed') for (const c of i.changes) {
      const file = path.relative(o.dir, path.resolve(o.dir, c.path))
      if (file.startsWith('..')) continue
      const to = c.kind.move_path ? path.relative(o.dir, path.resolve(o.dir, c.kind.move_path)) : file
      const after = await hashFile(o.dir, to)
      let was: string | null = null
      if (c.kind.type === 'update') was = (await beforeDiff(o.dir, to, c.diff).catch(() => null)) ?? 'unknown'
      else if (c.kind.type === 'delete') was = (await git(o.dir, ['hash-object', '-w', '--stdin', '--no-filters'], { input: c.diff })).trim()
      else {
        // Codex calls a file new even when it replaces one.
        const was0 = early?.get(c.path) ?? null, now = peek(path.resolve(o.dir, to))
        was = was0 === null ? null : !now?.equals(was0) ? (await git(o.dir, ['hash-object', '-w', '--stdin', '--no-filters'], { input: was0 })).trim() : await host.had(to)
      }
      if (to !== file) { host.edited(agent, file, was, null); host.edited(agent, to, null, after) } else host.edited(agent, file, was, after)
    }
    const output = i.type === 'commandExecution' ? plain(i.aggregatedOutput ?? '') : i.type === 'mcpToolCall' ? JSON.stringify(i.result ?? i.error ?? '') : ''
    await host.after(step, { ok, output, sent: limit && estimate(output) > limit ? output.slice(0, limit * 2) + '\n[…]\n' + output.slice(-limit * 2) : output })
  }

  /** Codex takes no words with a refusal, so they go into the same turn, ahead of it. */
  async function decide(agent: string, a: Answer, item: string) {
    if (a.allow) return { decision: a.always ? 'acceptForSession' : 'accept' }
    if (!a.person) return { decision: 'decline' }
    refused.add(item)
    if (a.text?.trim()) await begin(agent, `I refused that step. ${a.text.trim()}`).catch(() => {})
    return { decision: 'decline' }
  }

  async function ask(m: string, p: any): Promise<unknown> {
    const agent = p?.threadId ? agentOf(p.threadId) : 'main'
    if (stopping || held.has(agent)) return m.endsWith('requestApproval') ? { decision: 'cancel' } : Promise.reject(new Error('stopped'))
    if (m === 'item/commandExecution/requestApproval') {
      const cwd = typeof p.cwd === 'string' ? p.cwd : undefined, away = cwd !== undefined && !inside(o.dir, cwd), net = p.networkApprovalContext, extra = p.additionalPermissions
      const reason = [
        cwd !== undefined && path.resolve(cwd) !== path.resolve(o.dir) ? `Runs in ${reveal(cwd)}${away ? ', outside the session folder' : ''}.` : '',
        net ? `Wants to reach ${reveal([net.protocol, net.host].filter(Boolean).join('://'))}.` : '',
        extra ? `Wants more access: ${reveal(oneLine(JSON.stringify(extra), 600))}` : '', p.reason ?? '',
      ].filter(Boolean).join(' ')
      const a = await host.ask({ agent, kind: 'command', title: away ? 'Run this command outside the session folder?' : net && !p.command ? 'Allow this network access?' : 'Run this command?', body: reveal(unwrap(p.command ?? '')) || reason, reason: reason || undefined, risky: away || !!extra, canAlways: !away && !extra && (!p.availableDecisions || p.availableDecisions.includes('acceptForSession')) })
      return decide(agent, a, p.itemId)
    }
    if (m === 'item/fileChange/requestApproval') {
      const list = files.get(p.itemId) ?? []
      if (list.length && !p.grantRoot && list.every((c) => own(o.dir, c.path) && (!c.kind.move_path || own(o.dir, c.kind.move_path)))) return { decision: 'accept' }
      const out = !list.length || p.grantRoot || list.some((c) => !inside(o.dir, c.path) || (c.kind.move_path && !inside(o.dir, c.kind.move_path)))
      const a = await host.ask({ agent, kind: 'tool', title: out ? 'Change files outside the session folder?' : 'Change settings that programs obey?', body: list.map((c) => reveal(c.kind.move_path ? `${c.path}\nmoved to ${c.kind.move_path}` : c.path)).join('\n') || p.grantRoot || '', reason: p.reason ?? undefined, canAlways: true })
      return decide(agent, a, p.itemId)
    }
    if (m === 'item/tool/requestUserInput') {
      const questions = p.questions.map((q: any): Question => ({ question: q.question, header: q.header, options: (q.options ?? []).map((x: any) => ({ label: x.label, description: x.description })) }))
      const a = await host.ask({ agent, kind: 'question', title: questions[0]?.question ?? 'The agent has a question', body: '', questions, canAlways: false })
      return { answers: Object.fromEntries(p.questions.map((q: any) => [q.id, { answers: a.allow ? [a.answers?.[q.question] ?? ''] : [] }])) }
    }
    host.item(agent, { id: `declined-${p?.itemId ?? Date.now()}`, kind: 'note', text: `Vain declined a request it does not support (${m}). Codex was told and can go on.`, cat: 'chat', end: Date.now() })
    if (m === 'mcpServer/elicitation/request') return { action: 'decline', content: null, _meta: null }
    if (m === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
    throw new Error('Not supported by vain')
  }

  return {
    send: (t) => go('main', t),
    tell(agent, t) { go(agent, t); return 'now' },
    approvals(to) {
      mode = to
      void ready.then(async () => {
        await rpc.call('thread/settings/update', { threadId: main, ...rules() })
        // The rest of a running turn keeps its rules, but who decides can change at once.
        for (const [threadId, turnId] of turns) await rpc.call('turn/settings/update', { threadId, turnId, approvalsReviewer: rules().approvalsReviewer }).catch(() => {})
      }).catch((e: Error) => { if (!stopping && !ended) console.error('switching the approvals of Codex failed', e) })
    },
    hold(agent) { held.add(agent); host.unask(agent); void ready.then(() => { const t = threadOf(agent); if (held.has(agent) && turns.has(t)) { cut.add(agent); void interrupt(t) } }).catch(() => {}) },
    release(agent, t) {
      if (!held.delete(agent)) return
      // An interrupted turn drops what it had not read yet, so say it again.
      if (cut.delete(agent) || t) { const again = steered.get(agent) ?? []; steered.delete(agent); go(agent, [...again, ...(t ? [t] : [])].join('\n\n') || 'Continue where you left off.') }
    },
    async stopAgent(agent) { held.delete(agent); cut.delete(agent); stopped.add(agent); await interrupt(threadOf(agent)); host.state(agent, 'stopped', 'Stopped by you') },
    async stop() { if (stopping) return true; stopping = true; return !rpc.child.pid || rpc.child.exitCode !== null || rpc.child.signalCode !== null || endTree(rpc.child.pid) },
  }
}

export function limits(r: any, host: Pick<Host, 'limits'>) {
  const w = r?.primary
  if (!w) return
  const m = w.windowDurationMins
  host.limits(m === 300 ? '5-hour limit' : m === 10_080 ? 'Weekly limit' : 'Plan limit', Math.round(w.usedPercent), w.resetsAt ? w.resetsAt * 1000 : undefined)
}
