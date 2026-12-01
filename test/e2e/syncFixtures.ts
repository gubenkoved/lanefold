import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEMO_REMOTE } from './paths';
import { copyDemo, git } from './support';

/*
 * Fixtures for the specs that pull, push and fetch: a private copy of the demo repository with a
 * remote of its own, and someone else who pushes to it.
 */

export interface DemoWithRemote {
  /** The copy of the demo repository. */
  readonly repo: string;
  /** Its origin: a private copy of the demo's remote. */
  readonly remote: string;
  /** The folder both are in (other fixtures can go next to them). */
  readonly dir: string;
}

/**
 * A private copy of the demo repository (see copyDemo) whose origin is a private copy of the
 * demo's remote: what a test pushes stays its own.
 */
export function copyDemoWithRemote(options: Parameters<typeof copyDemo>[0] = {}): DemoWithRemote {
  const repo = copyDemo(options);
  const dir = dirname(repo);
  const remote = join(dir, 'aurora-remote.git');
  cpSync(DEMO_REMOTE, remote, { recursive: true });
  git(repo, 'remote', 'set-url', 'origin', remote);
  return { repo, remote, dir };
}

/**
 * Someone else commits `file` (its content: the subject) to `branch` and pushes it to the
 * remote, from a clone of their own next to it. Returns the commit.
 */
export function pushFromElsewhere(
  { remote, dir }: Pick<DemoWithRemote, 'remote' | 'dir'>,
  subject: string,
  { branch = 'main', file = 'CHANGELOG.md' }: { branch?: string; file?: string } = {},
): string {
  const other = join(dir, 'other');
  if (!existsSync(other)) execFileSync('git', ['clone', '-q', remote, other]);
  git(other, 'fetch', '-q', 'origin');
  git(other, 'checkout', '-q', '-B', branch, `origin/${branch}`);
  writeFileSync(join(other, file), `${subject}\n`);
  git(other, 'add', '--', file);
  git(other, 'commit', '-qm', subject);
  git(other, 'push', '-q', 'origin', branch);
  return git(other, 'rev-parse', 'HEAD');
}
