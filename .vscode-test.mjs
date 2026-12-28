import { defineConfig } from '@vscode/test-cli';

const launchArgs = [
  '--disable-extensions',
  '--skip-welcome',
  '--skip-release-notes',
  '--disable-workspace-trust',
  '--disable-gpu',
];
// Electron refuses to start as root without disabling the sandbox (CI containers).
if (process.getuid?.() === 0) launchArgs.push('--no-sandbox');

// The test workspace is the demo repository, created by `npm run pretest:vscode`.
export default defineConfig({
  label: 'integration',
  files: 'out/test/vscode/**/*.test.js',
  version: process.env.LANEFOLD_VSCODE_VERSION ?? 'stable',
  // Hosted runners can stall for longer than the default 15 seconds while downloading VS Code.
  download: { timeout: 120_000 },
  workspaceFolder: './out/test/vscode-workspace/aurora',
  launchArgs,
  mocha: {
    ui: 'tdd',
    timeout: 60_000,
  },
});
