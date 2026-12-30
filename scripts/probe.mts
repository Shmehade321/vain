// Temporary: how Git Bash's programs hang together on Windows.
import { inspect, loginEnv } from '../src/service/find.ts'
import { Manager } from '../src/service/manager.ts'
import { all, tree } from '../src/service/procs.ts'
import { Store } from '../src/service/store.ts'
import { anthropic, sh } from '../test/fakes/anthropic.ts'
import { env, until, world } from '../test/fakes/world.ts'
const w = world('probe'), api = await anthropic(() => ({ text: 'ok' })), e = env(w, { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'sk-local-test-0001' })
for (const k of Object.keys(process.env)) delete process.env[k]
Object.assign(process.env, e); await loginEnv(true)
const m = new Manager(new Store(w.data), () => {}, 1000); m.agents = [await inspect('claude', undefined, false)]
for (const cmd of ['sleep 60', 'echo a; sleep 61; echo b', 'node -e "setTimeout(()=>{},62000)"', '(sleep 63 &) ; sleep 64']) {
  api.script = (b: any) => (JSON.stringify(b.messages).includes('tool_result') ? { text: 'x' } : { tools: [sh(cmd)] })
  const { id } = await m.create({ repo: w.repo, prompt: 'go', agent: 'claude', approvals: 'ask', setup: { copy: [], command: '' }, kit: [], remember: {} })
  const s = () => m.store.sessions.get(id)!
  for (let i = 0; i < 80; i++) { for (const a of s().asks) m.answer(id, a.id, 'allow'); await new Promise((r) => setTimeout(r, 100)) }; console.log(JSON.stringify(s().agents[0].items.map((i) => [i.verb, i.text, i.res])))
  const list = await all(), pid = (m as any).live.get(id).pid
  console.log('\n===', cmd, 'agent', pid); console.log('tree', tree(list, pid).map((p) => p.pid).join(' ')); console.log('shown', JSON.stringify(m.procs().map((p) => [p.command, p.state, p.kind])))
  for (const p of list) if (/sleep|bash|claude|node|conhost/i.test(p.args)) console.log(p.pid, p.ppid, p.at, list.some((x) => x.pid === p.ppid) ? '' : 'ORPHAN', p.args.slice(0, 260))
  await m.stopAgent(id, 'main'); await new Promise((r) => setTimeout(r, 1500))
  console.log('left after stop:', (await all()).filter((p) => /sleep|bash/i.test(p.args)).map((p) => `${p.pid} ${p.ppid} ${p.args.slice(0, 100)}`))
}
process.exit(0)
