import type { Usage } from '../shared/events.ts'
import { clip, plain } from '../shared/format.ts'
import type { FileDiff } from '../shared/protocol.ts'
import type { Host, Run, RunOptions } from './agents/types.ts'

const ASKED = 12_000, DIFF = 60_000
export const ROLE = 'You review code changes. Answer in plain text.'
/** A short, separate question costs far less than sending the whole conversation to a dearer model. */
export function question(asked: string[], files: FileDiff[]): string {
  const diff = files.map((f) => `### ${f.old ? `${f.old} to ` : ''}${f.path} (${f.status})\n${f.binary ? 'Binary file' : f.hunks}${f.cut ? '\n[the rest of this file is not shown]' : ''}`).join('\n\n')
  return `Another agent says it has finished the work below. Its tests pass. Check its changes against what was asked. Look for requirements that are missing or wrong, edge cases the request names, and broken callers. Ignore style, naming and anything that was not asked for. Judge from this message alone and use no tools.

If everything asked for is there and correct, answer with the single word OK. Otherwise answer with a short list of what is wrong, one line each, and no fixes.

<asked>
${clip(asked.join('\n\n'), ASKED)}
</asked>

<changes>
${diff.length > DIFF ? `${diff.slice(0, DIFF)}\n[more changes are not shown, so do not report them as missing]` : diff}
</changes>`
}
/** What is wrong, or an empty text when nothing is. */
export const verdict = (answer: string) => (/^\W*ok\b\W*$/i.test(answer.trim()) ? '' : answer.trim())
export const found = (wrong: string) => `A reviewer who saw only the request and the changes, not the rest of the code, says this. The reviewer can be wrong:\n\n${wrong.slice(0, 6_000)}\n\nCheck each point against the request and the code. Fix what is really wrong, leave the rest as it is, and run the tests.`

/** Asks one question in a conversation of its own. Undefined when no answer came. */
export function look(start: (o: RunOptions, host: Host) => Run, o: RunOptions, words: string, on: { pid(pid: number): void; usage(u: Usage): void }): { answer: Promise<string | undefined>; stop(): Promise<boolean> } {
  let last = '', done = (_: string | undefined) => {}
  const answer = new Promise<string | undefined>((r) => { done = r }), no = 'Do not use tools. Answer from the message alone.'
  const host: Host = {
    agent() {}, now() {}, itemDone() {}, level() {}, native() {}, received() {}, edited() {}, askNote() {}, unask() {}, bg() {}, limits() {}, costs() {}, lostHold() {}, approvals() {},
    state(agent, code) { if (agent === 'main' && code !== 'work') done(code === 'done' && last ? last : undefined) },
    item(agent, i) { if (agent === 'main' && i.kind === 'say') last = plain(i.text) },
    usage(agent, u) { if (agent === 'main') on.usage(u) },
    before: async () => ({ deny: no }), after: async () => {}, ask: async () => ({ allow: false, text: no }), had: async () => 'unknown',
    ended() { done(undefined) }, pid: on.pid,
  }
  const run = start(o, host)
  run.send(words)
  const late = setTimeout(() => done(undefined), 300_000)
  void answer.then(() => clearTimeout(late))
  return { answer, stop: async () => { done(undefined); return run.stop() } }
}
