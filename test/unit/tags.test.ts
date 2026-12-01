import { describe, expect, it } from 'vitest';
import { checkRefName } from '../../src/core/backend/params';
import { GitError } from '../../src/core/git/errors';
import { tagsKept } from '../../src/core/ops/syncResults';
import { actionLabel, pastTense } from '../../src/core/ops/verbs';
import { parseTag } from '../../src/core/parsers/tag';

const encode = (text: string) => new TextEncoder().encode(text);
const COMMIT = 'a'.repeat(40);

const header = (extra: string[] = []) =>
  [
    `object ${COMMIT}`,
    'type commit',
    'tag v1.0',
    'tagger Tess Tagger <tess@example.com> 1700000900 +0200',
    ...extra,
  ].join('\n');

describe('parseTag', () => {
  it('reads what is tagged, the tagger and the message', () => {
    const tag = parseTag(encode(`${header()}\n\nRelease 1.0\n\nWith a body.\n`));
    expect(tag).toMatchObject({
      object: COMMIT,
      type: 'commit',
      tag: 'v1.0',
      tagger: { name: 'Tess Tagger', email: 'tess@example.com', time: 1700000900, tz: '+0200' },
      message: 'Release 1.0\n\nWith a body.\n',
      signed: false,
    });
    expect(new TextDecoder().decode(tag.messageBytes)).toBe(tag.message);
  });

  it('leaves a signature out of the message, and says the tag is signed', () => {
    for (const kind of ['PGP SIGNATURE', 'SSH SIGNATURE', 'SIGNED MESSAGE', 'PGP MESSAGE']) {
      const signature = `-----BEGIN ${kind}-----\n\niQEzBAABCAAdFiEE\n=abcd\n-----END ${kind}-----\n`;
      const tag = parseTag(encode(`${header()}\n\nRelease 1.0\n\nBody.\n${signature}`));
      expect(tag, kind).toMatchObject({ message: 'Release 1.0\n\nBody.\n', signed: true });
    }
    // Only a line that is exactly a signature's first line starts one.
    const quoted = parseTag(encode(`${header()}\n\nSee “-----BEGIN PGP SIGNATURE-----” below\n`));
    expect(quoted).toMatchObject({ message: 'See “-----BEGIN PGP SIGNATURE-----” below\n', signed: false });
  });

  it('counts a signature kept in a header', () => {
    const tag = parseTag(
      encode(
        `${header(['gpgsig-sha256 -----BEGIN PGP SIGNATURE-----', ' abc', ' -----END PGP SIGNATURE-----'])}\n\nRelease\n`,
      ),
    );
    expect(tag).toMatchObject({ message: 'Release\n', signed: true, tag: 'v1.0' });
  });

  it('reads a tag with no tagger, no message, or of another tag', () => {
    const old = parseTag(encode(`object ${COMMIT}\ntype commit\ntag v0.99\n\nTest release\n`));
    expect(old).toMatchObject({ tagger: undefined, message: 'Test release\n' });
    expect(parseTag(encode(`${header()}\n\n`))).toMatchObject({ message: '', signed: false });
    expect(parseTag(encode(header()))).toMatchObject({ message: '', tag: 'v1.0' });
    expect(parseTag(encode(`object ${COMMIT}\ntype tag\ntag outer\n\nOf a tag\n`)).type).toBe('tag');
  });

  it('keeps the bytes of a message that is not UTF-8', () => {
    // "Größe" in Latin-1, then a signature.
    const message = Uint8Array.from([0x47, 0x72, 0xf6, 0xdf, 0x65, 0x0a]);
    const raw = new Uint8Array([
      ...encode(`${header()}\n\n`),
      ...message,
      ...encode('-----BEGIN PGP SIGNATURE-----\nxyz\n-----END PGP SIGNATURE-----\n'),
    ]);
    const tag = parseTag(raw);
    expect([...tag.messageBytes]).toEqual([...message]);
    expect(tag.signed).toBe(true);
    // Shown with replacement characters, as any text that is not UTF-8.
    expect(tag.message).toBe('Gr��e\n');
  });
});

describe('tags a fetch kept', () => {
  const failed = (stderr: string, args = ['fetch', '--tags', 'origin']) =>
    tagsKept(new GitError(args, 1, stderr, ''));

  it('names the tags that differ here, when that is all that went wrong', () => {
    expect(
      failed(
        [
          'From ../remote',
          ' ! [rejected]        v1         -> v1  (would clobber existing tag)',
          ' * [new tag]         v2         -> v2',
        ].join('\n'),
      ),
    ).toBe(
      'v1 differs from the remote’s: git kept the tag you have. To take the remote’s, delete it here and fetch again.',
    );
    const many = ['a', 'b', 'c', 'd', 'e', 'f']
      .map((tag) => ` ! [rejected]        ${tag}         -> ${tag}  (would clobber existing tag)`)
      .join('\n');
    expect(failed(many)).toBe(
      'a, b, c and 3 more differ from the remote’s: git kept the tags you have. To take the remote’s, delete them here and fetch again.',
    );
  });

  it('goes remote by remote when every remote is fetched', () => {
    const kept = ' ! [rejected]        v1         -> v1  (would clobber existing tag)';
    expect(
      failed(
        ['Fetching origin', 'From ../remote', kept, 'error: could not fetch origin', 'Fetching other'].join(
          '\n',
        ),
        ['fetch', '--tags', '--all'],
      ),
    ).toMatch(/^v1 differs from the remote’s/);
    // A remote that failed for another reason: a real failure.
    expect(
      failed(
        [
          'Fetching origin',
          kept,
          'error: could not fetch origin',
          'Fetching gone',
          "fatal: '/nonexistent/x.git' does not appear to be a git repository",
          'error: could not fetch gone',
        ].join('\n'),
        ['fetch', '--tags', '--all'],
      ),
    ).toBeUndefined();
  });

  it('is no answer for other failures, or other commands', () => {
    expect(
      failed("fatal: unable to access 'https://x.invalid/': Could not resolve host: x.invalid"),
    ).toBeUndefined();
    expect(
      failed(
        [
          ' ! [rejected]        v1         -> v1  (would clobber existing tag)',
          ' ! [rejected]        main       -> origin/main  (non-fast-forward)',
        ].join('\n'),
      ),
    ).toBeUndefined();
    expect(failed('From ../remote\n * [new tag]         v2         -> v2')).toBeUndefined();
    expect(
      failed(' ! [rejected]        v1         -> v1  (would clobber existing tag)', ['push', 'origin', 'v1']),
    ).toBeUndefined();
  });
});

describe('moving a tag, in words', () => {
  it('names its button and its confirmation', () => {
    expect(actionLabel({ kind: 'moveTag', name: 'v1', to: 'main' })).toBe('Move tag');
    expect(pastTense('Move tag v1 to main')).toBe('Moved tag v1 to main');
    expect(pastTense('Fetch tags from origin')).toBe('Fetched tags from origin');
  });
});

describe('a tag’s name in a request', () => {
  it('is a ref name, never a revision expression or an option', () => {
    expect(checkRefName('v1.0')).toBe('v1.0');
    expect(checkRefName('release/2024/january')).toBe('release/2024/january');
    for (const bad of [
      '',
      '-x',
      '--batch-all-objects',
      'v1^{tree}',
      'v1~2',
      'a..b',
      'v1:file',
      'a b',
      'v1\nv2',
      7,
      null,
    ])
      expect(() => checkRefName(bad), String(bad)).toThrow('Not a branch or tag name');
  });
});
