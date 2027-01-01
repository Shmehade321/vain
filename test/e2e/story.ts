import fs from 'node:fs'
import path from 'node:path'
import { about, lastText, sh, type Reply, type Script } from '../fakes/anthropic.ts'
import type { World } from '../fakes/world.ts'

/** A small shop with a checkout test that fails for a real reason: the button is looked up under its old name. */
export function shop(w: World) {
  const put = (f: string, t: string, root = w.repo) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) }
  put('src/cart/useCart.js', "import { cartClient } from '../legacy/client.js'\n\nexport function useCart() {\n  const cart = cartClient.get()\n  return { items: cart.items, total: cart.total }\n}\n")
  put('src/checkout/Summary.js', "import { cartClient } from '../legacy/client.js'\n\nexport function summary() {\n  return 'Total ' + cartClient.total()\n}\n")
  put('src/legacy/client.js', "export const cartClient = {\n  get: () => ({ items: [], total: 0 }),\n  total: () => 0,\n}\n")
  put('docs/cart-api.md', '# Cart API v2\n\nPOST /v2/cart/items\nGET  /v2/cart\n\nPrices are now in minor units.\n')
  put('e2e/checkout.spec.js', "export const wait = 10_000\nexport const button = '#pay-button'\n")
  put('scripts/test.mjs', "import { wait, button } from '../e2e/checkout.spec.js'\nfor (let i = 0; i < 700; i++) console.log(`GET /api/items/${i} 200 ${i % 40}ms`)\nconsole.log('ok  cart keeps items after reload')\nconsole.log('ok  coupon applies once')\nif (button === '#pay-button') { console.error(`FAIL e2e/checkout.spec.js:42\\n  TimeoutError: waiting for ${button}\\n  1 failed, 11 passed`); process.exit(1) }\nconsole.log('12 passed')\n")
  put('scripts/dev.mjs', "console.log('Ready on http://localhost:3000')\nlet n = 0\nsetInterval(() => console.log(`GET /cart 200 (${++n})`), 1500)\n")
  put('scripts/check.mjs', "for (let i = 0; i < 900; i++) console.log(`checked src/module-${i}.js`)\nconsole.log('No errors')\n")
  put('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(node *)', 'Bash(git grep *)', 'Bash(sleep *)'] } }), w.home)
  w.git('add', '-A'); w.git('commit', '-qm', 'Shop')
  const skill = (n: string, d: string) => put(`.claude/skills/${n}/SKILL.md`, `---\nname: ${n}\ndescription: ${d}\n---\nFollow the steps.\n`, w.home)
  skill('playwright-tests', 'Write and debug end-to-end browser tests with Playwright, including flaky ones. Use for anything that drives a page.')
  skill('release-notes', 'Draft release notes from merged changes, group them by area, and prepare the changelog entry for the next version.')
  skill('db-migrations', 'Write safe Postgres schema migrations with backfills, lock timeouts and rollback steps for large tables.')
  skill('figma-handoff', 'Read Figma frames and turn spacing, color and type into design tokens and component props.')
  put('mcp.mjs', "import rl from 'node:readline'\nrl.createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === undefined) return; const r = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1' } } : m.method === 'tools/list' ? { tools: [{ name: 'open_page', description: 'Open a page', inputSchema: { type: 'object', properties: {} } }] } : {}; console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r })) })\n", w.home)
  const server = { command: 'node', args: [path.join(w.home, 'mcp.mjs')] }
  put('.claude.json', JSON.stringify({ mcpServers: { 'browser': server, 'postgres': { ...server, args: [...server.args, 'orders'] }, 'figma': { ...server, args: [...server.args, 'design'] } } }), w.home)
}

const count = (b: any) => JSON.stringify(b.messages).split('"tool_result"').length - 1
const agent = (description: string, prompt: string) => ({ name: 'Agent', input: { description, prompt, subagent_type: 'general-purpose' } })
export const TASK = 'Move checkout to the new cart API, and fix the flaky checkout test. Keep the old client until every page has switched.'

/** Plays the model's part. Everything else is real: Claude Code, its subagents, the commands and the files. */
export function story(dir: () => string, pace = 350): Script {
  const at = (f: string) => path.join(dir(), f)
  const read = (f: string) => ({ name: 'Read', input: { file_path: at(f) } }), edit = (f: string, a: string, b: string) => ({ name: 'Edit', input: { file_path: at(f), old_string: a, new_string: b } })
  const line = (steps: Reply[], b: any): Reply => ({ wait: pace, ...(steps[count(b)] ?? steps.at(-1)!) })
  return (b) => {
    if (about(b, 'List every use')) return line([{ tools: [sh('git grep -n cartClient')] }, { tools: [read('src/cart/useCart.js')] }, { text: 'Three files use the old client. `Summary.js` also formats a price, which is now in minor units.' }], b)
    if (about(b, 'Switch the checkout pages')) return line([{ tools: [read('src/checkout/Summary.js')] }, { tools: [edit('src/checkout/Summary.js', "'Total ' + cartClient.total()", "'Total ' + (cartV2.get().total / 100).toFixed(2)")] }, { tools: [edit('src/checkout/Summary.js', "import { cartClient } from '../legacy/client.js'", "import { cartV2 } from '../cart/v2.js'")] }, { tools: [sh('node scripts/check.mjs')] }, { tools: [{ name: 'Write', input: { file_path: at('src/cart/v2.js'), content: "export const cartV2 = {\n  get: () => ({ items: [], total: 0 }),\n}\n" } }] }, { tools: [sh('sleep 45 && node scripts/check.mjs')] }, { text: 'The checkout pages use the new client.' }], b)
    if (about(b, 'Get the checkout tests passing')) {
      if (JSON.stringify(b.messages).includes('The person you are working for')) return lastText(b).includes('12 passed') || count(b) > 9 ? { text: 'Fixed. The button is now `#pay-now`, so the test was looking for an element that no longer exists. All 12 checkout tests pass.' } : count(b) === 7 ? { wait: pace, tools: [edit('e2e/checkout.spec.js', "'#pay-button'", "'#pay-now'")] } : { wait: pace, tools: [sh('node scripts/test.mjs')] }
      return line([{ tools: [read('e2e/checkout.spec.js')] }, { text: 'The test waits 10 seconds for the pay button. I’ll raise the wait and run it again.', tools: [edit('e2e/checkout.spec.js', '10_000', '15_000')] }, { tools: [sh('node scripts/test.mjs')] }, { tools: [edit('e2e/checkout.spec.js', '15_000', '20_000')] }, { tools: [sh('node scripts/test.mjs')] }, { tools: [edit('e2e/checkout.spec.js', '20_000', '25_000')] }, { tools: [sh('node scripts/test.mjs')] }], b)
    }
    if (about(b, 'Convert the cart hooks to')) return line([{ tools: [read('src/cart/useCart.js')] }, { tools: [edit('src/cart/useCart.js', 'total: cart.total', 'total: cart.total / 100')] }, { tools: [sh('sleep 40')] }, { text: 'The cart hook converts prices from minor units.' }], b)
    if (!about(b, 'Move checkout')) return { text: 'Done.' }
    if (lastText(b).includes('task-notification')) return { wait: pace, text: 'One part is done. I’m waiting for the others.' }
    return line([
      { text: 'I’ll read the new API first, then split the work.', tools: [read('docs/cart-api.md')] },
      { tools: [sh('node scripts/dev.mjs', { run_in_background: true, description: 'Start the dev server' })] },
      { text: 'The work splits cleanly into **four parts**, so I’m giving each one to a subagent with only the files it needs:\n\n1. Map every use of the old client\n2. Update the checkout pages\n3. Convert the cart hooks\n4. Fix `checkout.spec.js`', tools: [agent('Map cart calls', 'List every use of the old cart client, and what each one needs to change.')] },
      { tools: [agent('Update checkout pages', 'Switch the checkout pages to the new cart client. Do not touch tests.')] },
      { tools: [agent('Migrate cart hooks', 'Convert the cart hooks to minor units.')] },
      { tools: [agent('Fix checkout tests', 'Get the checkout tests passing against the new cart API.')] },
      { text: 'Four subagents are working. I’ll put their changes together when they finish.' },
    ], b)
  }
}
