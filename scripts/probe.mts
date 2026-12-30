// Temporary: what becomes of a loose program on Windows.
import { inspect, loginEnv } from '../src/service/find.ts'
import { Manager } from '../src/service/manager.ts'
import { all, tree } from '../src/service/procs.ts'
import { Store } from '../src/service/store.ts'
import { anthropic, sh } from '../test/fakes/anthropic.ts'
import { env, world } from '../test/fakes/world.ts'
const w = world('probe'), api = await anthropic(() => ({ text: 'ok' })), e = env(w, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' })
for (const k of Object.keys(process.env)) delete process.env[k]
Object.assign(process.env, e); await loginEnv(true)
const m = new Manager(new Store(w.data), () => {}, 400); m.agents = [await inspect('claude', undefined, false)]
api.script = (b: any) => (JSON.stringify(b.messages).includes('tool_result') ? { text: 'x', wait: 20_000 } : { tools: [sh('(node -e "setTimeout(()=>{},71000)" &) ; sleep 5')] })
const { id } = await m.create({ repo: w.repo, prompt: 'go', agent: 'claude', approvals: 'ask', setup: { copy: [], command: '' }, kit: [], remember: {} })
const s = () => m.store.sessions.get(id)!; setInterval(() => { for (const a of s()?.asks ?? []) m.answer(id, a.id, 'allow') }, 50)
const l = () => (m as any).live.get(id), t0 = Date.now()
for (let i = 0; i < 9; i++) {
  await new Promise((r) => setTimeout(r, 1500)); const list = await all(), t = l().pid ? tree(list, l().pid) : []
  console.log(`\n== ${((Date.now() - t0) / 1000).toFixed(1)}s results ${JSON.stringify(s().agents[0]!.items.map((x) => [x.verb, x.res]))} shown ${JSON.stringify(m.procs().map((p) => p.command.slice(0, 60)))} marks ${l().marks.map((k: any) => k.pid)} tree ${t.map((p) => p.pid)}`)
  for (const p of list) if (/71000|usr\\bin/.test(p.args) && !/claude\.exe/.test(p.args)) console.log(' ', p.pid, p.ppid, p.args.slice(0, 60), '…', p.args.slice(-60))
}
await m.stopAgent(id, 'main'); await new Promise((r) => setTimeout(r, 500)); console.log('left', (await all()).filter((p) => /71000/.test(p.args)).length); process.exit(0)
