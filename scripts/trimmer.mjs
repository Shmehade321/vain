// Builds the Blood trimmer for this computer and tests it. Vain works without it, using the TypeScript version.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const target = `${process.platform}-${process.arch}`
if (!['darwin-arm64', 'linux-x64'].includes(target)) { console.log(`Blood does not support ${target} well yet. The TypeScript trimmer is used there.`); process.exit(0) }
// `generic` keeps the program working on older processors than the one that built it.
const blood = (...args) => { const r = spawnSync('blood', args, { cwd: 'trimmer', stdio: 'inherit', env: { ...process.env, BLOOD_CPU: 'generic' } }); if (r.error) { console.error('Blood is not installed. See CONTRIBUTING.md.'); process.exit(1) } if (r.status) process.exit(r.status) }
fs.mkdirSync('trimmer/bin', { recursive: true })
blood('test'); blood('build', '--release', '-o', path.join('bin', `vain-trim-${target}`))
