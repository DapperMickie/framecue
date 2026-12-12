import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  retries: 0,
  use: { actionTimeout: 10_000 },
  timeout: 150_000,
  expect: { timeout: 25_000 },
  reporter: 'line',
  preserveOutput: 'failures-only',
})
