import { describe, expect, it } from 'vitest';
import {
  compactCount,
  cutName,
  dayAndTime,
  filesChangedText,
  initials,
  LINES_BAR_MAX,
  linesBarWidth,
  linesChangedText,
  shortDate,
  shortTime,
} from '../../src/webview/graph/format';

describe('initials', () => {
  it('takes the first and last word', () => {
    expect(initials('Carol Chen')).toBe('CC');
    expect(initials('Alice B. Archer')).toBe('AA');
    expect(initials('madonna')).toBe('M');
  });

  it('takes whole characters, from words that start with a letter or digit', () => {
    expect(initials('Zoë Ångström 🚀')).toBe('ZÅ');
    expect(initials('山田 太郎')).toBe('山太');
    expect(initials('🚀 rocket')).toBe('R');
    expect(initials('🚀')).toBe('?');
    expect(initials('   ')).toBe('?');
  });
});

describe('compactCount', () => {
  it('leaves counts below a thousand as they are', () => {
    expect([0, 1, 42, 999].map(compactCount)).toEqual(['0', '1', '42', '999']);
  });

  it('counts in thousands, with a decimal while it fits in four characters', () => {
    expect([1000, 1432, 1950, 9949].map(compactCount)).toEqual(['1K', '1.4K', '1.9K', '9.9K']);
    expect([9950, 12_400, 48_210, 412_300, 999_499].map(compactCount)).toEqual([
      '10K',
      '12K',
      '48K',
      '412K',
      '999K',
    ]);
  });

  it('counts in millions, and takes the next unit instead of "1000K"', () => {
    expect([999_500, 999_700, 1_512_400, 2_304_118, 9_949_999].map(compactCount)).toEqual([
      '1M',
      '1M',
      '1.5M',
      '2.3M',
      '9.9M',
    ]);
    expect([9_950_000, 14_230_000, 999_499_999].map(compactCount)).toEqual(['10M', '14M', '999M']);
    expect([999_500_000, 2_500_000_000].map(compactCount)).toEqual(['1B', '2.5B']);
  });

  it('never takes more than four characters, up to a billion', () => {
    for (let count = 1; count < 2_000_000_000; count = Math.ceil(count * 1.07))
      expect(compactCount(count).length).toBeLessThanOrEqual(4);
  });
});

describe('linesBarWidth', () => {
  it('grows by about as much each time the lines double', () => {
    expect([0, 1, 2, 9, 31, 88, 212, 640, 1240].map(linesBarWidth)).toEqual([
      0, 3, 5, 11, 16, 21, 25, 30, 33,
    ]);
  });

  it('is full from some 3,400 lines on, however many there are', () => {
    expect(linesBarWidth(3000)).toBeLessThan(LINES_BAR_MAX);
    expect([3400, 1_000_000, 2_000_000_000].map(linesBarWidth)).toEqual([38, 38, 38]);
  });
});

describe('exact counts in words', () => {
  const stats = (added: number, modified: number, removed: number) => ({
    sha: 'a'.repeat(40),
    added,
    modified,
    removed,
  });

  it('says how many files, and of which kind', () => {
    expect(filesChangedText(stats(2, 6, 1))).toBe('9 files: 2 added, 6 changed, 1 removed');
    expect(filesChangedText(stats(0, 1, 0))).toBe('1 file: 1 changed');
    expect(filesChangedText(stats(14_230, 0, 0))).toBe('14,230 files: 14,230 added');
    expect(filesChangedText(stats(0, 0, 0))).toBe('No files changed');
  });

  it('says how many lines, and which files have none to count', () => {
    expect(linesChangedText({ added: 184, removed: 23, binary: 0 })).toBe('184 lines added, 23 removed');
    expect(linesChangedText({ added: 1, removed: 0, binary: 0 })).toBe('1 line added');
    expect(linesChangedText({ added: 0, removed: 2_304_118, binary: 0 })).toBe('2,304,118 lines removed');
    expect(linesChangedText({ added: 3, removed: 0, binary: 2 })).toBe(
      '3 lines added; 2 binary files not counted',
    );
    expect(linesChangedText({ added: 0, removed: 0, binary: 1 })).toBe('1 binary file not counted');
    expect(linesChangedText({ added: 0, removed: 0, binary: 0 })).toBe('No lines changed');
  });

  it('says what a merge is compared with', () => {
    expect(filesChangedText(stats(1, 0, 0), true)).toBe('1 file: 1 added (against the first parent)');
    expect(filesChangedText(stats(0, 0, 0), true)).toBe('No files changed (against the first parent)');
    expect(linesChangedText({ added: 2, removed: 0, binary: 0 }, true)).toBe(
      '2 lines added (against the first parent)',
    );
  });
});

describe('cutName', () => {
  // Every character 6px wide.
  const measure = (text: string) => text.length * 6;

  it('leaves a name that fits as it is', () => {
    expect(cutName('main', 24, measure)).toBe('main');
    expect(cutName('feature/search', 200, measure)).toBe('feature/search');
  });

  it('cuts a long name in the middle, keeping its start and its end', () => {
    const name = 'alice/AOS-64812-evpn-host-flap-timeout';
    const cut = cutName(name, 150, measure);
    expect(cut).toBe('alice/AOS-6…-flap-timeout');
    expect(measure(cut)).toBeLessThanOrEqual(150);
    expect(cutName(name, 151, measure)).toBe(cut);
    expect(measure(cutName(name, 157, measure))).toBeGreaterThan(150);
  });

  it('keeps an ellipsis at least, and whole characters', () => {
    expect(cutName('sdoe-allocator-perturbation', 0, measure)).toBe('…');
    expect(cutName('sdoe-allocator-perturbation', 30, measure)).toBe('sd…on');
    expect(cutName('emoji-🚀-branch-name', 42, measure)).toBe('emo…ame');
  });
});

describe('shortTime', () => {
  const now = new Date(2026, 5, 15, 12, 0).getTime();
  const ago = (seconds: number) => now / 1000 - seconds;

  it('says how long ago in a few characters, up to a week', () => {
    expect(shortTime(ago(20), now)).toBe('now');
    expect(shortTime(ago(5 * 60), now)).toBe('5m');
    expect(shortTime(ago(3 * 3600), now)).toBe('3h');
    expect(shortTime(ago(2 * 86400), now)).toBe('2d');
  });

  it('gives the day this year, and the month alone in another', () => {
    const day = (y: number, m: number, d: number) => new Date(y, m, d, 9).getTime() / 1000;
    const thisYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
    const otherYear = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
    expect(shortTime(day(2026, 2, 4), now)).toBe(thisYear.format(new Date(2026, 2, 4)));
    expect(shortTime(day(2023, 2, 4), now)).toBe(otherYear.format(new Date(2023, 2, 4)));
    // Days of one month in another year read the same; the same day in two years does not.
    expect(shortTime(day(2023, 2, 28), now)).toBe(shortTime(day(2023, 2, 4), now));
    expect(shortTime(day(2025, 2, 4), now)).not.toBe(shortTime(day(2023, 2, 4), now));
  });
});

describe('absolute dates', () => {
  const now = new Date(2026, 5, 15, 12, 0).getTime();
  const at = (y: number, m: number, d: number, h = 9, min = 5) => new Date(y, m, d, h, min).getTime() / 1000;

  it('give the day and the time this year, however recent, and the year in another', () => {
    const time = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    const year = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    expect(dayAndTime(at(2026, 5, 15, 11, 58), now)).toBe(time.format(new Date(2026, 5, 15, 11, 58)));
    expect(dayAndTime(at(2026, 2, 4), now)).toBe(time.format(new Date(2026, 2, 4, 9, 5)));
    expect(dayAndTime(at(2026, 2, 4, 9, 6), now)).not.toBe(dayAndTime(at(2026, 2, 4), now));
    expect(dayAndTime(at(2023, 2, 4), now)).toBe(year.format(new Date(2023, 2, 4)));
  });

  it('give the day alone in short, today too', () => {
    const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
    expect(shortDate(at(2026, 5, 15), now)).toBe(day.format(new Date(2026, 5, 15)));
    expect(shortDate(at(2023, 2, 4), now)).toBe(shortTime(at(2023, 2, 4), now));
  });
});
