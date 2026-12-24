import { describe, expect, it } from 'vitest';
import { AGE_PARTS, agesOf, isOfAge, USUAL_AGES, type Age } from '../../src/webview/views/branches/ages';

const DAY = 86_400;
const time = (year: number, month: number, day = 1, hour = 0) =>
  new Date(year, month - 1, day, hour).getTime() / 1000;
const NOW = time(2026, 5, 20, 15);

const say = (typed: string) => agesOf(typed, NOW).map((age) => age.label);
/** The first and the last whole days ago that are of an age (up to 20 years). */
const days = (age: Age | undefined) => {
  const all = Array.from({ length: 7300 }, (_, day) => day).filter((day) =>
    isOfAge(age, NOW)(NOW - day * DAY),
  );
  return [all[0], all.at(-1)];
};
const typedDays = (typed: string) => days(agesOf(typed, NOW)[0]);

describe('the ages of branches', () => {
  it('counts whole days', () => {
    expect(AGE_PARTS.map((age) => age.label)).toEqual([
      'Past month',
      '1 to 12 months ago',
      '1 to 3 years ago',
      'Over 3 years ago',
    ]);
    // Every branch is in one of the four.
    expect(AGE_PARTS.map(days)).toEqual([
      [0, 29],
      [30, 364],
      [365, 1094],
      [1095, 7299],
    ]);
    // A clock ahead of this one, and no filter.
    expect(isOfAge(AGE_PARTS[0], NOW)(NOW + DAY)).toBe(true);
    expect(isOfAge(undefined, NOW)(0)).toBe(true);
  });

  it('reads an amount of time, both ways round', () => {
    expect(say('6m')).toEqual(['Past 6 months', 'Over 6 months ago']);
    expect(say('2y')).toEqual(['Past 2 years', 'Over 2 years ago']);
    expect(say('a week')).toEqual(['Past week', 'Over a week ago']);
    expect(say('45 days ago')).toEqual(['Past 45 days', 'Over 45 days ago']);
    expect(say('past 3 weeks')).toEqual(['Past 3 weeks']);
    expect(say('in the last 10 days')).toEqual(['Past 10 days']);
    expect(say('< 2 wks')).toEqual(['Past 2 weeks']);
    expect(say('last year')).toEqual(['Past year']);
    for (const typed of ['over 2 years', 'older than 2 yrs', 'more than 2y ago', '>2y', '  Over  2 Years '])
      expect(say(typed)).toEqual(['Over 2 years ago']);
    expect(typedDays('past 45 days')).toEqual([0, 44]);
    expect(typedDays('over 45 days')).toEqual([45, 7299]);
    // A number alone, with the units such a number has.
    expect(say('6')).toEqual([
      'Past 6 months',
      'Over 6 months ago',
      'Past 6 weeks',
      'Over 6 weeks ago',
      'Past 6 years',
      'Over 6 years ago',
    ]);
    expect(say('over 90')).toEqual(['Over 90 days ago', 'Over 90 weeks ago', 'Over 90 months ago']);
  });

  it('reads a stretch between two ages', () => {
    for (const typed of [
      '3 to 6 months',
      '3-6m',
      '6 to 3 months ago',
      'between 3 and 6 months',
      '3 months to 6',
    ])
      expect(say(typed)).toEqual(['3 to 6 months ago']);
    expect(say('6 months to 2 years')).toEqual(['6 months to 2 years ago']);
    expect(say('3-6')).toEqual(['3 to 6 months ago', '3 to 6 weeks ago', '3 to 6 years ago']);
    expect(say('6 to 6 months')).toEqual([]);
    expect(typedDays('3 to 6 months')).toEqual([91, 182]);
  });

  it('reads a year, a month and a day', () => {
    expect(say('2024')).toEqual(['In 2024', 'Since 2024', 'Before 2024']);
    expect(agesOf('2024', NOW)[0]).toEqual({
      label: 'In 2024',
      from: { at: time(2024, 1) },
      to: { at: time(2025, 1) },
    });
    for (const typed of ['mar 2025', 'March 2025', '2025-03', 'in mar. 2025'])
      expect(say(typed)[0]).toBe('In March 2025');
    for (const typed of ['2025-03-14', 'mar 14 2025', 'Mar 14, 2025', '14 march 2025', 'on 2025-3-14'])
      expect(say(typed)[0]).toBe('On Mar 14, 2025');
    expect(agesOf('2025-03-14', NOW)[0]).toMatchObject({
      from: { at: time(2025, 3, 14) },
      to: { at: time(2025, 3, 15) },
    });
    expect(say('since 2024')).toEqual(['Since 2024']);
    expect(say('before mar 2025')).toEqual(['Before March 2025']);
    expect(agesOf('after 2024', NOW)).toEqual([{ label: 'After 2024', from: { at: time(2025, 1) } }]);
    // Without a year, the last one there was.
    expect(say('may')[0]).toBe('In May 2026');
    expect(say('june')[0]).toBe('In June 2025');
    expect(say('21 may')[0]).toBe('On May 21, 2025');
  });

  it('reads a stretch of the calendar', () => {
    for (const typed of ['2023 to 2024', '2023-2024', '2024 - 2023', 'from 2023 to 2024'])
      expect(agesOf(typed, NOW)).toEqual([
        { label: '2023 to 2024', from: { at: time(2023, 1) }, to: { at: time(2025, 1) } },
      ]);
    expect(say('mar to jun 2025')).toEqual(['March 2025 to June 2025']);
    expect(say('2025-03 to 2025-06')).toEqual(['March 2025 to June 2025']);
    expect(say('dec 2024 - feb 2025')).toEqual(['December 2024 to February 2025']);
  });

  it('says nothing of what is no age', () => {
    for (const typed of [
      '',
      'past',
      'soon',
      '0 days',
      '2 moons',
      '2025-13',
      'feb 30',
      '2024 to soon',
      '12:30',
      '-',
    ])
      expect(say(typed)).toEqual([]);
  });

  it('reads what it says itself', () => {
    const typed = [
      '6',
      '90',
      '1y',
      '3-6m',
      '6m to 2y',
      '2024',
      'mar 2025',
      '2025-03-14',
      'after 2024',
      '2023-2024',
    ];
    const ages = [...USUAL_AGES.flat(), ...AGE_PARTS, ...typed.flatMap((text) => agesOf(text, NOW))];
    for (const age of ages) expect(agesOf(age.label, NOW)[0]).toEqual(age);
  });
});
