// Refuses a public release while a saving that is on by default has not been shown to keep quality.
import fs from 'node:fs'
import { code, read, summary, PROVE } from '../bench/summary.ts'
import { DEFAULTS } from '../src/shared/settings.ts'

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
if (version.includes('-preview')) { console.log(`${version} is a preview, so it may be built. Settings say which savings are not benchmarked.`); process.exit(0) }
const now = code(), rows = read('bench/results'), s = summary(rows.filter((r) => r.code === now)), problems = []
if (rows.some((r) => r.code !== now)) console.log('Results from before the savings last changed are not counted.')
const missing = (r) => ['claude', 'codex'].filter((a) => !r?.agents.some((x) => x.startsWith(a)))
// Holding a stuck agent and suggesting a new conversation only ask the person, so they may be on without a result.
for (const k of PROVE) if (DEFAULTS.savings[k] && (!s[k]?.ok || missing(s[k]).length)) problems.push(s[k] && !s[k].ok ? `${k}: ${s[k].passed} of ${s[k].of} tasks passed, ${s[k].before} without it.` : `${k}: no complete result for ${missing(s[k]).join(' and ')}. Run pnpm bench --agent ${missing(s[k])[0]} --model NAME --savings none,${k}`)
if (PROVE.every((k) => DEFAULTS.savings[k]) && (!s.all?.ok || missing(s.all).length)) problems.push(s.all && !s.all.ok ? `all savings together: ${s.all.passed} of ${s.all.of} tasks passed, ${s.all.before} without them.` : `all savings together: no complete result for ${missing(s.all).join(' and ')}.`)
for (const [k, r] of Object.entries(s)) console.log(`${k}: ${r.passed} of ${r.of} passed, ${r.before} without, ${r.fewer}% fewer cost-weighted tokens (${r.agents.join(', ')})`)
if (problems.length) { console.error(`\n${version} may not be released:\n- ${problems.join('\n- ')}`); process.exit(1) }
console.log(`${version} may be released.`)
