import { clip, oneLine } from '../shared/format.ts'
import type { SessionState } from '../shared/state.ts'
import type { FileDiff } from '../shared/protocol.ts'

/** A short summary for a fresh conversation, made from the event log without asking a model. */
export function handover(s: SessionState, files: FileDiff[]): string {
  const main = s.agents[0]!, all = s.agents.flatMap((a) => a.items)
  const asked = main.items.filter((i) => i.kind === 'user').map((i) => i.text)
  const said = main.items.filter((i) => i.kind === 'say').slice(-2).map((i) => i.text)
  const last = new Map<string, boolean>()
  for (const i of all) if (i.kind === 'tool' && i.verb === 'Ran' && i.ok !== undefined && !i.refused && !i.blocked && !i.unrun) last.set(oneLine(i.text, 160), i.ok)
  const checks = [...last].filter(([c]) => /test|lint|check|build|tsc/i.test(c)).slice(-6)
  const failing = [...last].filter(([, ok]) => !ok).slice(-4)
  const part = (h: string, l: string[]) => (l.length ? `\n${h}\n${l.map((x) => `- ${x}`).join('\n')}\n` : '')
  return [
    'You are continuing work that another conversation started in this folder. Check the files before you rely on this summary.\n',
    `The task:\n${clip(s.prompt, 4_000)}\n`,
    part('Later messages from the person:', asked.slice(-5).filter((t) => t !== s.prompt).map((t) => clip(t, 600))),
    part('Files changed so far:', files.slice(0, 40).map((f) => `${f.path} (${f.status}, +${f.plus} -${f.minus})`)),
    part('Checks that were run, with their last result:', checks.map(([c, ok]) => `${c}: ${ok ? 'passed' : 'failed'}`)),
    part('Commands that still fail:', failing.filter(([c]) => !checks.some(([k]) => k === c)).map(([c]) => c)),
    said.length ? `\nThe last thing you reported:\n${clip(said.join('\n\n'), 2_000)}\n` : '',
  ].join('').trim() + '\n'
}
