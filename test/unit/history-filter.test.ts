import { describe, expect, it } from 'vitest';
import { dateRangeOf, searchTerm, searchPeriod } from '../../src/shared/historyFilter';
import { parseSearch } from '../../src/shared/models';

describe('calendar filters', () => {
  it('round-trips an editable search with quoted names and literal paths', () => {
    const names = ['Jo "JJ" Doe', 'name:with:colons', '<dev@x.dev>', 'Team \\ Dev'];
    const file = 'this\npath has "quotes"';
    const query = parseSearch(
      [
        ...names.map((x) => searchTerm('contributor', x)),
        searchTerm('hotspot', file),
        searchPeriod('authored', '2024-01-01', '2024-01-01'),
        'committed:>=2024-02',
        'committed:<2025',
      ].join(' '),
    );
    expect(query).toMatchObject({
      contributor: names,
      hotspot: [file],
      authored: ['2024-01-01'],
      committed: ['>=2024-02', '<2025'],
    });
    expect(query.text).toBeUndefined();
  });
  it('accepts single-digit months and days while rejecting calendar rollover', () => {
    expect(dateRangeOf(['2026-2-8'])).toEqual(dateRangeOf(['2026-02-08']));
    expect(dateRangeOf(['2024-2-1..2024-2-29'])).toEqual(dateRangeOf(['2024-02']));
    expect(dateRangeOf(['>=2026-2', '<2026-3'])).toEqual(dateRangeOf(['2026-02']));
    expect(() => dateRangeOf(['2026-02-30'])).toThrow('February 2026 has 28 days.');
    expect(() => dateRangeOf(['2024-2-30'])).toThrow('February 2024 has 29 days.');
    expect(() => dateRangeOf(['2026-4-31'])).toThrow('April 2026 has 30 days.');
    for (const date of ['2026-0', '2026-13', '2026-2-0', '2026-01-01T10:60', '2026-01-01T10:59:60']) {
      expect(() => dateRangeOf([date])).toThrow();
    }
  });

  it('handles calendar precision, comparison and intersections', () => {
    const feb = dateRangeOf(['2024-02']);
    expect(feb.until - feb.from).toBe(29 * 86400);
    expect(dateRangeOf(['2024', '>2024-01', '<2024-03'])).toEqual(feb);
    expect(dateRangeOf(['>=2024-02-01', '<=2024-02-29'])).toEqual(feb);
    const hours = dateRangeOf(['2024-02-02 09:00..2024-02-02 17:00']);
    expect(hours.until - hours.from).toBe(8 * 3600 + 60);
    expect(() => dateRangeOf(['2025', '<2025'])).toThrow(/overlap/);
    for (const s of [
      '2025-02-29',
      '2024-00',
      '2024-06-31',
      '2024-02-02 24:00',
      '2024..2023',
      '2024-01..',
      'today',
    ])
      expect(() => dateRangeOf([s])).toThrow();
  });
});
