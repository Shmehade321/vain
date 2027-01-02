import type { Level } from './models.ts'

/** Everything that can happen in a session. A session is the ordered list of these. */

export const SCHEMA = 1

export const AGENTS = ['claude', 'codex', 'antigravity'] as const
export type AgentKind = (typeof AGENTS)[number]
/** The names people know the programs by. */
export const AGENT_NAME: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
/** `auto`: the agent's own safety check decides about each risky step, and the person is asked when it cannot. */
export type Approvals = 'ask' | 'sandbox' | 'auto'
export type Cat = 'files' | 'out' | 'chat'
export type AgentCode = 'work' | 'held' | 'paused' | 'done' | 'stopped' | 'failed'

export type Cause =
  | 'exited' | 'memory' | 'killed' | 'signedout' | 'limit' | 'network' | 'start' | 'setup'
  | 'loop' | 'outside' | 'budget' | 'restarted' | 'held-lost' | 'unasked' | 'blocked' | 'unknown'

export type StopAction = 'continue' | 'redirect' | 'undo' | 'resume' | 'signin' | 'settings' | 'ask-first' | 'retry-setup' | 'skip-setup'

export interface Stop {
  cause: Cause
  head: string
  text: string
  proof: { a: string; b: string }[]
  actions: StopAction[]
  /** Words put in the message box when the person picks Redirect. */
  draft?: string
}

export interface KitItem {
  id: string
  kind: 'mcp' | 'skill'
  name: string
  desc: string
  on: boolean
  why: string
  /** Estimated tokens it adds up front. Missing when vain does not know. */
  tokens?: number
  /** Comes from the repository and was never approved, so vain does not turn it on by itself. */
  untrusted?: boolean
}

/** One file change by an agent's own file tool, as Git object ids. Null means the file did not exist. */
export interface Edit { path: string; before: string | null; after: string | null }

export interface Counts { input: number; cacheWrite: number; cacheRead: number; output: number }
export interface Usage extends Counts { context: number; window?: number; cost?: number; /** The same tokens by model. */ by?: Record<string, Counts>; /** The agent program's own count for the whole session by model, subagents included. */ exactBy?: Record<string, Counts>; /** What was used since that count, by every agent. */ since?: Record<string, Counts>; /** The part of that count, and of the cost, that belongs to the conversation that runs now. The rest is from earlier ones. */ own?: { by: Record<string, Counts>; cost: number } }

export interface Item {
  id: string
  kind: 'user' | 'say' | 'tool' | 'note'
  t: number
  end?: number
  verb?: string
  text: string
  cat: Cat
  ok?: boolean
  /** The person said no, so it never happened. */
  refused?: boolean
  /** The agent's own safety check said no, so it never happened. */
  blocked?: boolean
  /** It ended before it ran, such as by a pause at the question. */
  unrun?: boolean
  /** The subagents this step started, where the agent program says which. */
  agents?: string[]
  res?: string
  /** Estimated tokens the agent received, and what they would have been untrimmed. */
  sent?: number
  raw?: number
  /** What the agent received, shortened for display. */
  detail?: string
  /** True when the complete output is stored and can be opened. */
  full?: boolean
  unsent?: boolean
}

export interface Question { question: string; header?: string; options: { label: string; description?: string }[]; multi?: boolean }

export interface Ask {
  id: string
  agent: string
  kind: 'command' | 'tool' | 'question' | 'plan'
  title: string
  /** The complete command or input, never shortened. */
  body: string
  reason?: string
  questions?: Question[]
  canAlways: boolean
  /** The step it is about, and what changed about it while the question was open. */
  step?: string
  note?: string
  risky?: boolean
}

export interface Setup { copy: string[]; command: string }

export interface Created {
  id: string
  title: string
  repo: string
  repoName: string
  dir: string
  branch: string
  base: string
  baseBranch: string
  agent: AgentKind
  model?: string
  approvals: Approvals
  setup?: Setup
  /** Run when the agent says it is finished, to decide whether a session that started small moves up. */
  check?: string
  kit: KitItem[]
  prompt: string
}

export type Body =
  | ({ type: 'created'; schema: number } & Created)
  | { type: 'agent'; id: string; name: string; parent?: string }
  | { type: 'agentState'; agent: string; code: AgentCode; now?: string }
  | { type: 'now'; agent: string; now: string }
  | { type: 'item'; agent: string; item: Omit<Item, 't'> }
  | { type: 'itemDone'; agent: string; id: string; patch: Partial<Item> }
  | { type: 'usage'; agent: string; usage: Usage }
  | { type: 'snapshot'; n: number; commit: string; files: number; plus: number; minus: number; /** New files vain leaves out until the person decides. */ skipped?: string[] }
  | { type: 'ask'; ask: Ask }
  | { type: 'askNote'; id: string; note: string }
  | { type: 'answered'; id: string; answer: string }
  | { type: 'stop'; agent: string; stop: Stop }
  | { type: 'cleared'; agent: string; how: string }
  | { type: 'native'; id: string }
  | { type: 'level'; level: Level }
  | { type: 'approvals'; approvals: Approvals }
  | { type: 'kit'; kit: KitItem[] }
  | { type: 'handover'; at: number }
  | { type: 'edit'; agent: string; edit: Edit }
  | { type: 'undone'; agent: string }
  | { type: 'committed'; commit: string }
  | { type: 'archived' }

export type VainEvent = Body & { seq: number; t: number }
