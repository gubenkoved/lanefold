import { describe, expect, it } from 'vitest';
import { fitPane, isStacked } from '../../src/webview/state/detailsPlacement';

describe('where the details pane goes', () => {
  it('follows the choice and the width', () => {
    expect([500, 699, 700, 1280].map((width) => isStacked('auto', width, 501))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([500, 501, 1280].map((width) => isStacked('beside', width, 501))).toEqual([true, false, false]);
    expect([500, 1280].map((width) => isStacked('below', width, 501))).toEqual([true, true]);
  });

  it('stays beside in a view too short for both, when it is wide enough for both', () => {
    expect(isStacked('below', 1280, 501, 260, 261)).toBe(false);
    expect(isStacked('below', 1280, 501, 261, 261)).toBe(true);
    expect(isStacked('auto', 600, 501, 260, 261)).toBe(false);
    // Neither way has the room: under it, as in any narrow view.
    expect(isStacked('below', 500, 501, 260, 261)).toBe(true);
    expect(isStacked('auto', 500, 501, 260, 261)).toBe(true);
  });

  it('is not moved by a view not measured yet', () => {
    expect(isStacked('auto', 0, 501, 0, 261)).toBe(false);
    expect(isStacked('below', 0, 501, 0, 261)).toBe(true);
  });
});

describe('the size of the details pane', () => {
  it('is the saved one, as far as the list keeps its room', () => {
    expect(fitPane(280, 160, 900, 800, 100)).toEqual({ min: 160, max: 699, size: 280 });
    expect(fitPane(1900, 160, 900, 800, 100)).toEqual({ min: 160, max: 699, size: 699 });
    expect(fitPane(1900, 160, 900, 2000, 100)).toEqual({ min: 160, max: 900, size: 900 });
  });

  it('is the least one in a view with no room for both', () => {
    expect(fitPane(280, 160, 900, 200, 100)).toEqual({ min: 160, max: 160, size: 160 });
    expect(fitPane(280, 160, 900, 90, 100)).toEqual({ min: 160, max: 160, size: 160 });
  });

  it('is the saved one until the view is measured', () => {
    expect(fitPane(280, 160, 900, 0, 100)).toEqual({ min: 160, max: 900, size: 280 });
  });
});
