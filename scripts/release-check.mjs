// Refuses a public release while a saving that is on by default has not been shown to keep quality.
import fs from 'node:fs'
import { read, summary, SAVINGS } from '../bench/summary.ts'
import { DEFAULTS } from '../src/shared/settings.ts'

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
if (version.includes('-preview')) { console.log(`${version} is a preview, so it may be built. Settings say which savings are not benchmarked.`); process.exit(0) }
const s = summary(read('bench/results')), problems = []
// The suggestion to start a new conversation changes nothing by itself, so there is nothing to measure.
for (const k of SAVINGS) if (DEFAULTS.savings[k] && !s[k]?.ok) problems.push(s[k] ? `${k}: ${s[k].passed} of ${s[k].of} tasks passed, ${s[k].before} without it.` : `${k}: no complete result. Run pnpm bench --agent claude --model NAME --savings none,${k}`)
if (!s.all?.ok) problems.push(s.all ? `all savings together: ${s.all.passed} of ${s.all.of} tasks passed, ${s.all.before} without them.` : 'all savings together: no complete result.')
for (const [k, r] of Object.entries(s)) console.log(`${k}: ${r.passed} of ${r.of} passed, ${r.before} without, ${r.fewer}% fewer cost-weighted tokens (${r.agents.join(', ')})`)
if (problems.length) { console.error(`\n${version} may not be released:\n- ${problems.join('\n- ')}`); process.exit(1) }
console.log(`${version} may be released.`)
