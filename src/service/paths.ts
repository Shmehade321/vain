import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

export function dataDir(): string {
  if (process.env.VAIN_DATA) return process.env.VAIN_DATA
  const home = os.homedir()
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'vain')
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'vain')
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'), 'vain')
}
export function privateDir(p: string): string { fs.mkdirSync(p, { recursive: true, mode: 0o700 }); return p }

/** Ids come from clients and agents, so they never reach a path unchecked. */
export const safeId = (id: string): string => { if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('bad id'); return id }

/** Resolves links on the part of a path that exists. */
export const real = (x: string): string => { try { return fs.realpathSync.native(x) } catch { const up = path.dirname(x); return up === x ? x : path.join(real(up), path.basename(x)) } }

/** True when `p` is `dir` or inside it, after resolving links on the part that exists. */
export function inside(dir: string, p: string): boolean {
  const rel = path.relative(real(path.resolve(dir)), real(path.resolve(dir, p)))
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}
