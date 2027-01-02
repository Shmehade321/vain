import type { AgentKind } from '../shared/events.ts'
import type { Method, Params, Push, Result } from '../shared/protocol.ts'

export type Link = { state: 'connecting'; /** The system may be asking about the saved keys now. */ keychain?: boolean } | { state: 'up' } | { state: 'old'; working: number; must: boolean } | { state: 'failed'; message: string }
export type Command = 'new' | 'settings' | 'next' | 'previous'
/** Everything the window can reach outside itself. */
export interface Bridge {
  call<M extends Method>(method: M, params: Params<M>): Promise<Result<M> | { __error: { message: string; code: string } }>
  onPush(f: (p: Push) => void): void
  onLink(f: (l: Link) => void): void
  onCommand(f: (c: Command) => void): void
  pickFolder(): Promise<string | undefined>
  pickFile(): Promise<string | undefined>
  open(url: string): Promise<void>
  copy(text: string): Promise<void>
  /** Resolves with a message when the key could not be saved. */
  setKey(agent: AgentKind, key: string | null): Promise<string | null>
  restart(): Promise<void>
  theme(t: 'dark' | 'light'): Promise<void>
}
