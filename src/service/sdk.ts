import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { UserError } from '../shared/protocol.ts'

/** Which release this build of vain was tested with, and the fingerprint npm gives for it. Missing when run from source. */
declare const __SDK__: { version: string; integrity: string } | undefined
type Sdk = typeof import('@anthropic-ai/claude-agent-sdk')
export interface Release { version: string; integrity: string }

let loaded: Sdk | undefined, loading: Promise<Sdk> | undefined
/** Anthropic's Agent SDK. Call `loadSdk` first. */
export function sdk(): Sdk { if (!loaded) throw new Error("Anthropic's Agent SDK is not loaded"); return loaded }

/**
 * Loads Anthropic's Agent SDK. It is not part of vain and not under vain's license, so the installed app
 * gets it from Anthropic's npm package the first time. `waiting` is called before a download.
 */
export function loadSdk(dir: string, waiting = () => {}): Promise<Sdk> {
  loading ??= (async () => {
    const own = process.env.VAIN_AGENT_SDK
    if (own) return await import(pathToFileURL(path.join(own, 'sdk.mjs')).href) as Sdk
    if (typeof __SDK__ === 'undefined') return await import('@anthropic-ai/claude-agent-sdk')
    return await import(pathToFileURL(path.join(await ensure(dir, __SDK__, waiting), 'sdk.mjs')).href) as Sdk
  })().then((m) => (loaded = m), (e) => { loading = undefined; throw e })
  return loading
}

/** Returns the folder with the release, after downloading and checking it if it is not there yet. */
export async function ensure(dir: string, want: Release, waiting = () => {}, get = download): Promise<string> {
  const to = path.join(dir, `agent-sdk-${want.version}`)
  if (fs.existsSync(path.join(to, 'sdk.mjs'))) return to
  waiting()
  const pack = await get(`https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${want.version}.tgz`)
  if (`sha512-${createHash('sha512').update(pack).digest('base64')}` !== want.integrity) throw new UserError('The download is not the file Anthropic published, so vain did not use it.', 'damaged')
  // Filled beside its final place, so a half-written folder is never taken for a complete one.
  const part = `${to}.${randomBytes(4).toString('hex')}`
  try {
    for (const f of unpack(pack)) { const at = path.join(part, f.name); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, f.data) }
    try { fs.renameSync(part, to) } catch (e) { if (!fs.existsSync(path.join(to, 'sdk.mjs'))) throw e }
  } finally { fs.rmSync(part, { recursive: true, force: true }) }
  for (const old of fs.readdirSync(dir)) if (/^agent-sdk-\d+\.\d+\.\d+$/.test(old) && old !== path.basename(to)) fs.rmSync(path.join(dir, old), { recursive: true, force: true })
  return to
}
async function download(url: string): Promise<Buffer> {
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!r.ok) throw new Error(`registry.npmjs.org answered ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}
/** Reads the plain files of an npm package. */
export function unpack(pack: Buffer): { name: string; data: Buffer }[] {
  const tar = gunzipSync(pack), files: { name: string; data: Buffer }[] = []
  const text = (at: number, n: number) => { const b = tar.subarray(at, at + n), end = b.indexOf(0); return b.toString('utf8', 0, end < 0 ? n : end) }
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const size = parseInt(text(at + 124, 12).trim() || '0', 8), type = text(at + 156, 1), before = text(at + 345, 155)
    const name = `${before ? `${before}/` : ''}${text(at, 100)}`.replace(/^[^/]+\//, '')
    if (!Number.isFinite(size)) throw new Error('The package cannot be read')
    if (type === '0' || type === '') {
      if (!name || path.isAbsolute(name) || /(^|[\\/])\.\.([\\/]|$)|[\\:]/.test(name)) throw new Error(`The package holds an unexpected file: ${name}`)
      files.push({ name, data: tar.subarray(at + 512, at + 512 + size) })
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}
