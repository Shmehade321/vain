import { plain } from '../shared/format.ts'
import type { Ran } from './exec.ts'

const LINES = 60, CHARS = 4_000
/** Sent to the stronger model when the check fails. Short, because it is paid for. */
export function failed(command: string, out: string): string {
  const end = plain(out).trim().split('\n').slice(-LINES).join('\n').slice(-CHARS)
  return `The work so far was done with a cheaper setting. Vain then ran \`${command}\` and it failed. Look at the changes made so far, find the cause and fix it. If the failure has nothing to do with this task, say so and leave it.\n\nThe end of its output:\n\n${end}`
}
export const looped = (command: string, times: number, error: string) => `The work so far was done with a cheaper setting, and \`${command}\` failed ${times} times with the same error:\n\n${error.slice(0, CHARS)}\n\nDo not simply run it again. Work out the cause, then finish the task.`
/** A check that could not run says nothing about the work. */
export const inconclusive = (r: Ran) => r.signal !== null || r.code === null || [126, 127, 9009].includes(r.code)
