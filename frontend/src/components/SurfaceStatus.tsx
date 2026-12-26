import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { focusAfterMenus } from '../lib/openMenus';
import type { PaneSurface } from '../state/store';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Cover } from '../ui/Cover';
import { LoadingText } from '../ui/LoadingText';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';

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
    <Cover
      ref={rootRef}
      data-surface-status={surface}
      tabIndex={-1}
      className="z-50 overflow-auto"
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
          <Card elevation="lg" className="flex max-h-full max-w-xl flex-col p-4">
            <div
              role="group"
              aria-labelledby={titleId}
              aria-describedby={messageId}
              className="flex min-h-0 flex-col gap-3"
            >
              <div ref={textRef} role="alert" className="min-h-0 overflow-y-auto wrap-anywhere">
                <div className="flex flex-col gap-1">
                  <Text id={titleId} weight="semibold">
                    <StateDot shape="error" size="md" className="me-2 align-middle" />
                    {failure.title}
                  </Text>
                  <Text id={messageId} color="secondary">
                    {message}
                  </Text>
                  {output.length > 0 && (
                    <Text variant="supporting" mono className="whitespace-pre-wrap">
                      {output.join('\n')}
                    </Text>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button ref={retryRef} variant="primary" className="pointer-coarse:min-h-11" onClick={act(onRetry)}>
                  Retry
                </Button>
                <Button aria-keyshortcuts="Escape" className="pointer-coarse:min-h-11" onClick={act(onClose)}>
                  Close
                </Button>
              </div>
            </div>
          </Card>
        ) : (
          children || <LoadingText size="lg">{loading}</LoadingText>
        )}
      </div>
    </Cover>
  );
}
