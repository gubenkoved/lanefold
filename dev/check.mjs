// The static checks side by side: lint, format and the four TypeScript projects.
//
//   npm run check       all of them
//   npm run typecheck   the types only (`node dev/check.mjs types`)
//
// Every check runs to its end, so a failure never hides another one. What they found is kept in
// out/cache by file content (delete it to start afresh): a second run looks only at what changed.
import { spawn } from 'node:child_process';

/** @param {string} name @param {string} project */
const types = (name, project) => ({
  group: 'types',
  name: `types (${name})`,
  command: process.execPath,
  args: [
    'node_modules/typescript/bin/tsc',
    ...['-p', project, '--incremental', '--tsBuildInfoFile', `out/cache/${name}.tsbuildinfo`],
  ],
});

/** @param {string} name @param {string} script */
const npmScript = (name, script) => ({ group: name, name, command: `npm run --silent ${script}`, args: [] });

const all = [
  npmScript('lint', 'lint'),
  npmScript('format', 'format:check'),
  types('core', 'tsconfig.json'),
  types('webview', 'src/webview/tsconfig.json'),
  types('webview tests', 'test/webview/tsconfig.json'),
  types('vscode tests', 'test/vscode/tsconfig.json'),
];

const groups = process.argv.slice(2);
const unknown = groups.filter((group) => !all.some((check) => check.group === group));
if (unknown.length > 0) {
  console.error(`Unknown check: ${unknown.join(', ')} (there are lint, format and types)`);
  process.exit(2);
}

/** Runs a check and prints its result, with its output if it failed. Resolves to whether it passed. */
function run({ name, command, args }) {
  return new Promise((resolve) => {
    const start = performance.now();
    // npm is a shell script on Windows; node itself needs no shell.
    const child = spawn(command, args, { shell: args.length === 0, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (text) => (output += text));
    }
    child.on('error', (error) => (output += `${error.message}\n`));
    child.on('close', (code) => {
      const seconds = ((performance.now() - start) / 1000).toFixed(1);
      console.log(`${code === 0 ? 'passed' : 'FAILED'}  ${name}  ${seconds}s`);
      if (code !== 0) console.log(output);
      resolve(code === 0);
    });
  });
}

const checks = groups.length > 0 ? all.filter((check) => groups.includes(check.group)) : all;
const passed = await Promise.all(checks.map(run));
process.exitCode = passed.every(Boolean) ? 0 : 1;
