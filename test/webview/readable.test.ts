import { describe, expect, it } from 'vitest';
import { contrast } from '../../src/webview/graph/palette';
import { parseColor, readable, readableTokens, type Rgb, type Rgba } from '../../src/webview/styles/readable';

const hex = (css: string): Rgb => [
  parseInt(css.slice(1, 3), 16) / 255,
  parseInt(css.slice(3, 5), 16) / 255,
  parseInt(css.slice(5, 7), 16) / 255,
];
const solid = (css: string): Rgba => [...hex(css), 1];

const BLACK = hex('#000000');
const WHITE = hex('#ffffff');

describe('readable', () => {
  const on = (surface: Rgb, least: number) => (color: Rgb) => contrast(color, surface) >= least;

  it('leaves a color that reads as it is', () => {
    expect(readable(hex('#cccccc'), on(BLACK, 4.5), [WHITE])).toEqual(hex('#cccccc'));
  });

  it('moves one that does not as far as it takes, and no further', () => {
    const moved = readable(hex('#555555'), on(BLACK, 4.5), [WHITE]);
    expect(contrast(moved, BLACK)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(moved, BLACK)).toBeLessThan(4.8);
  });

  it('goes on to the next color where the first does not get it there', () => {
    const moved = readable(hex('#333333'), on(BLACK, 4.5), [hex('#555555'), WHITE]);
    expect(contrast(moved, BLACK)).toBeGreaterThanOrEqual(4.5);
  });

  it('ends at the last one where nothing reads', () => {
    expect(readable(hex('#808080'), () => false, [WHITE])).toEqual(WHITE);
  });
});

describe('readableTokens', () => {
  /** A dark theme that reads throughout, but for what a test changes. */
  const theme = (own: Record<string, string> = {}) => {
    const colors: Record<string, string> = {
      '--lf-bg': '#181818',
      '--lf-hover': '#2a2d2e',
      '--lf-fg': '#e0e0e0',
      '--lf-fg-muted': '#b0b0b0',
      '--lf-input-bg': '#313131',
      '--lf-input-fg': '#e0e0e0',
      '--lf-input-placeholder': '#b0b0b0',
      '--lf-primary-bg': '#0e639c',
      '--lf-primary-fg': '#ffffff',
      ...own,
    };
    return (token: string) => (colors[token] ? solid(colors[token]) : undefined);
  };
  const set = (tokens: Map<string, string>, token: string) => {
    const [r, g, b] = parseColor(tokens.get(token)!)!;
    return [r, g, b] as const;
  };

  it('touches nothing in a theme that reads', () => {
    expect([...readableTokens(theme())]).toEqual([]);
  });

  it('moves a grey that falls short only on a row pointed at', () => {
    const grey = '#838383';
    expect(contrast(hex(grey), hex('#181818'))).toBeGreaterThan(4.5);
    const tokens = readableTokens(theme({ '--lf-fg-muted': grey }));
    expect([...tokens.keys()]).toEqual(['--lf-fg-muted']);
    expect(contrast(set(tokens, '--lf-fg-muted'), hex('#2a2d2e'))).toBeGreaterThanOrEqual(4.5);
  });

  it('makes the hint in a field read on the field', () => {
    const tokens = readableTokens(theme({ '--lf-input-placeholder': '#555555' }));
    expect(contrast(set(tokens, '--lf-input-placeholder'), hex('#313131'))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the color of a button’s text and moves its fill', () => {
    const tokens = readableTokens(theme({ '--lf-primary-bg': '#ac9d57' }));
    expect([...tokens.keys()]).toEqual(['--lf-primary-bg']);
    expect(contrast(set(tokens, '--lf-primary-bg'), WHITE)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('parseColor', () => {
  it.each([
    ['rgb(255, 0, 51)', [1, 0, 0.2, 1]],
    ['rgba(255, 0, 51, 0.5)', [1, 0, 0.2, 0.5]],
    ['color(srgb 1 0 0.2)', [1, 0, 0.2, 1]],
    ['color(srgb 1 none 0.2 / 0.5)', [1, 0, 0.2, 0.5]],
  ])('reads %s', (css, color) => {
    expect(parseColor(css)).toEqual(color);
  });

  it('leaves out what is no color', () => {
    expect(parseColor('')).toBeUndefined();
  });
});
