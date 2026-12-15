import { defineConfig, devices } from '@playwright/test';

const port = process.env.TERMINAL_E2E_PORT ?? '4187';
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './terminal-e2e',
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL, trace: 'retain-on-failure' },
  webServer: { command: 'node terminal-e2e/server.mjs', url: `${baseURL}/api/workspaces`, reuseExistingServer: false },
});
