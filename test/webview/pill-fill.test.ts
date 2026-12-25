import { describe, expect, it } from 'vitest';
import { buildPalette, contrast, pillFill, type ThemeKind } from '../../src/webview/graph/palette';
import { laneColors } from '../../src/webview/graph/repoColors';

/** The channels of `rgb(1, 2, 3)`, or of `#010203`, from 0 to 1. */
function channels(css: string): number[] {
  const parts = css.startsWith('#')
    ? [1, 3, 5].map((at) => parseInt(css.slice(at, at + 2), 16))
    : css.match(/\d+/g)!.map(Number);
  return parts.map((part) => part / 255);
}

/** `color` under `share` of black, as the counts and a pill under the pointer have it. */
const shaded = (color: readonly number[], share: number) => color.map((part) => part * (1 - share));

/** The hue of a color in degrees. */
function hue([r, g, b]: readonly number[]): number {
  return (Math.atan2(Math.sqrt(3) * (g! - b!), 2 * r! - g! - b!) * 180) / Math.PI;
}

/** Every color a lane can have in a theme: the branches', and the repositories' in a log of several. */
const lanes = (kind: ThemeKind) => [...new Set(laneColors(buildPalette(kind)))];

/** Colors people may choose for lanes, from the lightest to black. */
const OWN = [
  '#ffffff',
  '#fff3a0',
  '#ffd700',
  '#00ff00',
  '#00ffff',
  '#ff9800',
  '#ff0000',
  '#0000ff',
  '#000000',
];

describe('the fill of the current branch’s pill', () => {
  it.each(['dark', 'light'] as const)('lets white text be read on every lane color (%s)', (kind) => {
    for (const color of [...lanes(kind), ...OWN]) {
      const { fill, text } = pillFill(channels(color), kind);
      expect(text).toBe('rgb(255, 255, 255)');
      const [on, behind] = [channels(text), channels(fill)];
      expect(contrast(on, behind), `the name on ${color}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(on, shaded(behind, 0.22)), `the counts on ${color}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(on, shaded(behind, 0.12)), `under the pointer on ${color}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('is as light as white text allows, in the hue of its lane', () => {
    for (const color of lanes('dark')) {
      const lane = channels(color);
      const fill = channels(pillFill(lane, 'dark').fill);
      expect(contrast([1, 1, 1], fill)).toBeLessThan(4.7);
      const turned = Math.abs(((hue(lane) - hue(fill) + 540) % 360) - 180);
      expect(turned, `${color} and its fill`).toBeLessThan(4);
    }
  });

  it('is the color itself where white reads on it', () => {
    for (const kind of ['dark', 'light'] as const)
      for (const color of [...lanes(kind), ...OWN])
        if (contrast([1, 1, 1], channels(color)) >= 4.5)
          expect(channels(pillFill(channels(color), kind).fill)).toEqual(channels(color));
    // The trunk of the light theme is one of them: nothing changes for it.
    const trunk = buildPalette('light').css[0]!;
    expect(pillFill(channels(trunk), 'light').fill).toBe(trunk);
  });

  it('is the lane’s color in high contrast, under dark text in a dark theme and white in a light one', () => {
    for (const [kind, text] of [
      ['hc-dark', 'rgb(30, 30, 30)'],
      ['hc-light', 'rgb(255, 255, 255)'],
    ] as const)
      for (const color of lanes(kind)) expect(pillFill(channels(color), kind)).toEqual({ fill: color, text });
    // An own color is not always as light, or as dark, as the theme's: its text follows it.
    expect(pillFill(channels('#000080'), 'hc-dark').text).toBe('rgb(255, 255, 255)');
    expect(pillFill(channels('#fff3a0'), 'hc-light').text).toBe('rgb(30, 30, 30)');
  });
});
