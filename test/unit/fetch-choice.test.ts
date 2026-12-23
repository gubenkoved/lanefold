import { describe, expect, it } from 'vitest';
import { choiceOf, lasting, refspecsOf } from '../../src/core/repo/fetchChoice';
import {
  folded,
  fetches,
  patternError,
  withBranches,
  withoutBranches,
  type FetchChoice,
} from '../../src/shared/fetchChoice';

const ALL: FetchChoice = { mode: 'all', patterns: [] };
const remote = (...fetch: string[]) => ({ name: 'origin', urls: [], pushUrls: [], fetch });
const DEFAULT = '+refs/heads/*:refs/remotes/origin/*';

describe('choosing what to fetch', () => {
  it('tells which branches a choice brings', () => {
    const some = (choice: FetchChoice) => ['main', 'release/1', 'release/2', 'bot/x'].filter(fetches(choice));
    expect(some(ALL)).toHaveLength(4);
    expect(some({ mode: 'only', patterns: ['main', 'release/*'], except: ['release/1'] })).toEqual([
      'main',
      'release/2',
    ]);
    expect(some({ mode: 'except', patterns: ['bot/*', 'main'] })).toEqual(['release/1', 'release/2']);
    // The * stands for nothing as well, as it does for git.
    expect(some({ mode: 'only', patterns: ['main*'] })).toEqual(['main']);
  });

  it('leaves branches out of what is fetched, whatever that was', () => {
    expect(withoutBranches(ALL, ['bot/*'])).toEqual({ mode: 'except', patterns: ['bot/*'] });
    expect(withoutBranches({ mode: 'except', patterns: ['bot/*'] }, ['old', 'bot/*'])).toEqual({
      mode: 'except',
      patterns: ['bot/*', 'old'],
    });
    // A name leaves the list; what a pattern of the list brings is left out by name.
    expect(
      withoutBranches({ mode: 'only', patterns: ['main', 'dev', 'release/*'] }, ['dev', 'release/1']),
    ).toEqual({ mode: 'only', patterns: ['main', 'release/*'], except: ['release/1'] });
  });

  it('takes branches in again', () => {
    expect(withBranches(ALL, ['x'])).toBe(ALL);
    expect(withBranches({ mode: 'except', patterns: ['x', 'y'] }, ['x']).patterns).toEqual(['y']);
    expect(
      withBranches({ mode: 'only', patterns: ['release/*'], except: ['release/1'] }, ['release/1', 'dev']),
    ).toEqual({ mode: 'only', patterns: ['release/*', 'dev'], except: [] });
  });

  it('names a folder picked whole by its pattern', () => {
    const all = ['bot/a', 'bot/b', 'bot/x/c', 'wx/1', 'wx/2', 'solo/1', 'main'];
    expect(folded(['bot/a', 'bot/b', 'bot/x/c', 'wx/1', 'solo/1', 'main'], all)).toEqual([
      'bot/*',
      'wx/1',
      'solo/1',
      'main',
    ]);
  });

  it('says what a pattern cannot be', () => {
    expect(patternError('release/*')).toBeUndefined();
    expect(patternError('a b')).toMatch(/no spaces/);
    expect(patternError('*/x/*')).toMatch(/one \*/);
  });

  it('keeps names so that a fetch outlives the branch, and reads them back', () => {
    expect(lasting('feature/login')).toBe('feat*ure/login');
    expect(lasting('WX-12-fix-it')).toBe('WX-12-fi*x-it');
    // Short names stay (others would fit the pattern), and so do patterns and names without words.
    for (const name of ['main', 'develop', 'release/*', '2026/10/11']) expect(lasting(name)).toBe(name);
    const choice: FetchChoice = {
      mode: 'only',
      patterns: ['main', 'feature/login', 'release/*', 'v*-lts'],
      except: ['release/1'],
    };
    const specs = refspecsOf('origin', choice);
    expect(specs).toContain('+refs/heads/feat*ure/login:refs/remotes/origin/feat*ure/login');
    expect(specs.at(-1)).toBe('^refs/heads/release/1');
    expect(choiceOf(remote(...specs))).toEqual({ choice, others: [] });
    // One said to be exact stays as it is.
    expect(refspecsOf('origin', { mode: 'only', patterns: ['production'] }, ['production'])).toEqual([
      '+refs/heads/production:refs/remotes/origin/production',
    ]);
  });

  it('reads what is set, and keeps apart what is no choice of branches', () => {
    expect(choiceOf(remote(DEFAULT))).toEqual({ choice: ALL, others: [] });
    expect(choiceOf(remote(DEFAULT, '^refs/heads/bot/*')).choice).toEqual({
      mode: 'except',
      patterns: ['bot/*'],
    });
    const pulls = '+refs/pull/*/head:refs/remotes/origin/pr/*';
    expect(choiceOf(remote(DEFAULT, pulls)).others).toEqual([pulls]);
    expect(choiceOf(remote('+refs/heads/x:refs/remotes/other/x')).others).toHaveLength(1);
    expect(choiceOf(remote()).choice).toEqual({ mode: 'only', patterns: [], except: [] });
  });
});
