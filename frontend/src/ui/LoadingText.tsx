import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './cn';
import { Spinner, spinnerFrame } from './Spinner';
import { Text } from './Text';

const loadingText = cva('inline-flex items-center align-middle', {
  variants: {
    size: {
      sm: 'gap-1.5',
      md: 'gap-1.5',
      /** A pane or dialog that loads as a whole: the spinner is large, above the text. */
      lg: 'flex-col gap-3 text-center',
    },
  },
});

export interface LoadingTextProps
  extends Omit<ComponentProps<'span'>, 'children' | 'role'>, VariantProps<typeof loadingText> {
  children: string;
  /** False shows only text. Keep the inline space when another control takes over. */
  loading?: boolean;
  /** Only the spinner, with the text for screen readers. */
  compact?: boolean;
  /** Keep the spinner visible in a narrow toolbar. */
  truncate?: boolean;
  /** False inside another live region, such as the chat's log, or if the text was there from the start. */
  announce?: boolean;
}

/** A loading or connection state in words, announced to screen readers. */
export function LoadingText({
  children,
  size = 'sm',
  loading = true,
  compact = false,
  truncate = false,
  announce = true,
  className,
  ...props
}: LoadingTextProps) {
  const indicator = compact ? 'sm' : (size ?? 'sm');
  return (
    <span
      {...props}
      role={announce ? 'status' : undefined}
      className={cn(loadingText({ size }), truncate && 'min-w-0', className)}
    >
      {loading ? (
        <Spinner size={indicator} />
      ) : indicator !== 'lg' ? (
        <span aria-hidden className={spinnerFrame({ size: indicator })} />
      ) : null}
      {compact ? (
        <span className="sr-only">{children}</span>
      ) : (
        <Text
          variant={size === 'sm' ? 'supporting' : 'body'}
          color="secondary"
          className={truncate ? 'truncate' : undefined}
        >
          {children}
        </Text>
      )}
    </span>
  );
}
