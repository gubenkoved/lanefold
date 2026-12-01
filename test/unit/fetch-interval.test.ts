import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, fetchIntervalMinutes } from '../../src/shared/models';

describe('the background fetch interval a setting asks for', () => {
  it('is off unless a positive number of minutes is set', () => {
    expect(DEFAULT_SETTINGS.fetchInterval).toBe(0);
    for (const value of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, '5', null, undefined, true, {}])
      expect(fetchIntervalMinutes(value), String(value)).toBe(0);
  });

  it('is the minutes set, and at least one', () => {
    expect(fetchIntervalMinutes(5)).toBe(5);
    expect(fetchIntervalMinutes(1.5)).toBe(1.5);
    expect(fetchIntervalMinutes(1)).toBe(1);
    expect(fetchIntervalMinutes(0.25)).toBe(1);
  });
});
