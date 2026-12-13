import { defineConfig, devices } from '@playwright/test';

const baseURL = `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? 3470}`;

export default defineConfig({
  testDir: './conversation-e2e',
  workers: 1,
  reporter: 'list',
  webServer: process.env.RUN_CONVERSATION_SERVER ? {
    command: 'node conversation-e2e/server.mjs',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 60_000,
  } : undefined,
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
  },
});
