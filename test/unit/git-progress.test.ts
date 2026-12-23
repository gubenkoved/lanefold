import { describe, expect, it } from 'vitest';
import { parseProgress, ProgressReader, type GitProgress } from '../../src/core/git/progress';

describe('parseProgress', () => {
  it('reads how far a download is', () => {
    expect(parseProgress('Receiving objects:  43% (333/775), 342.10 MiB | 8.10 MiB/s\r')).toEqual({
      stage: 'receiving',
      percent: 43,
      done: 333,
      total: 775,
      received: '342.10 MiB',
      rate: '8.10 MiB/s',
      finished: false,
    });
  });

  it('reads what the remote does first, padded as it is off a terminal', () => {
    expect(parseProgress('remote: Enumerating objects: 1234        \r')).toEqual({
      stage: 'counting',
      done: 1234,
      finished: false,
    });
    expect(parseProgress('remote: Compressing objects: 100% (12/12), done.        \n')).toEqual({
      stage: 'compressing',
      percent: 100,
      done: 12,
      total: 12,
      finished: true,
    });
  });

  it('leaves what is no progress alone', () => {
    for (const line of [
      'remote: Repository not found.\n',
      'fatal: early EOF\n',
      ' * [new branch]      main       -> origin/main\n',
      'remote: Counting objects is slow today\n',
      'error: Receiving objects: failed\n',
    ])
      expect(parseProgress(line)).toBeUndefined();
  });
});

describe('ProgressReader', () => {
  function read(...chunks: (string | Buffer)[]): { said: string; seen: GitProgress[] } {
    const seen: GitProgress[] = [];
    const reader = new ProgressReader((progress) => seen.push(progress));
    let said = '';
    for (const chunk of chunks) said += reader.write(Buffer.from(chunk as string));
    return { said: said + reader.end(), seen };
  }

  it('takes progress out of what git says, however it is cut into chunks', () => {
    const text =
      'remote: Counting objects:  50% (1/2)        \rremote: Counting objects: 100% (2/2), done.        \n' +
      'remote: Total 2 (delta 0), reused 0 (delta 0), pack-reused 0 (from 0)        \n' +
      'Receiving objects: 100% (2/2), 180 bytes | 180.00 KiB/s, done.\n' +
      'From /tmp/remote\n * [new branch]      größe -> origin/größe\n';
    const kept = 'From /tmp/remote\n * [new branch]      größe -> origin/größe\n';
    expect(read(text).said).toBe(kept);
    const bytes = [...Buffer.from(text)].map((byte) => Buffer.from([byte]));
    const { said, seen } = read(...bytes);
    expect(said).toBe(kept);
    expect(seen.map(({ stage, percent }) => [stage, percent])).toEqual([
      ['counting', 50],
      ['counting', 100],
      ['receiving', 100],
    ]);
  });

  it('keeps a last line without an end', () => {
    expect(read('Receiving objects:  10% (1/10)\r', 'fatal: the remote end hung up').said).toBe(
      'fatal: the remote end hung up',
    );
    expect(read('Receiving objects:  10% (1/10)').said).toBe('');
  });
});
