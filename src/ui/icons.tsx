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

/** The chrome of the window: open a part of the screen, or close it. */
export const Sign = { plus: 'M8 3v10M3 8h10', close: 'M4 4l8 8M12 4l-8 8', details: 'M2 3h12v10H2zM10 3v10', changes: 'M8 2.5v7M4.5 6h7M4.5 13h7', fold: 'M6 3.5L10.5 8 6 12.5', shield: 'M8 2l5 2v4c0 3-2 5-5 6.2C5 13 3 11 3 8V4zM5.8 8l1.6 1.6 2.9-3', hand: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM6.5 6v4M9.5 6v4' } as const
export const Icon = ({ n, size = 15 }: { n: keyof typeof Sign; size?: number }) => <Line d={Sign[n]} size={size} />

/**
 * Codex shows its maker's own icon, unchanged, because OpenAI's rules allow that to name its product and forbid a lookalike.
 * Anthropic's logos and Google's product icons need written permission. Claude shows vain's own sign, and Antigravity the
 * first letters of its name, which people can read without having seen them before.
 */
export const AgentIcon = ({ k, size = 20 }: { k: AgentKind; size?: number }) => k === 'codex' ? <img class="ico" src={codex} alt="" width={size} height={size} />
  : <span class={`tile ${k}`} aria-hidden="true" style={{ width: size, height: size, borderRadius: size * 0.27 }}>{k === 'claude' ? <Line d="M8 2v12M2.8 5l10.4 6M13.2 5L2.8 11" size={size * 0.64} width={1.8} /> : <svg width={size} height={size} viewBox="0 0 20 20"><text x="10" y="13.6" text-anchor="middle" font-size="10" font-weight="700" fill="currentColor">Ag</text></svg>}</span>
export const AgentTag = ({ k, size = 18 }: { k: AgentKind; size?: number }) => <span class="tag"><AgentIcon k={k} size={size} />{AGENT[k]}</span>
