import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from './bridge.ts'

const ask = async (channel: string, ...a: unknown[]) => { const r = await ipcRenderer.invoke(channel, ...a); if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r.result }
const bridge: Bridge = {
  call: (method, params) => ask('call', method, params).catch((e) => ({ __error: { message: e.message, code: e.code } })) as never,
  onPush: (f) => { ipcRenderer.on('push', (_e, p) => f(p)) },
  onLink: (f) => { ipcRenderer.on('link', (_e, p) => f(p)); void ipcRenderer.invoke('ready') },
  onCommand: (f) => { ipcRenderer.on('command', (_e, p) => f(p)) },
  pickFolder: () => ask('pick', 'folder'), pickFile: () => ask('pick', 'file'),
  open: (url) => ask('open', url), copy: (text) => ask('copy', text),
  setKey: (agent, key) => ask('key', agent, key).then(() => null, (e: Error) => e.message),
  restart: () => ask('restart'), theme: (t) => ask('theme', t),
}
contextBridge.exposeInMainWorld('vain', bridge)
