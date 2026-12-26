import { Popover as Base } from '@base-ui/react/popover';
import { Info } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { IconButton } from './Button';
import { cn } from './cn';
import { usePopup, type Placement } from './popup';
import { tip } from './surface';

export interface InfoTipProps extends Placement {
  /** What it explains, such as `About plan limits`. */
  label: string;
  /** At a field's label. On phones its press area is then above the field's, in the gap before it. */
  atField?: boolean;
  children: ReactNode;
}

/** A longer explanation behind a small button: on hover, and until dismissed after a press, also on touchscreens. */
export function InfoTip({ label, atField, children, side = 'top', align = 'center' }: InfoTipProps) {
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
            data-info-tip={atField ? 'field' : ''}
            icon={<Info className="size-3.5" />}
            label={label}
            tooltip={false}
            size="sm"
            // 44px wide on phones.
            className={cn(
              '-my-1 text-secondary phone:after:-inset-x-2',
              atField && 'phone:after:top-auto phone:after:bottom-0 phone:after:transform-none',
            )}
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
