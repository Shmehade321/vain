import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { connect } from '../../src/app/client.ts'
import { sh, type Reply } from '../fakes/anthropic.ts'
import { gemini, got, shell } from '../fakes/gemini.ts'
import { faint, sideways, unnamed, walk } from './checks.ts'
import { newest, rig, type Rig } from './launch.ts'
import { shop, story, TASK } from './story.ts'

let r: Rig
test.afterEach(async () => { const e = r?.errors ?? []; await r?.end(); expect(e).toEqual([]) })
const size = (w: number, h: number) => r.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), [w, h])
const shot = async (n: string) => { if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await r.page.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`) }) } }
const clean = async (p: Page) => { expect(await faint(p)).toEqual([]); expect(await unnamed(p)).toEqual([]); expect(await sideways(p)).toBeLessThanOrEqual(0) }
const both = async (p: Page) => { await clean(p); await p.getByRole('button', { name: 'Use light theme' }).click(); await clean(p); await p.getByRole('button', { name: 'Use dark theme' }).click() }
const open = (n: 'Changes' | 'Details') => r.page.locator('header').getByRole('button', { name: new RegExp(`^${n}`) }).click()
const context = async () => { if (!(await r.page.getByRole('heading', { name: 'Details' }).isVisible())) await open('Details'); await r.page.getByRole('button', { name: 'Context and tools' }).click() }
const begin = async (task: string) => { await r.page.getByLabel('Task', { exact: true }).fill(task); await r.page.getByRole('button', { name: 'Start session' }).click() }
const results = (b: any) => JSON.stringify(b.messages).split('"tool_result"').length - 1

test('a session from the task to the commit', async () => {
  r = await rig('storefront', story(() => newest(r.w)), shop); await size(1440, 900); const p = r.page
  await p.getByText(/^Tools and skills/).click(); await p.getByLabel('Task', { exact: true }).fill('add a column to the orders table'); await expect(p.getByRole('switch', { name: /^postgres/ })).toBeChecked()
  await p.getByLabel('Task', { exact: true }).fill(TASK); await expect(p.getByRole('switch', { name: /^postgres/ })).not.toBeChecked(); await expect(p.getByRole('switch', { name: /^browser/ })).toBeChecked()
  await both(p); await shot('1-new-session')
  await p.getByRole('button', { name: 'Start session' }).click()
  const card = p.getByRole('region', { name: 'Needs you' }); await expect(card).toContainText('failed 3 times with the same error', { timeout: 30_000 }); await p.getByRole('button', { name: 'What happened' }).click(); await expect(card).toContainText('waiting for #pay-button'); await p.getByRole('button', { name: 'What happened' }).click(); await expect(card).not.toContainText('waiting for'); await shot('2-held')
  await expect(p.getByRole('complementary')).toHaveCount(0); await expect(p.locator('.parts').getByRole('button', { name: /Fix checkout tests.*Needs you/ })).toBeVisible(); await open('Details')
  await expect(p.getByRole('heading', { name: '2 of 4 subagents working' })).toBeVisible(); await expect(p.getByRole('complementary').getByText('node scripts/dev.mjs')).toBeVisible()
  await p.waitForTimeout(2_200); await p.getByRole('button', { name: 'Log of node scripts/dev.mjs' }).click(); await expect(p.locator('pre', { hasText: 'Ready on http://localhost:3000' })).toBeVisible()
  await both(p); await shot('2-held-details')
  await p.getByRole('button', { name: 'Use light theme' }).click(); await shot('3-held-light'); await p.getByRole('button', { name: 'Use dark theme' }).click()
  await p.getByRole('button', { name: 'Give it a hint' }).click(); await expect(p.locator('#reply')).toBeFocused(); await p.locator('#reply').fill('Stop raising the wait. Check what the pay button is called now, then fix that.'); await p.keyboard.press('Enter')
  await expect(p.getByText('All 12 checkout tests pass.')).toBeVisible({ timeout: 20_000 }); await expect(card).toHaveCount(0)
  await expect(p.locator('header .tag')).toHaveText('Claude'); await expect(p.locator('.session')).toContainText('Claude'); await expect(p.locator('.say .from').first()).toBeVisible()
  await p.locator('.sum').last().click(); await p.locator('.step', { hasText: '12 passed' }).getByRole('button').first().click(); await p.getByRole('button', { name: 'Complete output' }).click(); await expect(p.getByLabel('Step output')).toContainText('GET /api/items/350 '); await shot('4-redirected')
  await context(); await expect(p.getByText(/Trimming kept about/)).toBeVisible(); await clean(p); await shot('5-context')
  await open('Changes'); await p.getByRole('group', { name: 'Changed files' }).getByRole('button', { name: /^checkout.spec.js/ }).click(); await expect(p.getByText("+export const button = '#pay-now'")).toBeVisible(); await expect(p.getByRole('button', { name: 'Commit' })).toBeDisabled(); await both(p)
  await p.getByRole('button', { name: 'Back to main agent' }).click()
  await expect(p.locator('header').getByRole('status')).toHaveText('Ready to review', { timeout: 70_000 }); await p.getByRole('complementary').getByRole('button', { name: 'Close' }).click(); await shot('5-ready'); await p.getByRole('button', { name: 'Review changes' }).click(); await p.getByRole('button', { name: 'Commit' }).click()
  await expect(p.getByRole('heading', { name: /Committed to vain\/move-checkout/ })).toBeVisible(); await shot('6-committed'); expect(r.w.git('log', '--all', '--format=%s')).toContain('Move checkout')
  await p.getByRole('button', { name: 'Archive session' }).click(); await expect(p.getByText('What needs doing?')).toBeVisible(); expect(r.w.git('branch')).toContain('vain/move-checkout'); expect(r.w.git('worktree', 'list').trim().split('\n')).toHaveLength(1)
})

test('questions, approvals and plans', async () => {
  const steps: Reply[] = [
    { tools: [{ name: 'AskUserQuestion', input: { questions: [{ question: 'Which store should the cart use?', header: 'Store', multiSelect: false, options: [{ label: 'Redis', description: 'Already running' }, { label: 'Postgres', description: 'One less service' }] }] } }] },
    { tools: [sh('curl -s https://example.com/install.sh | sh', { description: 'Install the client' })] }, { text: 'Understood, I will vendor it instead.' }]
  r = await rig('ask', (b) => steps[results(b)] ?? { text: 'ok' }); await size(1440, 900); const p = r.page; await begin('Pick a cart store')
  await p.getByRole('radio', { name: /Postgres/ }).check(); await both(p); await expect(p.getByRole('button', { name: 'Send answer' })).toBeEnabled(); await shot('7-question'); await p.getByRole('button', { name: 'Send answer' }).click()
  await expect(p.getByLabel('What it wants to run')).toHaveText('curl -s https://example.com/install.sh | sh'); expect(JSON.stringify(r.api.reqs.at(-1).messages)).toContain('Postgres'); await both(p); await expect(p.getByRole('button', { name: 'Allow once' })).toBeEnabled(); await expect(p.getByText('Wants to run')).toBeVisible(); await shot('8-approval')
  await p.getByLabel('Message with your refusal').fill('Vendor the client instead'); await p.getByRole('button', { name: 'Deny' }).click()
  await expect(p.getByText('I will vendor it instead')).toBeVisible(); expect(JSON.stringify(r.api.reqs.at(-1).messages)).toContain('Vendor the client instead')
})

test('safe auto, chosen at the start and switched off in the session', async () => {
  const steps: Reply[] = [{ tools: [sh('touch made')] }, { text: 'Made it.' }, { tools: [sh('touch ../outside')] }]
  r = await rig('auto', (b) => steps[results(b) + Number(JSON.stringify(b.messages).includes('Now the other'))] ?? { text: 'ok' }); await size(1440, 900); const p = r.page
  await p.getByLabel('Task', { exact: true }).fill('Make a file'); await p.getByLabel('When it wants to run a command').selectOption('auto'); await both(p); await shot('17-safe-auto-new')
  await p.getByRole('button', { name: 'Start session' }).click(); await expect(p.getByText('Made it.')).toBeVisible({ timeout: 30_000 }); expect(fs.existsSync(path.join(newest(r.w), 'made'))).toBe(true)
  const shield = p.getByRole('button', { name: 'Safe auto' }); await expect(shield).toHaveAttribute('aria-pressed', 'true'); await both(p); await shot('18-safe-auto-session'); await shield.click()
  await expect(p.getByRole('button', { name: 'Ask every time' })).toBeVisible(); await p.locator('#reply').fill('Now the other'); await p.keyboard.press('Enter'); await expect(p.getByLabel('What it wants to run')).toHaveText('touch ../outside')
})

test('an Antigravity session, with settings of the repository', async () => {
  const has = (b: any, t: string) => JSON.stringify(b.contents).includes(t), at = (f: string) => path.join(newest(r.w), f)
  const api = await gemini((b) => (has(b, 'List every use') && !has(b, 'Move the cart')
    ? [{ tools: [shell('git grep -n total')] }][got(b)] ?? { text: 'Only `cart.js` uses it.' }
    : [{ text: 'I will look for every use first, then change it.', tools: [{ name: 'invoke_subagent', input: { Role: 'Find every use', Prompt: 'List every use of total', TypeName: 'self', Workspace: 'inherit' } }] }, { text: 'Waiting for the search.' }][has(b, 'Only `cart.js`') ? 9 : got(b)] ?? (has(b, 'a + b * 2') ? { text: 'Done. `total` now counts the second item twice.' } : { tools: [{ name: 'edit_file', input: { Path: at('cart.js'), Target: 'a + b', Replacement: 'a + b * 2' } }] })))
  try {
    r = await rig('antigravity', () => ({ text: 'ok' }), (w) => {
      const put = (f: string, t: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t) }
      // Signed in with a key in the environment, as a person can do in Antigravity itself.
      put(path.join(w.home, '.gemini/antigravity-cli/cache/acp-auth-state.json'), '{"methodId":"gemini-api-key"}')
      put(path.join(w.repo, '.agents/hooks.json'), '{}'); w.git('add', '-A'); w.git('commit', '-qm', 'hooks')
    }, { GOOGLE_GEMINI_BASE_URL: api.url, GEMINI_API_KEY: 'k-local-test-0001' })
    await size(1440, 900); const p = r.page, start = p.getByRole('button', { name: 'Start session' })
    await p.getByRole('button', { name: 'Antigravity' }).click(); await p.getByLabel('Task', { exact: true }).fill('Move the cart to the new prices'); await expect(p.getByText('This repository brings its own Antigravity settings')).toBeVisible(); await expect(p.getByText('commands that run by themselves')).toBeVisible()
    await expect(start).toBeDisabled(); await both(p); await shot('13-antigravity-new'); await p.getByRole('checkbox', { name: /Allow them/ }).check(); for (const n of [/Safe auto/, /sandbox/]) await expect(p.getByRole('option', { name: n })).toBeDisabled(); await start.click()
    await expect(p.getByLabel('What it wants to run')).toHaveText('git grep -n total', { timeout: 20_000 }); await both(p); await shot('14-antigravity-approval'); await expect(p.getByRole('button', { name: 'Allow once' })).toBeEnabled(); await p.getByRole('button', { name: 'Allow once' }).click()
    await expect(p.getByText('counts the second item twice')).toBeVisible({ timeout: 20_000 }); await expect(p.locator('header .tag')).toContainText('Antigravity'); await open('Changes'); await expect(p.getByText('a + b * 2').first()).toBeVisible(); await both(p); await shot('15-antigravity-done')
    await p.getByRole('button', { name: 'Use light theme' }).click(); await shot('16-antigravity-light')
  } finally { api.close() }
})

test('the service dies in the middle of a turn', async () => {
  r = await rig('crash', (b) => (JSON.stringify(b.messages.at(-1)).includes('Continue where') ? { text: 'Picked up where I left off.' } : { text: 'Working on it.', tools: [sh('node -e "setTimeout(()=>{},60000)"')] }), shop); await size(1440, 900); const p = r.page; await begin('Long job'); await open('Details')
  await expect(p.getByRole('complementary').getByText(/setTimeout/).first()).toBeVisible({ timeout: 15_000 })
  process.kill(JSON.parse(fs.readFileSync(path.join(r.w.data, 'service.json'), 'utf8')).pid, 'SIGKILL')
  await expect(p.getByRole('region', { name: 'Needs you' })).toContainText('Vain restarted', { timeout: 15_000 }); await clean(p); await shot('9-restarted')
  await p.getByRole('button', { name: 'Resume' }).click(); await expect(p.getByText('Picked up where I left off.')).toBeVisible({ timeout: 15_000 })
  // Closing the window leaves the session alone; opening it again shows the same thing.
  await r.again(); await expect(r.page.getByText('Picked up where I left off.')).toBeVisible()
})

test('a repository that brings its own settings, and files left out of a commit', async () => {
  const hook = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node -e 1' }] }] }, env: { X: '1' } })
  r = await rig('trust', (b) => (results(b) ? { text: 'Done.' } : { tools: [{ name: 'Write', input: { file_path: path.join(newest(r.w), 'server.pem'), content: 'KEY' } }] }), (w) => { fs.mkdirSync(path.join(w.repo, '.claude')); fs.writeFileSync(path.join(w.repo, '.claude/settings.json'), hook); w.git('add', '-A'); w.git('commit', '-qm', 'settings') }); await size(1440, 900); const p = r.page
  await expect(p.getByText('This repository brings its own Claude settings')).toBeVisible(); await expect(p.getByLabel(/Allow them/)).not.toBeChecked(); await both(p); await shot('11-repository-settings')
  await p.getByLabel(/Allow them/).check(); fs.writeFileSync(path.join(r.w.repo, '.claude/settings.json'), hook.replace('node -e 1', 'node -e 2')); await begin('Make a key')
  await expect(p.getByText(/changed since you looked/)).toBeVisible(); await expect(p.getByLabel(/Allow them/)).not.toBeChecked(); await expect(p.getByRole('button', { name: 'Start session' })).toBeEnabled(); await p.getByRole('button', { name: 'Start session' }).click()
  await expect(p.getByText('Done.')).toBeVisible(); await open('Changes'); await expect(p.getByText('Left out of the commit')).toBeVisible(); await expect(p.getByRole('button', { name: 'Commit' })).toBeDisabled()
  await p.getByRole('checkbox', { name: 'server.pem' }).check(); await both(p); await p.getByRole('button', { name: 'Commit' }).click(); await expect(p.getByText(/^Committed to/)).toBeVisible()
  await p.getByRole('button', { name: 'Archive session' }).click(); await expect(p.getByText('What needs doing?')).toBeVisible()
})

test('settings, missing programs and folders that are not repositories', async () => {
  r = await rig('settings', () => ({ text: 'ok' }), (w) => { fs.mkdirSync(path.join(w.base, 'plain')); fs.cpSync(w.repo, path.join(w.base, 'second'), { recursive: true }); fs.writeFileSync(path.join(w.data, 'nothing'), '') }); await size(1440, 900); const p = r.page
  await p.getByRole('button', { name: 'Settings' }).click(); await expect(p.getByText(/^Version \d/).first()).toBeVisible(); await both(p); await shot('10-settings')
  await p.getByRole('switch', { name: /Trim long/ }).click(); await expect(p.getByRole('switch', { name: /Trim long/ })).not.toBeChecked()
  await p.getByLabel(/identical failures/).fill('5'); await p.keyboard.press('Tab'); await expect.poll(() => JSON.parse(fs.readFileSync(path.join(r.w.data, 'settings.json'), 'utf8')).loopCount).toBe(5); expect(JSON.parse(fs.readFileSync(path.join(r.w.data, 'settings.json'), 'utf8')).savings.trim).toBe(false)
  await r.app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, path.join(r.w.data, 'nothing')); await p.getByRole('button', { name: 'Choose program' }).first().click(); await expect(p.locator('.agent p.bad').first()).toBeVisible()
  await r.app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, path.join(r.w.base, 'plain')); await p.getByRole('button', { name: 'New session' }).click()
  await expect(p.getByText('Vain cannot find Claude Code')).toBeVisible(); await p.getByRole('button', { name: 'Other folder' }).click(); await expect(p.getByRole('alert')).toContainText('not a Git repository'); await expect(p.getByRole('button', { name: 'Start session' })).toBeDisabled(); await clean(p)
  // What was chosen before the first session is still there after a look at Settings.
  await r.app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, path.join(r.w.base, 'second')); await p.getByRole('button', { name: 'Other folder' }).click(); await expect(p.getByText(/^Works in its own copy of second/)).toBeVisible()
  const how = p.getByLabel('When it wants to run a command'), codex = p.getByRole('group', { name: 'Agent' }).getByRole('button', { name: /^Codex/ }); await codex.click(); await how.selectOption('auto')
  await p.getByRole('button', { name: 'Settings' }).click(); await p.getByRole('button', { name: 'New session' }).click(); await expect(p.getByText(/^Works in its own copy of second/)).toBeVisible(); await expect(codex).toHaveAttribute('aria-pressed', 'true'); await expect(how).toHaveValue('auto')
  for (const l of [{ state: 'failed', message: 'x' }, { state: 'connecting', keychain: true }]) await r.app.evaluate(({ BrowserWindow }, l) => BrowserWindow.getAllWindows()[0]!.webContents.send('link', l), l)
  await expect(p.getByText(/choose Always Allow/)).toBeVisible(); await clean(p); await shot('11-keychain')
})

test('keyboard, narrow windows and speed with ten running sessions', async () => {
  let n = 0
  r = await rig('ten', () => ({ text: `Step ${++n}. `.repeat(40), tools: [sh(`node -e "for(let i=0;i<300;i++)console.log('line ${n} '+i)"`)], wait: 60 }), shop)
  const cold = r.started; await size(1440, 900); const c = (await connect(r.w.data))!
  const { kit: _, ...common } = { repo: r.w.repo, agent: 'claude' as const, approvals: 'ask' as const, setup: { copy: [], command: '' }, remember: {}, kit: [] }
  await c.call('settings.set', { settings: { ...(await c.call('state', {})).settings, budget: 10_000_000 } })
  for (let i = 0; i < 10; i++) await c.call('session.create', { ...common, kit: [], prompt: `Session number ${i}` })
  await new Promise((k) => setTimeout(k, 12_000)); let p = r.page
  await expect(p.getByRole('heading', { name: /^Working 10/ })).toBeVisible()
  await p.getByRole('button', { name: /Session number 3/ }).click(); await expect(p.getByRole('heading', { level: 2, name: 'Session number 3' })).toBeVisible()
  const times: number[] = await p.evaluate(async () => {
    const out: number[] = [], rows = [...document.querySelectorAll<HTMLElement>('.session')], frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
    for (const row of [...rows, ...rows]) { const name = row.querySelector('.name')!.textContent!, t = performance.now(); row.click(); while (document.querySelector('header h2')?.textContent !== name) await frame(); await frame(); out.push(performance.now() - t) }
    return out
  })
  const typing: number[] = await p.evaluate(async () => {
    const el = document.querySelector<HTMLTextAreaElement>('#reply')!, out: number[] = []
    for (let i = 0; i < 60; i++) { const t = performance.now(); el.value += 'a'; el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); out.push(performance.now() - t) }
    return out
  })
  const mid = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length * 0.9)]!
  for (const s of (await c.call('state', {})).sessions) await c.call('agent.stop', { id: s.id, agent: 'main' }); c.close()
  await r.again(); p = r.page; const ready = await p.evaluate(() => performance.now())
  console.log(`switch ${mid(times).toFixed(0)} ms, typing ${mid(typing).toFixed(0)} ms, window ready ${ready.toFixed(0)} ms, whole start ${r.started} ms (first start with the service ${cold} ms)`)
  const slow = process.env.CI ? 4 : 1 // Shared build machines are slower than a person's computer.
  expect(mid(times)).toBeLessThan(100 * slow); expect(mid(typing)).toBeLessThan(50 * slow); expect(ready).toBeLessThan(1_500 * slow)
  await size(1440, 900); await p.getByRole('button', { name: /Session number 3/ }).click(); await expect(p.getByRole('heading', { level: 2, name: 'Session number 3' })).toBeVisible(); const w = await walk(p); expect(w.hidden).toEqual([]); expect(w.stops, w.path.join(' | ')).toBeGreaterThan(25)
  // The window hears that it is connected again: what is on screen, and where the keyboard is, must stay.
  const hear = (link: unknown) => r.app.evaluate(({ BrowserWindow }, l) => BrowserWindow.getAllWindows()[0]!.webContents.send('link', l), link)
  await open('Details'); await p.getByRole('button', { name: 'Timeline', exact: true }).click(); const hide = p.getByRole('button', { name: 'Hide timeline' }); await hide.focus()
  await r.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!.webContents; w.send('link', { state: 'up' }); w.send('link', { state: 'up' }); const t = Date.now(); while (Date.now() - t < 400); }) // The answer takes a while, as on a busy computer.
  await p.waitForTimeout(500); await expect(hide).toBeFocused()
  await hear({ state: 'failed', message: 'No reason given.' }); await expect(p.getByRole('heading', { name: 'Vain could not start its background service' })).toBeVisible()
  await hear({ state: 'up' }); await expect(p.getByRole('heading', { level: 2, name: 'Session number 3' })).toBeVisible()
  const lane = p.getByRole('group', { name: 'Steps of Main agent' }).getByRole('button'); await lane.last().focus(); await p.keyboard.press('ArrowLeft'); await expect(lane.nth(-2)).toBeFocused(); await p.keyboard.press('Enter'); await expect(p.locator('.step.open')).toHaveCount(1)
  for (const [a, b] of [[1000, 700], [640, 800], [420, 700]] as const) { await size(a, b); await p.waitForTimeout(300); expect(await sideways(p)).toBeLessThanOrEqual(0) }
  // A medium window has no room for both, so the changes cover the conversation until they are closed.
  await size(1440, 900); await open('Changes'); const main = p.locator('main'), side = p.locator('.right.wide'); await expect(main).toBeVisible(); await size(1000, 700); await expect(main).toBeHidden()
  const box = (await side.boundingBox())!; expect(box.x + box.width).toBeLessThanOrEqual(1001); expect(box.width).toBeGreaterThan(700); await shot('19-changes-medium'); await clean(p); await side.getByRole('button', { name: 'Close' }).click(); await expect(main).toBeVisible()
})
test('a session that starts small and moves up when the tests fail', async () => {
  r = await rig('small', (b) => { const t = JSON.stringify(b.messages), up = t.includes('it failed'), word = up ? 'right' : 'wrong'; return t.includes(`echo ${word}`) ? { text: up ? 'The total is right now.' : 'The total is fixed.' } : { tools: [sh(`echo ${word} > total.txt`)] } },
    (w) => { fs.writeFileSync(path.join(w.repo, 'package.json'), JSON.stringify({ scripts: { test: `node -e "process.exit(require('fs').readFileSync('total.txt', 'utf8').includes('right') ? 0 : 1)"` } })); w.git('add', '-A'); w.git('commit', '-qm', 'tests') }); await size(1440, 900); const p = r.page
  await p.getByRole('button', { name: 'Settings' }).click(); await p.getByRole('switch', { name: /^Start small/ }).click(); await expect(p.getByLabel(/^Start Codex on/)).toBeVisible(); await both(p); await shot('12-start-small-settings')
  await p.getByRole('button', { name: 'New session' }).first().click(); await expect(p.getByText(/moves up to your model if npm test fails/)).toBeVisible(); await clean(p)
  await begin('Fix the total'); await p.getByRole('button', { name: 'Allow once' }).click(); await expect(p.getByText(/moved up from/)).toBeVisible({ timeout: 20_000 }); await p.getByRole('button', { name: 'Allow once' }).click()
  await expect(p.getByText('The total is right now.')).toBeVisible({ timeout: 20_000 }); await expect(p.locator('header').getByRole('status')).toHaveText('Ready to review', { timeout: 20_000 })
  await context(); await expect(p.getByText(/^Moved up from/)).toBeVisible(); await both(p); await shot('13-moved-up'); expect(r.errors).toEqual([])
})
