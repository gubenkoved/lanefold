import { useId, useMemo, useState } from 'react';
import { matcher, patternError, type FetchChoice } from '../../../../shared/fetchChoice';
import { Icon } from '../../../components/Icon';
import { useViewport } from '../../../components/useViewport';
import { useHost } from '../../../hostContext';
import { editSheet } from '../../../state/operations';
import { useQuery } from '../../../state/queries';
import { Choice, ChoiceList, type FieldProps } from './controls';
import controls from './controls.module.css';
import styles from './FetchChoiceFields.module.css';

/** The most names and patterns listed at first sight. */
const SHOWN = 5;

const branches = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'branch' : 'branches'}`;

function Row({
  name,
  except,
  count,
  onRemove,
}: {
  name: string;
  except?: boolean;
  count?: number;
  onRemove: () => void;
}) {
  return (
    <li className={styles.row}>
      <span className={styles.name} title={name}>
        {except ? <span className={styles.but}>but not </span> : null}
        <code>{name}</code>
      </span>
      <span className={styles.count}>
        {count === 0 ? 'none yet' : count === undefined || !name.includes('*') ? null : branches(count)}
      </span>
      <button
        type="button"
        className={styles.remove}
        aria-label={`Take ${name} off the list`}
        title="Take it off the list"
        onClick={onRemove}
      >
        <Icon name="close" />
      </button>
    </li>
  );
}

/** Which branches of a remote to fetch: all, only some, or all but some, by name or pattern. */
export function FetchChoiceFields({ operation, plan, errors, repoId }: FieldProps<'chooseFetched'>) {
  const { remote, mode, patterns } = operation;
  const except = operation.except ?? [];
  const { rpc } = useHost();
  const id = useId();
  const [text, setText] = useState('');
  const [all, setAll] = useState(false);
  const roomy = useViewport('(min-width: 600px) and (min-height: 440px)');
  const refs = useQuery(`${repoId}:${remote}`, () => rpc.call('repo.refs', { repoId }));
  /** The names of its branches here (as they are there). */
  const here = useMemo(
    () =>
      refs.data?.refs
        .filter((ref) => ref.kind === 'remote' && ref.remote === remote && !ref.short.endsWith('/HEAD'))
        .map((ref) => ref.short.slice(remote.length + 1)),
    [refs.data, remote],
  );
  const counts = useMemo(() => {
    const byName = new Map<string, number>();
    if (!here) return byName;
    const names = new Set(here);
    for (const pattern of [...patterns, ...except])
      byName.set(
        pattern,
        pattern.includes('*') ? here.filter(matcher([pattern])).length : Number(names.has(pattern)),
      );
    return byName;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here, patterns, operation.except]);

  const preview = plan?.fetched;
  const edit = (next: Partial<FetchChoice>) => editSheet({ ...operation, ...next });
  const typed = text.trim();
  const typedError = typed === '' ? undefined : patternError(typed);
  const matches = typed === '' || typedError || !here ? undefined : here.filter(matcher([typed])).length;
  const listedAlready = patterns.includes(typed);
  const hint =
    typedError ??
    (typed === ''
      ? undefined
      : listedAlready
        ? 'It is on the list already.'
        : matches === 0
          ? 'Matches none of the branches here now.'
          : matches === undefined
            ? undefined
            : `Matches ${branches(matches)}.`);
  const canAdd = typed !== '' && !typedError && !listedAlready;
  const add = () => {
    if (!canAdd) return;
    edit({ patterns: [...patterns, typed], except: except.filter((name) => name !== typed) });
    setText('');
  };
  const modes: { value: FetchChoice['mode']; label: string; detail: string }[] = [
    {
      value: 'all',
      label: 'All branches',
      detail: `Every branch on ${remote}, new ones too. What git does unless told otherwise.`,
    },
    {
      value: 'only',
      label: 'Only these',
      detail: 'The branches listed below. A new one comes when its name matches.',
    },
    {
      value: 'except',
      label: 'All but these',
      detail: 'Everything except the branches listed below, now and later.',
    },
  ];
  const change = (next: FetchChoice['mode']) => {
    if (next !== mode) edit({ mode: next });
  };
  const rows = [
    ...patterns.map((name) => ({ name, except: false })),
    ...(mode === 'only' ? except.map((name) => ({ name, except: true })) : []),
  ];
  const shown = all || rows.length <= SHOWN + 1 ? rows : rows.slice(0, SHOWN);
  const kept = preview?.kept ?? [];
  const pulled = kept.filter((name) => name !== preview?.main).length;
  const total = preview ? preview.stay + preview.leave : 0;
  const error = errors.patterns;
  return (
    <>
      {roomy ? (
        <ChoiceList label="Which branches" value={mode} options={modes} onChange={change} />
      ) : (
        <Choice label="Which branches" value={mode} options={modes} onChange={change} />
      )}
      {mode === 'all' ? null : (
        <div className={controls.field}>
          <label className={controls.fieldLabel} htmlFor={id}>
            Names, or patterns with one *
          </label>
          <div className={styles.box}>
            <ul className={styles.rows} aria-label={mode === 'only' ? 'Fetched' : 'Left out'}>
              {mode === 'only' && kept.length > 0 ? (
                <li className={styles.row} title={kept.join('\n')}>
                  <span className={styles.name}>
                    {preview?.main ? <code>{preview.main}</code> : null}
                    {preview?.main && pulled > 0 ? ' and what' : pulled > 0 ? 'What' : ''}
                    {pulled > 0 ? ' your local branches pull from' : ', the main branch'}
                  </span>
                  <span className={styles.count}>
                    {pulled > 0 ? `${branches(kept.length)}, always kept` : 'always kept'}
                  </span>
                </li>
              ) : null}
              {shown.map((row) => (
                <Row
                  key={`${row.except}:${row.name}`}
                  name={row.name}
                  except={row.except}
                  count={here && counts.get(row.name)}
                  onRemove={() =>
                    row.except
                      ? edit({ except: except.filter((name) => name !== row.name) })
                      : edit({ patterns: patterns.filter((name) => name !== row.name) })
                  }
                />
              ))}
              {rows.length > shown.length ? (
                <li className={styles.row}>
                  <button type="button" className={controls.more} onClick={() => setAll(true)}>
                    <Icon name="chevron-right" /> {(rows.length - shown.length).toLocaleString()} more
                  </button>
                </li>
              ) : null}
            </ul>
            <div className={styles.add}>
              <input
                id={id}
                className={controls.input}
                value={text}
                placeholder="Add a name or a pattern, such as release/*"
                spellCheck={false}
                autoFocus={patterns.length === 0}
                aria-invalid={typedError ? true : undefined}
                aria-describedby={
                  [hint ? `${id}-hint` : '', error?.id].filter(Boolean).join(' ') || undefined
                }
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || typed === '') return;
                  // Adds the name: the form is not run yet.
                  event.preventDefault();
                  event.stopPropagation();
                  add();
                }}
              />
              <button type="button" className={styles.addButton} disabled={!canAdd} onClick={add}>
                Add
              </button>
            </div>
          </div>
          {hint ? (
            <span className={controls.hint} id={`${id}-hint`} role="status">
              {hint}
            </span>
          ) : null}
          {error ? (
            <span id={error.id} className={controls.fieldError} data-soft={error.soft || undefined}>
              <Icon name={error.soft ? 'info' : 'error'} />
              <span>{error.text}</span>
            </span>
          ) : null}
        </div>
      )}
      {preview && total > 0 ? (
        <div className={styles.outcome}>
          <div className={styles.track} aria-hidden="true">
            <span style={{ width: `${Math.max(preview.stay > 0 ? 1 : 0, (100 * preview.stay) / total)}%` }} />
          </div>
          <div className={styles.legend}>
            <span>
              <strong>{preview.stay.toLocaleString()}</strong> of {total.toLocaleString()}{' '}
              {preview.stay === 1 ? 'stays' : 'stay'} here
            </span>
            {preview.leave > 0 ? (
              <span className={styles.leave}>
                <strong>{preview.leave.toLocaleString()}</strong> {preview.leave === 1 ? 'leaves' : 'leave'}{' '}
                this repository
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
