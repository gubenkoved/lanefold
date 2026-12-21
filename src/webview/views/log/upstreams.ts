import type { RefInfo } from '../../../shared/models';
import { relativeLong } from '../../../shared/time';

/**
 * The remote of a remote branch's name (“origin/feature”): the longest of `remotes` it starts
 * with (a remote's name may hold “/”), if any.
 */
export function remoteOfName(name: string, remotes: readonly string[]): string | undefined {
  let owner: string | undefined;
  for (const remote of remotes)
    if (name.startsWith(`${remote}/`) && (owner === undefined || remote.length > owner.length))
      owner = remote;
  return owner;
}

/**
 * Local branches whose upstream is gone: deleted on its remote (a merged pull request's branch,
 * say), and pruned here. With `remote`, only those whose upstream was on it (with the remotes
 * not known, an upstream's remote is what precedes its first “/”).
 */
export function goneBranches(
  refs: readonly RefInfo[],
  remotes: readonly string[],
  remote?: string,
): RefInfo[] {
  const on = (upstream: string) =>
    remoteOfName(upstream, remotes) ?? upstream.slice(0, upstream.indexOf('/'));
  return refs.filter(
    (ref) =>
      ref.kind === 'branch' &&
      ref.gone &&
      !!ref.upstream &&
      (remote === undefined || on(ref.upstream) === remote),
  );
}

/** Server name for sync actions. Navigation still uses the local tracking ref. */
export function upstreamLabel(branch: RefInfo): string | undefined {
  const target = branch.upstreamTarget;
  return target ? `${target.remote}/${target.branch}` : branch.upstream;
}

/** How a local branch stands with its upstream, in words: "tracks origin/main (2 ahead)", "origin/main is gone". */
export function upstreamText(ref: RefInfo): string | undefined {
  if (!ref.upstream) return undefined;
  if (ref.gone) return `${ref.upstream} is gone`;
  const sync = [ref.ahead ? `${ref.ahead} ahead` : '', ref.behind ? `${ref.behind} behind` : '']
    .filter(Boolean)
    .join(', ');
  return `tracks ${ref.upstream}${sync ? ` (${sync})` : ''}`;
}

/** A ref in one line: its name, how it stands with its upstream, and when its commit was made. */
export function refTitle(ref: RefInfo): string {
  const parts = [ref.short];
  const upstream = upstreamText(ref);
  if (upstream) parts.push(upstream);
  if (ref.date) parts.push(`last commit ${relativeLong(ref.date)}`);
  return parts.join(' · ');
}
