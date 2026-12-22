import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { focusAfterMenus } from '../lib/openMenus';
import type { PaneSurface } from '../state/store';

export interface SurfaceFailure {
  title: string;
  /** A plain explanation. Later lines are the program's own output. */
  message: string;
}

/** For a request that never got an answer from oodi. */
export const SERVER_UNREACHABLE = "Couldn't reach the oodi server. Check the connection, then retry.";

/** Covers a surface that is starting, failed, or needs an answer first. */
export function SurfaceStatus({
  surface,
  loading,
  failure,
  children,
  focused,
  paneActive,
  isTyping,
  retryRef: outerRetryRef,
  onActivate,
  onRetry,
  onClose,
}: {
  surface: Exclude<PaneSurface, 'native' | 'chat'>;
  /** Shown without a failure or children. */
  loading: string;
  failure: SurfaceFailure | null;
  /** A prompt in place of the spinner. */
  children?: ReactNode;
  /** Whether it takes the keyboard: its pane is active and nothing modal is open. */
  focused: boolean;
  paneActive: boolean;
  /** Whether the user is typing elsewhere in the surface, which keeps focus there. */
  isTyping?: () => boolean;
  retryRef?: RefObject<HTMLButtonElement | null>;
  onActivate: () => void;
  onRetry: () => void;
  /** Hides the surface. */
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ownRetryRef = useRef<HTMLButtonElement>(null);
  const retryRef = outerRetryRef ?? ownRetryRef;
  const textRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const messageId = useId();
  const kind = failure ? 'failure' : children ? 'prompt' : 'loading';
  const isTypingRef = useRef(isTyping);
  isTypingRef.current = isTyping;

  useEffect(() => {
    if (!focused) return;
    return focusAfterMenus(() => {
      if (!isTypingRef.current?.()) (retryRef.current ?? rootRef.current)?.focus();
    });
  }, [focused, kind, retryRef]);

  // From another pane, the result takes focus here only once this pane is active.
  const act = (action: () => void) => () => {
    if (!paneActive) onActivate();
    action();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') act(onClose)();
    // On a button, Enter is the button's.
    else if (event.key === 'Enter' && failure && event.target === event.currentTarget) act(onRetry)();
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp')
      textRef.current?.scrollBy({ top: event.key === 'ArrowDown' ? 40 : -40 });
    else return;
    event.preventDefault();
  };

  const [message, ...output] = failure?.message.split('\n') ?? [];
  return (
    <div
      ref={rootRef}
      data-surface-status={surface}
      tabIndex={-1}
      className="btm-sans absolute inset-0 z-50 overflow-auto bg-body/90 outline-none"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        // The surface would focus its own input.
        event.stopPropagation();
        if (!paneActive) onActivate();
      }}
    >
      {/* Short panes scroll the text and keep the buttons in view. */}
      <div className="flex h-full min-h-32 items-center justify-center p-2">
        {failure ? (
          <Card padding={4} elevation="high" maxWidth={560} className="flex max-h-full min-w-0 flex-col">
            <div
              role="group"
              aria-labelledby={titleId}
              aria-describedby={messageId}
              className="flex min-h-0 flex-col gap-3"
            >
              <div ref={textRef} role="alert" className="min-h-0 overflow-y-auto wrap-anywhere">
                <VStack gap={1}>
                  <Text id={titleId} weight="semibold">
                    {failure.title}
                  </Text>
                  <Text id={messageId} color="secondary">
                    {message}
                  </Text>
                  {output.length > 0 && (
                    <Text color="secondary" size="sm" className="btm-mono whitespace-pre-wrap">
                      {output.join('\n')}
                    </Text>
                  )}
                </VStack>
              </div>
              <HStack gap={2} vAlign="center" className="shrink-0">
                <Button
                  ref={retryRef}
                  data-surface-action
                  label="Retry"
                  variant="primary"
                  className="pointer-coarse:min-h-11"
                  onClick={act(onRetry)}
                />
                <Button
                  data-surface-action
                  label="Close"
                  aria-keyshortcuts="Escape"
                  className="pointer-coarse:min-h-11"
                  onClick={act(onClose)}
                />
              </HStack>
            </div>
          </Card>
        ) : (
          children || <Spinner size="xl" label={loading} />
        )}
      </div>
    </div>
  );
}
