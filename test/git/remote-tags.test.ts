import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteTags, type RemoteTagsStore } from '../../src/core/repo/remoteTags';
import type { RefInfo } from '../../src/shared/models';
import { tagMark } from '../../src/shared/tagMarks';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** Resolves on the next change of what is known of the remotes' tags. */
function nextChange(tags: RemoteTags): Promise<void> {
  return new Promise((resolve) => {
    const listening = tags.onDidChange(() => {
      listening.dispose();
      resolve();
    });
  });
}

describe('what the remotes have of tags (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let h: OpsHarness;

  /** The tags here, by name, as the views get them. */
  async function tags(): Promise<Record<string, RefInfo>> {
    const { refs } = await h.data.refs();
    return Object.fromEntries(refs.filter((ref) => ref.kind === 'tag').map((ref) => [ref.short, ref]));
  }

  beforeEach(async () => {
    remote = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    // v1 is on origin as it is here; v2 only here; moved is on origin at the first commit,
    // here at the second.
    await local.git('tag', 'v1');
    await local.git('tag', '-a', 'v2', '-m', 'Version 2');
    await local.git('tag', 'moved', 'HEAD~1');
    await local.git('push', '-q', 'origin', 'refs/tags/v1', 'refs/tags/moved');
    await local.git('tag', '-f', 'moved', 'HEAD');
    h = await openOps(local);
  });

  afterEach(async () => {
    await h.dispose();
    await remote.dispose();
  });

  it('knows nothing until a remote is read; then each tag says what the remote has of it', async () => {
    expect((await tags()).v1?.remotes).toBeUndefined();
    await h.data.remoteTags.refresh(h.repo);
    const known = await tags();
    expect(known.v1?.remotes).toEqual({ origin: 'same' });
    expect(known.v2?.remotes).toEqual({ origin: 'none' });
    expect(known.moved?.remotes).toEqual({ origin: 'other' });
    expect(tagMark(known.v1!)).toBeUndefined();
    expect(tagMark(known.v2!)).toEqual({ kind: 'onlyHere', title: 'Only here: not on origin yet' });
    expect(tagMark(known.moved!)).toEqual({ kind: 'differs', title: 'origin has another moved' });
    // What the remote has instead: its commit, and when that was read.
    const first = await local.git('rev-parse', 'HEAD~1');
    expect(h.data.remoteTags.describe('moved', await local.git('rev-parse', 'refs/tags/moved'))).toEqual([
      { remote: 'origin', has: 'other', commit: first, at: expect.any(Number) },
    ]);
    // A lightweight tag is its commit.
    expect(h.data.remoteTags.list('origin')?.tags.get('v1')).toEqual({
      object: await local.git('rev-parse', 'HEAD'),
      commit: await local.git('rev-parse', 'HEAD'),
    });
  });

  it('a fetch reads anew the tags of the remote it talked to', async () => {
    await h.data.remoteTags.refresh(h.repo);
    await remote.git('tag', 'v3', 'main');
    const read = nextChange(h.data.remoteTags);
    await h.run({ kind: 'fetch' });
    await read;
    expect(h.data.remoteTags.list('origin')?.tags.has('v3')).toBe(true);
  });

  it('ignores a late watcher event for its own fetch, but reads again after an external fetch', async () => {
    const cache = h.data.remoteTags;
    const read = nextChange(cache);
    await h.run({ kind: 'fetch' });
    await read;
    const first = cache.list('origin');
    await cache.afterFetch(h.repo, { observed: true });
    expect(cache.list('origin')).toBe(first);
    await local.git('push', '-q', 'origin', 'refs/tags/v2');
    expect(tagMark((await tags()).v2!)?.kind).toBe('onlyHere');
    await local.git('fetch', '-q', 'origin');
    await cache.afterFetch(h.repo, { observed: true });
    expect((await tags()).v2?.remotes).toEqual({ origin: 'same' });
  });

  it('shares a pending check and discards its answer after a push, even if cancellation was too late', async () => {
    const cache = h.data.remoteTags;
    await cache.refresh(h.repo);
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const git = h.repo.git.bind(h.repo);
    let reads = 0;
    let names = 0;
    vi.spyOn(h.repo, 'git').mockImplementation(async (args, options) => {
      const result = await git(args, options);
      if (args[0] === 'remote') names++;
      if (args.includes('ls-remote') && ++reads === 1) await gate;
      return result;
    });
    const first = cache.refresh(h.repo);
    await expect.poll(() => reads).toBe(1);
    const second = cache.refresh(h.repo);
    await expect.poll(() => names).toBe(2);
    expect(reads).toBe(1);
    await h.run({ kind: 'pushTag', name: 'v2', remote: 'origin' });
    await expect.poll(() => reads).toBe(2);
    release();
    await Promise.all([first, second]);
    expect((await tags()).v2?.remotes).toEqual({ origin: 'same' });
  });

  it('does not claim local-only while another configured remote is unchecked or unreachable', async () => {
    await local.git('remote', 'add', 'other', remote.path + '-offline');
    const cache = h.data.remoteTags;
    await cache.refresh(h.repo, ['origin']);
    expect((await tags()).v2?.remotes).toEqual({ origin: 'none', other: 'unknown' });
    expect(tagMark((await tags()).v2!)).toBeUndefined();
    await cache.refresh(h.repo);
    expect(cache.describe('v2', undefined)).toContainEqual(
      expect.objectContaining({ remote: 'other', has: 'unknown', stale: true }),
    );
    expect(tagMark((await tags()).v2!)).toBeUndefined();
    await local.git('remote', 'remove', 'other');
    const read = nextChange(cache);
    cache.configurationChanged(h.repo);
    await read;
    expect(tagMark((await tags()).v2!)?.kind).toBe('onlyHere');
  });

  it('a tag pushed or deleted there is noted at once, without asking the remote', async () => {
    await h.data.remoteTags.refresh(h.repo);
    await h.run({ kind: 'pushTag', name: 'v2', remote: 'origin' });
    expect((await tags()).v2?.remotes).toEqual({ origin: 'same' });
    // An annotated tag is its own object, and names the commit it tags.
    expect(h.data.remoteTags.list('origin')?.tags.get('v2')).toEqual({
      object: await local.git('rev-parse', 'refs/tags/v2'),
      commit: await local.git('rev-parse', 'HEAD'),
    });
    await h.run({ kind: 'deleteRemoteTag', name: 'v1', remote: 'origin' });
    expect((await tags()).v1?.remotes).toEqual({ origin: 'none' });
    // Every tag: those it did not have, not the one it has another of (git replaces none).
    await local.git('tag', 'v4');
    await h.data.remoteTags.refresh(h.repo);
    const all = await h.attempt({ kind: 'pushTag', remote: 'origin' });
    expect(all.status).toBe('failed');
    await h.data.remoteTags.refresh(h.repo);
    const after = await tags();
    expect(after.v4?.remotes).toEqual({ origin: 'same' });
    expect(after.moved?.remotes).toEqual({ origin: 'other' });
  });

  it('pushing every tag says what it sends; a tag the remote has another of is replaced, not pushed', async () => {
    await h.data.remoteTags.refresh(h.repo);
    const all = await h.ops.plan({ kind: 'pushTag', remote: 'origin' });
    expect(all.notices.map((notice) => notice.text)).toEqual([
      'Sends v2 to origin; 1 other tag is there already. Undo cannot take back a push.',
      'origin has another moved: git does not replace it, and the push fails for it. To replace it, use Replace on origin in its menu.',
    ]);

    const first = (await local.git('rev-parse', 'HEAD~1')).slice(0, 8);
    const pushed = await h.ops.plan({ kind: 'pushTag', name: 'moved', remote: 'origin' });
    expect(pushed.blocked).toBe(true);
    expect(pushed.notices[0]?.text).toBe(
      `origin has another moved, on ${first}: a push does not replace a tag. Replace it there instead.`,
    );

    const theirs = await remote.git('rev-parse', 'refs/tags/moved');
    const replace = await h.ops.plan({ kind: 'pushTag', name: 'moved', remote: 'origin', replace: true });
    expect(replace.title).toBe('Replace tag moved on origin');
    expect(replace.commands[0]!.args).toEqual([
      'push',
      'origin',
      `--force-with-lease=refs/tags/moved:${theirs}`,
      'refs/tags/moved',
    ]);
    expect(replace.destructive).toBe(true);
    const done = await h.ops.execute(replace.id);
    expect(done.message).toBe('moved on origin is the one here now.');
    expect(await remote.git('rev-parse', 'refs/tags/moved')).toBe(
      await local.git('rev-parse', 'refs/tags/moved'),
    );
    expect((await tags()).moved?.remotes).toEqual({ origin: 'same' });

    // Nothing left to send: said so.
    await h.run({ kind: 'pushTag', name: 'v2', remote: 'origin' });
    const nothing = await h.ops.plan({ kind: 'pushTag', remote: 'origin' });
    expect(nothing.notices[0]?.text).toBe('Every tag here is on origin already: there is nothing to send.');
  });

  it('pushing a tag the remote has says there was nothing to send; deleting one it lacks says so too', async () => {
    // What git says, whether or not the remote's tags were read.
    expect((await h.run({ kind: 'pushTag', name: 'v1', remote: 'origin' })).message).toBe(
      'v1 was on origin already: there was nothing to send.',
    );
    expect((await h.run({ kind: 'deleteRemoteTag', name: 'v2', remote: 'origin' })).message).toBe(
      'origin did not have v2: there was nothing to delete. Your local tag stays.',
    );
  });

  it('deleting or moving a tag here names the remotes that keep theirs', async () => {
    const deleteNotices = async (name: string) =>
      (await h.ops.plan({ kind: 'deleteTag', name })).notices.map((notice) => notice.text);
    // Not known yet: it may have been pushed.
    expect(await deleteNotices('v2')).toContain('If the tag was pushed, it stays on the remote.');
    await h.data.remoteTags.refresh(h.repo);
    expect(await deleteNotices('v1')).toContain(
      'origin keeps its v1: deleting a tag here does not delete it there.',
    );
    expect((await deleteNotices('v2')).join('\n')).not.toMatch(/remote|origin/);

    const several = await h.ops.plan({ kind: 'deleteTags', names: ['v1', 'v2'] });
    expect(several.notices.map((notice) => notice.text)).toEqual([
      'origin keeps its copies: deleting tags here does not delete them there.',
    ]);

    const moveNotices = async (name: string) =>
      (await h.ops.plan({ kind: 'moveTag', name, to: 'HEAD~1' })).notices
        .map((notice) => notice.text)
        .join('\n');
    expect(await moveNotices('v1')).toContain(
      'origin has v1 and keeps its own until it is replaced there (Replace on origin, in the tag’s menu).',
    );
    expect(await moveNotices('v2')).not.toMatch(/remote|origin/);
  });

  it('what was read is kept; a remote renamed or removed takes its tags along', async () => {
    const saved: unknown[] = [];
    const store: RemoteTagsStore = { load: () => saved.at(-1), save: (value) => saved.push(value) };
    const first = new RemoteTags(store);
    await first.refresh(h.repo);
    const again = new RemoteTags(store);
    expect(again.list('origin')).toEqual(first.list('origin'));
    first.dispose();
    again.dispose();

    await h.data.remoteTags.refresh(h.repo);
    await h.run({ kind: 'renameRemote', from: 'origin', to: 'upstream' });
    expect(h.data.remoteTags.remotes).toEqual(['upstream']);
    expect((await tags()).v1?.remotes).toEqual({ upstream: 'same' });
    await h.run({ kind: 'removeRemote', name: 'upstream' });
    expect(h.data.remoteTags.remotes).toEqual([]);
    expect((await tags()).v1?.remotes).toBeUndefined();
  });

  it('a remote that cannot be read keeps what was known of it, asking no one for anything', async () => {
    await h.data.remoteTags.refresh(h.repo);
    const known = h.data.remoteTags.list('origin');
    await local.git('remote', 'set-url', 'origin', `${remote.path}-nowhere`);
    await h.data.remoteTags.refresh(h.repo);
    expect(h.data.remoteTags.list('origin')).toBe(known);
    expect((await tags()).v2?.remotes).toEqual({ origin: 'unknown' });
    expect(h.data.remoteTags.describe('v2', undefined)).toEqual([
      { remote: 'origin', has: 'none', at: known!.at, stale: true },
    ]);
    // Keep the last observed object as a lease even if a check fails during review.
    const plan = await h.ops.plan({ kind: 'pushTag', remote: 'origin', name: 'moved', replace: true });
    expect(plan.commands[0]?.args).toContain(
      '--force-with-lease=refs/tags/moved:' + known!.tags.get('moved')!.object,
    );
    await local.git('remote', 'set-url', 'origin', remote.path);
    await h.data.remoteTags.refresh(h.repo);
    expect((await tags()).v2?.remotes).toEqual({ origin: 'none' });
  });
});
