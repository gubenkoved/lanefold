/*
 * The people who wrote a repository's recent commits: who a commit's author or co-authors are
 * likely to be.
 */

import { formatIdentity, parseIdentity } from '../../shared/commitMessage';
import type { Repository } from './repository';

/** How many of the newest commits (of every branch) are looked at. */
const RECENT_COMMITS = 2000;
/** How many people are offered. */
const MAX_AUTHORS = 100;

/**
 * Authors as “Name <email>”, those with the most commits first, from `git log`'s output of a
 * name and an address per commit (NUL between them). People are told apart by their address,
 * and named as on their newest commit. `self`: an address to leave out (one's own).
 */
export function rankAuthors(output: string, self?: string): string[] {
  const people = new Map<string, { identity: string; commits: number; first: number }>();
  output.split('\n').forEach((line, index) => {
    const [name = '', email = ''] = line.split('\0');
    // Only what can be written back as an author: a name, an address, nothing odd in either.
    const identity = parseIdentity(`${name} <${email}>`);
    if (!identity) return;
    const key = identity.email.toLowerCase();
    if (key === self?.toLowerCase()) return;
    const known = people.get(key);
    if (known) known.commits++;
    else people.set(key, { identity: formatIdentity(identity), commits: 1, first: index });
  });
  return [...people.values()]
    .sort((a, b) => b.commits - a.commits || a.first - b.first)
    .slice(0, MAX_AUTHORS)
    .map((person) => person.identity);
}

/**
 * The authors of the repository's recent commits (as .mailmap names them), the busiest first,
 * without oneself: suggestions for a commit's author and co-authors.
 */
export async function readRecentAuthors(repo: Repository, signal?: AbortSignal): Promise<string[]> {
  const options = { readOnly: true, background: true, signal } as const;
  const [log, self] = await Promise.all([
    repo.git(['log', '--all', `--max-count=${RECENT_COMMITS}`, '--format=%aN%x00%aE'], {
      ...options,
      label: 'Recent authors',
    }),
    // Fails where git does not know who one is yet: then nobody is left out.
    repo.git(['var', 'GIT_AUTHOR_IDENT'], { ...options, okExitCodes: [0, 128] }).catch(() => undefined),
  ]);
  const own = self?.exitCode === 0 ? /<([^<>]*)>/.exec(self.stdout)?.[1] : undefined;
  return rankAuthors(log.stdout, own);
}
