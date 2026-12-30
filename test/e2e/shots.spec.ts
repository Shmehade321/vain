import { test } from '@playwright/test'
import { newest, rig, type Rig } from './launch.ts'
import { shop, story, TASK } from './story.ts'
let r: Rig | undefined
test.afterEach(async () => { await r?.end() })
test('look', async () => {
  r = await rig('storefront', story(() => newest(r!.w)), shop)
  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900)); const p = r.page, shot = (n: string) => p.screenshot({ path: `/tmp/shots/${n}.png` })
  await p.getByLabel('Task').fill(TASK); await p.waitForTimeout(800)
  await p.getByRole('button', { name: 'Start session' }).click()
  await p.getByText('failed 3 times').first().waitFor({ timeout: 30000 }).finally(() => shot('held'))
  await p.waitForTimeout(2500); await shot('held')
  await p.getByRole('button', { name: 'Redirect' }).click(); await p.waitForTimeout(300); await shot('redirect')
  await p.getByRole('button', { name: 'Send' }).click(); await p.waitForTimeout(5000); await shot('fixed')
  for (const t of ['Processes', 'Context', 'Changes']) { await p.getByRole('button', { name: new RegExp(`^${t}:`) }).click(); await p.waitForTimeout(900); await shot(t) }
  console.log('ERRORS', r.errors)
})
