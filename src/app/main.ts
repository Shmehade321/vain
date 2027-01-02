import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, session, shell, type MenuItemConstructorOptions } from 'electron'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { AGENTS } from '../shared/events.ts'
import { type Method, type Push, UserError } from '../shared/protocol.ts'
import { dataDir, privateDir } from '../service/paths.ts'
import type { Command, Link } from './bridge.ts'
import { type Client, compatible, connect } from './client.ts'
import { Keys } from './keys.ts'

declare const __VERSION__: string
const dir = privateDir(dataDir()), root = path.join(__dirname, '..')
app.setPath('userData', path.join(dir, 'window'))
app.setName('vain')
app.setAppUserModelId('io.github.shmehade321.vain') // Windows shows vain's name and icon on notifications and the taskbar by this.

let win: BrowserWindow | undefined, client: Client | undefined, link: Link = { state: 'connecting' }, quitting = false, heard = false, notice: Promise<void> | undefined
const keys = new Keys(dir), themeFile = path.join(dir, 'theme')
const tell = (channel: string, v: unknown) => { if (win && !win.isDestroyed()) win.webContents.send(channel, v) }
const setLink = (l: Link) => { link = l; tell('link', l) }

// ---- the background service

function launch() {
  // The service is a separate process, so closing or losing the window does not stop any agent.
  const p = spawn(process.execPath, [path.join(root, 'service', 'main.mjs').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)], { detached: true, stdio: 'ignore', windowsHide: true, cwd: dir, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VAIN_VERSION: __VERSION__ } })
  p.on('error', () => {}); p.unref()
}
/** MacOS asks before a new build may read a saved key, and everything here waits for the answer. So the window has to say it first. */
async function beforeKeys() {
  if (process.platform === 'darwin' && keys.any()) await (notice ??= showNotice()) // Shared, so a new connection cannot read a key before the window has said it.
}
async function showNotice() {
  for (let i = 0; i < 50 && !(heard && win?.isVisible()); i++) await new Promise((r) => setTimeout(r, 100))
  setLink({ state: 'connecting', keychain: true })
  await new Promise((r) => setTimeout(r, 300))
}
async function attach(first = true): Promise<void> {
  if (first) setLink({ state: 'connecting' })
  let c = await connect(dir)
  if (!c) { launch(); for (let i = 0; i < 300 && !c; i++) { await new Promise((r) => setTimeout(r, 100)); c = await connect(dir) } }
  if (!c) return setLink({ state: 'failed', message: `Vain's background service did not start. The reason may be in ${path.join(dir, 'service.log')}.` })
  const old = c.ready.version !== __VERSION__
  if (old && !c.ready.working) { await replace(c); return }
  client = c
  c.onPush = (p) => { notify(p); tell('push', p) }
  c.onClose = () => { if (client !== c || quitting) return; client = undefined; void attach() }
  if (!compatible(c.ready)) return setLink({ state: 'old', working: c.ready.working, must: true })
  await beforeKeys()
  if (client !== c) return // The connection closed during the wait, and its replacement sends the keys.
  for (const k of AGENTS) { const key = keys.get(k); if (key) await c.call('key.set', { agent: k, key }) }
  setLink(old ? { state: 'old', working: c.ready.working, must: false } : { state: 'up' })
}
async function replace(c: Client) {
  client = undefined; c.onClose = () => {}
  await c.call('shutdown', {}).catch(() => {})
  await new Promise((r) => setTimeout(r, 400)); c.close()
  await attach()
}

function notify(p: Push) {
  if (p.push !== 'event' || win?.isFocused() || !Notification.isSupported()) return
  const e = p.event, text = e.type === 'stop' ? e.stop.head : e.type === 'ask' ? e.ask.title : undefined
  if (!text) return
  const n = new Notification({ title: 'An agent needs you', body: text })
  n.on('click', () => { win?.show(); win?.focus() }); n.show()
}

// ---- the window

function open() {
  const dark = readTheme() === 'dark'
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 420, minHeight: 560, show: false, ...(process.platform === 'darwin' ? {} : { icon: path.join(__dirname, 'icon.png') }), title: 'vain', backgroundColor: dark ? '#0f1618' : '#e6ecec',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, spellcheck: false },
  })
  const page = pathToFileURL(path.join(root, 'ui', 'index.html')).href
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('render-process-gone', () => { if (!quitting) win?.reload() })
  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => { win = undefined })
  void win.loadURL(`${page}#${dark ? 'dark' : 'light'}`)
}
const readTheme = (): 'dark' | 'light' => { try { const t = fs.readFileSync(themeFile, 'utf8'); if (t === 'dark' || t === 'light') return t } catch { /* first run */ } return nativeTheme.shouldUseDarkColors ? 'dark' : 'light' }

const reply = (channel: string, f: (...a: any[]) => unknown) => ipcMain.handle(channel, async (e, ...a) => {
  if (e.sender !== win?.webContents || e.senderFrame !== win.webContents.mainFrame) return { error: { message: 'Refused', code: 'refused' } }
  try { return { result: await f(...a) } } catch (x) { return { error: { message: (x as Error).message, code: (x as UserError).code ?? 'fault' } } }
})
const OWN = new Set<string>(['key.set', 'shutdown'])
reply('call', (method: Method, params) => { if (OWN.has(method)) throw new UserError('Refused'); if (!client) throw new UserError('Vain is reconnecting to its background service. Try again in a moment.', 'closed'); return client.call(method, params) })
reply('ready', () => { heard = true; tell('link', link) })
reply('pick', async (what: 'folder' | 'file') => (await dialog.showOpenDialog(win!, { properties: [what === 'folder' ? 'openDirectory' : 'openFile'], buttonLabel: 'Choose' })).filePaths[0])
reply('copy', (t: string) => clipboard.writeText(String(t)))
reply('theme', (t: string) => { if (t === 'dark' || t === 'light') { fs.writeFileSync(themeFile, t); win?.setBackgroundColor(t === 'dark' ? '#0f1618' : '#e6ecec') } })
reply('open', async (address: string) => {
  const u = new URL(address)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new UserError('Vain only opens web addresses.')
  const r = await dialog.showMessageBox(win!, { type: 'question', message: 'Open this address in your browser?', detail: u.href, buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1 })
  if (r.response === 0) await shell.openExternal(u.href)
})
reply('key', async (agent, key: string | null) => { if (!AGENTS.includes(agent)) throw new UserError('Unknown agent'); const k = key?.trim() || null; if (!client) throw new UserError('Vain is reconnecting. Try again in a moment.'); keys.set(agent, k); await client.call('key.set', { agent, key: k }) })
reply('restart', async () => { if (client) await replace(client); else await attach() })

function menu() {
  const mac = process.platform === 'darwin', go = (label: string, accelerator: string, c: Command): MenuItemConstructorOptions => ({ label, accelerator, click: () => { if (!win) open(); tell('command', c) } })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' as const }] : []),
    { label: 'Session', submenu: [go('New session', 'CmdOrCtrl+N', 'new'), go('Next session', 'CmdOrCtrl+Alt+Down', 'next'), go('Previous session', 'CmdOrCtrl+Alt+Up', 'previous'), { type: 'separator' }, go('Settings', 'CmdOrCtrl+,', 'settings'), ...(mac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }])] },
    { role: 'editMenu' }, { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }] }, { role: 'windowMenu' },
  ]))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (!win) open(); win?.show(); win?.focus() })
  app.on('before-quit', () => { quitting = true })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  app.on('activate', () => { if (!win) open() })
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false))
    if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, 'icon-mac.png')) // The packaged app has its own.
    menu(); open(); void attach()
  })
}
