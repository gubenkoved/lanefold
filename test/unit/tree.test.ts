import { describe, expect, it } from 'vitest';
import { checkText } from '../../src/core/backend/params';
import { parseTree, parseTreeEntry } from '../../src/core/parsers/tree';

const BLOB = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const COMMIT = 'c'.repeat(40);

describe('parseTree', () => {
  it('reads files, folders, symbolic links, executables and submodules', () => {
    const output = [
      `100644 blob ${BLOB}\tREADME.md`,
      `100755 blob ${BLOB}\trun.sh`,
      `120000 blob ${BLOB}\tlink`,
      `040000 tree ${TREE}\tsrc`,
      `160000 commit ${COMMIT}\tvendor/lib`,
      '',
    ].join('\0');
    expect(parseTree(output)).toEqual([
      { path: 'README.md', kind: 'file', oid: BLOB },
      { path: 'run.sh', kind: 'file', oid: BLOB, executable: true },
      { path: 'link', kind: 'symlink', oid: BLOB },
      { path: 'src', kind: 'folder', oid: TREE },
      { path: 'vendor/lib', kind: 'submodule', oid: COMMIT },
    ]);
  });

  it('takes names as they are: spaces, tabs, newlines, quotes, a leading dash', () => {
    const names = ['with space.txt', 'tab\ttab', 'new\nline', 'ünï "quoted".txt', '-dash', ' lead', 'a\\b'];
    const output = names.map((name) => `100644 blob ${BLOB}\t${name}\0`).join('');
    expect(parseTree(output).map((entry) => entry.path)).toEqual(names);
  });

  it('reads object names of any length, and a listing that is empty', () => {
    const sha256 = 'd'.repeat(64);
    expect(parseTree(`100644 blob ${sha256}\tfile\0`)).toEqual([{ path: 'file', kind: 'file', oid: sha256 }]);
    expect(parseTree('')).toEqual([]);
  });

  it('leaves out what is no entry', () => {
    expect(parseTreeEntry('fatal: not a tree object')).toBeUndefined();
    expect(parseTreeEntry(`100644 blob ${BLOB}\t`)).toBeUndefined();
    expect(parseTreeEntry(`100644 blob ${BLOB}`)).toBeUndefined();
    expect(parseTree(['garbage', `100644 blob ${BLOB}\tkept`, ''].join('\0'))).toEqual([
      { path: 'kept', kind: 'file', oid: BLOB },
    ]);
  });
});

describe('what to look for, in a request', () => {
  it('is text, of a length that has an end', () => {
    expect(checkText('read me', 400)).toBe('read me');
    expect(checkText('', 400)).toBe('');
    expect(checkText('x'.repeat(500), 400)).toHaveLength(400);
    expect(() => checkText(undefined, 400)).toThrow('Not text');
    expect(() => checkText(['a'], 400)).toThrow('Not text');
  });
});
