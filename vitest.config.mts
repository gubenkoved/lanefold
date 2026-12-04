import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          // Tests of webview code that needs the browser's types live in test/webview (typechecked apart).
          include: ['test/unit/**/*.test.ts', 'test/webview/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['test/fixtures/setup.ts'],
        },
      },
      {
        test: {
          name: 'git',
          include: ['test/git/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['test/fixtures/setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // A slow machine (a Windows runner) can take longer than a second to start git.
          expect: { poll: { timeout: 10_000 } },
        },
      },
    ],
  },
});
