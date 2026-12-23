import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/cypress/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/scratch/**',
      '**/gui/e2e/**',
      '**/gui/terminal-e2e/**',
      '**/gui/conversation-e2e/**',
      // Drawn in a real browser: npm run test:screens
      '**/*.screen.test.tsx',
      '**/desktop/*.js',
      '**/desktop/e2e/**'
    ],
    testTimeout: 30000,
    retry: process.env.CI ? 2 : 0,
    globalSetup: ['./src/test-support/own-home.ts'],
    setupFiles: ['./src/test-setup.ts'],
  }
});
