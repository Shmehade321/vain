import type { AgentCode, Approvals, Ask, Counts, Item, KitItem, Usage } from '../../shared/events.ts'
import type { Level, Rung } from '../../shared/models.ts'
import type { Ended } from '../causes.ts'

export interface Step {
  agent: string
  id: string
  tool: string
  /** The shell command, when the step is one. */
  command?: string
  /** The file a file tool is about to change. */
  writes?: string
  /** The file a file tool reads. */
  reads?: string
  /** Identifies the step for loop detection when it is not a command. */
  key: string
}
export interface Outcome { ok: boolean; output: string; /** What the agent received, when it differs. */ sent: string }
/** `person` is false when vain closed the question itself, such as for a pause. */
export type Answer = { allow: boolean; person?: boolean; always?: boolean; text?: string; answers?: Record<string, string> }
export interface Bg { id: string; command: string; log?: string; state: 'running' | 'exited'; ok?: boolean }

/** What an agent program tells vain. Implemented once, by the manager. */
export interface Host {
  agent(id: string, name: string, parent?: string): void
  state(agent: string, code: AgentCode, now?: string): void
  now(agent: string, now: string): void
  item(agent: string, item: Omit<Item, 't'>): void
  itemDone(agent: string, id: string, patch: Partial<Item>): void
  usage(agent: string, usage: Usage, delta: Counts, model?: string): void
  /** The session starts on a cheaper setting. */
  level(level: Level): void
  native(id: string): void
  /** The agent has these words, or everything handed to it so far. */
  received(text?: string): void
  /** Runs before a step. The person may refuse it, or allow it without a second question. `person` marks their own no. */
  before(step: Step): Promise<{ deny?: string; allow?: boolean; person?: boolean }>
  /** Runs after a step. */
  after(step: Step, outcome: Outcome): Promise<void>
  edited(agent: string, path: string, before: string | null, after: string | null): void
  ask(ask: Omit<Ask, 'id'>): Promise<Answer>
  /** Withdraws the questions of an agent that can no longer use the answer. */
  /** Adds a line to the open question about a step. */
  askNote(step: string, note: string): void
  unask(agent: string): void
  /** What a file held before the step that just ran, as a Git object id. */
  had(path: string): Promise<string | null>
  bg(bg: Bg): void
  limits(text: string, percent?: number, resets?: number): void
  costs(costs: Record<string, number>): void
  /** The program ended without being asked to. */
  ended(e: Omit<Ended, 'agent' | 'lastCommand' | 'memory'>): void
  /** The agent program does not follow the chosen way of approving, and uses this one. */
  approvals(now: Approvals, why: string): void
  /** A hold was cut short by the agent program. */
  lostHold(agent: string): void
  pid(pid: number): void
}

export interface RunOptions {
  dir: string
  /** The person's own checkout, whose settings apply. */
  root: string
  outputs: string
  program: string
  env: Record<string, string>
  key?: string
  model?: string
  /** The full name of the model that `model` stands for, or that the program uses when nothing is named. Only when it was needed and the program said it. */
  usual?: string
  /** Set when the session may start on a cheaper setting, or already did. `start` is the person's own choice for that. */
  step?: { level?: Level; start?: Rung }
  approvals: Approvals
  kit: KitItem[]
  servers: Record<string, unknown>
  /** Skills the program has that are not in `kit`, when they are known. They stay. */
  others?: string[]
  resume?: string
  /** Whether the repository's own hooks, servers and settings may run. */
  trust: boolean
  /** What each agent used before this start. */
  used: Record<string, Usage>
  trimOver: number
  /** Only a question to the model: these are all its instructions, and it gets no tools. Much smaller than an agent's start. */
  bare?: string
}

export interface Run {
  /** `person` is false when the words are not the person's own. A safety check must not take them for a yes. */
  send(text: string, person?: boolean): void
  /** Switches between asking the person and the agent's own safety check. Missing where there is no such check. */
  approvals?(to: 'ask' | 'auto'): void
  /** Gives words to a subagent. Says how they will get there. */
  tell(agent: string, text: string): 'now' | 'next step' | 'main'
  hold(agent: string): void
  release(agent: string, text?: string): void
  stopAgent(agent: string): Promise<void>
  /** Ends the program. Nothing is reported afterwards. False when something it started may still run. */
  stop(): Promise<boolean>
}
