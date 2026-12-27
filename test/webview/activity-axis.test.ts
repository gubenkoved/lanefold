import { describe, expect, it } from 'vitest';
import { activityAxis } from '../../src/webview/views/stats/activityAxis';

describe('activity scale', () => {
  it('keeps linear counts proportional and makes a small day visible on the log scale', () => {
    const linear = activityAxis(99, 0, 'linear', 184);
    const log = activityAxis(99, 0, 'log', 184);
    expect(linear.share(1)).toBeCloseTo(0.01);
    expect(log.share(1)).toBeGreaterThan(0.1);
    expect(log.share(0)).toBe(0);
    expect(log.baseline).toBe(1);
    expect(log.ticks.map((t) => t.value)).toEqual([0, 100, 10, 1]);
  });
  for (const scale of ['linear', 'log'] as const) {
    it('uses the same ' + scale + ' scale for additions and deletions', () => {
      const axis = activityAxis(90000, 8000, scale, 120);
      expect(axis.baseline).toBeCloseTo(axis.share(100000));
      expect(axis.baseline + axis.share(8000)).toBeCloseTo(1);
      const ticks = axis.ticks.map((t) => t.at * 120).sort((a, b) => a - b);
      for (let i = 1; i < ticks.length; i++) expect(ticks[i]! - ticks[i - 1]!).toBeGreaterThanOrEqual(17.99);
      expect(activityAxis(0, 5, scale, 184).baseline).toBe(0);
      const empty = activityAxis(0, 0, scale, 184);
      expect(empty.baseline).toBe(0.5);
      expect(empty.share(0)).toBe(0);
    });
  }
});
