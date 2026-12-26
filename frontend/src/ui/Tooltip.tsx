// Adapted from shadcn/ui's tooltip; see third-party/shadcn-ui/NOTICE.
import { Tooltip as Base } from '@base-ui/react/tooltip';
import { useId, useRef, type ReactElement, type ReactNode } from 'react';
import { KeyCap } from './KeyCap';
import { keyText } from './keys';
import { movesFocus } from './layers';
import { usePopup, type Placement } from './popup';
import { tip } from './surface';

/** Before a tooltip opens on hover. */
export const TOOLTIP_DELAY = 400;

export interface TooltipProps extends Placement {
  /** Without it and a `shortcut`, there is no tooltip. */
  content?: ReactNode;
  /** The key that does the same (`esc`, `ctrl+p`). */
  shortcut?: string;
  /** The element's name says the content already, so it isn't read twice. */
  isLabel?: boolean;
  /** Among small targets, which it can cover: the pointer goes through it. */
  passThrough?: boolean;
  /** A press opens it too, also a tap, for an element that does nothing else. */
  onPress?: boolean;
  /** For content that is only worth rendering while it shows. */
  onOpenChange?: (open: boolean) => void;
  /** One element, which takes a ref and the pointer's events. */
  children: ReactElement;
}

/**
 * More about an element, on hover and on keyboard focus. Touchscreens don't show it without `onPress`,
 * so what users need there goes in an `InfoTip` or in the page. Buttons have a
 * `tooltip` of their own.
 */
export function Tooltip({
  content,
  shortcut,
  isLabel = false,
  passThrough = false,
  onPress = false,
  onOpenChange,
  side = 'top',
  align = 'center',
  children,
}: TooltipProps) {
  const id = useId();
  const empty = (content == null || content === '' || content === false) && !shortcut;
  /** Whether it was open before the press, which closes it. */
  const wasOpen = useRef(false);
  /** Whether a tap opens it, until it closes or a real mouse comes. */
  const touched = useRef(false);
  /** Whether the keyboard moved the focus here, until it leaves or the tooltip closes. */
  const byKeyboard = useRef(false);
  const popup = usePopup<HTMLElement>({
    inactive: empty,
    onOpenChange: (open) => {
      if (!open) touched.current = byKeyboard.current = false;
      onOpenChange?.(open);
    },
  });
  const ignoreHover = useRef(false);
  const actions = useRef<Base.Root.Actions>(null);
  const text = isLabel ? '' : typeof content === 'string' ? content : undefined;
  const key = shortcut && keyText(shortcut);
  return (
    <Base.Root
      open={popup.open}
      actionsRef={onPress ? actions : undefined}
      disableHoverablePopup={passThrough}
      onOpenChange={(open, details) => {
        // After a tap, browsers still move an emulated mouse, also off the element.
        if (!open && touched.current && details.reason === 'trigger-hover') return details.cancel();
        // One that the keyboard opened stays while its element has the focus. The mouse can leave without
        // moving, as the page under it does.
        if (!open && byKeyboard.current && details.reason === 'trigger-hover') return details.cancel();
        // A pending hover can finish during the close, or restart on a small movement.
        if (onPress && open && details.reason === 'trigger-hover' && ignoreHover.current) return details.cancel();
        // Not when a closing menu or dialog gives focus back: Escape would then close this first.
        if (open && details.reason === 'trigger-focus' && !movesFocus()) return;
        // Nor beside the element's own popup.
        if (open && popup.trigger.current?.matches('[aria-haspopup][aria-expanded="true"]')) return;
        popup.change(open, details);
      }}
    >
      <Base.Trigger
        ref={popup.trigger as never}
        delay={TOOLTIP_DELAY}
        closeOnClick={!onPress}
        render={children}
        onFocus={() => {
          byKeyboard.current = movesFocus();
        }}
        onBlur={() => {
          byKeyboard.current = false;
        }}
        {...(onPress && {
          onPointerEnter: (event) => {
            if (event.pointerType !== 'touch') touched.current = false;
          },
          onMouseEnter: (event) => {
            // Space or the mouse button may still be down on entry.
            ignoreHover.current = event.currentTarget.matches(':active');
            // Finish a pending close before its cleanup cancels the new hover.
            if (!popup.open) actions.current?.unmount();
          },
          onMouseLeave: () => {
            ignoreHover.current = false;
          },
          // Space and the pointer click on release, possibly after the hover delay.
          onKeyDown: (event) => {
            if (event.key === 'Enter' && event.repeat) event.preventDefault();
            if (event.key === ' ' || event.key === 'Enter') ignoreHover.current = true;
          },
          onPointerDown: (event) => {
            if (event.button !== 0) return;
            ignoreHover.current = true;
            touched.current = event.pointerType === 'touch';
            wasOpen.current = popup.open;
          },
          onMouseDown: (event) => {
            // WebKit blurs a focused button on tap, closing the tooltip just after it opens.
            if (event.currentTarget.matches(':focus')) event.preventDefault();
          },
          onClick: (event) => {
            ignoreHover.current = true;
            // Keys have no `pointerdown` before them.
            popup.change(event.detail > 0 ? !wasOpen.current : !popup.open);
          },
        })}
        {...(!empty && {
          'aria-description': (text && key ? `${text} (${key})` : text || key) || undefined,
          'aria-describedby': text === undefined && content != null && popup.open ? id : undefined,
        })}
      />
      <Base.Portal {...popup.portal}>
        <Base.Positioner {...popup.positioner} role="tooltip" side={side} align={align}>
          <Base.Popup id={id} className={tip}>
            <span className="inline-flex flex-wrap items-center gap-2">
              {content}
              {shortcut && <KeyCap keys={shortcut} />}
            </span>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
