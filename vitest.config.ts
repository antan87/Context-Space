import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * Vitest starts the largest files first when it has no times from an earlier run, as on GitHub. The files that test each
 * chat agent are a few lines long and among the slowest, so they would start last and everything would wait for them.
 */
class AgentsFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    const first = (file: TestSpecification) => /[\\/]acp[\\/]contract\./.test(file.moduleId);
    return [...sorted.filter(first), ...sorted.filter((file) => !first(file))];
  }
}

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
    sequence: { sequencer: AgentsFirst },
    globalSetup: ['./src/test-support/own-home.ts'],
    setupFiles: ['./src/test-setup.ts'],
  }
});
