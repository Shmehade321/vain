import { AGENT_NAME, type AgentKind, type Stop, type StopAction } from '../shared/events.ts'
import { bytes, oneLine, plain } from '../shared/format.ts'

export interface Ended {
  agent: AgentKind
  code?: number | null
  signal?: string | null
  stderr: string
  /** What the agent itself reported before it ended. */
  reported?: { kind?: string; message: string; status?: number }
  lastCommand?: string
  /** Lowest free memory seen shortly before the end, and the total. */
  memory?: { free: number; total: number }
}

const HEAP = /heap out of memory|out of memory|ENOMEM|Cannot allocate memory|memory allocation of \d+ bytes failed/i
const AUTH = /not (logged|signed) in|authentication|unauthori[sz]ed|invalid api key|\b401\b|please run \/login|token (has )?expired|missing bearer/i
const LIMIT = /usage limit|rate.?limit|\b429\b|quota|too many requests|credit balance/i
const NET = /ECONNRE(SET|FUSED)|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|network|socket hang up|connection (error|closed|reset|refused)|fetch failed|stream disconnected|error sending request/i

/** Turns the way an agent ended into a cause a person can act on. Says "unknown" rather than guess. */
export function explain(e: Ended): Stop {
  const name = AGENT_NAME[e.agent], said = plain(`${e.reported?.message ?? ''}\n${e.stderr}`).trim()
  const last = said.split('\n').filter((l) => l.trim()).slice(-3)
  const proof: Stop['proof'] = []
  if (e.code != null) proof.push({ a: 'Exit code', b: String(e.code) })
  if (e.signal) proof.push({ a: 'Ended by', b: e.signal })
  if (e.lastCommand) proof.push({ a: 'Last command', b: oneLine(e.lastCommand, 300) })
  const make = (cause: Stop['cause'], head: string, text: string, actions: StopAction[] = ['resume'], draft?: string): Stop => ({ cause, head, text, actions, draft, proof: [...proof, ...last.map((l, i) => ({ a: i ? '' : 'It said', b: oneLine(l, 400) }))] })
  const kind = e.reported?.kind ?? '', status = e.reported?.status
  if (kind === 'unasked') return { cause: 'unasked', head: `${name} took a step without asking`, text: 'Vain tells it to ask before every command and every change, and this time it did not. Vain ended it, so nothing more runs. Look at what the step did before you resume.', actions: ['resume'], proof: [{ a: 'Step', b: oneLine(e.reported!.message, 400) }] }
  if (kind === 'blocked') return { cause: 'blocked', head: `${name}'s safety check blocked several steps in a row`, text: 'None of these steps ran, and it stopped by itself. Tell it what to do instead, or let it ask you about each step.', actions: ['redirect', 'ask-first'], draft: 'Your last steps were blocked as too risky. Leave them out, and explain what you need and why.', proof: [{ a: 'Last reason', b: oneLine(e.reported!.message, 400) }] }
  if (HEAP.test(said)) return make('memory', `${name} ran out of memory`, 'It reported that it could not get more memory. Files it had already changed are still there.')
  if (/sandbox (is )?(required|enabled|not (available|supported))/i.test(said)) return make('start', `${name}'s sandbox is not available here`, 'You chose to run commands in its sandbox, and it refused to start without one. Install what it asks for, or let it ask you before each command instead.', ['ask-first', 'resume'])
  if (/^(authentication_failed|oauth_org_not_allowed|unauthorized)$/i.test(kind) || status === 401 || (!kind && AUTH.test(said))) return e.agent === 'claude' ? make('signedout', 'Claude did not accept the API key', 'Check the key in Settings, then resume.', ['settings', 'resume']) : make('signedout', `${name} is not signed in`, 'The provider refused its sign-in. Sign in again, or add an API key in Settings, then resume.', ['signin', 'settings', 'resume'])
  if (/^(rate_limit|billing_error|usageLimitExceeded)$/i.test(kind) || status === 429 || (!kind && LIMIT.test(said))) return make('limit', `${name} reached a usage limit`, e.agent === 'claude' ? 'Anthropic is refusing more requests for now. Resume when the limit resets, or check the credits of your Console organization.' : 'The provider is refusing more requests for now. Resume when the limit resets, or switch to an API key in Settings.', ['resume', 'settings'])
  if (/^(overloaded|server_error|httpConnectionFailed|responseStream\w+)$/i.test(kind) || NET.test(said) || (status !== undefined && status >= 500)) return make('network', `${name} lost its connection`, 'It could not reach the provider after several tries. Check your connection, then resume.')
  if (e.signal === 'SIGKILL' || e.code === 137) {
    const low = e.memory && e.memory.free < Math.max(3e8, e.memory.total * 0.03)
    if (low) { proof.push({ a: 'Free memory', b: `${bytes(e.memory!.free)} of ${bytes(e.memory!.total)}` }); return make('memory', `${name} was stopped while memory was almost full`, 'The system ended it when almost no memory was free. Files it had already changed are still there.', ['resume', 'redirect'], 'The last run used too much memory. Run fewer things at once, for example with fewer test workers.') }
    return make('killed', `${name} was ended by the system`, 'Something outside vain ended the process. Memory was not low, so vain cannot say what did it. Files it had already changed are still there.')
  }
  if (e.signal) return make('killed', `${name} was ended from outside`, `The process received ${e.signal}. Files it had already changed are still there.`)
  if (e.code) return make('exited', `${name} stopped with an error`, said ? 'It closed by itself and gave the message below.' : 'It closed by itself without a message.')
  if (said) return make('unknown', `${name} stopped`, 'Vain does not recognize the reason. This is the last thing it said.')
  return make('unknown', `${name} stopped without a reason`, 'It closed without an error code or a message, so vain cannot say why. Its work so far is saved.')
}
