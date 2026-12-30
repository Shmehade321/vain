/** Rough token estimate. Always shown with "about". */
export const estimate = (text: string) => Math.ceil(text.length / 4)
export const tokens = (n: number) => (n < 1000 ? String(Math.round(n)) : n < 100_000 ? (n / 1000).toFixed(1) + 'k' : n < 1e6 ? Math.round(n / 1000) + 'k' : (n / 1e6).toFixed(1) + 'M')
export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
export const weighted = (u: { input: number; cacheWrite: number; cacheRead: number; output: number }) => u.input + u.cacheWrite * 1.25 + u.cacheRead * 0.1 + u.output * 5
export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return s + 's'
  if (s < 3600) return Math.floor(s / 60) + 'm'
  if (s < 86400) return Math.floor(s / 3600) + 'h'
  return Math.floor(s / 86400) + 'd'
}
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60)
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : s + 's'
}
export const bytes = (n: number) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e6) + ' MB')

/** Removes terminal codes and control characters. */
export const plain = (t: string) =>
  // eslint-disable-next-line no-control-regex
  t.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b[[(][0-?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n').replace(/[^\n]*\r(?!\n)/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')

/** Makes characters that could disguise a command visible. */
export const reveal = (t: string) => t.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u3164\uffa0\u{e0000}-\u{e0fff}]/gu, (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`)

export const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t)
export const oneLine = (t: string, n = 200) => clip(t.replace(/\s+/g, ' ').trim(), n)
