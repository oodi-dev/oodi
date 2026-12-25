import type { RefObject } from 'react';
import type { usePaneTerminal } from '../hooks/usePaneTerminal';
import { Button } from '../ui/Button';
import { Text } from '../ui/Text';
import { cn } from '../ui/cn';
import { useKeyboardOpen } from '../ui/keyboard';

interface Props {
  containerRef: RefObject<HTMLDivElement | null>;
  terminal: ReturnType<typeof usePaneTerminal>;
  className?: string;
  taskPane?: string;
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
