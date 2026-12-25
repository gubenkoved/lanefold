import { contrast } from '../graph/palette';

/*
 * Themes choose their colors for VS Code's own surfaces, and some are only just readable there: on a
 * row that is pointed at or selected, or on a control's fill, they fall short. So the shared colors
 * are measured on the surfaces they are used on, whenever a theme loads, and those that fall short
 * are moved as far as it takes to read. What reads as it is stays exactly as the theme has it.
 */

export type Rgb = readonly [number, number, number];
export type Rgba = readonly [number, number, number, number];

/** What WCAG AA asks for: of text, and of icons (or large text). */
const TEXT = 4.5;
const ICON = 3;

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [1, 1, 1];

const mixed = (from: Rgb, to: Rgb, share: number): Rgb => [
  from[0] + (to[0] - from[0]) * share,
  from[1] + (to[1] - from[1]) * share,
  from[2] + (to[2] - from[2]) * share,
];

/** A color as it shows on an opaque one. */
const over = ([r, g, b, alpha]: Rgba, under: Rgb): Rgb => mixed(under, [r, g, b], alpha);

/** As the screen has it, in whole steps: what is measured is what shows. */
const drawn = ([r, g, b]: Rgb): Rgb => [
  Math.round(r * 255) / 255,
  Math.round(g * 255) / 255,
  Math.round(b * 255) / 255,
];

/**
 * `color` itself if it `reads`, else as little moved as makes it: on the way to each of `towards`
 * in turn. Surfaces far apart in brightness can leave none: then the last one.
 */
export function readable(color: Rgb, reads: (color: Rgb) => boolean, towards: readonly Rgb[]): Rgb {
  let from = color;
  for (const to of towards) {
    for (let percent = 0; percent <= 100; percent++) {
      const moved = drawn(mixed(from, to, percent / 100));
      if (reads(moved)) return moved;
    }
    from = to;
  }
  return from;
}

/** A surface, by the tokens painted on each other. */
type Surface = readonly string[];

/** Where most text is: the page, what lies above it, a row pointed at, a control's fill. */
const PLAIN: readonly Surface[] = [
  ['--lf-bg'],
  ['--lf-bg-elevated'],
  ['--lf-bg-overlay'],
  ['--lf-bg', '--lf-bg-menu'],
  ['--lf-bg', '--lf-bg-card'],
  ['--lf-bg-muted'],
  ['--lf-bg', '--lf-hover'],
  ['--lf-bg-elevated', '--lf-hover'],
  ['--lf-bg', '--lf-track'],
  ['--lf-bg-elevated', '--lf-track'],
  ['--lf-bg', '--lf-input-bg'],
  ['--lf-bg-elevated', '--lf-band-info'],
  ['--lf-bg-elevated', '--lf-band-warning'],
  ['--lf-bg-elevated', '--lf-band-danger'],
  ['--lf-bg-attention'],
  ['--lf-bg-attention', '--lf-hover'],
];
/** A button pointed at, on a row of an operation in progress. */
const ROW_BUTTON: Surface = ['--lf-bg-attention', '--lf-hover', '--lf-hover'];
const FIELD: readonly Surface[] = [['--lf-bg', '--lf-input-bg']];
const DIFF_LINES: readonly Surface[] = [
  ['--lf-diff-surface'],
  ['--lf-diff-surface', '--lf-diff-added'],
  ['--lf-diff-surface', '--lf-diff-removed'],
];
/** A selected row while the list does not have the focus, and while it does. */
const CHOSEN: readonly Surface[] = [['--lf-bg', '--lf-selection-inactive']];
const SELECTED: readonly Surface[] = [['--lf-bg', '--lf-selection']];

interface Rule {
  readonly token: string;
  readonly on: readonly Surface[];
  /** It is also used on a tint, of this color and this strong, on each of them. */
  readonly tint?: readonly [token: string, share: number];
  /** Grey text moves to the text's color; a color that means something gets lighter or darker. */
  readonly towards?: string;
  readonly least?: number;
}

/** How strong the tint is behind a file's letter, a label or a badge in its own color. */
const TINT = 0.16;
/** The same behind an action's label in the history editor, while it is pointed at. */
const POINTED_TINT = 0.28;
const ANY_ROW: readonly Surface[] = [...PLAIN, ...CHOSEN];

/** In order: a tint is of the color as it comes out here. */
const RULES: readonly Rule[] = [
  // A little over, for the labels and counts on a tint.
  ...['--lf-fg', '--lf-fg-strong'].map((token) => ({ token, on: PLAIN, least: 5 })),
  { token: '--lf-fg', on: [ROW_BUTTON] },
  ...['--lf-fg-muted', '--lf-fg-faint', '--lf-fg-quiet', '--lf-fg-out'].map((token) => ({
    token,
    on: PLAIN,
    towards: '--lf-fg',
  })),
  { token: '--lf-fg-strong', on: [...CHOSEN, ...DIFF_LINES] },
  { token: '--lf-fg-strong', on: [['--lf-bg']], tint: ['--lf-match-bg', 1] },
  { token: '--lf-menu-fg', on: [['--lf-bg', '--lf-bg-menu']] },
  { token: '--lf-menu-selection-fg', on: [['--lf-bg', '--lf-bg-menu', '--lf-menu-selection']] },
  { token: '--lf-picker-selection-fg', on: [['--lf-bg-overlay', '--lf-picker-selection']] },
  { token: '--lf-card-fg', on: [['--lf-bg', '--lf-bg-card']] },
  { token: '--lf-count-fg', on: ANY_ROW, tint: ['--lf-count-bg', 1] },
  { token: '--lf-fg-selected', on: CHOSEN },
  { token: '--lf-fg-muted-selected', on: CHOSEN, towards: '--lf-fg-selected' },
  { token: '--lf-selection-fg', on: SELECTED },
  { token: '--lf-selection-muted', on: SELECTED, towards: '--lf-selection-fg' },
  { token: '--lf-input-fg', on: FIELD },
  { token: '--lf-input-placeholder', on: FIELD, towards: '--lf-input-fg' },
  { token: '--lf-diff-number', on: DIFF_LINES, towards: '--lf-fg' },
  { token: '--lf-match-fg', on: ANY_ROW, tint: ['--lf-match-bg', 1] },
  { token: '--lf-accent-icon', on: ANY_ROW, least: ICON },
  ...['link', 'error', 'warning'].map((name) => ({ token: `--lf-${name}`, on: ANY_ROW })),
  { token: '--lf-success-text', on: [...ANY_ROW, ROW_BUTTON] },
  ...['success', 'info', 'conflict', 'modified', 'untracked'].map((name): Rule => ({
    token: `--lf-${name}`,
    on: ANY_ROW,
    tint: [`--lf-${name}`, TINT],
    least: ICON,
  })),
  ...['added', 'modified', 'deleted', 'renamed', 'untracked', 'conflict'].map((name): Rule => ({
    token: `--lf-${name}-text`,
    on: ANY_ROW,
    tint: [`--lf-${name}`, TINT],
  })),
  ...['reword', 'edit', 'squash', 'fixup', 'drop', 'split'].map((name): Rule => ({
    token: `--lf-act-${name}`,
    on: ANY_ROW,
    tint: [`--lf-act-${name}`, POINTED_TINT],
    least: ICON,
  })),
  ...['program', 'subcommand', 'option', 'value', 'revision', 'path'].map((name) => ({
    token: `--lf-syn-${name}`,
    on: PLAIN,
  })),
];

/** Buttons keep the color of their text: the fill gives way. */
const FILLS = [
  ['--lf-primary-bg', '--lf-primary-fg'],
  ['--lf-primary-hover', '--lf-primary-fg'],
  ['--lf-danger-bg', '--lf-danger-fg'],
] as const;

/** The tokens to set so that everything reads, given what the theme makes of each. */
export function readableTokens(read: (token: string) => Rgba | undefined): Map<string, string> {
  const set = new Map<string, Rgb>();
  const theirs = new Map<string, Rgba | undefined>();
  const given = (token: string): Rgba | undefined => {
    if (!theirs.has(token)) theirs.set(token, read(token));
    return theirs.get(token);
  };
  const get = (token: string): Rgba | undefined => {
    const own = set.get(token);
    return own ? [...own, 1] : given(token);
  };
  const paint = (surface: Surface): Rgb =>
    surface.reduce<Rgb>((under, token) => {
      const color = given(token);
      return color ? over(color, under) : under;
    }, BLACK);
  const page = paint(['--lf-bg']);

  for (const { token, on, tint, towards, least = TEXT } of RULES) {
    const color = get(token);
    if (!color) continue;
    const surfaces = on.map(paint);
    const reads = (tried: Rgb) =>
      surfaces.every((surface) => {
        if (contrast(tried, surface) < least) return false;
        if (!tint) return true;
        const [of, share] = tint;
        const [r, g, b, alpha] = of === token ? ([...tried, 1] as const) : (get(of) ?? [0, 0, 0, 0]);
        return contrast(tried, over([r, g, b, alpha * share], surface)) >= least;
      });
    const shown = over(color, page);
    if (reads(shown)) continue;
    const ink = contrast(WHITE, page) > contrast(BLACK, page) ? WHITE : BLACK;
    const text = towards && get(towards);
    set.set(token, readable(shown, reads, text ? [over(text, page), ink] : [ink]));
  }
  for (const [fill, label] of FILLS) {
    const [under, text] = [get(fill), get(label)];
    if (!under || !text) continue;
    const [solid, words] = [over(under, page), over(text, page)];
    const reads = (tried: Rgb) => contrast(tried, words) >= TEXT;
    if (reads(solid)) continue;
    set.set(fill, readable(solid, reads, [contrast(WHITE, words) > contrast(BLACK, words) ? WHITE : BLACK]));
  }

  const css = new Map<string, string>();
  for (const [token, rgb] of set) css.set(token, `rgb(${rgb.map((v) => Math.round(v * 255)).join(' ')})`);
  return css;
}

/** A computed color: `rgb(…)`, or `color(srgb …)` where a mix comes out. */
export function parseColor(css: string): Rgba | undefined {
  const [, kind, list] = /^(rgba?|color\(srgb)[( ](.*?)\)+$/.exec(css) ?? [];
  if (!kind || !list) return undefined;
  const [r, g, b, alpha = 1] = list
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((part) => (part === 'none' ? 0 : Number(part)));
  const scale = kind.startsWith('rgb') ? 255 : 1;
  return [r! / scale, g! / scale, b! / scale, alpha];
}

/** Keeps the shared colors readable, in the theme there is and in those switched to. */
export function keepReadable(body: HTMLElement = document.body): void {
  let own: string[] = [];
  const update = () => {
    for (const token of own) body.style.removeProperty(token);
    const probe = body.appendChild(document.createElement('span'));
    probe.hidden = true;
    const tokens = readableTokens((token) => {
      probe.style.color = `var(${token})`;
      return parseColor(getComputedStyle(probe).color);
    });
    probe.remove();
    for (const [token, value] of tokens) body.style.setProperty(token, value);
    own = [...tokens.keys()];
  };
  update();
  // VS Code switches the theme in place: the variables on the root, the kind of theme on the body.
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  observer.observe(body, { attributes: true, attributeFilter: ['class'] });
}
