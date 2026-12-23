import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyDemo, git } from './support';

/** The file that the merge of {@link withMerge} changed itself, and the commit made of that. */
export const OWN_FILE = 'src/session.ts';
export const OWN_CHANGE = 'Changes from merging feature/search';

/**
 * The demo with one more merge on main, of feature/search, which also changed a file itself
 * (`own`), and a commit after it.
 */
export function withMerge({ own = true } = {}): { repo: string; head: string; merge: string } {
  const repo = copyDemo({ stash: true });
  git(repo, 'merge', '-q', '--no-ff', '--no-commit', 'feature/search');
  if (own) {
    appendFileSync(join(repo, OWN_FILE), '// Searches are part of the session.\n');
    git(repo, 'add', '-A');
  }
  git(repo, 'commit', '-q', '-m', "Merge branch 'feature/search'");
  const merge = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'src/limits.ts'), 'export const LIMIT = 20;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'Limit the search results');
  return { repo, head: git(repo, 'rev-parse', 'HEAD'), merge };
}
