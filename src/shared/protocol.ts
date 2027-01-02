import type { AgentKind, Approvals, KitItem, Setup, VainEvent } from './events.ts'
import type { Choice } from './picker.ts'
import type { SessionState } from './state.ts'
import type { Settings } from './settings.ts'

export const PROTOCOL = 6

export interface Proc { id: string; session: string; command: string; state: 'running' | 'exited'; ok?: boolean; since: number; until?: number; cpu?: number; memory?: number; hasLog: boolean; /** A helper is a program the agent started for itself. */ kind: 'command' | 'server' | 'helper' }
export interface AgentInfo { kind: AgentKind; found: boolean; path?: string; version?: string; tooOld?: string; signedIn?: boolean; account?: string; envKey: boolean; error?: string; hasKey: boolean }
export interface RepoInfo { root: string; name: string; branch: string; dirty: number; setup: Setup; /** The command that tests the work. Empty when vain found none. */ check: string; ignored: string[]; /** What the repository's own agent settings would run, and whether the person allowed that. */ brings: Record<AgentKind, { what: { file: string; does: string }[]; allowed: boolean; /** Names exactly what is listed. Send it back to allow that and nothing else. */ print?: string }> }
export interface FileDiff { path: string; old?: string; status: 'added' | 'changed' | 'deleted' | 'renamed'; plus: number; minus: number; binary: boolean; hunks: string; cut: boolean }
export interface Limits { agent: AgentKind; text: string; percent?: number; resets?: number }
export interface NewSession { repo: string; prompt: string; agent: AgentKind; model?: string; approvals: Approvals; setup: Setup; check?: string; kit: KitItem[]; remember: Record<string, boolean>; /** The `print` of what the person allowed. */ trust?: string }

/** What the window can ask the service to do. */
export interface Methods {
  'state': (p: Record<string, never>) => { sessions: SessionState[]; procs: Proc[]; settings: Settings; agents: AgentInfo[]; limits: Limits[]; version: string; platform: string }
  'repo.check': (p: { path: string }) => RepoInfo
  'catalog': (p: { repo: string; agent: AgentKind }) => Choice[]
  'session.create': (p: NewSession) => { id: string }
  'session.send': (p: { id: string; agent: string; text: string }) => { how: string }
  'session.pause': (p: { id: string }) => null
  'session.unpause': (p: { id: string }) => null
  'session.commit': (p: { id: string; message: string; include?: string[] }) => { commit: string; branch: string; merge: string }
  'session.archive': (p: { id: string; force?: boolean }) => null
  'session.changes': (p: { id: string }) => FileDiff[]
  'session.kit': (p: { id: string; item: string; on: boolean }) => null
  'session.approvals': (p: { id: string; approvals: Approvals }) => null
  /** Goes on with the person's own model. */
  'session.up': (p: { id: string }) => null
  'session.handover': (p: { id: string }) => { text: string }
  'session.fresh': (p: { id: string; text: string }) => null
  'agent.stop': (p: { id: string; agent: string }) => null
  'agent.resolve': (p: { id: string; agent: string; action: string; text?: string }) => { restored?: string[]; left?: string[] }
  'ask.answer': (p: { id: string; ask: string; answer: 'allow' | 'always' | 'deny'; text?: string; answers?: Record<string, string> }) => null
  /** What the agent received. Left out of `state` to keep it small. */
  'item.detail': (p: { id: string; agent: string; item: string }) => { text: string }
  'item.output': (p: { id: string; item: string }) => { text: string }
  'proc.stop': (p: { id: string; proc: string }) => null
  'proc.log': (p: { id: string; proc: string }) => { text: string }
  'settings.set': (p: { settings: Settings }) => null
  'agents.refresh': (p: Record<string, never>) => AgentInfo[]
  'agent.login': (p: { agent: AgentKind }) => { url?: string }
  'key.set': (p: { agent: AgentKind; key: string | null }) => null
  'shutdown': (p: Record<string, never>) => null
}
export type Method = keyof Methods
export type Params<M extends Method> = Parameters<Methods[M]>[0]
export type Result<M extends Method> = ReturnType<Methods[M]>

/** What the service tells every window. */
export type Push =
  | { push: 'event'; session: string; event: VainEvent }
  | { push: 'gone'; session: string }
  | { push: 'procs'; procs: Proc[] }
  | { push: 'agents'; agents: AgentInfo[] }
  | { push: 'limits'; limits: Limits[] }
  | { push: 'settings'; settings: Settings }

/** An error whose words are meant for the person. */
export class UserError extends Error { constructor(message: string, readonly code = 'user') { super(message); this.name = 'UserError' } }
