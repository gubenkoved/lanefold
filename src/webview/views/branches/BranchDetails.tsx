import type { ReactNode } from 'react';
import type { BranchTips } from '../../../shared/branches';
import type { RefInfo } from '../../../shared/models';
import { Icon } from '../../components/Icon';
import { openMenu } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { absoluteTime, relativeLong, relativeTime } from '../../graph/format';
import { useHost } from '../../hostContext';
import { fetchAndSwitch, fetchOnly, stopFetching } from '../../state/fetchChoice';
import { runOperation } from '../../state/operations';
import { useQuery } from '../../state/queries';
import { showInLog } from '../../state/store';
import { openCompareTab, openRefsTab } from '../log/logMenus';
import { ActionButton, ErrorLine, LoadingLine } from '../log/parts';
import { deleteRefsEntries } from '../log/refsMenu';
import { refNames } from '../log/viewRefs';
import { AGE_PARTS, isOfAge } from './ages';
import {
  authorOf,
  byRemote,
  isBase,
  refOfItem,
  refsOfItem,
  type BranchFilter,
  type BranchItem,
  type FoundBranches,
  type OpenDifference,
  type Standing,
} from './branchItems';
import {
  branches,
  graphTitle,
  many,
  MERGED_TEXT,
  remotesText,
  standingText,
  whereabouts,
} from './branchText';
import { copyNames, everyFetchBrings, fromNowOnLabel, ONCE_HINT, type FetchActions } from './unfetchedMenu';
import styles from './BranchesView.module.css';

/** A branch's own commits listed at first sight; the graph shows them all. */
const COMMITS_SHOWN = 12;

export interface DetailsContext {
  readonly repoId: string;
  /** Every ref of the repository. */
  readonly refs: readonly RefInfo[];
  /** The remotes that are configured, by name. */
  readonly remotes: readonly string[];
  readonly tips: BranchTips | undefined;
  readonly standing: (tip: string) => Standing | undefined;
  readonly comparedWith: string | undefined;
  readonly openDifference: OpenDifference;
  /** The branch the others are compared with: its ref's name, and what it is called. */
  readonly base: string | undefined;
  readonly baseLabel: string;
  /** Why they could not be compared with it. */
  readonly baseError: string | undefined;
  /** The remotes that have branches which are not fetched here. */
  readonly narrowed: readonly string[];
  /** When the branches were read, in seconds: ages are counted from it. */
  readonly now: number;
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function ComparedWith({ label }: { label: string }) {
  return (
    <span className={styles.sectionBase}>
      Compared with <bdi>{label}</bdi>
    </span>
  );
}

function Fact({ icon, children, title }: { icon: string; children: ReactNode; title?: string }) {
  return (
    <li title={title}>
      <Icon name={icon} />
      <span>{children}</span>
    </li>
  );
}

function Choice({ children, note }: { children: ReactNode; note: string }) {
  return (
    <div className={styles.choice}>
      {children}
      <p>{note}</p>
    </div>
  );
}

function Bar({
  label,
  count,
  total,
  on,
  onPick,
}: {
  label: string;
  count: number;
  total: number;
  on: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.bar}
      aria-pressed={on}
      title={on ? 'Show the others too' : `Only these: ${label}`}
      onClick={onPick}
    >
      <span>{label}</span>
      <span className={styles.track} aria-hidden="true">
        <span style={{ width: count === 0 ? 0 : `${Math.max(1, (100 * count) / total)}%` }} />
      </span>
      <span>{count.toLocaleString()}</span>
    </button>
  );
}

/** Nothing chosen: what the list holds, by age and by what is merged, each a filter. */
export function Overview({
  context,
  found,
  total,
  filtered,
  filter,
  away,
  onFilter,
  onSelectAll,
}: {
  context: DetailsContext;
  found: FoundBranches;
  total: number;
  filtered: boolean;
  filter: BranchFilter;
  /** The branches found beside those that are here: on a remote, and not fetched. */
  away: readonly BranchItem[];
  onFilter: (next: Partial<BranchFilter>) => void;
  onSelectAll: (items: readonly BranchItem[]) => void;
}) {
  const { base, baseLabel, baseError, remotes, narrowed, now } = context;
  const count = found.items.length;
  const both = count > 0 && away.length > 0;
  const awayFrom = remotesText(byRemote(away).map(({ remote }) => remote));
  const compared = found.merged.merged + found.merged.own;
  return (
    <>
      <div className={styles.summary}>
        <h2>{filtered ? `${branches(count + away.length)} found` : branches(count)}</h2>
        <p>
          {both
            ? `${count.toLocaleString()} here, ${away.length.toLocaleString()} on ${awayFrom} and not fetched`
            : away.length > 0
              ? `On ${awayFrom}, not fetched here`
              : filtered
                ? `of ${total.toLocaleString()}`
                : remotes.length === 0
                  ? 'All of them local'
                  : `Local, and on ${remotesText(remotes)}`}
        </p>
        {count + away.length > 0 ? (
          <div className={styles.actions}>
            {count > 0 ? (
              <ActionButton
                icon="check-all"
                label={
                  both ? `Select the ${count.toLocaleString()} here` : `Select all ${count.toLocaleString()}`
                }
                title={both ? 'Select those that are here' : 'Select every branch listed (Ctrl+A)'}
                onClick={() => onSelectAll(found.items)}
              />
            ) : null}
            {away.length > 0 ? (
              <ActionButton
                icon="check-all"
                label={
                  both
                    ? `Select the ${away.length.toLocaleString()} not fetched`
                    : `Select all ${away.length.toLocaleString()}`
                }
                title={both ? 'Select those that are not fetched' : 'Select every branch listed (Ctrl+A)'}
                onClick={() => onSelectAll(away)}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {narrowed.length > 0 && !filtered ? (
        <Section title="Not fetched here">
          <p className={styles.note}>
            Only some branches of {narrowed.join(' and ')} are fetched. Search by name to look among the
            others too.
          </p>
        </Section>
      ) : null}
      {count === 0 && away.length > 0 ? (
        <Section title="Not fetched here">
          <p className={styles.note}>
            Their commits, authors and dates are known once they are fetched: one, or all that you select.
          </p>
        </Section>
      ) : (
        <>
          <Section title={both ? `Latest commit, of the ${count.toLocaleString()} here` : 'Latest commit'}>
            {AGE_PARTS.map((age) => {
              const on = filter.age?.label === age.label;
              return (
                <Bar
                  key={age.label}
                  label={age.label}
                  count={found.dates.filter(isOfAge(age, now)).length}
                  total={found.dates.length}
                  on={on}
                  onPick={() => onFilter({ age: on ? undefined : age })}
                />
              );
            })}
          </Section>
          {base === undefined ? null : (
            <Section title={<ComparedWith label={baseLabel} />}>
              {baseError ? (
                <ErrorLine error={baseError} />
              ) : compared === 0 && filter.merged === undefined && count > 1 ? (
                <LoadingLine text={`Comparing with ${baseLabel}…`} />
              ) : (
                (['merged', 'own'] as const).map((state) => (
                  <Bar
                    key={state}
                    label={MERGED_TEXT[state]}
                    count={found.merged[state]}
                    total={compared}
                    on={filter.merged === state}
                    onPick={() => onFilter({ merged: filter.merged === state ? undefined : state })}
                  />
                ))
              )}
            </Section>
          )}
        </>
      )}
    </>
  );
}

/** The commits a branch has and the base does not, the latest first. */
function OwnCommits({
  repoId,
  base,
  item,
  own,
  openDifference,
}: {
  repoId: string;
  base: string;
  item: BranchItem;
  own?: number;
  openDifference: OpenDifference;
}) {
  const { rpc } = useHost();
  const commits = useQuery(`${repoId}:${base}:${item.tip}`, async (signal) => {
    const shas = await rpc.call(
      'compare.commits',
      { repoId, exclude: base, include: item.tip, limit: COMMITS_SHOWN + 1 },
      { signal },
    );
    const metas = await rpc.call('log.meta', { repoId, shas: shas.slice(0, COMMITS_SHOWN) }, { signal });
    return { tip: item.tip, metas, more: shas.length > COMMITS_SHOWN };
  });
  if (commits.error) return <ErrorLine error={commits.error} />;
  if (commits.data?.tip !== item.tip) return <LoadingLine />;
  const { metas, more } = commits.data;
  return (
    <>
      <div className={styles.commits}>
        {metas.map((meta) => (
          <button
            key={meta.sha}
            type="button"
            className={styles.commit}
            title={`${meta.subject}\n${meta.author}, ${absoluteTime(meta.committerTime)}\n${NAMES.showInGraph.label}`}
            onClick={() => showInLog(repoId, meta.sha)}
          >
            <span>{meta.subject || '(no message)'}</span>
            <span>{relativeTime(meta.committerTime)}</span>
          </button>
        ))}
      </div>
      {more ? (
        <p className={styles.note}>
          <button type="button" className={styles.difference} onClick={() => openDifference(item, 'ahead')}>
            {own === undefined ? 'Show all commits' : `Show all ${many(own, 'commit')}`}
          </button>
        </p>
      ) : null}
    </>
  );
}

/** A branch of a remote that is not fetched: nothing but its name is known here. */
export function UnfetchedBranch({
  repoId,
  item,
  fetching,
}: {
  repoId: string;
  item: BranchItem;
  fetching: FetchActions;
}) {
  const { name } = item;
  const remote = item.remote!;
  return (
    <>
      <div className={styles.summary}>
        <h2>{name}</h2>
        <p>{whereabouts(item)}</p>
        <div className={styles.actions}>
          <ActionButton
            icon={NAMES.checkOut.icon}
            label="Fetch and check out"
            primary
            title={`Fetch it from now on, and check it out as a local branch that tracks ${remote}/${name}`}
            onClick={() => fetchAndSwitch(repoId, remote, name)}
          />
          <ActionButton
            icon="repo-fetch"
            label="Fetch it once"
            title={`git fetch ${remote} ${name}`}
            onClick={() => fetching.once([item])}
          />
        </div>
      </div>
      <Section title="From now on">
        <Choice note="Every fetch brings it, like those chosen already.">
          <ActionButton
            icon="repo-fetch"
            label="Fetch it from now on…"
            onClick={() => fetching.fromNowOn({ remote, names: [name] })}
          />
        </Choice>
        <p className={styles.note}>Its commits, author and date are known once it is fetched.</p>
      </Section>
    </>
  );
}

/** Several branches that are not fetched, of one remote or more. */
export function SeveralUnfetched({
  items,
  fetching,
  onClear,
}: {
  items: readonly BranchItem[];
  fetching: FetchActions;
  onClear: () => void;
}) {
  const groups = byRemote(items);
  return (
    <>
      <div className={styles.summary}>
        <h2>{branches(items.length)} selected</h2>
        <p>On {remotesText(groups.map(({ remote }) => remote))}, not fetched here</p>
        <div className={styles.actions}>
          <ActionButton
            icon="repo-fetch"
            label="Fetch these once"
            primary
            title={ONCE_HINT}
            onClick={() => fetching.once(items)}
          />
          <ActionButton
            icon="copy"
            label="Copy names"
            title={`Copy ${items.length.toLocaleString()} names, one a line`}
            onClick={() => copyNames(items)}
          />
          <ActionButton icon="close" label="Clear" title="Select none (Escape)" onClick={onClear} />
        </div>
      </div>
      <Section title="From now on">
        {groups.map((group) => (
          <Choice key={group.remote} note={everyFetchBrings(group)}>
            <ActionButton
              icon="repo-fetch"
              label={fromNowOnLabel(group, items.length)}
              onClick={() => fetching.fromNowOn(group)}
            />
          </Choice>
        ))}
        <p className={styles.note}>
          Their commits, authors and dates are known once they are fetched. They stay selected.
        </p>
      </Section>
    </>
  );
}

/** One branch: where it is, how it stands, its commits, and what can be done with it. */
export function OneBranch({ context, item }: { context: DetailsContext; item: BranchItem }) {
  const { repoId, refs, remotes, tips, base, baseLabel, baseError } = context;
  const { local, tracking, remote } = item;
  const ref = refOfItem(item);
  const [name] = refNames([ref], refs);
  const author = authorOf(item, tips);
  const standing = context.standing(item.tip);
  const own = isBase(item, base);
  const deletion = deleteRefsEntries(refsOfItem(item), remotes);
  const canStop = !!tracking && !!remote && remotes.includes(remote);
  return (
    <>
      <div className={styles.summary}>
        <h2>{item.name}</h2>
        <p>{whereabouts(item)}</p>
        <div className={styles.actions}>
          {local?.isHead ? null : (
            <ActionButton
              {...NAMES.checkOut}
              primary
              title={
                local
                  ? `git switch ${local.short}`
                  : `Check out as a local branch that tracks ${tracking!.short}`
              }
              onClick={() => void runOperation({ kind: 'checkout', target: ref.short })}
            />
          )}
          <ActionButton {...NAMES.showInGraph} onClick={() => showInLog(repoId, item.tip)} />
          {base === undefined || own ? null : (
            <ActionButton
              icon="git-compare"
              label={`Compare with ${baseLabel}`}
              onClick={() => openCompareTab(base, name!, 'three-dot')}
            />
          )}
        </div>
      </div>
      <Section
        title={
          base === undefined ? 'Latest commit' : own ? 'The main line' : <ComparedWith label={baseLabel} />
        }
      >
        <ul className={styles.facts}>
          {base === undefined ? null : own ? (
            <Fact icon="git-merge">The branch the others are compared with</Fact>
          ) : baseError ? (
            <Fact icon="warning">{baseError}</Fact>
          ) : standing?.own ? (
            <Fact icon="git-merge">
              <button
                type="button"
                className={styles.difference}
                onClick={() => context.openDifference(item, 'ahead')}
              >
                {many(standing.own, 'commit')} of its own
              </button>
              {', '}
              {standing.behind ? (
                <button
                  type="button"
                  className={styles.difference}
                  onClick={() => context.openDifference(item, 'behind')}
                >
                  {standing.behind.toLocaleString()} behind {baseLabel}
                </button>
              ) : (
                `none behind ${baseLabel}`
              )}
            </Fact>
          ) : standing?.own !== undefined ? (
            <Fact icon="git-merge">{standingText(standing.own, standing.behind!, baseLabel)}</Fact>
          ) : standing?.merged ? (
            <Fact icon="git-merge">{`Merged: ${baseLabel} has all its commits`}</Fact>
          ) : (
            <Fact icon="git-merge">Comparing…</Fact>
          )}
          {author && item.date ? (
            <Fact icon="account" title={`${author.name} <${author.email}>, ${absoluteTime(item.date)}`}>
              {author.name}, {relativeLong(item.date)}
            </Fact>
          ) : null}
        </ul>
      </Section>
      {base !== undefined && !own && !baseError && standing && !standing.merged ? (
        <Section title="Its commits">
          <OwnCommits
            repoId={repoId}
            base={context.comparedWith ?? base}
            item={item}
            own={standing.own}
            openDifference={context.openDifference}
          />
        </Section>
      ) : null}
      {local?.isHead && !canStop ? null : (
        <Section title="When you no longer need it">
          <div className={styles.actions}>
            {canStop ? (
              <ActionButton
                icon="circle-slash"
                label="Stop fetching…"
                title={`It leaves this repository. ${remote} keeps it.`}
                onClick={() => stopFetching(repoId, remote, [item.name])}
              />
            ) : null}
            {deletion.length === 1 ? (
              <ActionButton
                icon="trash"
                label={local ? 'Delete…' : `Delete on ${remote}…`}
                disabled={deletion[0]!.disabled}
                title={deletion[0]!.disabled ? deletion[0]!.reason : undefined}
                onClick={deletion[0]!.onSelect}
              />
            ) : (
              <button
                type="button"
                className={styles.filter}
                aria-haspopup="menu"
                onClick={(event) => openMenu(event.currentTarget, deletion)}
              >
                <span>Delete…</span>
                <Icon name="chevron-down" />
              </button>
            )}
          </div>
        </Section>
      )}
    </>
  );
}

/** Several branches: what they hold, and what can be done with all of them at once. */
export function SeveralBranches({
  context,
  items,
  total,
  onClear,
}: {
  context: DetailsContext;
  items: readonly BranchItem[];
  /** How many branches each remote has here. */
  total: (remote: string) => number;
  onClear: () => void;
}) {
  const { repoId, refs, remotes, base, baseLabel } = context;
  const names = refNames(items.map(refOfItem), refs);
  const dates = items.map((item) => item.date).filter((date) => date > 0);
  const oldest = dates.reduce((a, b) => Math.min(a, b), Infinity);
  const latest = dates.reduce((a, b) => Math.max(a, b), 0);
  const standings = items
    .filter((item) => !isBase(item, base))
    .flatMap((item) => context.standing(item.tip) ?? []);
  const merged = standings.filter((standing) => standing.merged).length;
  const local = items.filter((item) => item.local);
  const deletable = local.filter((item) => !item.local!.isHead);
  const onRemotes = remotes.flatMap((remote) => {
    const there = items.filter((item) => item.remote === remote);
    return there.length > 0 ? [{ remote, there }] : [];
  });
  const deletion = deleteRefsEntries(items.flatMap(refsOfItem), remotes);
  const remove = (id: string) => deletion.find((entry) => entry.id === id)?.onSelect();
  return (
    <>
      <div className={styles.summary}>
        <h2>{branches(items.length)} selected</h2>
        {latest > 0 ? (
          <p>
            Latest commits from {relativeTime(oldest)} to {relativeTime(latest)}
          </p>
        ) : null}
        <div className={styles.actions}>
          <ActionButton
            {...NAMES.showInGraph}
            title={`A view of these ${items.length.toLocaleString()} alone`}
            onClick={() => openRefsTab(names, graphTitle(names))}
          />
          <ActionButton
            icon="git-compare"
            label="Compare"
            disabled={items.length !== 2}
            title={items.length === 2 ? `Compare ${names[0]} with ${names[1]}` : 'Select two to compare them'}
            onClick={() => openCompareTab(names[0]!, names[1]!, 'three-dot')}
          />
          <ActionButton icon="close" label="Clear" title="Select none (Escape)" onClick={onClear} />
        </div>
      </div>
      {base !== undefined || local.length > 0 ? (
        <Section title="What they hold">
          <ul className={styles.facts}>
            {standings.length > 0 ? (
              <Fact icon="git-merge">
                {merged === 0
                  ? `None merged into ${baseLabel}`
                  : merged === standings.length
                    ? `All merged into ${baseLabel}`
                    : `${merged.toLocaleString()} merged into ${baseLabel}, ${(standings.length - merged).toLocaleString()} not`}
              </Fact>
            ) : null}
            {local.length > 0 ? (
              <Fact icon="git-branch">
                {local.length === items.length
                  ? 'All of them are local'
                  : `${many(local.length, 'local branch', 'local branches')} among them`}
              </Fact>
            ) : null}
          </ul>
        </Section>
      ) : null}
      {local.length > 0 ? (
        <Section title="Local">
          <Choice
            note={
              onRemotes.length > 0
                ? `Their commits on ${onRemotes.length === 1 ? onRemotes[0]!.remote : 'the remotes'} stay.`
                : 'Undo brings them back.'
            }
          >
            <ActionButton
              icon="trash"
              label={`Delete ${many(deletable.length, 'local branch', 'local branches')}…`}
              disabled={deletable.length === 0}
              title={deletable.length === 0 ? 'Check out another branch first' : undefined}
              onClick={() => remove('delete')}
            />
          </Choice>
        </Section>
      ) : null}
      {onRemotes.map(({ remote, there }) => (
        <div key={remote}>
          <Section
            title={
              <span>
                Fetching from <bdi>{remote}</bdi>
              </span>
            }
          >
            <Choice note={`They leave this repository. ${remote} keeps them.`}>
              <ActionButton
                icon="circle-slash"
                label={
                  there.length === items.length
                    ? 'Stop fetching these…'
                    : `Stop fetching ${there.length.toLocaleString()}…`
                }
                onClick={() =>
                  stopFetching(
                    repoId,
                    remote,
                    there.map((item) => item.name),
                  )
                }
              />
            </Choice>
            {total(remote) > there.length ? (
              <Choice
                note={`The other ${(total(remote) - there.length).toLocaleString()} leave this repository.`}
              >
                <ActionButton
                  icon="repo-fetch"
                  label="Fetch only these…"
                  onClick={() =>
                    fetchOnly(
                      repoId,
                      remote,
                      there.map((item) => item.name),
                    )
                  }
                />
              </Choice>
            ) : null}
          </Section>
          <Section
            title={
              <span>
                On <bdi>{remote}</bdi> itself
              </span>
            }
          >
            <Choice note={`Gone for everyone who uses ${remote}.`}>
              <ActionButton
                icon="trash"
                label={`Delete ${there.length === items.length ? '' : `${there.length.toLocaleString()} `}on ${remote}…`}
                onClick={() => remove(`delete-from-${remote}`)}
              />
            </Choice>
          </Section>
        </div>
      ))}
    </>
  );
}
