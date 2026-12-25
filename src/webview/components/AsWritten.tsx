import { inlinePath } from './PathText';

/**
 * A heading in capitals with a name in it (a branch, a remote, a file), which keeps its spelling:
 * git tells Fix/login from fix/login. Where the heading is not one string, a <bdi> around the name
 * does the same.
 */
export function AsWritten({ text, name }: { text: string; name?: string }) {
  // As a word of its own: not the “d” of “changed”, for a file of that name.
  const at = name ? ` ${text} `.lastIndexOf(` ${name} `) : -1;
  if (!name || at < 0) return <>{inlinePath(text)}</>;
  return (
    <>
      {text.slice(0, at)}
      <bdi>{inlinePath(name)}</bdi>
      {text.slice(at + name.length)}
    </>
  );
}
