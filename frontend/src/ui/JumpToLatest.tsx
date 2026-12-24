import { ChevronDown } from 'lucide-react';
import type { ComponentProps } from 'react';
import { BaseButton } from './Button';
import { cn } from './cn';

export interface JumpToLatestProps extends Omit<ComponentProps<'div'>, 'children' | 'onClick'> {
  /** Whether the newest messages are out of view. */
  visible: boolean;
  /** Whether some arrived since, which it then says. */
  unread?: boolean;
  onClick: () => void;
}

/**
 * Takes a reader back to the newest message. It keeps its place while hidden, so mount it at all times, and is hidden
 * at once, also with what it is in.
 */
export function JumpToLatest({ visible, unread = false, onClick, className, ...props }: JumpToLatestProps) {
  return (
    <div
      {...props}
      inert={!visible}
      className={cn(
        'pointer-events-auto w-fit',
        // `visibility` itself never fades, or it would outlast a parent's.
        visible ? 'ease-standard motion-safe:transition-opacity motion-safe:duration-fast' : 'invisible opacity-0',
        className,
      )}
    >
      {/* One button for both, so that it keeps the focus as a message arrives. */}
      <BaseButton
        variant="floating"
        square={!unread}
        tooltip={false}
        aria-label={unread ? 'New messages' : 'Scroll to bottom'}
        className="rounded-full"
        onClick={onClick}
      >
        <ChevronDown aria-hidden />
        {unread && 'New messages'}
      </BaseButton>
    </div>
  );
}
