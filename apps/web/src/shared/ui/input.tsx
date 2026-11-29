import type { ComponentProps, JSX } from 'react';
import { cn } from '../lib/cn';

/**
 * Single-line text input of the design system. It keeps the 44 px minimum
 * touch target (`min-h-touch`) and the shared tokens, so a form works the same
 * in light and dark and at phone width.
 */
export type InputProps = ComponentProps<'input'>;

export function Input({ className, ...props }: InputProps): JSX.Element {
  return (
    <input
      className={cn(
        'min-h-touch w-full rounded-control border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}
