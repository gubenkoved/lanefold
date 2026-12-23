import { describe, expect, it } from 'vitest';
import { endAll } from '../../src/core/git/runner';

/** Programs to end: `tries` is how often each has to be told. */
function programs(tries: Record<string, number>) {
  const left = new Map(Object.entries(tries));
  const ended: string[] = [];
  const end = (pid: string) => {
    ended.push(pid);
    const more = left.get(pid)! - 1;
    if (more > 0) left.set(pid, more);
    else left.delete(pid);
    return Promise.resolve();
  };
  return { left, ended, end, find: () => Promise.resolve({ found: [...left.keys()], silent: [] }) };
}

describe('ending the programs of a stopped command (Windows)', () => {
  it('searches again until none is left: ending one can fail, or come too late', async () => {
    const { end, ended, find, left } = programs({ '10': 1, '11': 3 });
    let searches = 0;
    const more = () => {
      // Started by one that was still running when it was searched for.
      if (++searches === 2) left.set('12', 1);
      return find();
    };
    expect(await endAll(more, end, 5000)).toBe(true);
    expect(left.size).toBe(0);
    expect(ended).toEqual(['10', '11', '11', '12', '11']);
  });

  it('does not take a search that was cut short for one that found nothing', async () => {
    const { end, find, left } = programs({ '10': 1 });
    let searches = 0;
    expect(await endAll(() => (++searches === 1 ? Promise.resolve(undefined) : find()), end, 5000)).toBe(
      true,
    );
    expect(left.size).toBe(0);
  });

  it('asks a program that kept silent again, and takes one that always does for another’s', async () => {
    const { end, ended } = programs({ '10': 1 });
    let searches = 0;
    const find = () => {
      searches++;
      // Too busy to say so at first: the one numbered 7 is program 10.
      if (searches <= 2) return Promise.resolve({ found: [], silent: ['?7', '?8'] });
      return Promise.resolve({ found: ended.length === 0 ? ['10'] : [], silent: ['?8'] });
    };
    expect(await endAll(find, end, 5000)).toBe(true);
    expect(ended).toEqual(['10']);
    expect(searches).toBe(6);
  });

  it('gives up on one that will not end, and says so', async () => {
    const { end, find } = programs({ '10': Infinity });
    const started = Date.now();
    expect(await endAll(find, end, 300)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
