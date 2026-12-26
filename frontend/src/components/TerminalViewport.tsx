import { useEffect, useState, type RefObject } from 'react';
import type { usePaneTerminal } from '../hooks/usePaneTerminal';
import { CONNECTION_STATE_LABEL } from '../lib/connectionState';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { Cover } from '../ui/Cover';
import { useKeyboardOpen } from '../ui/keyboard';
import { LoadingText } from '../ui/LoadingText';
import { Text } from '../ui/Text';

interface Props {
  containerRef: RefObject<HTMLDivElement | null>;
  terminal: ReturnType<typeof usePaneTerminal>;
  className?: string;
  taskPane?: string;
}

/** Leave quick connections alone. A reconnect can still have output underneath. */
export function TerminalCover({ terminal, className }: Pick<Props, 'terminal' | 'className'>) {
  const { connection, connectionError } = terminal;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (connection === 'connected') return;
    const timer = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timer);
  }, [connection]);

  if (connection === 'connected' || (!slow && !connectionError)) return null;
  return (
    <Cover role="status" className={cn('flex items-center-safe justify-center-safe overflow-auto p-2', className)}>
      <LoadingText size="lg" announce={false} loading={!connectionError} className="wrap-anywhere">
        {connectionError ?? CONNECTION_STATE_LABEL[connection]}
      </LoadingText>
    </Cover>
  );
}

/** The offer uses space the terminal gets back when the phone owns the grid. */
export function TerminalViewport({ containerRef, terminal, className, taskPane }: Props) {
  const { viewportRef, phoneFit, initialReplayRendered, claimRef } = terminal;
  // Beside the keyboard the output needs the room.
  const keyboard = useKeyboardOpen();
  return (
    <div ref={viewportRef} className={cn('absolute inset-3 flex flex-col', className)}>
      {phoneFit && !keyboard && (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <Text variant="supporting">
            {phoneFit.cols} columns, sized by {phoneFit.otherPhone ? 'another phone' : 'your desktop'}
          </Text>
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => claimRef.current?.()}
          >
            Fit to phone
          </Button>
        </div>
      )}
      <div
        ref={containerRef}
        data-task-terminal={taskPane}
        className="relative min-h-0 flex-1"
        // Keep geometry while the replay stays off-screen.
        style={{ visibility: initialReplayRendered ? 'visible' : 'hidden' }}
      />
    </div>
  );
}
