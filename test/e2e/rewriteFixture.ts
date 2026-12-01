import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git } from './support';

/*
 * A branch rewritten since it was pushed, for the specs that compare it with what it was: the
 * demo's feature/search with two commits more, then replayed onto main with one of each kind.
 */

const STYLES = [
  '.search {',
  '  display: flex;',
  '  gap: 8px;',
  '  padding: 4px 8px;',
  '  border: 1px solid #ccc;',
  '  border-radius: 6px;',
  '}',
  '',
  '.search input {',
  '  flex: 1;',
  '  border: 0;',
  '  outline: 0;',
  '  font: inherit;',
  '}',
  '',
  '.search button {',
  '  border: 0;',
  '  background: none;',
  '}',
  '',
].join('\n');

const HANDBOOK = [
  '# Search',
  '',
  'Type a city to look it up.',
  '',
  '- Requests wait until typing pauses.',
  '- The last five searches are kept.',
  '- Press Escape to clear the box.',
  '',
].join('\n');

const HISTORY = [
  'export const history: string[] = [];',
  '',
  'export function remember(city: string): void {',
  '  history.unshift(city);',
  '  history.length = Math.min(history.length, 5);',
  '}',
  '',
].join('\n');

function write(repo: string, file: string, content: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), content);
  git(repo, 'add', '--', file);
}

export interface RewrittenSearch {
  /** feature/search as origin/feature/search has it: five commits on an older main. */
  readonly before: string;
  /** feature/search as it is now. */
  readonly after: string;
}

/**
 * Checks out feature/search (in a clean copy of the demo) and rewrites it, leaving
 * origin/feature/search where the branch was. Newest first, it then has: “Keep the last five
 * searches” (added), “Document the search box” (only the message of “Document search”
 * changed), “Style the search box” (its changes to src/search.css differ), and “Debounce search
 * requests” and “Add city search box” (unchanged, on main's three newer commits). “Show recent
 * searches” was dropped.
 */
export function rewriteSearchBranch(repo: string): RewrittenSearch {
  git(repo, 'checkout', '-q', 'feature/search');
  write(repo, 'src/search.css', STYLES);
  git(repo, 'commit', '-qm', 'Style the search box');
  write(repo, 'docs/search.md', HANDBOOK);
  git(repo, 'commit', '-qm', 'Document search', '-m', 'How the box behaves, for the handbook.');
  const before = git(repo, 'rev-parse', 'HEAD');
  // As if pushed (the demo's remote is shared by every test: nothing is pushed to it).
  git(repo, 'update-ref', 'refs/remotes/origin/feature/search', before);

  git(repo, 'reset', '-q', '--hard', 'main');
  git(repo, 'cherry-pick', `${before}~4`, `${before}~3`, `${before}~1`);
  write(repo, 'src/search.css', STYLES.replace('#ccc', 'var(--border)').replace('6px', '8px'));
  git(repo, 'commit', '-q', '--amend', '--no-edit');
  git(repo, 'cherry-pick', before);
  git(
    repo,
    'commit',
    '-q',
    '--amend',
    '-m',
    'Document the search box',
    '-m',
    'How the box behaves, for the handbook.',
    '-m',
    'Reviewed with the support team.',
  );
  write(repo, 'src/history.ts', HISTORY);
  git(repo, 'commit', '-qm', 'Keep the last five searches');
  return { before, after: git(repo, 'rev-parse', 'HEAD') };
}
