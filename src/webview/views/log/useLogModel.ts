import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { viewShowsWorkingTree, type RepoChangeKind, type ViewConfig } from '../../../shared/models';
import type { HostRpc } from '../../bridge/host';
import { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { REFRESH_EVENT } from '../../state/store';

export interface LoadedModel {
  readonly model: LogModel;
  /** Whether the switch to this model should animate (reloads do, first loads don't). */
  readonly animate: boolean;
}

/**
 * How long a load may take before the new model is shown even if not fully streamed. A reload shows
 * nothing before git has answered: the history on screen and its branches are better than none.
 */
const SWAP_TIMEOUT_MS = 1500;
const CHANGE_DEBOUNCE_MS = 180;
/** Changes that leave the history as it is: the model shown takes them in. */
const IN_PLACE: ReadonlySet<RepoChangeKind> = new Set([
  'config',
  'remoteTags',
  'lastFetch',
  'index',
  'worktree',
]);

/**
 * Loads one log view and keeps it current. A reload streams into a second model while the
 * current one stays on screen; the switch happens once the new model covers the reading
 * position, so refreshes animate in place instead of flashing.
 */
export class LogLoader {
  private displayed: LogModel | undefined;
  private pending: LogModel | undefined;
  private stopWaiting: (() => void) | undefined;
  private changeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly changedKinds = new Set<RepoChangeKind>();
  private stale = false;
  /** The view was shown: another load of it is a reload. */
  private loaded = false;
  private disposed = false;
  /** Set once a fast partial load turned out to miss refs: always load everything from then on. */
  private needsComplete = false;
  /**
   * The refs changed in place (settings, what the remotes have of tags) while a reload was on its
   * way: the one it shows may have read them before, so they are read again once it shows.
   */
  private refsAgain = false;
  private refsRequest = 0;
  private stopCompletenessCheck: (() => void) | undefined;
  private stopNamesCheck: (() => void) | undefined;
  active = true;

  constructor(
    private readonly rpc: HostRpc,
    private readonly repoId: string,
    private readonly view: ViewConfig,
    private readonly onSwap: (loaded: LoadedModel) => void,
    private readonly topRow: () => number,
    /** Makes the model of each (re)load: by default, this repository's log of the view. */
    private readonly create: () => LogModel = () => new LogModel(rpc, repoId, view),
  ) {}

  /** Starts loading, animating from `previous` (another view's model) when given. */
  start(previous: LogModel | undefined): void {
    this.displayed = previous;
    this.load(previous !== undefined);
  }

  load(animate: boolean): void {
    if (this.disposed) return;
    this.stale = false;
    this.stopWaiting?.();
    this.pending?.dispose();
    const next = this.create();
    this.pending = next;
    void next.open({ complete: this.needsComplete });
    if (!this.displayed) {
      this.swap(next, false);
      return;
    }
    this.displayed.outdated = true;
    const needed = this.topRow() + 300;
    const covers = () => next.phase === 'ready' || next.phase === 'error' || next.topology.rowCount >= needed;
    const show = () => {
      // The file had earlier names this log leaves out: the one that includes them is shown instead.
      if (next.namesFound) {
        this.load(animate);
        return;
      }
      // A fast reload that missed old refs (after a commit far newer than the rest) would hide
      // their branches until the complete one came: wait for that one instead.
      if (next.missingRefs().length === 0) this.swap(next, animate);
      else {
        this.needsComplete = true;
        this.load(animate);
      }
    };
    const reload = this.loaded;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      if (!reload || next.phase !== 'opening') show();
    }, SWAP_TIMEOUT_MS);
    const unsubscribe = next.subscribe(() => {
      if (covers() || next.namesFound || (late && next.phase !== 'opening')) show();
    });
    this.stopWaiting = () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }

  private swap(next: LogModel, animate: boolean): void {
    if (this.disposed || this.pending !== next) return;
    this.stopWaiting?.();
    this.stopWaiting = undefined;
    this.pending = undefined;
    const previous = this.displayed;
    // Until git answers, the branches are those of the view before (the pane keeps its place).
    if (previous && next.phase === 'opening') next.setRefs(previous.refs);
    this.displayed = next;
    this.loaded = true;
    this.onSwap({ model: next, animate });
    // The graph captures what it needs from the old model synchronously when it switches.
    if (previous) setTimeout(() => previous.dispose(), 0);
    if (this.refsAgain) {
      this.refsAgain = false;
      void this.refreshRefs(next);
    }
    this.watchCompleteness(next);
    this.watchNames(next);
  }

  /**
   * A file's history opens under the names known for it; git looks for its earlier names
   * meanwhile. When it finds others (a first time, or after a rename), the log is opened again,
   * and the host then opens it with them.
   */
  private watchNames(model: LogModel): void {
    this.stopNamesCheck?.();
    this.stopNamesCheck = undefined;
    const check = () => {
      // Still opening, or git still looking: wait.
      if (!model.namesFound && (model.phase === 'opening' || model.namesPending)) return false;
      this.stopNamesCheck?.();
      this.stopNamesCheck = undefined;
      if (model.namesFound && model === this.displayed) this.load(true);
      return true;
    };
    if (!check()) this.stopNamesCheck = model.subscribe(() => void check());
  }

  /** After a partial load, reloads everything if some ref's commits did not come with it. */
  private watchCompleteness(model: LogModel): void {
    this.stopCompletenessCheck?.();
    this.stopCompletenessCheck = undefined;
    const check = () => {
      if (model.phase === 'opening' || model.phase === 'streaming') return false;
      this.stopCompletenessCheck?.();
      this.stopCompletenessCheck = undefined;
      if (model === this.displayed && model.missingRefs().length > 0) {
        this.needsComplete = true;
        this.load(true);
      }
      return true;
    };
    if (!check()) this.stopCompletenessCheck = model.subscribe(() => void check());
  }

  onRepoChanged(kinds: readonly RepoChangeKind[]): void {
    // (Which commits came last is a search's to know: see useLogSearch.)
    for (const kind of kinds) if (kind !== 'lastFetch') this.changedKinds.add(kind);
    if (this.changedKinds.size === 0) return;
    // Known at once, though the reload waits for more changes, or for the view to be shown.
    if (this.displayed && kinds.some((kind) => !IN_PLACE.has(kind))) this.displayed.outdated = true;
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => this.applyChanges(), CHANGE_DEBOUNCE_MS);
  }

  private applyChanges(): void {
    if (this.disposed) return;
    if (!this.active) {
      this.stale = true;
      return;
    }
    const kinds = new Set(this.changedKinds);
    this.changedKinds.clear();
    // Settings, or what the remotes have of tags: the refs say so, the history stays.
    const settings = kinds.delete('config');
    const remoteTags = kinds.delete('remoteTags');
    const onlyWorkingTree = [...kinds].every((kind) => kind === 'index' || kind === 'worktree');
    // A reload reads the refs anew too.
    if (!onlyWorkingTree || !this.displayed || (remoteTags && this.displayed.phase === 'opening')) {
      this.load(true);
      return;
    }
    if (kinds.size > 0) void this.refreshWorkingTree(this.displayed);
    if (settings || remoteTags) void this.refreshRefs(this.displayed);
  }

  /**
   * Settings changed (a branch's upstream, say): the refs show it, but point where they did, so
   * the history stays as it is. A slower response must not overwrite newer tag status.
   */
  private async refreshRefs(model: LogModel): Promise<void> {
    const request = ++this.refsRequest;
    try {
      const refs = await this.rpc.call('repo.refs', { repoId: this.repoId });
      if (this.disposed || request !== this.refsRequest) return;
      // A reload is on its way, or showed meanwhile: its refs are read again once it shows.
      if (model !== this.displayed || this.pending) {
        if (this.pending) this.refsAgain = true;
        else if (this.displayed) void this.refreshRefs(this.displayed);
        return;
      }
      const was = new Map(model.refs.refs.map((ref) => [ref.name, ref.target]));
      const same =
        refs.head.sha === model.refs.head.sha &&
        refs.refs.length === was.size &&
        refs.refs.every((ref) => was.get(ref.name) === ref.target);
      // Refs that moved meanwhile: their own change reloads the history.
      if (same) model.updateRefs(refs);
    } catch {
      // Closed meanwhile; or the next change brings them.
    }
  }

  /** Edits and staging only change the uncommitted-changes row: update it without a reload. */
  private async refreshWorkingTree(model: LogModel): Promise<void> {
    try {
      const summary = await this.rpc.call('repo.workingTree', { repoId: this.repoId });
      if (this.disposed || model !== this.displayed) return;
      const dirty = summary.staged + summary.unstaged + summary.untracked + summary.conflicted > 0;
      // The row comes and goes with the changes (before the first commit too).
      if (viewShowsWorkingTree(this.view) && dirty !== model.hasWorkingTreeRow) this.load(true);
      else model.setWorkingTree(summary);
    } catch {
      this.load(true);
    }
  }

  refresh(): void {
    if (this.active) this.load(true);
    else this.stale = true;
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active && this.stale) this.load(true);
  }

  /** Detaches the displayed model (handed to the next loader) and stops everything else. */
  release(): LogModel | undefined {
    const displayed = this.displayed;
    this.displayed = undefined;
    this.dispose();
    return displayed;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.changeTimer);
    this.stopWaiting?.();
    this.stopCompletenessCheck?.();
    this.stopNamesCheck?.();
    this.pending?.dispose();
    this.displayed?.dispose();
  }
}

/** The model of a log view, reloaded on repository changes and refresh requests. */
export function useLogModel(
  repoId: string,
  view: ViewConfig,
  active: boolean,
  topRow: () => number,
): LoadedModel | undefined {
  const host = useHost();
  const [loaded, setLoaded] = useState<LoadedModel>();
  const loaderRef = useRef<LogLoader | undefined>(undefined);
  const handoverRef = useRef<LogModel | undefined>(undefined);
  const topRowRef = useRef(topRow);
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    topRowRef.current = topRow;
    activeRef.current = active;
  });
  const viewKey = JSON.stringify(view);

  useEffect(() => {
    const loader = new LogLoader(
      host.rpc,
      repoId,
      JSON.parse(viewKey) as ViewConfig,
      (next) => setLoaded(next),
      () => topRowRef.current(),
    );
    loader.active = activeRef.current;
    loaderRef.current = loader;
    const previous = handoverRef.current;
    handoverRef.current = undefined;
    loader.start(previous);

    const offChange = host.rpc.on('repo.changed', ({ repoId: changed, kinds }) => {
      if (changed === repoId) loader.onRepoChanged(kinds);
    });
    const onRefresh = () => loader.refresh();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => {
      offChange();
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      // Keep the model on screen for the next view (it animates into the new one).
      handoverRef.current = loader.release();
      loaderRef.current = undefined;
    };
  }, [host, repoId, viewKey]);

  useEffect(() => loaderRef.current?.setActive(active), [active]);

  // On unmount nothing takes over the last model.
  useEffect(
    () => () => {
      handoverRef.current?.dispose();
      handoverRef.current = undefined;
    },
    [],
  );

  return loaded;
}
