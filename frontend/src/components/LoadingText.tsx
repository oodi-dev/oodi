import type { CSSProperties } from 'react';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { clsx } from 'clsx';

/** A loading or connection state: a small spinner beside still text, which alone is announced. */
export function LoadingText({
  children,
  size = 'sm',
  isLoading = true,
  isCompact = false,
  isStatus = true,
  className,
  style,
}: {
  children: string;
  size?: 'sm' | 'base';
  /** False for an error in the state's place: the text alone. */
  isLoading?: boolean;
  /** Only the spinner, as on the nav's rail. */
  isCompact?: boolean;
  /** False inside another live region, such as the chat's log. */
  isStatus?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      role={isStatus ? 'status' : undefined}
      className={clsx('inline-flex items-center gap-1.5', className)}
      style={style}
    >
      {isLoading && <Spinner size="sm" aria-hidden />}
      {isCompact ? (
        <VisuallyHidden>{children}</VisuallyHidden>
      ) : (
        <Text size={size} color="secondary">
          {children}
        </Text>
      )}
    </span>
  );
}
