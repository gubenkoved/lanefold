/**
 * Theme-adaptive lane colors generated in OKLCH (perceptually uniform), so every lane color has
 * the same visual weight and contrast against the background. Color 0 is the trunk.
 */

import { laneHues } from './hues';

export type ThemeKind = 'dark' | 'light' | 'hc-dark' | 'hc-light';

export function detectThemeKind(body: HTMLElement = document.body): ThemeKind {
  if (body.classList.contains('vscode-high-contrast-light')) return 'hc-light';
  if (body.classList.contains('vscode-high-contrast')) return 'hc-dark';
  if (body.classList.contains('vscode-light')) return 'light';
  return 'dark';
}

/** OKLCH → sRGB (0..1 channels), with gamut mapping by reducing chroma. */
export function oklchToRgb(l: number, c: number, hueDegrees: number): [number, number, number] {
  const h = (hueDegrees * Math.PI) / 180;
  for (let chroma = c; chroma >= 0; chroma -= 0.005) {
    const a = chroma * Math.cos(h);
    const b = chroma * Math.sin(h);
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.291485548 * b;
    const L = l_ ** 3;
    const M = m_ ** 3;
    const S = s_ ** 3;
    const lin = [
      4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
      -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
      -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
    ];
    if (lin.every((v) => v >= -0.0005 && v <= 1.0005)) {
      return lin.map((v) => encoded(Math.min(1, Math.max(0, v)))) as [number, number, number];
    }
  }
  return [l, l, l];
}

export function rgbCss([r, g, b]: readonly number[], alpha = 1): string {
  const to = (v: number) => Math.round(v! * 255);
  return alpha >= 1
    ? `rgb(${to(r!)}, ${to(g!)}, ${to(b!)})`
    : `rgba(${to(r!)}, ${to(g!)}, ${to(b!)}, ${alpha})`;
}

/** An sRGB channel's light, and the channel for that much light (both 0..1). */
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encoded = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** Relative luminance (for picking readable text on a solid color). */
function luminance([r, g, b]: readonly number[]): number {
  return 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
}

/** The contrast of two colors, 1 to 21 (WCAG): text needs 4.5. */
export function contrast(a: readonly number[], b: readonly number[]): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

const WHITE = [1, 1, 1];
const NEAR_BLACK = [30 / 255, 30 / 255, 30 / 255];
/** The most luminance a color has that white text reads on, with a contrast of 4.5. */
const DEEP = 1.05 / 4.5 - 0.05;

/**
 * What the current branch's pill is filled with where its lane has the color `rgb`, and its text.
 * White reads on few lane colors: the fill is the color as it is if white reads on it, else the
 * same hue with only as much light as white text allows. High contrast themes fill it with the
 * color itself, under dark text or white, whichever reads better.
 */
export function pillFill(rgb: readonly number[], kind: ThemeKind): { fill: string; text: string } {
  if (kind === 'hc-dark' || kind === 'hc-light') {
    const dark = contrast(NEAR_BLACK, rgb) > contrast(WHITE, rgb);
    return { fill: rgbCss(rgb), text: rgbCss(dark ? NEAR_BLACK : WHITE) };
  }
  const keep = DEEP / luminance(rgb);
  // Rounded down: a channel rounded up could take the contrast below what text needs.
  const deep = keep < 1 ? rgb.map((v) => Math.floor(encoded(linear(v) * keep) * 255) / 255) : rgb;
  return { fill: rgbCss(deep), text: rgbCss(WHITE) };
}

const drawnColors = new Map<string, readonly number[]>();

/** What a CSS color comes to on screen (0..1 channels): lanes can have any the user chose. */
export function drawnColor(css: string): readonly number[] {
  let rgb = drawnColors.get(css);
  if (!rgb) {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    rgb = [...ctx.getImageData(0, 0, 1, 1).data.subarray(0, 3)].map((v) => v / 255);
    drawnColors.set(css, rgb);
  }
  return rgb;
}

const TONE: Record<ThemeKind, { l: number; c: number }> = {
  dark: { l: 0.75, c: 0.14 },
  light: { l: 0.57, c: 0.16 },
  'hc-dark': { l: 0.84, c: 0.17 },
  'hc-light': { l: 0.46, c: 0.19 },
};

export interface Palette {
  readonly kind: ThemeKind;
  /** CSS colors per index; index 0 is the trunk. */
  readonly css: readonly string[];
}

/** Builds the palette: trunk blue + `size` branch hues spaced by the golden angle. */
export function buildPalette(kind: ThemeKind, size = 10, overrides: readonly string[] = []): Palette {
  const tone = TONE[kind];
  // The trunk a little stronger than the branches.
  const css = laneHues(size).map((hue, index) =>
    rgbCss(oklchToRgb(tone.l, index === 0 ? tone.c * 1.05 : tone.c, hue)),
  );
  if (overrides.length > 0) {
    // User colors replace the branch colors (the trunk keeps the first override if given).
    return { kind, css: css.map((color, i) => overrides[i % overrides.length] ?? color) };
  }
  return { kind, css };
}

const avatarColors = new Map<string, string>();

/** Muted color for an author avatar, derived from a stable hash (memoized: 360 hues per kind). */
export function avatarColor(hash: number, kind: ThemeKind): string {
  const key = `${kind}:${hash % 360}`;
  let color = avatarColors.get(key);
  if (!color) {
    const light = kind === 'light' || kind === 'hc-light';
    color = rgbCss(oklchToRgb(light ? 0.82 : 0.42, 0.07, hash % 360));
    avatarColors.set(key, color);
  }
  return color;
}
