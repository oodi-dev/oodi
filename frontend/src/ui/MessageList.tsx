import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';

export interface MessageListProps extends Omit<ComponentProps<'div'>, 'role' | 'tabIndex'> {
  /** A message is being written. Screen readers wait until it is complete. */
  busy?: boolean;
  /** Shown instead of messages while there are none. */
  empty?: ReactNode;
}

/**
 * The messages of a chat, oldest first. A few sit at the bottom of the space it fills. Each message is an `article`
 * with a name. It doesn't scroll by itself, but it is a tab stop, so that the arrow keys scroll what it is in.
 */
export function MessageList({ busy = false, empty, className, children, ...props }: MessageListProps) {
  return (
    <div
      {...props}
      role="log"
      aria-live="polite"
      aria-busy={busy || undefined}
      tabIndex={0}
      className={cn('flex min-h-0 flex-1 flex-col focus-visible:keyboard-cursor', className)}
    >
      {/* The agent no longer sees messages before the last context reset. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 py-2 [&>[data-chat-row]:has(~[data-chat-row=reset])]:opacity-60">
        {!empty && <div aria-hidden className="min-h-0 flex-1" />}
        {empty ? <div className="flex min-h-0 flex-1 items-center justify-center">{empty}</div> : children}
      </div>
    </div>
  );
}
