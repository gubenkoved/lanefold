import { useId, type ReactNode } from 'react';
import { type Operation, type OperationPlan } from '../../../../shared/operations';
import { Icon } from '../../../components/Icon';
import { useRadioGroup } from '../../../components/radioGroup';
import { Segmented } from '../../../components/Segmented';
import { useViewport } from '../../../components/useViewport';
import { type FieldError, type FieldErrors } from '../sheetReview';
import styles from './controls.module.css';

export interface FieldContext {
  plan?: OperationPlan;
  errors: FieldErrors;
  repoId: string;
}

/** Narrow the operation before rendering a form so every edit stays type checked. */
export interface FieldProps<K extends Operation['kind'] = Operation['kind']> extends FieldContext {
  operation: Extract<Operation, { kind: K }>;
}

/**
 * One of a few choices (a radio group: arrow keys move the choice), with what it means below.
 * While nothing is chosen, that is what each of them means.
 */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  note,
}: {
  label: string;
  value: T | undefined;
  options: readonly { value: T; label: string; detail: string; title?: string }[];
  onChange: (value: T) => void;
  /** What chose the value, when nobody did here (“As git is set to: …”). */
  note?: ReactNode;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel} id={`${id}-label`}>
        {label}
      </span>
      <Segmented
        label={label}
        labelledBy={`${id}-label`}
        describedBy={`${id}-hint`}
        value={value}
        options={options}
        onChange={onChange}
        size="large"
        className={styles.segmented}
      />
      <span className={styles.hint} id={`${id}-hint`}>
        {value === undefined
          ? options.map((option) => (
              <span key={option.value} className={styles.each}>
                {option.label}: {option.detail}
              </span>
            ))
          : options.find((o) => o.value === value)?.detail}
      </span>
      {note ? <span className={styles.hint}>{note}</span> : null}
    </div>
  );
}

/**
 * One of a few choices, each with what it means beside it, to compare them before choosing.
 * Without a `value` nothing is chosen yet: the review cannot go on until something is.
 */
export function ChoiceList<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: readonly { value: T; label: string; detail: string }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  const radio = useRadioGroup(options, value, onChange);
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel} id={`${id}-label`}>
        {label}
      </span>
      <div className={styles.list} role="radiogroup" aria-labelledby={`${id}-label`}>
        {options.map((option, index) => (
          <button
            key={option.value}
            {...radio(index)}
            aria-labelledby={`${id}-${option.value}`}
            aria-describedby={`${id}-${option.value}-detail`}
          >
            <span className={styles.radio} />
            <span id={`${id}-${option.value}`}>{option.label}</span>
            <span id={`${id}-${option.value}-detail`} className={styles.listDetail}>
              {option.detail}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The ways to go about something, each with what comes of it: a list, or, in a small panel, where
 * that would push what follows out of view, a row of buttons with the chosen one explained.
 */
export function Ways<T extends string>({
  options,
  ...choice
}: {
  label: string;
  value: T | undefined;
  options: readonly { value: T; label: string; detail: string }[];
  onChange: (value: T) => void;
}) {
  const roomy = useViewport('(min-width: 600px) and (min-height: 440px)');
  return roomy ? (
    <ChoiceList {...choice} options={options} />
  ) : (
    <Choice {...choice} options={options.map((option) => ({ ...option, title: option.detail }))} />
  );
}

export function TextField({
  label,
  value,
  placeholder,
  onChange,
  multiline,
  autoFocus,
  hint,
  error,
  suggestions,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  autoFocus?: boolean;
  hint?: string;
  error?: FieldError;
  /** Earlier values, offered as the field is typed in. */
  suggestions?: readonly string[];
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const describedBy = [error?.id, hintId].filter(Boolean).join(' ') || undefined;
  // Missing input on a form not filled in yet is no error (yet).
  const invalid = error && !error.soft ? true : undefined;
  return (
    <div className={styles.field}>
      <label className={styles.fieldLabel} htmlFor={id}>
        {label}
      </label>
      {multiline ? (
        <textarea
          id={id}
          className={styles.input}
          rows={3}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          spellCheck
        />
      ) : (
        <input
          id={id}
          className={styles.input}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          spellCheck={false}
          autoFocus={autoFocus}
          list={suggestions?.length ? `${id}-list` : undefined}
          data-submit
        />
      )}
      {suggestions?.length ? (
        <datalist id={`${id}-list`}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
      {error ? (
        <span id={error.id} className={styles.fieldError} data-soft={error.soft || undefined}>
          <Icon name={error.soft ? 'info' : 'error'} />
          <span>{error.text}</span>
        </span>
      ) : null}
      {hint ? (
        <span className={styles.hint} id={hintId}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function Checkbox({
  disabled,
  label,
  checked,
  wayOn,
  onChange,
}: {
  label: string;
  disabled?: boolean;
  checked: boolean;
  /** The review cannot run until it is ticked: it opens with the focus here. */
  wayOn?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className={styles.checkbox}>
      <input
        type="checkbox"
        disabled={disabled}
        checked={checked}
        data-way-on={wayOn || undefined}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}
