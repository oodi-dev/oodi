import type { ComponentProps } from 'react';
import { cn } from './cn';

/**
 * Takes the keyboard for a canvas. It shows only while its element has `data-composing`: the
 * text that an input method composes. The caller sets that, and places it.
 */
export function CompositionInput({ className, ...props }: ComponentProps<'textarea'> & { 'aria-label': string }) {
  return (
    <textarea
      autoCapitalize="off"
      autoComplete="off"
      spellCheck={false}
      className={cn(
        'absolute top-0 left-0 h-px min-w-px resize-none overflow-hidden border-0 bg-body p-0 text-primary underline ' +
          'opacity-0 outline-none field-sizing-content data-composing:z-50 data-composing:opacity-100',
        className,
      )}
      {...props}
    />
  );
}
