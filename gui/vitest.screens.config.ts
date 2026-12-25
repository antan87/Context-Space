import { playwright } from '@vitest/browser-playwright';
import { defineConfig, mergeConfig } from 'vitest/config';
import app from './vite.config.ts';

/** Draws one screen at a time in a real browser, without starting the app: `*.screen.test.tsx`. See e2e/README.md. */
export default mergeConfig(app, defineConfig({
  test: {
    include: ['src/**/*.screen.test.tsx'],
    retry: process.env.CI ? 2 : 0,
    browser: {
      enabled: true, headless: true, provider: playwright({ contextOptions: { reducedMotion: 'reduce' } }), instances: [{ browser: 'chromium' }],
      viewport: { width: 1280, height: 800 }, screenshotFailures: false,
      // A name may be part of the whole one, as in the browser tests
      locators: { exact: false },
    },
  },
}));
