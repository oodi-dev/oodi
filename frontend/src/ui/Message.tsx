import type { ReactNode } from 'react';
import { cn } from './cn';
import { Divider } from './Divider';
import { StateDot } from './StateDot';
import { Text } from './Text';

/** A sender's entry in a MessageList. Only the reader's messages have a filled bubble. */
export function Message({
  kind,
  metadata,
  children,
}: {
  kind: 'user' | 'assistant' | 'thinking' | 'tools';
  metadata?: ReactNode;
  children: ReactNode;
}) {
  const user = kind === 'user';
  return (
    <article
      data-chat-row={kind}
      aria-label={user ? 'Message from user' : 'Message from assistant'}
      className={cn('relative min-w-0 wrap-anywhere text-primary', user && 'flex flex-col items-end')}
    >
      {kind === 'assistant' || user ? (
        <div className={cn('message-width px-4', user && 'rounded-lg bg-neutral py-3 type-body whitespace-pre-wrap')}>
          {children}
        </div>
      ) : (
        children
      )}
      {metadata && (
        <Text variant="supporting" className="mt-1 px-4 text-end">
          {metadata}
        </Text>
      )}
    </article>
  );
}

/** A notice without a sender. The surrounding log announces it. */
export function MessageNotice({
  kind,
  divider,
  shape,
  children,
}: {
  kind?: string;
  divider?: boolean;
  shape?: 'error' | 'info';
  children: ReactNode;
}) {
  return (
    <div data-chat-row={kind} className="flex items-center justify-center gap-2 py-1 text-center">
      {divider && <Divider className="flex-1" />}
      {shape && <StateDot shape={shape} />}
      <Text variant="supporting" className="min-w-0 wrap-anywhere">
        {children}
      </Text>
      {divider && <Divider className="flex-1" />}
    </div>
  );
}
