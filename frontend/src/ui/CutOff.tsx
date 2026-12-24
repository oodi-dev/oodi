import { Tooltip as Base } from '@base-ui/react/tooltip';
import { Children, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { usePopup } from './popup';
import { tip } from './surface';
import { TOOLTIP_DELAY } from './Tooltip';

/** Only text, also in parts, such as `{host}:{port}`. */
export const isText = (children: ReactNode) => {
  const parts = Children.toArray(children);
  return parts.length > 0 && parts.every((part) => typeof part === 'string' || typeof part === 'number');
};

export interface CutOffProps extends ComponentProps<'span'> {
  as?: 'span' | 'p' | 'div' | 'bdi' | 'pre';
}

/** Text that `truncate` or `line-clamp-*` may cut off. Hovering it then shows it in full. */
export function CutOff({ as = 'span', children, onPointerEnter, onPointerLeave, ...props }: CutOffProps) {
  // They differ only in their `ref`'s type.
  const Element = as as 'span';
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <>
      <Element
        {...props}
        onPointerEnter={(event) => {
          onPointerEnter?.(event);
          const element = event.currentTarget;
          if (event.pointerType === 'touch') return;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            const { scrollWidth, clientWidth, scrollHeight, clientHeight } = element;
            if (scrollWidth > clientWidth || scrollHeight > clientHeight) setAnchor(element);
          }, TOOLTIP_DELAY);
        }}
        onPointerLeave={(event) => {
          onPointerLeave?.(event);
          window.clearTimeout(timer.current);
          setAnchor(null);
        }}
      >
        {children}
      </Element>
      {anchor && (
        <Full anchor={anchor} onClose={() => setAnchor(null)}>
          {children}
        </Full>
      )}
    </>
  );
}

/** Mounted only while it shows, as there is much text. */
function Full({
  anchor,
  onClose,
  children,
}: Pick<ComponentProps<'span'>, 'children'> & { anchor: HTMLElement; onClose: () => void }) {
  const popup = usePopup<HTMLElement>({ open: true, onOpenChange: onClose, anchor });
  return (
    <Base.Root open onOpenChange={popup.change}>
      <Base.Portal {...popup.portal}>
        {/* Screen readers have the text already, and Tab its links. */}
        <Base.Positioner
          {...popup.positioner}
          anchor={anchor}
          role="tooltip"
          aria-hidden
          inert
          side="top"
          align="start"
        >
          <Base.Popup className={tip}>{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
