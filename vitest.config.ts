import { defineConfig } from 'vitest/config'

// Windows lists programs through PowerShell, which can take seconds, and the tests wait for that when they clean up.
export default defineConfig({ test: { hookTimeout: 60_000, fileParallelism: process.platform !== 'win32' } })
