import type { JSX } from 'react';
import { Input } from '../../../shared/ui/input';

export interface FormFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly type?: 'text' | 'password' | 'date';
  /** Browser autofill hint, for example `username` or `new-password`. */
  readonly autoComplete?: string;
  /** Error of this field, rendered right below it and linked by `aria-describedby`. */
  readonly error?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}

/**
 * One labelled field with its own error slot, so every message appears next to
 * the input that caused it instead of in a single block far from the field.
 */
export function FormField({
  id,
  label,
  value,
  type = 'text',
  autoComplete,
  error,
  disabled = false,
  onChange,
}: FormFieldProps): JSX.Element {
  const errorId = `${id}-error`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        disabled={disabled}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {error === undefined ? null : (
        <p id={errorId} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
