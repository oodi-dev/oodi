// Adapted from shadcn/ui's popover; see third-party/shadcn-ui/NOTICE.
import { Popover as Base } from '@base-ui/react/popover';
import { useRef, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { isInactive } from './Menu';
import { usePopup, type OpenState, type Placement } from './popup';

export interface PopoverProps extends Placement, OpenState {
  /** Its accessible name. */
  label: string;
  /** The button that opens it. */
  trigger: ReactElement;
  children: ReactNode;
  /** The panel's width, such as `w-90`. */
  className?: string;
}

/** Details or a small form at its trigger. Focus starts on `data-autofocus`, or the first control. */
export function Popover({
  label,
  trigger,
  children,
  side = 'bottom',
  align = 'center',
  className,
  ...state
}: PopoverProps) {
  const popup = usePopup({ ...state, inactive: isInactive(trigger) });
  const panel = useRef<HTMLDivElement>(null);
  return (
    <Base.Root open={popup.open} onOpenChange={popup.change}>
      <Base.Trigger ref={popup.trigger} render={trigger} />
      <Base.Portal {...popup.portal}>
        <Base.Positioner {...popup.positioner} side={side} align={align}>
          <Base.Popup
            ref={panel}
            aria-label={label}
            initialFocus={(by) =>
              panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? (by === 'touch' ? panel.current : true)
            }
            className={cn(popup.panel, 'p-3', className)}
          >
            {children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
