import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readRefState } from '../../src/core/ops/refState';
import { readTagDetails } from '../../src/core/repo/tags';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { ALICE, BOB, FIXTURE_EPOCH, TestRepo } from '../fixtures/repoBuilder';
import { sshSigning, type SshSigning } from '../fixtures/signing';

/** Makes an annotated tag as Bob, with `message` taken as it is (`extra`: more arguments). */
async function tagAsBob(
  test: TestRepo,
  name: string,
  message: string,
  at = 'HEAD',
  extra: string[] = [],
): Promise<void> {
  await test.runner.run({
    cwd: test.path,
    args: ['tag', '-a', ...extra, '--cleanup=verbatim', '-m', message, name, at],
    env: {
      GIT_COMMITTER_NAME: BOB.name,
      GIT_COMMITTER_EMAIL: BOB.email,
      GIT_COMMITTER_DATE: `${FIXTURE_EPOCH + 3600} +0200`,
    },
  });
}

describe('tag details (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  let signing: SshSigning | undefined;

  beforeAll(async () => {
    signing = await sshSigning();
  });
  afterAll(() => signing?.dispose());

  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commits('one', 'two');
    h = await openOps(test);
  });
  afterEach(() => h.dispose());

  it('reads an annotated tag’s tagger, date and message', async () => {
    await tagAsBob(test, 'v1.0', 'Release 1.0\n\nThe first one.\n# kept as written\n');
    expect(await readTagDetails(h.repo, 'v1.0')).toEqual({
      name: 'v1.0',
      annotated: true,
      object: await test.git('rev-parse', 'refs/tags/v1.0'),
      tagger: BOB.name,
      taggerEmail: BOB.email,
      time: FIXTURE_EPOCH + 3600,
      message: 'Release 1.0\n\nThe first one.\n# kept as written\n',
      signed: undefined,
    });
  });

  it('says that a lightweight tag is one, and that a missing tag is missing', async () => {
    await test.tag('plain');
    expect(await readTagDetails(h.repo, 'plain')).toEqual({ name: 'plain', annotated: false });
    expect(await readTagDetails(h.repo, 'nope')).toBeUndefined();
    // Never a revision expression or an option: only a tag's name is read.
    expect(await readTagDetails(h.repo, 'plain^{tree}')).toBeUndefined();
    expect(await readTagDetails(h.repo, '--batch-all-objects')).toBeUndefined();
  });

  it('reads a tag in a folder, and one that tags another tag', async () => {
    await tagAsBob(test, 'release/2024/january', 'January\n');
    await tagAsBob(test, 'outer', 'About a tag\n', 'release/2024/january');
    expect(await readTagDetails(h.repo, 'release/2024/january')).toMatchObject({
      annotated: true,
      message: 'January\n',
    });
    expect(await readTagDetails(h.repo, 'outer')).toMatchObject({
      annotated: true,
      message: 'About a tag\n',
    });
  });

  it('names a signed tag as signed, its message without the signature', async (context) => {
    if (!signing) return context.skip();
    await signing.use(test);
    await tagAsBob(test, 'signed', 'Signed release\n\nWith a body.\n', 'HEAD', ['-s']);
    expect(await test.git('cat-file', 'tag', 'signed')).toContain('-----BEGIN SSH SIGNATURE-----');
    expect(await readTagDetails(h.repo, 'signed')).toMatchObject({
      annotated: true,
      tagger: BOB.name,
      message: 'Signed release\n\nWith a body.\n',
      signed: true,
    });
  });
});

describe('moving a tag (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  let one: string;
  let two: string;
  let signing: SshSigning | undefined;

  beforeAll(async () => {
    signing = await sshSigning();
  });
  afterAll(() => signing?.dispose());

  beforeEach(async () => {
    test = await TestRepo.create();
    [one, two] = (await test.commits('one', 'two')) as [string, string];
    h = await openOps(test);
  });
  afterEach(() => h.dispose());

  it('moves a lightweight tag, and Undo and Redo move it back and forth', async () => {
    await test.tag('plain', { ref: one });
    const before = await readRefState(h.repo);
    const plan = await h.ops.plan({ kind: 'moveTag', name: 'plain', to: 'main' });
    expect(plan).toMatchObject({ title: 'Move tag plain to main', action: 'Move tag', destructive: false });
    expect(plan.commands.map((command) => command.args)).toEqual([['tag', '-f', 'plain', two]]);
    expect(plan.changes).toEqual([{ ref: 'refs/tags/plain', from: one, to: two }]);
    const result = await h.ops.execute(plan.id);
    expect(result).toMatchObject({
      status: 'done',
      outcome: 'Moved tag plain to main',
      message: `It was at ${one.slice(0, 8)}.`,
    });
    expect(await test.git('rev-parse', 'refs/tags/plain')).toBe(two);
    expect(await test.git('cat-file', '-t', 'refs/tags/plain')).toBe('commit');

    expect((await h.ops.undo()).status).toBe('done');
    expect(await readRefState(h.repo)).toEqual(before);
    expect((await h.ops.redo()).status).toBe('done');
    expect(await test.git('rev-parse', 'refs/tags/plain')).toBe(two);
  });

  it('makes an annotated tag again with its message, as you; Undo puts the old tag object back', async () => {
    const message = 'Release 1.0\n\n# not a comment\nTrailing spaces  \n\n\nEnd\n';
    await tagAsBob(test, 'v1.0', message, one);
    const old = await test.git('rev-parse', 'refs/tags/v1.0');
    const plan = await h.ops.plan({ kind: 'moveTag', name: 'v1.0', to: two });
    // The message is handed to git as it is, not shown as an argument.
    expect(plan.commands.map((command) => command.args)).toEqual([
      ['tag', '-f', '-a', '--cleanup=verbatim', '-F', '-', 'v1.0', two],
    ]);
    expect(plan.commands[0]!.flags.at(-1)).toEqual({
      flag: '-F -',
      meaning: 'the tag message, which Lanefold hands to git: the one the tag has now',
    });
    // The tag object's ID means little to a reader: the review shows the commits.
    expect(plan.changes).toEqual([{ ref: 'refs/tags/v1.0', from: one, to: two }]);
    expect(plan.notices.map((notice) => notice.text)).toEqual([
      'v1.0 is an annotated tag: it cannot be pointed elsewhere, so git makes it again at the new commit, with its message and with you as the tagger, as of now. Undo puts the old tag back exactly as it was.',
    ]);
    expect((await h.ops.execute(plan.id)).status).toBe('done');

    const moved = await test.git('rev-parse', 'refs/tags/v1.0');
    expect(moved).not.toBe(old);
    expect(await test.rev('v1.0')).toBe(two);
    expect(await readTagDetails(h.repo, 'v1.0')).toMatchObject({
      annotated: true,
      tagger: ALICE.name,
      taggerEmail: ALICE.email,
      message,
    });

    // Not a tag made a third time: the object that was there.
    expect((await h.ops.undo()).status).toBe('done');
    expect(await test.git('rev-parse', 'refs/tags/v1.0')).toBe(old);
    expect(await readTagDetails(h.repo, 'v1.0')).toMatchObject({
      tagger: BOB.name,
      time: FIXTURE_EPOCH + 3600,
    });
    expect((await h.ops.redo()).status).toBe('done');
    expect(await test.git('rev-parse', 'refs/tags/v1.0')).toBe(moved);
  });

  it('keeps a message that is not UTF-8 byte for byte', async () => {
    // "Größe" in Latin-1: bytes that are no valid UTF-8.
    const message = Buffer.from([0x47, 0x72, 0xf6, 0xdf, 0x65, 0x0a, 0x0a, 0x23, 0x20, 0x78, 0x0a]);
    await writeFile(join(test.path, 'message.bin'), message);
    await test.git('tag', '-a', '--cleanup=verbatim', '-F', 'message.bin', 'latin', one);
    const body = async () => {
      const { stdout } = await test.runner.runBuffer({ cwd: test.path, args: ['cat-file', 'tag', 'latin'] });
      return stdout.subarray(stdout.indexOf('\n\n') + 2);
    };
    expect(Buffer.compare(await body(), message)).toBe(0);
    expect((await h.run({ kind: 'moveTag', name: 'latin', to: two })).status).toBe('done');
    expect(await test.rev('latin')).toBe(two);
    expect(Buffer.compare(await body(), message)).toBe(0);
  });

  it('keeps an annotated tag with an empty message annotated', async () => {
    await tagAsBob(test, 'empty', '', one);
    expect((await h.run({ kind: 'moveTag', name: 'empty', to: two })).status).toBe('done');
    expect(await readTagDetails(h.repo, 'empty')).toMatchObject({ annotated: true, message: '' });
    expect(await test.rev('empty')).toBe(two);
  });

  it('says that a signed tag’s signature does not come along', async (context) => {
    if (!signing) return context.skip();
    await signing.use(test);
    await tagAsBob(test, 'signed', 'Signed\n', one, ['-s']);
    const plan = await h.ops.plan({ kind: 'moveTag', name: 'signed', to: two });
    expect(plan.notices.map((notice) => [notice.level, notice.text])).toContainEqual([
      'warning',
      'signed is signed, and its signature covers the old tag only: the tag made at the new commit is not signed.',
    ]);
    // The message goes along without the old signature.
    expect((await h.ops.execute(plan.id)).status).toBe('done');
    expect(await test.git('cat-file', 'tag', 'signed')).not.toContain('SIGNATURE');
    expect(await readTagDetails(h.repo, 'signed')).toMatchObject({ message: 'Signed\n', signed: undefined });
  });

  it('where git signs every tag: a moved annotated tag is signed again, a lightweight one stays one', async (context) => {
    if (!signing) return context.skip();
    await signing.use(test);
    await tagAsBob(test, 'v1.0', 'Release\n', one);
    await test.tag('plain', { ref: one });
    await test.git('config', 'tag.gpgSign', 'true');

    const annotated = await h.ops.plan({ kind: 'moveTag', name: 'v1.0', to: two });
    expect(annotated.notices.map((notice) => notice.text)).toContain(
      'Git is set to sign tags (tag.gpgSign): the new tag is signed as you.',
    );
    expect((await h.ops.execute(annotated.id)).status).toBe('done');
    expect(await readTagDetails(h.repo, 'v1.0')).toMatchObject({ message: 'Release\n', signed: true });

    const plain = await h.ops.plan({ kind: 'moveTag', name: 'plain', to: two });
    expect(plain.commands[0]).toMatchObject({
      args: ['tag', '-f', '--no-sign', 'plain', two],
      flags: [
        { flag: '-f', meaning: 'replace the tag that exists' },
        { flag: '--no-sign', meaning: 'keep it a lightweight tag, though git is set to sign tags' },
      ],
    });
    expect((await h.ops.execute(plain.id)).status).toBe('done');
    expect(await readTagDetails(h.repo, 'plain')).toEqual({ name: 'plain', annotated: false });
    expect(await test.rev('plain')).toBe(two);
  });

  it('warns of commits only the tag holds, and of the tag a remote already has', async () => {
    // A commit on no branch, which only the tag keeps.
    const lonely = await test.git('commit-tree', '-p', two, '-m', 'only tagged', `${two}^{tree}`);
    await test.tag('keeper', { ref: lonely });
    const plan = await h.ops.plan({ kind: 'moveTag', name: 'keeper', to: one });
    expect(plan).toMatchObject({ destructive: true, risk: 'Leaves commits behind', orphaned: 1 });
    expect(plan.notices.map((notice) => notice.text)).toEqual([
      '1 commit is only on keeper and will no longer be on any branch or tag. Undo moves the tag back.',
    ]);

    await test.git('remote', 'add', 'origin', test.path);
    const withRemote = await h.ops.plan({ kind: 'moveTag', name: 'keeper', to: two });
    expect(withRemote.destructive).toBe(true);
    expect(withRemote.notices.at(-1)).toEqual({
      level: 'warning',
      text: 'A remote that already has keeper keeps the old one until the tag is deleted there and pushed again. People who fetched it keep the old one too: git does not replace a tag someone already has.',
    });
    // Moved along a branch: nothing is left behind.
    await test.tag('along', { ref: one });
    expect(await h.ops.plan({ kind: 'moveTag', name: 'along', to: two })).toMatchObject({
      destructive: false,
      orphaned: undefined,
    });
  });

  it('refuses what cannot be: no such tag, no such commit, already there', async () => {
    await test.tag('plain', { ref: one });
    const blocked = async (name: string, to: string) => {
      const plan = await h.ops.plan({ kind: 'moveTag', name, to });
      expect(plan).toMatchObject({ blocked: true, impossible: true });
      return plan.notices.find((notice) => notice.level === 'danger')?.text;
    };
    expect(await blocked('nope', two)).toBe('There is no tag named nope.');
    expect(await blocked('plain', 'no-such-rev')).toBe('no-such-rev is not a commit.');
    expect(await blocked('plain', one)).toBe(`plain is already at ${one.slice(0, 8)}.`);
    expect((await h.attempt({ kind: 'moveTag', name: 'plain', to: one })).status).toBe('refused');
    expect(await test.rev('plain')).toBe(one);
  });

  it('is refused when the tag moved since it was planned', async () => {
    await test.tag('plain', { ref: one });
    const plan = await h.ops.plan({ kind: 'moveTag', name: 'plain', to: two });
    await test.git('tag', '-f', 'plain', two);
    expect(await h.ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
  });
});

describe('fetching tags (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let h: OpsHarness;

  beforeEach(async () => {
    remote = await TestRepo.create();
    await remote.commits('one', 'two');
    local = await TestRepo.create();
    await local.addRemote('origin', remote);
    await local.git('fetch', '-q', 'origin');
    await local.git('reset', '-q', '--hard', 'origin/main');
    h = await openOps(local);
  });
  afterEach(async () => {
    await h.dispose();
    await remote.dispose();
  });

  /** A tag on the remote at a commit no branch there has: a plain fetch does not bring it. */
  async function tagOffBranch(name: string): Promise<string> {
    const commit = await remote.git('commit-tree', '-p', 'main', '-m', `for ${name}`, 'main^{tree}');
    await remote.git('tag', name, commit);
    return commit;
  }

  it('brings every tag of the remote, also those a plain fetch leaves', async () => {
    const off = await tagOffBranch('off-branch');
    await remote.tag('on-branch', { message: 'On main' });
    expect((await h.run({ kind: 'fetch', remote: 'origin' })).message).toBe('Fetched 1 new tag from origin.');
    expect(await local.git('tag', '--list')).toBe('on-branch');

    const plan = await h.ops.plan({ kind: 'fetch', remote: 'origin', tags: true });
    expect(plan).toMatchObject({ title: 'Fetch tags from origin', action: 'Fetch', destructive: false });
    expect(plan.commands.map((command) => command.args)).toEqual([['fetch', '--tags', 'origin']]);
    expect(plan.commands[0]!.explanation).toBe(
      'Download every tag of origin, with the new commits and branches. Your own branches and files do not change.',
    );
    expect(plan.notices).toEqual([
      {
        level: 'info',
        text: 'The tags it brings are new tags here. One you already have is never replaced: where the remote’s differs, git keeps yours and says so. Undo cannot take a fetch back.',
      },
    ]);
    const result = await h.ops.execute(plan.id);
    expect(result).toMatchObject({
      status: 'done',
      outcome: 'Fetched 1 new tag from origin',
      message: 'Fetched 1 new tag from origin.',
    });
    // Not journaled, like any fetch.
    expect(result.entry).toBeUndefined();
    expect(await local.git('rev-parse', 'refs/tags/off-branch')).toBe(off);
    expect((await h.run({ kind: 'fetch', remote: 'origin', tags: true })).message).toBe(
      'origin is up to date.',
    );
  });

  it('with one remote or several: the only one, or all of them', async () => {
    expect((await h.ops.plan({ kind: 'fetch', tags: true })).commands[0]!.args).toEqual([
      'fetch',
      '--tags',
      'origin',
    ]);
    await local.addRemote('backup', remote);
    const all = await h.ops.plan({ kind: 'fetch', tags: true });
    expect(all.title).toBe('Fetch tags from all remotes');
    expect(all.commands[0]!.args).toEqual(['fetch', '--tags', '--all']);
    expect(
      (await h.ops.plan({ kind: 'fetch', tags: true, prune: true, remote: 'backup' })).commands[0]!.args,
    ).toEqual(['fetch', '--prune', '--tags', 'backup']);
  });

  it('keeps a tag that differs here, says so, and fetches the rest', async () => {
    await remote.tag('v1', { ref: 'main' });
    await remote.tag('v2', { ref: 'main~1' });
    await tagOffBranch('new');
    // Here, v1 and v2 are elsewhere (moved, say).
    await local.tag('v1', { ref: 'main~1' });
    await local.tag('v2', { ref: 'main' });
    const mine = await local.git('rev-parse', 'refs/tags/v1');
    const result = await h.run({ kind: 'fetch', remote: 'origin', tags: true });
    expect(result).toMatchObject({
      status: 'done',
      outcome: 'Fetched 1 new tag from origin',
      message:
        'Fetched 1 new tag from origin. v1 and v2 differ from the remote’s: git kept the tags you have. To take the remote’s, delete them here and fetch again.',
    });
    expect(await local.git('rev-parse', 'refs/tags/v1')).toBe(mine);
    expect(await local.git('tag', '--list')).toBe('new\nv1\nv2');

    // From every remote too (git reports each remote it "could not fetch").
    await local.addRemote('backup', remote);
    await local.git('tag', '-d', 'new');
    const all = await h.run({ kind: 'fetch', tags: true });
    expect(all.status).toBe('done');
    expect(all.message).toMatch(
      / v1 and v2 differ from the remote’s: git kept the tags you have\. To take the remote’s, delete them here and fetch again\.$/,
    );
    expect(await local.git('tag', '--list')).toBe('new\nv1\nv2');
  });

  it('still fails when a remote cannot be reached', async () => {
    await local.git('remote', 'add', 'gone', `${remote.path}-missing`);
    const result = await h.run({ kind: 'fetch', remote: 'gone', tags: true });
    expect(result.status).toBe('failed');
  });
});
