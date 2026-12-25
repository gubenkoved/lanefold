import { Fragment, useState } from 'react';
import { type OperationPlan } from '../../../shared/operations';
import { formatCommand } from '../../../shared/shell';
import { CommandLine } from '../../components/CommandLine';
import { Icon } from '../../components/Icon';
import { copyText } from '../../state/queries';
import { inlinePath } from '../../components/PathText';
import { ReviewNotice } from '../../components/ReviewNotice';
import styles from './PlanPreview.module.css';

const short = (value: string | undefined) =>
  value && /^[0-9a-f]{40,64}$/.test(value) ? value.slice(0, 8) : value;

/** A ref as the sheet names it: “main”, “v1.0”, “origin/main”, with its kind’s icon. */
function refLabel(ref: string): { name: string; icon: string } {
  if (ref === 'HEAD') return { name: ref, icon: 'target' };
  if (ref.startsWith('refs/tags/')) return { name: ref.slice('refs/tags/'.length), icon: 'tag' };
  if (ref.startsWith('refs/remotes/')) return { name: ref.slice('refs/remotes/'.length), icon: 'cloud' };
  return { name: ref.replace(/^refs\/heads\//, ''), icon: 'git-branch' };
}

export function PlanEffects({ plan }: { plan: OperationPlan }) {
  if (plan.changes.length === 0) return null;
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>What changes</h3>
      <ul className={styles.changes}>
        {plan.changes.map((change) => {
          const { name, icon } = refLabel(change.ref);
          return (
            <li key={`${change.ref}:${change.from}:${change.to}`}>
              <Icon name={icon} />
              <span className={styles.refName}>{name}</span>
              {change.toNew ? (
                <>
                  <code>{short(change.from)}</code>
                  <Icon name="arrow-right" className={styles.arrow} />
                  <span className={styles.created}>{change.toNew}</span>
                </>
              ) : change.from === undefined ? (
                <span className={styles.created}>new{change.to ? ` at ${short(change.to)}` : ''}</span>
              ) : change.to === undefined ? (
                <span className={styles.deleted}>deleted (was {short(change.from)})</span>
              ) : (
                <>
                  <code>{short(change.from)}</code>
                  <Icon name="arrow-right" className={styles.arrow} />
                  <code>{short(change.to)}</code>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The most commands of one kind in a row, and names in one command, listed at first sight. */
const ALIKE_SHOWN = 3;
const ARGS_SHOWN = 24;

/** Whether a command only repeats the one before it for something else (a setting added again). */
function repeats(plan: OperationPlan, index: number): boolean {
  const [before, command] = [plan.commands[index - 1], plan.commands[index]!];
  return (
    !!before &&
    command.args.length > 3 &&
    before.args.length === command.args.length &&
    command.args.slice(0, 3).every((arg, at) => arg === before.args[at])
  );
}

/** Whether a command comes after ALIKE_SHOWN others that only differ in their last words. */
const oneOfMany = (plan: OperationPlan, index: number) =>
  index >= ALIKE_SHOWN &&
  Array.from({ length: ALIKE_SHOWN }, (_, back) => index - back).every((at) => repeats(plan, at));

export function PlanCommands({
  plan,
  blocked,
  said = '',
}: {
  plan: OperationPlan;
  blocked: boolean;
  /** What stands under the title: what it says of a command is not said again here. */
  said?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [all, setAll] = useState(false);
  if (plan.commands.length === 0) return null;
  // One line per command; a piped command continues the line before it.
  const text = plan.commands
    .reduce<string[]>((lines, command) => {
      const formatted = formatCommand(command.args);
      if (command.pipe && lines.length > 0) lines[lines.length - 1] += ` | ${formatted}`;
      else lines.push(formatted);
      return lines;
    }, [])
    .join('\n');
  const listed = plan.commands
    .map((command, index) => ({ command, index }))
    .filter(({ index }) => all || !oneOfMany(plan, index));
  const left =
    plan.commands.length -
    listed.length +
    listed.reduce((sum, { command }) => sum + (all ? 0 : Math.max(0, command.args.length - ARGS_SHOWN)), 0);
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <h3 className={styles.sectionTitle}>{blocked ? 'Git commands (blocked)' : 'Git commands'}</h3>
        <button
          type="button"
          className={styles.copy}
          onClick={() =>
            void copyText(text).then((ok) => {
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            })
          }
        >
          <Icon name={copied ? 'check' : 'copy'} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <ol className={styles.commands}>
        {listed.map(({ command, index }) => (
          <li key={index} className={styles.command}>
            <div className={styles.commandLine}>
              <span
                className={styles.prompt}
                title={command.pipe ? 'Reads the output of the command above' : undefined}
              >
                {command.pipe ? '|' : '$'}
              </span>
              <CommandLine args={all ? command.args : command.args.slice(0, ARGS_SHOWN)} wrap placeholders />
            </div>
            {said.includes(command.explanation) ? null : (
              <p className={styles.explanation}>{inlinePath(command.explanation)}</p>
            )}
            {command.flags.length > 0 ? (
              <dl className={styles.flags}>
                {command.flags.map((flag) => (
                  <div key={flag.flag} className={styles.flag}>
                    <dt>
                      <code>{flag.flag}</code>
                    </dt>
                    <dd>{flag.meaning}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </li>
        ))}
        {left > 0 ? (
          <li className={styles.command}>
            <button type="button" className={styles.copy} onClick={() => setAll(true)}>
              <Icon name="unfold" /> {plan.commands.length > listed.length ? 'The same for' : 'And'}{' '}
              {left.toLocaleString()} more: show them all
            </button>
          </li>
        ) : null}
      </ol>
    </section>
  );
}

export function PushDestinations({
  destinations,
}: {
  destinations: NonNullable<OperationPlan['pushDestinations']>;
}) {
  const { urls, remote, separate } = destinations;
  return (
    <section className={styles.destinations}>
      <h3 className={styles.sectionTitle}>
        {urls.length > 1 ? `${urls.length} push destinations` : 'Push destination'}
      </h3>
      {urls.map((url, i) => (
        <code key={i} dir="ltr">
          {url.split('/').map((part, index) => (
            <Fragment key={index}>
              {index > 0 && (
                <>
                  /<wbr />
                </>
              )}
              {part}
            </Fragment>
          ))}
        </code>
      ))}
      {urls.length > 1 ? (
        <ReviewNotice level="warning">
          {urls.length === 2
            ? 'Git pushes to both. If one fails, the other may still update.'
            : 'Git pushes to all of them. If one fails, others may still update.'}
        </ReviewNotice>
      ) : separate ? (
        <ReviewNotice level="info">This differs from the fetch URL for {remote}.</ReviewNotice>
      ) : null}
    </section>
  );
}
