import type { FetchProgress, FetchStage } from '../../shared/operations';

/** What a fetch is doing, in a word or two, and as the end of "Fetching origin: …". */
const STAGES: Readonly<Record<FetchStage, readonly [short: string, long: string]>> = {
  starting: ['Fetching', 'waiting for the remote'],
  counting: ['Counting objects', 'the remote is counting objects'],
  compressing: ['Compressing', 'the remote is compressing objects'],
  receiving: ['Receiving', 'receiving objects'],
  unpacking: ['Unpacking', 'unpacking objects'],
  resolving: ['Resolving deltas', 'resolving deltas'],
  finishing: ['Finishing', 'checking what arrived and listing its branches'],
};

/** Git's "342.10 MiB" without decimals nobody reads as they run by: "342 MiB". */
function shortSize(size: string): string {
  const [value = '', unit = ''] = size.split(' ');
  return Number(value) >= 10 ? `${Math.round(Number(value))} ${unit}` : `${Number(value).toFixed(1)} ${unit}`;
}

/** How far a fetch is, for a narrow place: "Receiving 43%, 342 MiB". */
export function fetchStatus({ stage, percent, done, received }: FetchProgress): string {
  const amount = percent !== undefined ? ` ${percent}%` : done ? ` ${done.toLocaleString()}` : '';
  return `${STAGES[stage][0]}${amount}${received && !received.endsWith('bytes') ? `, ${shortSize(received)}` : ''}`;
}

/** Which remote is fetched: "Fetching origin". */
export function fetchTitle(remote: string | undefined): string {
  return `Fetching ${remote ?? 'all remotes'}`;
}

/** The same in full: "Fetching origin: receiving objects, 43% (333 of 775), 342.10 MiB at 8.10 MiB/s". */
export function fetchDescription(progress: FetchProgress): string {
  const { remote, stage, percent, done, total, received, rate } = progress;
  // Git says nothing of how far it is when it goes from remote to remote.
  if (remote === undefined && stage === 'starting') return fetchTitle(remote);
  const count = (value: number) => value.toLocaleString();
  return [
    `${fetchTitle(remote)}: ${STAGES[stage][1]}`,
    percent !== undefined && done !== undefined && total !== undefined
      ? `${percent}% (${count(done)} of ${count(total)})`
      : done
        ? count(done)
        : '',
    received ? `${received}${rate ? ` at ${rate}` : ''}` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** How long something has been running, as a clock shows it: "0:07", "12:30", "1:02:03". */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const two = (value: number) => String(value).padStart(2, '0');
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}:${two(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}
