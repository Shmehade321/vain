import type { AgentKind, KitItem } from './events.ts'

/** Words that suggest a well-known server or skill even when its description does not say so. */
const HINTS: [RegExp, string[]][] = [
  [/playwright|puppeteer|cypress|browser|chrome|computer.use|\bcua/i, ['e2e', 'flaky', 'browser', 'screenshot', 'checkout', 'click']],
  [/postgres|mysql|sqlite|supabase|database|\bdb\b|prisma/i, ['database', 'sql', 'schema', 'migration', 'column', 'table', 'query', 'index']],
  [/figma|sketch/i, ['figma', 'design', 'mockup', 'pixel']],
  [/github|gitlab/i, ['issue', 'pull', 'pr', 'review', 'release', 'workflow']],
  [/sentry|datadog|bugsnag/i, ['crash', 'exception', 'error', 'outage', 'trace', 'incident']],
  [/linear|jira/i, ['ticket', 'issue', 'sprint', 'backlog']],
  [/release|deploy|publish/i, ['release', 'deploy', 'publish', 'ship', 'version']],
  [/docs?\b|context7/i, ['docs', 'documentation', 'readme']],
]
/** Words so common in a task that one of them in a name says little. */
const WEAK = new Set('check test review build data page plan search spec app report response summary brief design debug analysis request open run finish skill branch track monitor session start context tool agent create support request project system service comment checked tested line src js ts npm node function folder name text'.split(' '))
const STOP = new Set('the and for with from that this into when then than them they have has had are was were will would should could use uses used using user users make makes made add adds added new all any not but can you your our its it a an of to in on at by or is be do does fix fixes update change changes code file files work works need needs want please also only just more some each every tool tools skill skills task tasks run runs help helps create creates write writes read reads about like get gets set sets server project over under after before again once where when while there here because same first last next still now then both between during through without within only also even very much many most less than how what which who why does done show shows give gives take takes keep keeps start starts stop stops finish end list lists item items thing things way ways one two new old good right always never whenever everything something anything must may might instead every so such other others another their his her my me we us'.split(' '))

export const stem = (w: string) => { const x = w.toLowerCase(); if (x.length > 5 && x.endsWith('ing')) return x.slice(0, -3); if (x.length > 4 && x.endsWith('ies')) return x.slice(0, -3) + 'y'; if (x.length > 4 && /(ches|shes|xes|sses)$/.test(x)) return x.slice(0, -2); if (x.length > 3 && x.endsWith('s') && !x.endsWith('ss')) return x.slice(0, -1); return x }
const words = (t: string) => (t.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !STOP.has(w.toLowerCase()))

export type Choice = Omit<KitItem, 'on' | 'why'>

/** Chooses what to load from the words of the task. Pure and instant: it runs on every key press. */
export function pick(task: string, kit: Choice[], remembered: Record<string, boolean> = {}, now: Record<string, boolean> = {}, enabled = true): KitItem[] {
  const said = new Map(words(task).map((w) => [stem(w), w]))
  const hit = (list: string[]) => list.map((w) => said.get(stem(w))).filter((w): w is string => !!w)
  const strong = (list: string[]) => list.filter((w) => !WEAK.has(stem(w)))
  const parts = (n: string) => words(n.replace(/([a-z])([A-Z])/g, '$1 $2'))
  // "legal:vendor-check" is the skill vendor-check of the plugin legal.
  const split = (n: string) => { const at = n.indexOf(':'); return { plugin: at > 0 ? n.slice(0, at) : '', own: n.slice(at + 1) } }
  /** The word that names it. A common word counts when the name has nothing else, or when another word of the task fits too. */
  const named = (n: string) => { const all = parts(n), got = hit(all), same = new Set(got.map(stem)); return strong(got)[0] ?? (same.size > 1 || (same.size === 1 && new Set(all.map(stem)).size === 1) ? got[0] : undefined) }
  // When the task names one skill of a plugin, the plugin's name does not bring the others along.
  // A skill that repeats the plugin's name, like "chisle:chisle-audit", needs a word of its own for that.
  const narrows = (k: Choice) => { const { plugin, own } = split(k.name), shared = new Set(parts(plugin).map(stem)); return !!named(own) && hit(parts(own)).some((w) => !shared.has(stem(w))) }
  const narrowed = new Set(kit.filter(narrows).map((k) => split(k.name).plugin))
  return kit.map((k) => {
    if (now[k.id] !== undefined) return { ...k, on: now[k.id]!, why: 'Your choice' }
    if (remembered[k.id] !== undefined) return { ...k, on: remembered[k.id]!, why: remembered[k.id] ? 'You turned it on here before' : 'You turned it off here before' }
    if (k.untrusted) return { ...k, on: false, why: 'Comes with this repository. Turn it on if you trust it' }
    if (!enabled) return { ...k, on: true, why: 'Choosing tools is off in Settings' }
    const { plugin, own } = split(k.name)
    const first = named(own) ?? (plugin && !narrowed.has(plugin) ? strong(hit(parts(plugin)))[0] : undefined) ?? hit(HINTS.filter(([re]) => re.test(own)).flatMap(([, w]) => w))[0]
    if (first) return { ...k, on: true, why: `You wrote “${first}”` }
    const desc = [...new Set(strong(hit(words(k.desc))))]
    if (desc.length >= 2) return { ...k, on: true, why: `You wrote “${desc[0]}” and “${desc[1]}”` }
    return { ...k, on: false, why: 'Left out: nothing in the task mentions it' }
  })
}

/** The agent a new session starts with. The programs are looked up at the same time, so one that is not listed yet may still be found. */
export const firstAgent = (agents: { kind: AgentKind; found: boolean }[]): AgentKind => (agents.find((a) => a.kind === 'claude')?.found === false && agents.find((a) => a.found)?.kind) || 'claude'
