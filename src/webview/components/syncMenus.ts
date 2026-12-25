import type { RefInfo, RemoteInfo } from '../../shared/models';
import type { Operation, PullMode } from '../../shared/operations';
import { goneText } from '../graph/format';
import { showFetched } from '../state/fetched';
import { runOperation } from '../state/operations';
import { hostRpc, useApp } from '../state/store';
import { upstreamLabel } from '../views/log/upstreams';
import { directionTitle, openMenu, type MenuEntry } from './Menu';
import { NAMES } from './names';
import { openPicker } from './Picker';

type SyncOperation = Extract<Operation, { kind: 'fetch' | 'pull' | 'push' }>;

/** Menu choices are presets for the sheet, even when confirmation is off. */
function review(operation: SyncOperation): void {
  void runOperation(operation, { review: true });
}

export async function fetchMenu(
  anchor: HTMLElement,
  repoId: string,
  remotes: readonly RemoteInfo[],
): Promise<void> {
  // The host knows it at once. A slow reply must not take focus back from another control.
  const fetched = await hostRpc()
    .call('repo.lastFetch', { repoId })
    .catch(() => 0);
  if (document.activeElement !== anchor || useApp.getState().activeRepoId !== repoId) return;
  const names = remotes.map((r) => r.name);
  const scope = names.length > 1 ? 'All remotes · ' + names.join(', ') : names[0]!;
  const entries: MenuEntry[] = [
    { kind: 'title', label: scope },
    {
      id: 'review',
      label: 'Review fetch…',
      icon: 'checklist',
      hint: 'Choose what to fetch. Local branches and files stay unchanged.',
      onSelect: () => review({ kind: 'fetch' }),
    },
  ];
  if (names.length > 1)
    entries.push({
      id: 'from',
      label: 'Fetch from…',
      icon: 'cloud',
      hint: 'Choose a single remote to fetch from.',
      onSelect: () =>
        openPicker(anchor, {
          title: 'Fetch from',
          placeholder: 'A remote',
          items: names.map((name) => ({ value: name, label: name, icon: 'cloud' })),
          onPick: ([remote]) => {
            if (remote) review({ kind: 'fetch', remote });
          },
        }),
    });
  if (fetched > 0)
    entries.push(
      { kind: 'separator' },
      {
        id: 'show',
        label: `Show the ${fetched === 1 ? 'commit' : `${fetched.toLocaleString()} commits`} fetched last`,
        icon: 'search',
        hint: 'Marks them in the graph, as a search does.',
        onSelect: showFetched,
      },
    );
  openMenu(anchor, [
    ...entries,
    { kind: 'separator' },
    {
      id: 'prune',
      label: 'Fetch and prune…',
      icon: 'repo-fetch',
      hint: 'Forget remote branches deleted on the remote (--prune). Local branches stay.',
      onSelect: () => review({ kind: 'fetch', prune: true }),
    },
    {
      id: 'tags',
      label: 'Fetch all tags…',
      icon: 'tag',
      hint: 'Fetch every tag from the selected remotes (--tags).',
      onSelect: () => review({ kind: 'fetch', tags: true }),
    },
  ]);
}

const strategies: { mode: PullMode; label: string; icon: string; hint: string }[] = [
  {
    mode: 'ff-only',
    label: 'Fast-forward only…',
    icon: 'debug-step-over',
    hint: 'Stop if the two histories have diverged (--ff-only).',
  },
  {
    mode: 'rebase',
    label: 'Pull with rebase…',
    icon: NAMES.rebase.icon,
    hint: 'Replay local commits on top of incoming commits (--rebase).',
  },
  {
    mode: 'merge',
    label: 'Pull with merge…',
    icon: 'git-merge',
    hint: 'Keep local commits and merge if the histories diverge (--no-rebase).',
  },
];

export async function pullMenu(
  anchor: HTMLElement,
  repoId: string,
  branch: RefInfo,
  refs: readonly RefInfo[],
): Promise<void> {
  const upstream = branch.gone ? undefined : branch.upstream;
  const source = branch.gone
    ? `${upstreamLabel(branch)} (${branch.unfetched ? 'not fetched here' : 'gone'})`
    : (upstreamLabel(branch) ?? 'No upstream');
  const unavailable = branch.gone
    ? branch.unfetched
      ? `${upstreamLabel(branch)} is left out of what is fetched. Choose another branch, or change what to fetch.`
      : `${upstreamLabel(branch)} no longer exists. Choose another branch.`
    : 'No upstream yet. Choose a remote branch to pull from.';
  const others = refs.filter(
    (r) => r.kind === 'remote' && r.remote && !r.short.endsWith('/HEAD') && r.short !== upstream,
  );
  // Only read the setting on demand. A slow reply must not take focus back from another control.
  const configured = upstream
    ? await hostRpc()
        .call('repo.pullSetting', { repoId, branch: branch.short })
        .catch(() => undefined)
    : undefined;
  if (document.activeElement !== anchor || useApp.getState().activeRepoId !== repoId) return;
  const defaultHint = configured
    ? `Configured by ${configured.setting} (${configured.mode}). Change it for this pull only.`
    : 'Choose how to bring in commits for this pull.';
  openMenu(anchor, [
    directionTitle(source, branch.short),
    {
      id: 'review',
      label: 'Review pull…',
      icon: 'checklist',
      hint: defaultHint,
      disabled: !upstream,
      reason: unavailable,
      onSelect: () => review({ kind: 'pull' }),
    },
    {
      id: 'from',
      label: 'Pull from another branch…',
      icon: 'git-branch',
      hint: `Choose a remote branch to bring into ${branch.short} without changing its upstream.`,
      disabled: !others.length,
      reason: 'No other remote branches are known. Fetch first.',
      onSelect: () =>
        openPicker(anchor, {
          title: `Pull into ${branch.short}`,
          name: branch.short,
          placeholder: 'A remote branch',
          items: others.map((r) => ({ value: r.short, label: r.short, icon: 'cloud' })),
          onPick: ([from]) => {
            if (from) review({ kind: 'pull', from });
          },
        }),
    },
    { kind: 'separator' },
    ...strategies.map(({ mode, label, icon, hint }) => ({
      id: mode,
      label,
      icon,
      hint,
      disabled: !upstream,
      reason: unavailable,
      onSelect: () => review({ kind: 'pull', mode }),
    })),
  ]);
}

export function pushMenu(anchor: HTMLElement, branch: RefInfo, remotes: readonly RemoteInfo[]): void {
  const name = branch.short;
  const upstream = branch.gone ? undefined : branch.upstream;
  const remote = remotes.find((r) => r.name === 'origin') ?? remotes[0]!;
  const target = upstreamLabel(branch) ?? `${remote.name}/${name}`;
  const push = { kind: 'push', branch: name } as const;
  const diverged = !!upstream && !!branch.ahead && !!branch.behind;
  const blocked = !!upstream && (!branch.ahead || !!branch.behind);
  const entries: MenuEntry[] = [
    directionTitle(name, target),
    {
      id: 'review',
      label: branch.upstream ? 'Review push…' : 'Review publish…',
      icon: 'checklist',
      hint: branch.gone
        ? `The upstream ${upstreamLabel(branch)} ${goneText(branch)}. Check the destination before pushing.`
        : upstream
          ? 'Check the destination, options and command before pushing.'
          : `Publish ${name} and set ${target} as its upstream.`,
      onSelect: () => review(push),
    },
    {
      id: 'to',
      label: 'Push to another branch…',
      icon: 'git-branch',
      hint: 'Choose a new or existing branch on a remote.',
      onSelect: () => review({ ...push, to: '' }),
    },
    { kind: 'separator' },
    {
      id: 'tags',
      label: 'Include annotated tags…',
      icon: 'tag',
      hint: 'Include missing annotated tags on the pushed commits (--follow-tags).',
      onSelect: () => review({ ...push, tags: true }),
    },
    {
      id: 'skip',
      label: 'Skip local pre-push hook…',
      icon: 'unverified',
      hint: 'Skip the local hook once (--no-verify). Server checks still apply.',
      disabled: blocked,
      reason: branch.behind
        ? 'The remote has commits you lack. Review the push first.'
        : 'No commits to push.',
      onSelect: () => review({ ...push, noVerify: true }),
    },
  ];
  if (diverged)
    entries.push({
      id: 'force',
      label: 'Force push with lease…',
      icon: 'repo-force-push',
      danger: true,
      hint: 'Review which commits would be removed. Git refuses if the remote moved (--force-with-lease).',
      onSelect: () => review({ ...push, force: true }),
    });
  openMenu(anchor, entries);
}
