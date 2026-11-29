import type { JSX } from 'react';
import { cn } from '../../../shared/lib/cn';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export interface SelectFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly options: readonly SelectOption[];
  /** Error of this field, rendered right below it and linked by `aria-describedby`. */
  readonly error?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}

/**
 * One labelled `<select>` with its own error slot, the same shape as
 * `FormField`, so a rejected role shows next to the control that produced it.
 * It keeps the 44 px minimum touch target and the shared tokens.
 */
export function SelectField({
  id,
  label,
  value,
  options,
  error,
  disabled = false,
  onChange,
}: SelectFieldProps): JSX.Element {
  const errorId = `${id}-error`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        className={cn(
          'min-h-touch w-full rounded-control border border-border bg-background px-3 py-2 text-sm text-foreground disabled:opacity-50',
        )}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error === undefined ? null : (
        <p id={errorId} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
