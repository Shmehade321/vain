import { spawn, spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const exe = execSync('where agy').toString().split(/\r?\n/)[0].trim(), t0 = Date.now(), log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1), ...a)
log(exe)
for (const a of [['--version'], ['login', '--status']]) { const t = Date.now(), r = spawnSync(exe, a, { encoding: 'utf8', timeout: 60000 }); log(a.join(' '), Date.now() - t, 'ms', r.status, (r.stdout + r.stderr).trim().slice(0, 300)) }
function home() { const h = fs.mkdtempSync(path.join(os.homedir(), 'vain p-')); fs.mkdirSync(path.join(h, 'repo')); execSync('git init -q', { cwd: path.join(h, 'repo') }); return h }
async function go(name, h, env, opts = {}, eol = '\n') {
  const t = Date.now(), p = spawn(exe, ['acp', ...(opts.args ?? [])], { cwd: path.join(h, 'repo'), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: opts.hide ?? true })
  let out = '', err = '', code
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d)); p.on('exit', (c) => (code = c)); p.on('error', (e) => (err += e))
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }) + eol)
  while (!out.includes('"id":1') && code === undefined && Date.now() - t < 45000) await new Promise((r) => setTimeout(r, 50))
  log(name, 'initialize', Date.now() - t, 'ms', 'exit', code, 'OUT', out.slice(0, 200), 'ERR', err.slice(-800))
  if (out.includes('"id":1')) {
    const t2 = Date.now(); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: path.join(h, 'repo'), mcpServers: [] } }) + eol)
    while (!out.includes('"id":2') && Date.now() - t2 < 30000) await new Promise((r) => setTimeout(r, 50))
    log(name, 'session/new', Date.now() - t2, 'ms', out.slice(out.indexOf('"id":1') + 6).slice(-400), 'ERR', err.slice(-500))
  }
  p.kill(); await new Promise((r) => setTimeout(r, 500))
  const g = path.join(h, '.gemini'); if (fs.existsSync(g)) log(name, 'files', fs.readdirSync(g, { recursive: true }).slice(0, 25).join(' | '))
  for (const f of fs.existsSync(g) ? fs.readdirSync(g, { recursive: true }).filter((x) => /\.log$/.test(x)) : []) log(f, fs.readFileSync(path.join(g, f), 'utf8').slice(-1500))
}
let h = home(); const full = { ...process.env, USERPROFILE: h, HOME: h }
const filtered = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/claude|anthropic|openai|codex|gemini|google|antigravity|agy|^home$|^userprofile$|^path$|vain/i.test(k))), PATH: process.env.PATH, HOME: h, USERPROFILE: h }
await go('own env', h, process.env)
await go('full', h, full)
h = home(); await go('filtered', h, { ...filtered, HOME: h, USERPROFILE: h })
h = home(); await go('as vain', h, { ...filtered, HOME: h, USERPROFILE: h, SHELL: '/bin/sh', TMPDIR: os.tmpdir(), GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:9' }, { args: ['--app-data-dir=antigravity-vain'] })
h = home(); await go('crlf', h, { ...filtered, HOME: h, USERPROFILE: h }, {}, '\r\n')
process.exit()
