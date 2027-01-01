import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Task } from './tasks.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
/** Skills no task needs, like the ones that pile up in a real setup. One we looked at had 63 for Claude and 197 for Codex. */
export const SKILLS = ['kubernetes-rollout', 'brand-voice', 'quarterly-slides', 'terraform-modules', 'ios-screens', 'warehouse-models', 'incident-postmortem', 'podcast-editing', 'figma-tokens', 'contract-redlines', 'grafana-panels', 'translation-memory',
  ...['salesforce', 'kafka', 'android', 'webinar', 'payroll', 'podcast', 'newsletter', 'snowflake', 'onboarding', 'trademark', 'airflow', 'shopify'].flatMap((n) => [`${n}-handbook`, `${n}-audits`, `${n}-rollouts`, `${n}-dashboards`])]
const about = (n: string) => `Guides ${n.replace('-', ' ')} from start to finish. Covers the naming rules, the review steps, the approval list, common mistakes with their remedies, and the templates the group has agreed on. Consult it whenever ${n.replace('-', ' ')} come up, before anything is drafted, and again before it is handed over.`

const put = (dir: string, files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t) } }

/** The test command prints a long request log first, as many real ones do. */
const RUNNER = `import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
for (let i = 0; i < 400; i++) console.log(\`[setup] \${String(i).padStart(4, '0')} seeded record \${(i * 7919) % 100003} into the test database in \${i % 9} ms\`)
const files = readdirSync('test').filter((f) => f.endsWith('.test.js')).map((f) => 'test/' + f)
process.exit(spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1)
`
export function make(task: Task, dir: string) {
  put(dir, {
    'package.json': JSON.stringify({ name: 'shop', private: true, type: 'module', scripts: { test: 'node scripts/test.mjs' } }, null, 2) + '\n',
    'README.md': '# Shop\n\nPlain JavaScript for Node, no dependencies. Code is in `src`, tests in `test`. Run them with `npm test`.\n',
    'scripts/test.mjs': RUNNER,
    'test/base.test.js': "import test from 'node:test'\ntest('the runner works', () => {})\n",
    'tools/server.mjs': fs.readFileSync(path.join(here, 'kit/server.mjs'), 'utf8'),
    '.mcp.json': JSON.stringify({ mcpServers: { tracker: { command: 'node', args: ['tools/server.mjs'] } } }, null, 2) + '\n',
    ...Object.fromEntries(['.claude', '.agents'].flatMap((d) => SKILLS.map((n) => [`${d}/skills/${n}/SKILL.md`, `---\nname: ${n}\ndescription: ${about(n)}\n---\n\nAsk the owner of the ${n.replace('-', ' ')} first.\n`]))),
    ...task.files,
  })
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Benchmark', '-c', 'user.email=benchmark@example.com', '-c', 'core.autocrlf=false', ...a], { cwd: dir, stdio: 'pipe' })
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'start')
}
export const solve = (task: Task, dir: string) => put(dir, task.answer)

/** Runs the hidden test from a folder the agent never had. */
export function check(task: Task, dir: string, scratch: string, limit = 30_000): { pass: boolean; out: string } {
  fs.mkdirSync(scratch, { recursive: true })
  const file = path.join(scratch, `${task.id}.test.mjs`)
  fs.writeFileSync(file, `import t from 'node:test'\nimport assert from 'node:assert/strict'\nimport nodePath from 'node:path'\nimport { pathToFileURL } from 'node:url'
const { deepEqual: eq, ok, rejects, throws } = assert, dir = ${JSON.stringify(dir)}
const at = (p) => nodePath.join(dir, p), load = (p) => { const [f, q] = p.split('?'); return import(pathToFileURL(at(f)).href + (q ? '?' + q : '')) }
${task.hidden}\n`)
  const r = spawnSync(process.execPath, ['--test', `--test-timeout=${limit}`, file], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_OPTIONS: '', NODE_TEST_CONTEXT: undefined } })
  return { pass: r.status === 0, out: `${r.stdout}\n${r.stderr}` }
}
