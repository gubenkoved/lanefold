import { Fragment, useState } from 'react';
import { type OperationPlan } from '../../../shared/operations';
import { formatCommand } from '../../../shared/shell';
import { CommandLine } from '../../components/CommandLine';
import { Icon } from '../../components/Icon';
import { copyText } from '../../state/queries';
import { inlinePath } from '../../components/PathText';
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
  if (plan.changes.length === 0 && !plan.conflicts?.predicted) return null;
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
      {plan.conflicts?.predicted ? (
        <div className={styles.conflicts}>
          <Icon name="warning" />
          <span>
            Predicted conflicts:{' '}
            {plan.conflicts.files.slice(0, 6).map((file) => (
              <code key={file}>{inlinePath(file)}</code>
            ))}
            {plan.conflicts.files.length > 6 ? ` +${plan.conflicts.files.length - 6} more` : ''}
          </span>
        </div>
      ) : null}
    </section>
  );
}

export function PlanCommands({ plan, blocked }: { plan: OperationPlan; blocked: boolean }) {
  const [copied, setCopied] = useState(false);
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
        {plan.commands.map((command, index) => (
          <li key={index} className={styles.command}>
            <div className={styles.commandLine}>
              <span
                className={styles.prompt}
                title={command.pipe ? 'Reads the output of the command above' : undefined}
              >
                {command.pipe ? '|' : '$'}
              </span>
              <CommandLine args={command.args} wrap placeholders />
            </div>
            <p className={styles.explanation}>{inlinePath(command.explanation)}</p>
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
        <span>
          {urls.length === 2
            ? 'Git pushes to both. If one fails, the other may still update.'
            : 'Git pushes to all of them. If one fails, others may still update.'}
        </span>
      ) : separate ? (
        <span>This differs from the fetch URL for {remote}.</span>
      ) : null}
    </section>
  );
}
