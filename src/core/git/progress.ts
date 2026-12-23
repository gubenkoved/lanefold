/*
 * What git says of how far it is (`--progress`): lines it writes over one another on stderr
 * ("Receiving objects:  43% (333/775), 342.10 MiB | 8.10 MiB/s"), among what else it has to say.
 */

import { StringDecoder } from 'node:string_decoder';

/** What git is doing, in the order a fetch goes. The remote counts and compresses. */
export type GitStage = 'counting' | 'compressing' | 'receiving' | 'unpacking' | 'resolving' | 'checking';

export interface GitProgress {
  readonly stage: GitStage;
  /** Unknown while the total is (the remote is still enumerating its objects). */
  readonly percent?: number;
  readonly done: number;
  readonly total?: number;
  /** How much was downloaded, and how fast, in git's words ("342.10 MiB", "8.10 MiB/s"). */
  readonly received?: string;
  readonly rate?: string;
  /** The stage is over. */
  readonly finished: boolean;
}

const STAGES: Readonly<Record<string, GitStage>> = {
  'remote: Enumerating objects': 'counting',
  'remote: Counting objects': 'counting',
  'remote: Compressing objects': 'compressing',
  'Receiving objects': 'receiving',
  'Unpacking objects': 'unpacking',
  'Resolving deltas': 'resolving',
  'Checking connectivity': 'checking',
};

const SIZE = String.raw`[\d.]+ (?:bytes|[KMGT]iB)`;
const PROGRESS = new RegExp(
  String.raw`^(${Object.keys(STAGES).join('|')}): +(?:(\d+)% \((\d+)/(\d+)\)|(\d+))` +
    String.raw`(?:, (${SIZE})(?: \| (${SIZE}/s))?)?(, done\.)?\s*$`,
);
/** The remote's summary of what it sent, which comes with its progress only. */
const SUMMARY = /^remote: Total \d+ \(delta \d+\)/;

/** Reads a line of git's progress; undefined when it is something else. */
export function parseProgress(line: string): GitProgress | undefined {
  const match = PROGRESS.exec(line);
  if (!match) return undefined;
  const [, title, percent, done, total, count, received, rate, finished] = match;
  return {
    stage: STAGES[title!]!,
    ...(percent === undefined ? {} : { percent: Number(percent), total: Number(total) }),
    done: Number(done ?? count),
    ...(received === undefined ? {} : { received }),
    ...(rate === undefined ? {} : { rate }),
    finished: finished !== undefined,
  };
}

/**
 * Takes git's progress out of what it writes on stderr, as it arrives: the rest is what it would
 * have said without `--progress`. (Left in, the progress of a long fetch would fill what is kept
 * of stderr, and why it failed, which comes last, would be lost.)
 */
export class ProgressReader {
  private readonly decoder = new StringDecoder('utf8');
  /** The start of a line whose end has not come yet. */
  private partial = '';

  constructor(private readonly onProgress: (progress: GitProgress) => void) {}

  /** The next chunk; returns what of it (and of the line before) is no progress. */
  write(chunk: Buffer): string {
    return this.take(this.partial + this.decoder.write(chunk));
  }

  /** What is left once git is gone: a last line without an end. */
  end(): string {
    const rest = this.take(`${this.partial}${this.decoder.end()}`);
    const last = this.partial;
    this.partial = '';
    return rest + (this.read(last) ? '' : last);
  }

  private take(text: string): string {
    // A line ends with "\r" when the next one goes over it.
    const lines = text.split(/(?<=[\r\n])/);
    this.partial = /[\r\n]$/.test(text) ? '' : (lines.pop() ?? '');
    return lines.filter((line) => !this.read(line)).join('');
  }

  /** Whether a line is progress (then reported). */
  private read(line: string): boolean {
    const progress = parseProgress(line);
    if (progress) this.onProgress(progress);
    return !!progress || SUMMARY.test(line);
  }
}
