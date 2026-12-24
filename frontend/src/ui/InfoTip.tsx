import { Popover as Base } from '@base-ui/react/popover';
import { Info } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { IconButton } from './Button';
import { usePopup, type Placement } from './popup';
import { tip } from './surface';

export interface InfoTipProps extends Placement {
  /** What it explains, such as `About plan limits`. */
  label: string;
  children: ReactNode;
}

/** A longer explanation behind a small button: on hover, and until dismissed after a press, also on touchscreens. */
export function InfoTip({ label, children, side = 'top', align = 'center' }: InfoTipProps) {
  const id = useId();
  const popup = usePopup({});
  return (
    <Base.Root open={popup.open} onOpenChange={popup.change}>
      <Base.Trigger
        ref={popup.trigger}
        openOnHover
        delay={200}
        aria-describedby={popup.open ? id : undefined}
        render={
          <IconButton
            data-info-tip
            icon={<Info className="size-3.5" />}
            label={label}
            tooltip={false}
            size="sm"
            className="-my-1 text-secondary"
          />
        }
      />
      <Base.Portal {...popup.portal}>
        <Base.Positioner {...popup.positioner} role="tooltip" side={side} align={align}>
          <Base.Popup id={id} role="presentation" initialFocus={false} className={tip}>
            {children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
