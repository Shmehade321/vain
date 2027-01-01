import type { AgentKind } from '../shared/events.ts'
import { AGENT } from './store.ts'
import codex from '../../assets/agents/codex.svg'

const Line = ({ d, size = 14, width = 1.5 }: { d: string; size?: number; width?: number }) => <svg class="ico" aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={width} stroke-linecap="round" stroke-linejoin="round"><path d={d} /></svg>

/** What a step did, told by its verb. The color still says files, commands or conversation, as in the timeline. */
const STEP: [RegExp, string][] = [
  [/^Read/, 'M4 2h5.5L12.5 5v9h-8.5zM9.5 2v3h3M6 8h4.5M6 10.8h4.5'],
  [/^(Edited|Wrote)/, 'M2.5 13.5l.7-3L10.8 2.9a1.4 1.4 0 0 1 2 0l.3.3a1.4 1.4 0 0 1 0 2L5.5 12.8zM9.5 4.2l2.3 2.3'],
  [/^(Ran|Wants to run|Set up)/, 'M2 3h12v10H2zM4.5 6l2 2-2 2M8.5 10.2h3'],
  [/^Searched the web|^Opened/, 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c2 1.8 2.6 3.8 2.6 6S10 12.2 8 14C6 12.2 5.4 10.2 5.4 8S6 3.8 8 2z'],
  [/^Searched/, 'M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 0 0 0-9zM10.3 10.3L14 14'],
  [/^Started subagent/, 'M2 8h3.5M5.5 8c2.2 0 1.8-4.5 4-4.5H13M5.5 8c2.2 0 1.8 4.5 4 4.5H13M11 1.5l2 2-2 2M11 10.5l2 2-2 2'],
  [/^Asked/, 'M5.5 6a2.5 2.5 0 1 1 3.7 2.2C8.3 8.7 8 9.2 8 10M8 12.9v.1'],
  [/plan$/, 'M6.5 4H14M6.5 8H14M6.5 12H14M2 4l1 1 1.5-2M2 8l1 1 1.5-2M2 12l1 1 1.5-2'],
  [/^Loaded skill/, 'M8 2l1.7 4.3L14 8l-4.3 1.7L8 14l-1.7-4.3L2 8l4.3-1.7z'],
]
const PLUG = 'M5.5 2v3.5M10.5 2v3.5M3.5 5.5h9V8a4.5 4.5 0 0 1-9 0zM8 12.5V14.5'
export const StepIcon = ({ verb }: { verb: string }) => <Line d={STEP.find(([r]) => r.test(verb))?.[1] ?? PLUG} />
export const Folder = () => <Line size={13} d="M2 4.5V12.5h12V5.5H8L6.5 3.5H2z" />
export const Branch = () => <Line size={13} d="M4.5 5.5v5M4.5 5.5a1.7 1.7 0 1 0 0-3.4a1.7 1.7 0 0 0 0 3.4zM4.5 13.9a1.7 1.7 0 1 0 0-3.4a1.7 1.7 0 0 0 0 3.4zM11.5 6.9a1.7 1.7 0 1 0 0-3.4a1.7 1.7 0 0 0 0 3.4zM11.5 6.9c0 2.3-3 2.1-7 3.6" />

/**
 * Codex shows its maker's own icon, unchanged, because OpenAI's rules allow that to name its product and forbid a lookalike.
 * Claude Code and Antigravity show vain's own signs, because Anthropic's logos and Google's product icons need written
 * permission: rays, and a ball that floats above the ground.
 */
const SIGN = { claude: 'M8 2v12M2.8 5l10.4 6M13.2 5L2.8 11', antigravity: 'M8 1.8a3.6 3.6 0 1 0 0 7.2a3.6 3.6 0 0 0 0-7.2zM5.8 11.6h4.4M3 14.2h10' }
export const AgentIcon = ({ k, size = 12 }: { k: AgentKind; size?: number }) => k === 'codex' ? <img class="ico" src={codex} alt="" width={size + 4} height={size + 4} /> : <Line d={SIGN[k]} size={size} width={2} />
export const AgentTag = ({ k }: { k: AgentKind }) => <span class={`tag ${k}`}><AgentIcon k={k} />{AGENT[k]}</span>
