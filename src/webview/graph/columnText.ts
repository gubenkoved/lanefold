/** How a commit's fields fit their columns, in the graph and at the tip of a branch. */

import type { CommitStats, DateFormat } from '../../shared/models';
import { COLUMN_WIDTHS, DAY_AND_TIME_WIDTH, NAME_WIDTH } from './columns';
import {
  compactCount,
  dayAndTime,
  detailedDate,
  minimalDate,
  relativeTime,
  shortDate,
  shortSha,
  shortTime,
} from './format';

/** Two 8px insets, an 18px avatar and the space to its name. */
const PERSON_CHROME = 40;

export class ColumnText {
  private readonly widths = new Map<string, number>();
  private context: CanvasRenderingContext2D | null | undefined;
  private font = '';
  private codeFont = '';

  constructor(private readonly root: HTMLElement) {}

  /** Cache measurements across the visible rows and across resizes. */
  measure(text: string, weight: number, size = 11, code = false): number {
    const key = `${code ? 'code ' : ''}${weight} ${size} ${text}`;
    let width = this.widths.get(key);
    if (width === undefined) {
      this.context ??= document.createElement('canvas').getContext('2d');
      if (this.context) {
        this.font ||= getComputedStyle(this.root).fontFamily;
        if (code) this.codeFont ||= getComputedStyle(this.root).getPropertyValue('--lf-mono').trim();
        this.context.font = `${weight} ${size}px ${code ? this.codeFont : this.font}`;
        width = this.context.measureText(text).width;
      } else width = text.length * size * 0.6;
      if (this.widths.size > 4000) this.widths.clear();
      this.widths.set(key, width);
    }
    return width;
  }

  /** Allow for padding, letter spacing and, in a sorted list, the chevron and its gap. */
  headingIcon(column: string, name: string, width: number, sorted = false): string | undefined {
    const person = column === 'author' || column === 'committer';
    if (!person && column !== 'date' && column !== 'committed') return;
    if (width < this.measure(name.toUpperCase(), 600) + 22 + (sorted ? 16 : 0))
      return person ? 'person' : 'calendar';
  }

  personWidth(name: string, size: number): number {
    return this.measure(name, 400, size) + PERSON_CHROME;
  }

  /** Shorten only the label. Sorting, hover and accessible names keep the full identity. */
  person(name: string, width: number, size: number): string {
    if (width < NAME_WIDTH) return '';
    if (this.personWidth(name, size) <= width) return name;
    const words = name.trim().split(/\s+/);
    if (words.length > 1) {
      const first = words[0]!;
      const short = `${first} ${Array.from(words[1]!)[0]}.`;
      if (this.personWidth(short, size) <= width) return short;
      if (this.personWidth(first, size) <= width) return first;
    }
    // A long single name has no natural break. CSS ellipsizes it beside the avatar.
    return name;
  }

  fitsEmail(name: string, email: string, width: number, size: number): boolean {
    return (
      width > COLUMN_WIDTHS.author && this.personWidth(name, size) + this.measure(email, 400, 12) + 8 <= width
    );
  }

  dateWidth(time: number, size: number): number {
    return Math.max(DAY_AND_TIME_WIDTH + 1, this.measure(detailedDate(time), 400, size) + 17);
  }

  date(time: number, width: number, size: number, format?: DateFormat): string {
    const fits = (label: string) => this.measure(label, 400, size) <= width - 16;
    const absolute = format === 'absolute';
    let text = width > DAY_AND_TIME_WIDTH ? detailedDate(time) : '';
    if (!text || !fits(text))
      text = absolute || width >= DAY_AND_TIME_WIDTH ? dayAndTime(time) : relativeTime(time);
    if (width < (absolute ? DAY_AND_TIME_WIDTH : COLUMN_WIDTHS.date) || !fits(text))
      text = absolute ? shortDate(time) : shortTime(time);
    return fits(text) ? text : minimalDate(time);
  }

  hashWidth(sha: string): number {
    return this.measure(sha, 400, 11, true) + 17;
  }

  hash(sha: string, width: number): string {
    const length =
      width <= COLUMN_WIDTHS.sha
        ? 8
        : Math.max(8, Math.floor((width - 16) / this.measure('0', 400, 11, true)));
    return shortSha(sha, length);
  }

  countWidth(column: 'files' | 'lines', stats: CommitStats): number {
    const measure = (n: number) => this.measure(n.toLocaleString(), 400, 12);
    if (column === 'files') return measure(stats.added + stats.modified + stats.removed) + 16;
    return stats.lines ? 40 + 2 * Math.max(measure(stats.lines.added), measure(stats.lines.removed)) : 0;
  }

  count(column: 'files' | 'lines', count: number, width: number): string {
    if (count < 1000) return String(count);
    const room = column === 'files' ? width - 16 : (width - 40) / 2;
    const exact = count.toLocaleString();
    return this.measure(exact, 400, 12) <= room ? exact : compactCount(count);
  }
}
