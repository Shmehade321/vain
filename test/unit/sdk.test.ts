import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { billed } from '../../src/service/agents/claude.ts'
import { paid } from '../../src/service/find.ts'
import { ensure } from '../../src/service/sdk.ts'
import { clean } from '../../src/shared/settings.ts'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vain sdk-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const pack = (files: Record<string, string>) => gzipSync(Buffer.concat([...Object.entries(files).flatMap(([name, text]) => {
  const head = Buffer.alloc(512), body = Buffer.alloc(Math.ceil(Buffer.byteLength(text) / 512) * 512)
  head.write(name, 0); head.write(Buffer.byteLength(text).toString(8).padStart(11, '0'), 124); head.write('0', 156); body.write(text)
  return [head, body]
}), Buffer.alloc(1024)]))
const release = (p: Buffer, version = '1.2.3') => ({ version, integrity: `sha512-${createHash('sha512').update(p).digest('base64')}` })

test('the SDK is downloaded once, checked and replaced by a newer one', async () => {
  const p = pack({ 'package/sdk.mjs': 'export const query = 1\n'.repeat(60), 'package/LICENSE.md': 'theirs', 'package/deep/core.mjs': '' })
  const asked: string[] = [], get = async (u: string) => { asked.push(u); return p }
  let said = 0
  const at = await ensure(dir, release(p), () => said++, get)
  expect(fs.readFileSync(path.join(at, 'sdk.mjs'), 'utf8')).toBe('export const query = 1\n'.repeat(60)); expect(fs.readFileSync(path.join(at, 'LICENSE.md'), 'utf8')).toBe('theirs'); expect(fs.existsSync(path.join(at, 'deep/core.mjs'))).toBe(true)
  expect(await ensure(dir, release(p), () => said++, get)).toBe(at); expect(said).toBe(1); expect(asked).toEqual(['https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-1.2.3.tgz'])
  await ensure(dir, release(p, '1.3.0'), undefined, get); expect(fs.readdirSync(dir)).toEqual(['agent-sdk-1.3.0'])
})
test('a changed or strange download is refused and leaves nothing behind', async () => {
  const good = pack({ 'package/sdk.mjs': 'a' }), other = pack({ 'package/sdk.mjs': 'b' })
  await expect(ensure(dir, release(good), undefined, async () => other)).rejects.toThrow('not the file Anthropic published')
  for (const name of ['package/../../sdk.mjs', 'package/a\\..\\b', 'package//etc/x']) { const p = pack({ [name]: 'x' }); await expect(ensure(dir, release(p), undefined, async () => p)).rejects.toThrow('unexpected file') }
  expect(fs.readdirSync(dir)).toEqual([])
})
test('only an API key or a cloud provider pays for Claude', () => {
  expect(clean({ auth: { claude: 'plan', codex: 'plan' } }).auth).toEqual({ claude: 'key', codex: 'plan', antigravity: 'plan' })
  expect([{}, { CLAUDE_CODE_OAUTH_TOKEN: 'x' }, { ANTHROPIC_AUTH_TOKEN: 'x' }, { CLAUDE_CODE_USE_BEDROCK: '0' }, { CLAUDE_CODE_USE_BEDROCK: '1' }, { ANTHROPIC_API_KEY: 'x' }].map((e) => paid(e as Record<string, string>))).toEqual([false, false, false, false, true, true])
  expect(billed({ PATH: 'p', CLAUDE_CODE_OAUTH_TOKEN: 'x', CLAUDE_CODE_USE_BEDROCK: '1' })).toEqual({ PATH: 'p', CLAUDE_CODE_USE_BEDROCK: '1' })
  expect(billed({ PATH: 'p', CLAUDE_CODE_OAUTH_TOKEN: 'x', ANTHROPIC_AUTH_TOKEN: 'x', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_API_KEY: 'old' }, 'new')).toEqual({ PATH: 'p', ANTHROPIC_API_KEY: 'new' })
})
