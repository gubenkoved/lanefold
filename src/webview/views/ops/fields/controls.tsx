import { useId, type ReactNode } from 'react';
import { type Operation, type OperationPlan } from '../../../../shared/operations';
import { AsWritten } from '../../../components/AsWritten';
import { Icon } from '../../../components/Icon';
import { useRadioGroup } from '../../../components/radioGroup';
import { Segmented } from '../../../components/Segmented';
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
 * One of a few choices in a row (a radio group: arrow keys move the choice), with what the chosen
 * one means below: only for where a {@link ChoiceList} would push what follows out of view.
 */
export function ChoiceRow<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; detail: string }[];
  onChange: (value: T) => void;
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
        options={options.map((option) => ({ ...option, title: option.detail }))}
        onChange={onChange}
        size="large"
        className={styles.segmented}
      />
      <span className={styles.hint} id={`${id}-hint`}>
        {options.find((o) => o.value === value)?.detail}
      </span>
    </div>
  );
}

/**
 * One of a few choices, each with what it means beside it, to compare them before choosing.
 * Without a `value` nothing is chosen yet: the review cannot go on until something is. One that
 * is not possible here (`disabled`) says why in its `detail`, and stays there to be read.
 */
export function ChoiceList<T extends string>({
  label,
  value,
  options,
  onChange,
  note,
}: {
  label: string;
  value: T | undefined;
  options: readonly { value: T; label: string; detail: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  /** What chose the value, when nobody did here (“As git is set to: …”). */
  note?: ReactNode;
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
            aria-disabled={option.disabled || undefined}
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
      {note ? <span className={styles.hint}>{note}</span> : null}
    </div>
  );
}

export function TextField({
  label,
  name,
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
  /** The name in the label, which keeps its spelling there. */
  name?: string;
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
        <AsWritten text={label} name={name} />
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
