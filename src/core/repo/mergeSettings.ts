import { parseCommandLine } from '../../shared/commandLine';
import type { Repository } from './repository';

interface MergePolicy {
  readonly mode: 'ff' | 'no-ff' | 'ff-only' | 'unknown';
  /** Only the name of the deciding setting is shown. Options can contain private text. */
  readonly setting?: string;
}

/** Git reads merge.ff, then the current branch's options, then command-line flags. */
function policy(ff: string | undefined, options: string | undefined, branch?: string): MergePolicy {
  let result: MergePolicy = { mode: 'ff' };
  if (ff !== undefined) {
    const mode =
      ff === 'only'
        ? 'ff-only'
        : /^(false|no|off|0|)$/i.test(ff)
          ? 'no-ff'
          : /^(true|yes|on|1)$/i.test(ff)
            ? 'ff'
            : 'unknown';
    result = { mode, setting: 'merge.ff' };
  }
  if (!options) return result;
  const setting = `branch.${branch}.mergeOptions`;
  const parsed = parseCommandLine(`git ${options}`);
  if (!parsed.ok) return { mode: 'unknown', setting };
  // Interpret only known standalone flags. A strategy or an option with an argument
  // can change the outcome even if another word looks like a fast-forward flag.
  for (const arg of parsed.args) {
    if (arg === '--ff' || arg === '--no-ff' || arg === '--ff-only')
      result = { mode: arg === '--ff' ? 'ff' : arg === '--no-ff' ? 'no-ff' : 'ff-only', setting };
    else if (
      !/^(--(no-)?(stat|log|edit|verify|signoff|autostash|progress)|--quiet|--verbose|-q|-v)$/.test(arg)
    )
      return { mode: 'unknown', setting };
  }
  return result;
}

export async function readMergeSettings(repo: Repository, branch?: string) {
  // Select the exact, case-sensitive branch here. Its name is not a regular expression.
  const { stdout } = await repo.git(
    ['config', '-z', '--get-regexp', '^(merge\\.ff|branch\\..*\\.mergeoptions)$'],
    {
      readOnly: true,
      background: true,
      label: 'Merge settings',
      okExitCodes: [0, 1],
    },
  );
  let ff: string | undefined;
  let options: string | undefined;
  for (const record of stdout.split('\0')) {
    const newline = record.indexOf('\n');
    const key = newline < 0 ? record : record.slice(0, newline);
    const value = newline < 0 ? 'true' : record.slice(newline + 1);
    if (key === 'merge.ff') ff = value;
    if (branch && key === `branch.${branch}.mergeoptions`) options = value;
  }
  return { ...policy(ff, options, branch), key: JSON.stringify([ff, options]) };
}
