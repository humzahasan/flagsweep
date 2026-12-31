import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

// Test workers load this file again, and they need the folder that the server got.
process.env.E2E_TARGET ??= mkdtempSync(join(tmpdir(), 'flagsweep-e2e-'))

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  use: { baseURL: 'http://localhost:4390' },
  webServer: {
    command: 'npm run build && npx tsx e2e/server.ts',
    url: 'http://localhost:4390/api/settings',
    env: { PORT: '4390', E2E_TARGET: process.env.E2E_TARGET },
  },
})
