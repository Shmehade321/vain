import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import type { CanUseTool, HookCallback, Options, PermissionUpdate, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { Counts, Question } from '../../shared/events.ts'
import { estimate, oneLine, plain, reveal } from '../../shared/format.ts'
import { add, merge, smaller, taken } from '../../shared/models.ts'
import { direct } from '../find.ts'
import { hashFile } from '../git.ts'
import { inside, own } from '../paths.ts'
import { endTree } from '../procs.ts'
import { sdk } from '../sdk.ts'
import { mayTrim, trim } from '../trim.ts'
import { instructions } from '../trust.ts'
import type { Host, Run, RunOptions, Step } from './types.ts'

/** Long enough that a person can take their time. A shorter limit would let a held agent go on by itself. */
const FOREVER = 2_000_000
const WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const REFUSED = 'The person refused this. Do not try it another way; continue without it or explain what you need.'
type Input = Record<string, unknown>
/** Claude Code adds the size of the context window to some names. */
const named = (m: string) => m.replace(/\[.*\]$/, '')
const NONE: Counts = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
const str = (v: unknown) => (typeof v === 'string' ? v : '')

export function describe(tool: string, i: Input, dir: string): { verb: string; text: string; cat: 'files' | 'out' | 'chat' } {
  const file = (p: unknown) => { const f = str(p); const r = path.relative(dir, f); return f && !r.startsWith('..') && !path.isAbsolute(r) ? r || '.' : f }
  switch (tool) {
    case 'Bash': case 'PowerShell': return { verb: 'Ran', text: str(i.command), cat: 'out' }
    case 'Read': return { verb: 'Read', text: file(i.file_path), cat: 'files' }
    case 'Edit': case 'MultiEdit': return { verb: 'Edited', text: file(i.file_path), cat: 'files' }
    case 'NotebookEdit': return { verb: 'Edited', text: file(i.notebook_path), cat: 'files' }
    case 'Write': return { verb: 'Wrote', text: file(i.file_path), cat: 'files' }
    case 'Grep': case 'Glob': return { verb: 'Searched for', text: str(i.pattern), cat: 'files' }
    case 'WebFetch': return { verb: 'Opened', text: str(i.url), cat: 'out' }
    case 'WebSearch': return { verb: 'Searched the web for', text: str(i.query), cat: 'out' }
    case 'Agent': case 'Task': return { verb: 'Started subagent', text: str(i.description), cat: 'chat' }
    case 'Skill': return { verb: 'Loaded skill', text: str(i.skill), cat: 'chat' }
    case 'AskUserQuestion': return { verb: 'Asked you', text: str(((i.questions as Input[] | undefined) ?? [])[0]?.question), cat: 'chat' }
    case 'ExitPlanMode': return { verb: 'Showed you its plan', text: '', cat: 'chat' }
    case 'TodoWrite': return { verb: 'Updated its plan', text: '', cat: 'chat' }
  }
  const m = /^mcp__(.+?)__(.+)$/.exec(tool)
  return m ? { verb: `Used ${m[1]}`, text: m[2]!, cat: 'out' } : { verb: 'Used', text: tool, cat: 'out' }
}

function textOf(r: unknown): string {
  if (typeof r === 'string') return r
  if (Array.isArray(r)) return r.map((x) => (x && typeof x === 'object' && 'text' in x ? str(x.text) : typeof x === 'string' ? x : '')).filter(Boolean).join('\n')
  if (r && typeof r === 'object') {
    const o = r as Input
    if ('stdout' in o) return [str(o.stdout), str(o.stderr)].filter(Boolean).join('\n')
    if (o.file && typeof o.file === 'object') return str((o.file as Input).content)
    if (o.content !== undefined) return textOf(o.content)
    return JSON.stringify(r)
  }
  return r === undefined || r === null ? '' : String(r)
}

/** Makes sure that the API key pays. A token of a plan is left out, and a saved key goes before what the environment has. */
export function billed(env: Record<string, string>, key?: string): Record<string, string> {
  const { CLAUDE_CODE_OAUTH_TOKEN: _, ...rest } = env
  if (!key) return rest
  const { ANTHROPIC_AUTH_TOKEN: __, CLAUDE_CODE_USE_BEDROCK: ___, CLAUDE_CODE_USE_VERTEX: ____, CLAUDE_CODE_USE_FOUNDRY: _____, ...own } = rest
  return { ...own, ANTHROPIC_API_KEY: key }
}

type About = Awaited<ReturnType<Query['getContextUsage']>>
/** Every skill Claude Code has, its own included. */
export const claudeSkills = (program: string, env: Record<string, string>, cwd: string, trust: boolean) => about(program, env, cwd, trust, (u) => {
  if (!u.skills) throw new Error('Claude Code did not name its skills')
  return u.skills.skillFrontmatter.map((x) => x.name)
})
/** The model Claude Code would use: what `model` stands for, or the person's own choice or its default when nothing is named. */
export const claudeModel = (program: string, env: Record<string, string>, cwd: string, trust: boolean, root: string, model?: string) => about(program, env, cwd, trust, (u) => u.model, { projectConfigRoot: root, ...(model ? { model } : {}) })
/** Starts Claude Code only to ask it about itself. Nothing is sent to a model. */
async function about<T>(program: string, env: Record<string, string>, cwd: string, trust: boolean, read: (u: About) => T, more: Options = {}): Promise<T> {
  const d = direct(program, env)
  let child: ChildProcess | undefined, end = () => {}, late: NodeJS.Timeout | undefined
  const q = sdk().query({
    prompt: (async function* (): AsyncGenerator<SDKUserMessage> { await new Promise<void>((r) => { end = r }) })(),
    options: {
      cwd, env, ...more, pathToClaudeCodeExecutable: program, executable: 'node', settingSources: trust ? ['user', 'project', 'local'] : ['user'], settings: { disableAllHooks: true }, settingsDelivery: 'initialize', mcpServers: {}, strictMcpConfig: true,
      spawnClaudeCodeProcess: (s) => { child = spawn(d.cmd, [...d.args, ...(s.args[0] === program ? s.args.slice(1) : s.args)], { cwd: s.cwd, env: s.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); child.on('error', () => {}); return child as unknown as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>> },
    },
  })
  try {
    const u = await Promise.race([q.getContextUsage(), new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('Claude Code did not answer in 15 seconds')), 15_000) })])
    return read(u)
  } finally {
    clearTimeout(late); end()
    if (child?.pid && child.exitCode === null && child.signalCode === null) await endTree(child.pid)
  }
}

export function startClaude(o: RunOptions, host: Host): Run {
  let auto = o.approvals === 'auto', want: 'ask' | 'auto' = auto ? 'auto' : 'ask'
  const names = new Map<string, string>(), byTool = new Map<string, string>(), working = new Set<string>(['main'])
  const open = new Map<string, { agent: string; step: Step }>()
  const gates = new Map<string, { wait: Promise<void>; open: () => void }>(), notes = new Map<string, string[]>()
  const seen = new Set<string>(), totals = new Map<string, Counts>(Object.entries(o.used).map(([k, u]) => [k, { input: u.input, cacheWrite: u.cacheWrite, cacheRead: u.cacheRead, output: u.output }]))
  // An earlier program may have been ended before it gave its own count. Its last steps are in `since`.
  const was = o.used.main?.exactBy ? merge(o.used.main.exactBy, o.used.main.since) : { '': Object.values(o.used).reduce((n, u) => add(n, u), NONE) }
  /** What Claude Code's count may hold already: this conversation's part, without and with the steps after the last count. Earlier conversations are never in it. */
  const last = o.used.main, mine = o.resume ? (last?.own?.by ?? last?.exactBy) : {}, cost = o.resume ? (last?.own?.cost ?? last?.cost ?? 0) : 0
  const held = o.resume ? [mine ?? {}, mine ? merge(mine, last?.since) : was] : []
  let ours = { by: held[1] ?? {}, cost }
  let since: Record<string, Counts> = {}, counted = was, level = o.step?.level
  if (o.step && !level) { const own = o.model ?? o.usual, small = o.step.start ?? smaller('claude', o.usual ?? o.model ?? ''); if (small) { level = { small, full: own ? { model: own } : {}, up: false }; host.level(level) } }
  const small = level && !level.up ? level.small : {}, model = small.model ?? (level?.up ? level.full.model : undefined) ?? o.model // A continued conversation stays on its last model unless one is named.
  const stopped = new Set<string>(), told = new Set<string>()
  const contexts = new Map<string, number>(), bare: string[] = []
  let window: number | undefined, stopping = false, ended = false, asked = false, waiting = true, child: ChildProcess | undefined, stderr = ''
  let first = true, blank: NodeJS.Timeout | undefined
  let problem: { kind: string; message: string } | undefined

  // Messages for the main agent, delivered whenever it is ready for one.
  const queue: SDKUserMessage[] = []
  let wake = () => {}, closed = false
  async function* input(): AsyncGenerator<SDKUserMessage> { for (;;) { while (queue.length) yield queue.shift()!; if (closed) return; await new Promise<void>((r) => { wake = r }) } }
  const send = (text: string, person = true) => { waiting = true; problem = undefined; queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, ...(person ? { origin: { kind: 'human' } } : {}) }); busy('main', 'Thinking'); wake() }

  const agentOf = (x: { agent_id?: string }) => x.agent_id ?? 'main'
  function known(id: string, name?: string, parent = 'main') {
    if (id === 'main') return
    if (!names.has(id) || (name && names.get(id) !== name)) { names.set(id, name ?? 'Subagent'); working.add(id); host.agent(id, names.get(id)!, parent) }
  }
  function busy(agent: string, now?: string) { if (stopped.has(agent) && agent !== 'main') return; if (!working.has(agent)) { working.add(agent); host.state(agent, 'work', now) } else if (now) host.now(agent, now) }

  const gate = async (agent: string, signal: AbortSignal) => {
    const g = gates.get(agent)
    if (!g) return
    let cut = false
    await Promise.race([g.wait, new Promise<void>((r) => signal.addEventListener('abort', () => { cut = true; r() }, { once: true }))])
    if (cut && !stopping && !stopped.has(agent)) { gates.delete(agent); host.lostHold(agent) }
  }
  const context = (agent: string) => { const n = notes.get(agent); notes.delete(agent); return n?.length ? `The person you are working for sent this message. It takes priority over your current plan:\n\n${n.join('\n\n')}` : undefined }

  const refused = new Set<string>(), blocked = new Set<string>(), /** Said yes to already, so there is no second question. */ agreed = new Set<string>()
  const before = new Map<string, { path: string; hash: string | null }>()
  const step = (agent: string, id: string, tool: string, i: Input): Step => ({
    agent, id, tool,
    command: tool === 'Bash' || tool === 'PowerShell' ? str(i.command) : undefined,
    writes: WRITES.has(tool) ? path.resolve(o.dir, str(i.file_path) || str(i.notebook_path)) : undefined,
    reads: tool === 'Read' ? str(i.file_path) : undefined,
    key: str(i.command) || `${tool} ${JSON.stringify(i).slice(0, 2_000)}`,
  })

  /** The program itself cannot turn off a skill of a plugin, and a subagent does not follow the list. */
  const skills = o.kit.filter((k) => k.kind === 'skill'), left = new Set(skills.filter((k) => !k.on).map((k) => k.name))
  const pre: HookCallback = async (x, _id, { signal }) => {
    if (x.hook_event_name !== 'PreToolUse') return {}
    const agent = agentOf(x), i = (x.tool_input ?? {}) as Input
    if (stopped.has(agent) && agent !== 'main') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'The person stopped this subagent. Do not go on.' } }
    known(agent)
    const s = step(agent, x.tool_use_id, x.tool_name, i), d = describe(x.tool_name, i, o.dir)
    busy(agent)
    host.item(agent, { id: s.id, kind: 'tool', ...d, text: reveal(d.text) })
    open.set(s.id, { agent, step: s })
    const skill = x.tool_name === 'Skill' ? str(i.skill).replace(/^\//, '') : ''
    if (skill && left.has(skill)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'The person left this skill out of the session. Go on without it.' } }
    const v = await host.before(s)
    await gate(agent, signal)
    if (v.person) refused.add(s.id)
    if (v.deny !== undefined) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: v.deny } }
    if (s.writes) before.set(s.id, { path: s.writes, hash: await hashFile(o.dir, s.writes) })
    const additionalContext = context(agent)
    let free = v.allow || (!!s.writes && own(o.dir, s.writes))
    // Files that programs obey stay with the person. In auto mode Claude Code would leave them to its safety check, so vain asks here.
    if (auto && !free && s.writes && inside(o.dir, s.writes)) {
      const a = await host.ask({ agent, kind: 'tool', title: 'Change settings that programs obey?', body: reveal(d.text), canAlways: false })
      if (!a.allow) { if (a.person) refused.add(s.id); return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: a.text || REFUSED } } }
      free = true; agreed.add(s.id)
    }
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', ...(free ? { permissionDecision: 'allow' as const } : {}), ...(additionalContext ? { additionalContext } : {}) } }
  }

  const post: HookCallback = async (x, _id, { signal }) => {
    if (x.hook_event_name !== 'PostToolUse' && x.hook_event_name !== 'PostToolUseFailure') return {}
    const agent = agentOf(x), id = x.tool_use_id, ok = x.hook_event_name === 'PostToolUse'
    const s = open.get(id)?.step ?? step(agent, id, x.tool_name, (x.tool_input ?? {}) as Input)
    open.delete(id)
    if (x.hook_event_name === 'PostToolUseFailure' && x.is_interrupt) { host.itemDone(agent, id, { ok: false, res: 'Stopped' }); return {} }
    const b = before.get(id)
    if (b) { before.delete(id); const after = await hashFile(o.dir, b.path); if (after !== b.hash) host.edited(agent, path.relative(o.dir, b.path), b.hash, after) }
    let updated: unknown
    const raw = x.hook_event_name === 'PostToolUse' ? textOf(x.tool_response) : x.error
    let output = raw
    if (x.hook_event_name === 'PostToolUse') {
      const r = x.tool_response as Input | undefined
      if (s.command && r && str(r.backgroundTaskId)) host.bg({ id: str(r.backgroundTaskId), command: s.command, log: str(r.backgroundOutputPath) || undefined, state: 'running' })
      if (s.command && mayTrim(s.command) && r && 'stdout' in r && o.trimOver > 0) {
        const file = path.join(o.outputs, `${id}.txt`)
        const [a, c] = await Promise.all([trim(str(r.stdout), o.trimOver, file), trim(str(r.stderr), o.trimOver, file)])
        if (a.trimmed || c.trimmed) { updated = { ...r, stdout: a.text, stderr: c.text }; output = textOf(updated) }
      }
    }
    await host.after(s, { ok, output: raw, sent: output })
    await gate(agent, signal)
    const additionalContext = context(agent)
    if (!ok) return additionalContext ? { hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext } } : {}
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', ...(updated ? { updatedToolOutput: updated } : {}), ...(additionalContext ? { additionalContext } : {}) } }
  }

  const canUseTool: CanUseTool = async (tool, i, c) => {
    const agent = c.agentID ?? 'main', d = describe(tool, i, o.dir)
    if (agreed.delete(c.toolUseID)) return { behavior: 'allow', updatedInput: i }
    if (tool === 'AskUserQuestion') {
      const questions = (Array.isArray(i.questions) ? i.questions : []).map((q: Input): Question => ({ question: str(q.question), header: str(q.header), multi: q.multiSelect === true, options: (Array.isArray(q.options) ? q.options : []).map((p: Input) => ({ label: str(p.label), description: str(p.description) })) }))
      const a = await host.ask({ agent, kind: 'question', title: questions[0]?.question ?? 'The agent has a question', body: '', questions, canAlways: false })
      return a.allow ? { behavior: 'allow', updatedInput: { ...i, answers: a.answers ?? {} } } : { behavior: 'deny', message: a.text || 'The person did not answer. Use your best judgment.' }
    }
    if (tool === 'ExitPlanMode') {
      const a = await host.ask({ agent, kind: 'plan', title: 'Approve this plan?', body: str(i.plan), canAlways: false })
      if (!a.allow && a.person) refused.add(c.toolUseID)
      return a.allow ? { behavior: 'allow', updatedInput: i } : { behavior: 'deny', message: a.text || 'The person wants to change the plan. Ask what to change.' }
    }
    const command = tool === 'Bash' || tool === 'PowerShell'
    const suggestions = c.suppressAlwaysAllowRule ? [] : (c.suggestions ?? [])
    const a = await host.ask({
      agent, kind: command ? 'command' : 'tool', title: command ? 'Run this command?' : (c.title ?? `Allow "${d.verb} ${oneLine(d.text, 80)}"?`),
      body: reveal(command ? str(i.command) : JSON.stringify(i, null, 2)), reason: c.blockedPath && !inside(o.dir, path.resolve(o.dir, c.blockedPath)) ? `It reaches outside the session folder: ${c.blockedPath}` : c.autoModeUnchecked ? 'Its safety check did not run for this step, so you decide.' : (auto && c.decisionReason) || str(i.description) || c.description,
      canAlways: suggestions.length > 0, risky: c.defaultToNo,
    })
    if (!a.allow && a.person) refused.add(c.toolUseID)
    if (!a.allow) return { behavior: 'deny', message: a.text || REFUSED }
    return { behavior: 'allow', updatedInput: i, ...(a.always ? { updatedPermissions: suggestions.map((u): PermissionUpdate => ({ ...u, destination: 'session' })) } : {}) }
  }

  const off = Object.fromEntries([...left].map((n) => [n, 'off' as const]))
  const d = direct(o.program, o.env), written = o.trust ? '' : instructions(o.root)
  const options: Options = {
    cwd: o.dir, env: { ...billed(o.env, o.key), CLAUDE_AGENT_SDK_CLIENT_APP: 'vain' },
    pathToClaudeCodeExecutable: o.program, executable: 'node',
    ...(model ? { model } : {}), ...(small.effort ? { effort: small.effort as Options['effort'] } : {}), ...(o.resume ? { resume: o.resume } : {}),
    systemPrompt: o.bare ?? { type: 'preset', preset: 'claude_code', ...(written ? { append: `The repository's own instructions (CLAUDE.md):\n\n${written}` } : {}) },
    ...(o.bare ? { tools: [], persistSession: false } : {}),
    settingSources: o.trust ? ['user', 'project', 'local'] : ['user'], projectConfigRoot: o.root,
    additionalDirectories: [o.outputs], permissionMode: auto ? 'auto' : 'default', askWhenAutoModeCannotCheck: true, canUseTool,
    ...(o.others ? { skills: [...skills.filter((k) => k.on).map((k) => k.name), ...o.others] } : {}),
    settings: { skillOverrides: off, ...(o.bare ? { disableBundledSkills: true } : {}) }, settingsDelivery: 'initialize',
    mcpServers: Object.fromEntries(o.kit.filter((k) => k.kind === 'mcp' && k.on && o.servers[k.id]).map((k) => [k.name, o.servers[k.id]])) as Options['mcpServers'], strictMcpConfig: true, mcpServersDelivery: 'initialize',
    ...(o.approvals === 'sandbox' ? { sandbox: { enabled: true, autoAllowBashIfSandboxed: true, failIfUnavailable: true } } : {}),
    perTaskStopAffordance: true, forwardSubagentText: true,
    hooks: {
      PreToolUse: [{ hooks: [pre], timeout: FOREVER, onFailure: 'block' }],
      PostToolUse: [{ hooks: [post], timeout: FOREVER }], PostToolUseFailure: [{ hooks: [post], timeout: FOREVER }],
    },
    spawnClaudeCodeProcess: (s) => {
      const args = s.args[0] === o.program ? s.args.slice(1) : s.args
      child = spawn(d.cmd, [...d.args, ...args], { cwd: s.cwd, env: s.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      child.stderr!.on('data', (b: Buffer) => { stderr = (stderr + b.toString('utf8')).slice(-20_000) })
      if (child.pid) host.pid(child.pid)
      child.on('error', (e) => finish({ code: null, signal: null, stderr: e.message }))
      child.on('close', (code, signal) => finish({ code, signal, stderr }))
      return child as unknown as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>>
    },
  }
  const finish = (e: { code?: number | null; signal?: string | null; stderr: string }) => { if (ended || stopping) return; ended = true; closed = true; wake(); for (const g of gates.values()) g.open(); host.ended({ ...e, reported: problem }) }

  const q: Query = sdk().query({ prompt: input(), options })
  const manual = () => { if (!auto) return; auto = false; host.approvals('ask', 'Claude Code does not offer its safety check for this model or account, so vain asks you instead.') }

  function assistant(m: Extract<SDKMessage, { type: 'assistant' }>) {
    const agent = m.parent_tool_use_id ? byTool.get(m.parent_tool_use_id) : 'main'
    if (!agent) return
    if (m.error) problem = { kind: m.error, message: textOf(m.message.content) }
    busy(agent)
    const u = m.message.usage, t = totals.get(agent) ?? { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
    const delta = { input: 0, cacheWrite: 0, cacheRead: 0, output: estimate(m.message.content.map((c) => (c.type === 'text' ? c.text : c.type === 'thinking' ? c.thinking : c.type === 'tool_use' ? JSON.stringify(c.input) : '')).join('')) }
    if (!seen.has(m.message.id)) { seen.add(m.message.id); delta.input = u.input_tokens; delta.cacheWrite = u.cache_creation_input_tokens ?? 0; delta.cacheRead = u.cache_read_input_tokens ?? 0 }
    const next = { input: t.input + delta.input, cacheWrite: t.cacheWrite + delta.cacheWrite, cacheRead: t.cacheRead + delta.cacheRead, output: t.output + delta.output }
    totals.set(agent, next)
    const ran = named(m.message.model)
    since = merge(since, { [ran]: delta })
    if (!m.error) contexts.set(agent, u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0))
    if (!m.error) host.usage(agent, { context: contexts.get(agent)!, window, ...next, ...(agent === 'main' ? { exactBy: counted, since, own: ours } : {}) }, delta, ran)
    // The main agent keeps the sum of all agents since the program's last own count.
    if (!m.error && agent !== 'main') host.usage('main', { context: contexts.get('main') ?? 0, window, ...(totals.get('main') ?? NONE), exactBy: counted, since, own: ours }, NONE)
    if (o.bare && !m.error) {
      // One answer can come in several parts.
      for (const c of m.message.content) if (c.type === 'text' && c.text.trim()) bare.push(plain(c.text))
      if (bare.length) host.item(agent, { id: 'answer', kind: 'say', text: bare.join('\n\n'), cat: 'chat', end: Date.now() })
    } else m.message.content.forEach((c, n) => { if (c.type === 'text' && c.text.trim() && !m.error) host.item(agent, { id: `${m.uuid}-${n}`, kind: 'say', text: plain(c.text), cat: 'chat', sent: estimate(c.text), end: Date.now() }) })
  }

  /** What Claude Code's count already held when this program started. It saves its totals with the conversation, but not when it is ended in the middle of a turn, and does not say so. */
  let kept: Record<string, Counts> | undefined
  /** Claude Code's own count for the whole session. The running count above estimates output. */
  function exact(used: Extract<SDKMessage, { type: 'result' }>['modelUsage']): Record<string, Counts> {
    const all = Object.entries(used).reduce((n, [m, u]) => merge(n, { [named(m)]: { input: u.inputTokens, cacheWrite: u.cacheCreationInputTokens, cacheRead: u.cacheReadInputTokens, output: u.outputTokens } }), {} as Record<string, Counts>)
    if (!kept) { const old = taken(all) - taken(since), off = (x: Record<string, Counts>) => Math.abs(taken(x) - old); kept = held.reduce((a, b) => (off(b) < off(a) ? b : a), {}) }
    ours = { by: all, cost: ours.cost }
    return merge(merge(was, all), Object.fromEntries(Object.entries(kept).map(([m, c]) => [m, { input: -c.input, cacheWrite: -c.cacheWrite, cacheRead: -c.cacheRead, output: -c.output }])))
  }

  async function read() {
    for await (const m of q as AsyncIterable<SDKMessage>) {
      if (stopping) return;
      if (waiting && (m.type === 'assistant' || (m.type === 'system' && m.subtype === 'init'))) { waiting = false; host.received() }
      if (m.type === 'assistant') { clearTimeout(blank); assistant(m) }
      else if (m.type === 'user' && Array.isArray(m.message.content)) {
        // A refused step never reaches the after-step hook, so close it here.
        for (const c of m.message.content) if (c.type === 'tool_result') { const w = open.get(c.tool_use_id); if (w) { open.delete(c.tool_use_id); before.delete(c.tool_use_id); host.itemDone(w.agent, c.tool_use_id, { ...(refused.delete(c.tool_use_id) ? { refused: true } : blocked.delete(c.tool_use_id) ? { blocked: true } : {}), ok: !c.is_error, res: c.is_error ? oneLine(textOf(c.content), 160) : undefined, detail: textOf(c.content).slice(0, 4_000), sent: estimate(textOf(c.content)) }) } }
      } else if (m.type === 'rate_limit_event') {
        const r = m.rate_limit_info, what = ({ five_hour: '5-hour limit', seven_day: 'Weekly limit' } as Record<string, string>)[r.rateLimitType ?? ''] ?? 'Plan limit'
        host.limits(what, r.utilization === undefined ? undefined : Math.round(r.utilization <= 1 ? r.utilization * 100 : r.utilization), r.resetsAt ? r.resetsAt * 1000 : undefined)
      } else if (m.type === 'result') {
        const mu = Object.values(m.modelUsage)[0]
        if (mu?.contextWindow) window = mu.contextWindow
        if (m.is_error && problem) { finish({ stderr: '' }); return }
        if (m.is_error && m.subtype !== 'success' && !stopped.has('main')) { problem = { kind: '', message: m.errors.join('\n') || m.subtype }; finish({ stderr }); return }
        if (queue.length) continue
        // After an interrupted conversation resumes, Claude Code first closes the old turn with an empty result.
        if (o.resume && first && m.num_turns === 0) { first = false; blank = setTimeout(() => { if (!stopping && !ended) { working.delete('main'); host.state('main', 'done', 'Finished') } }, 5_000); continue }
        first = false
        working.delete('main')
        const t = totals.get('main')
        if (t) { counted = exact(m.modelUsage); ours.cost = m.total_cost_usd; since = {} }
        if (t) host.usage('main', { context: contexts.get('main') ?? 0, window, ...t, exactBy: counted, since, own: ours, cost: (last?.cost ?? 0) - (taken(kept) ? cost : 0) + m.total_cost_usd }, NONE)
        host.state('main', 'done', 'Finished')
        if (!asked) { asked = true; q.getContextUsage().then((c) => { const cost: Record<string, number> = {}; for (const t of c.mcpTools ?? []) cost[`mcp:${t.serverName}`] = (cost[`mcp:${t.serverName}`] ?? 0) + t.tokens; host.costs(cost) }).catch(() => {}) }
      } else if (m.type === 'system') {
        if (m.subtype === 'init') { host.native(m.session_id); if (auto && m.permissionMode !== 'auto') manual() }
        else if (m.subtype === 'permission_denied') { if (auto && m.decision_reason_type !== 'hook' && m.decision_reason_type !== 'permissionPromptTool') { if (open.has(m.tool_use_id)) blocked.add(m.tool_use_id); else host.itemDone(m.agent_id ?? 'main', m.tool_use_id, { blocked: true }) } }
        else if (m.subtype === 'api_retry' && (m.usage_limit || (m.attempt >= 3 && (m.error === 'authentication_failed' || m.error === 'billing_error' || m.error === 'oauth_org_not_allowed')))) {
          // Trying again cannot help here, so say what is wrong now instead of after several minutes.
          problem = { kind: m.usage_limit ? 'rate_limit' : m.error, message: `The provider answered with error ${m.error_status ?? ''}`.trim() + (m.usage_limit ? `. The limit resets at ${new Date(m.usage_limit.resets_at * 1000).toLocaleString()}.` : '') }
          finish({ stderr: '' }); return
        } else if (m.subtype === 'api_retry') host.now('main', `Waiting to try again (${m.attempt} of ${m.max_retries})${m.error_status ? ` after error ${m.error_status}` : ', no connection'}`)
        else if (m.subtype === 'compact_boundary') host.item('main', { id: m.uuid, kind: 'note', text: 'Claude Code summarized the conversation to make room', cat: 'chat', end: Date.now() })
        else if (m.subtype === 'task_started' && m.task_type === 'local_agent') {
          if (m.tool_use_id) byTool.set(m.tool_use_id, m.task_id)
          stopped.delete(m.task_id)
          const fresh = !told.has(m.task_id); told.add(m.task_id)
          known(m.task_id, m.description, m.parent_task_id); busy(m.task_id)
          if (fresh && m.prompt) host.item(m.task_id, { id: `task-${m.task_id}`, kind: 'user', text: plain(m.prompt), cat: 'chat', sent: estimate(m.prompt), end: Date.now() })
        } else if (m.subtype === 'task_notification') {
          if (names.has(m.task_id)) {
            working.delete(m.task_id); gates.get(m.task_id)?.open(); gates.delete(m.task_id)
            if (!stopped.has(m.task_id)) host.state(m.task_id, m.status === 'completed' ? 'done' : m.status === 'stopped' ? 'stopped' : 'failed', m.status === 'completed' ? 'Finished' : oneLine(m.summary, 160))
          } else if (m.task_type === 'local_bash') host.bg({ id: m.task_id, command: '', log: m.output_file || undefined, state: 'exited', ok: m.status === 'completed' })
        }
      }
    }
  }
  read().catch((e: Error) => {
    // The program's own exit says more, so give it a moment to arrive.
    setTimeout(() => finish({ code: child?.exitCode, signal: child?.signalCode, stderr: stderr || e.message }), 300)
  })

  return {
    send,
    tell(agent, text) {
      if (agent === 'main') { send(text); return 'now' }
      if (working.has(agent)) { notes.set(agent, [...(notes.get(agent) ?? []), text]); return 'next step' }
      send(`Pass this message on to the subagent "${names.get(agent) ?? agent}" (agent ID ${agent}), and continue it if it has finished:\n\n${text}`, false)
      return 'main'
    },
    approvals(to) {
      want = to
      if (to === 'ask') auto = false
      q.setPermissionMode(to === 'auto' ? 'auto' : 'default').then((r) => {
        if (stopping || want !== to) return
        auto = to === 'auto'
        if (auto && r?.mode && r.mode !== 'auto') manual()
      }, (e: Error) => { if (stopping || ended || want !== to) return; auto = to === 'auto'; if (auto) manual(); else { auto = true; host.approvals('auto', `Claude Code could not switch to asking: ${oneLine(e.message, 200)}. Stop it if you want to decide yourself.`) } })
    },
    hold(agent) { if (gates.has(agent)) return; let open = () => {}; const wait = new Promise<void>((r) => { open = r }); gates.set(agent, { wait, open }) },
    release(agent, text) { if (text) notes.set(agent, [...(notes.get(agent) ?? []), text]); const g = gates.get(agent); gates.delete(agent); g?.open() },
    async stopAgent(agent) { stopped.add(agent); working.delete(agent); await q.stopTask(agent).catch(() => {}); gates.get(agent)?.open(); gates.delete(agent) },
    async stop() {
      if (stopping) return true
      stopping = true; closed = true; wake()
      const clean = !child?.pid || child.exitCode !== null || child.signalCode !== null || (await endTree(child.pid))
      try { q.close() } catch { /* already closed */ }
      for (const g of gates.values()) g.open()
      return clean
    },
  }
}
