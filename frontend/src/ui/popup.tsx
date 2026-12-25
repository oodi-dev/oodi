import { X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react';
import { PHONE_QUERY } from '../lib/touch';
import { IconButton } from './Button';
import { cn } from './cn';
import { addLayer, hasEscape, POPUP } from './layers';
import { surface } from './surface';

/** Where a popup goes, relative to its trigger. It moves if there is no room. */
export interface Placement {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
}

export interface OpenState {
  /** For a parent that opens or closes it itself. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** In a sheet, the popup is laid out in the dialog around it. */
const IN_SHEET: CSSProperties = {
  position: 'static',
  transform: 'none',
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
};

const NO_EDGES = { top: 8, right: 8, bottom: 8, left: 8 };

/** How far a popup stays from the window's edges: 8px from what the safe area leaves. */
export function safeEdges(): typeof NO_EDGES {
  const style = getComputedStyle(document.documentElement);
  const edge = (side: string) => 8 + (parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0);
  return { top: edge('top'), right: edge('right'), bottom: edge('bottom'), left: edge('left') };
}

/** What Base UI says about a change. */
interface Change {
  reason: string;
  event: Event;
  cancel: () => void;
  allowPropagation: () => void;
}

const stopClick = (e: MouseEvent) => e.stopPropagation();

/**
 * What the popups share, for the parts of Base UI's: the open state, a place in the
 * browser's top layer, inside the dialog around the trigger, and one in `layers`.
 */
export function usePopup<T extends HTMLElement = HTMLButtonElement>({
  open: given,
  onOpenChange,
  inactive = false,
  sheet: canBeSheet = false,
  label,
  anchor,
}: OpenState & {
  /** Never opens. Base UI's `disabled` would drop focus, or cancel keys such as Escape. */
  inactive?: boolean;
  /** Opens as a sheet on phones, or always. */
  sheet?: boolean | 'always';
  /** The sheet's title. */
  label?: string;
  /** What it is about, for a popup without a trigger. */
  anchor?: T;
}) {
  const trigger = useRef<T>(anchor ?? null);
  const [own, setOwn] = useState(false);
  const open = (given ?? own) && !inactive;
  const element = useRef<HTMLElement>(null);
  const sheetElement = useRef<HTMLDialogElement>(null);
  const change = (next: boolean, details?: Change) => {
    if (next && inactive) return;
    // Base UI gives it to the popup with the focus. A tooltip may be over that.
    if (!next && details?.reason === 'escape-key' && !hasEscape(details.event, element.current)) {
      details.cancel();
      details.allowPropagation();
      return;
    }
    // To Base UI, a sheet's edge is outside. Closing on the press would send the rest of the tap to what is below.
    // `layers` and the Close button do it on the click.
    if (!next && sheetElement.current?.open && /^(outside-press|focus-out)$/.test(details?.reason ?? ''))
      return details?.cancel();
    setOwn(next);
    if (next !== open) onOpenChange?.(next);
  };
  const latest = useRef({ open, change });
  useLayoutEffect(() => {
    latest.current = { open, change };
  });
  // A portal stays interactive when a pane hides its trigger or a container query folds it away.
  useLayoutEffect(() => {
    const button = trigger.current;
    if (!open || !button) return;
    const check = () => {
      if (latest.current.open && (button.closest('[inert]') || !button.checkVisibility({ visibilityProperty: true })))
        latest.current.change(false);
    };
    const size = new ResizeObserver(check);
    size.observe(button);
    const hidden = new MutationObserver(check);
    for (let el: HTMLElement | null = button; el; el = el.parentElement)
      hidden.observe(el, { attributeFilter: ['inert', 'hidden', 'style', 'class'] });
    return () => {
      size.disconnect();
      hidden.disconnect();
    };
  }, [open]);

  // Else it would open by itself once active again.
  useLayoutEffect(() => {
    if (!inactive || !(given ?? own)) return;
    setOwn(false);
    onOpenChange?.(false);
    // Only as it turns inactive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inactive]);

  // As it opened, also while it closes.
  const [shown, setShown] = useState({ open: false, sheet: false, visible: false, edges: NO_EDGES });
  if (shown.open !== open) {
    const phone = canBeSheet === 'always' || (canBeSheet && open && window.matchMedia(PHONE_QUERY).matches);
    setShown({
      open,
      sheet: open ? phone : shown.sheet,
      visible: shown.visible || open,
      edges: open ? safeEdges() : shown.edges,
    });
  }
  const { sheet, visible, edges } = shown;

  const [container] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return trigger.current?.closest('dialog') ?? document.body;
    },
  }));

  /** What gets the focus back, if not the trigger. */
  const invoker = useRef<HTMLElement>(null);
  const [attach] = useState(() => (node: HTMLElement | null) => {
    if (!node) return;
    element.current = node;
    if (node.popover) node.showPopover();
    const close = () => latest.current.open && latest.current.change(false);
    const remove = addLayer({
      element: node,
      isOpen: () => latest.current.open,
      close,
      trigger: () => invoker.current ?? trigger.current,
    });
    // One that stays in the page would show it again as it opens.
    const owner = trigger.current?.closest('dialog');
    owner?.addEventListener('close', close);
    return () => {
      owner?.removeEventListener('close', close);
      remove();
      if (node.popover && node.isConnected) node.hidePopover();
    };
  });

  const [syncSheet] = useState(() => (open: boolean) => {
    const dialog = sheetElement.current;
    if (!dialog || dialog.open === open) return;
    if (open) {
      dialog.showModal();
      // Not its Close button. Base UI then moves on to an item, but not to a search field on touchscreens.
      return dialog.focus();
    }
    const focused = dialog.contains(document.activeElement);
    dialog.close();
    // The browser gives it to what had it before, which a tap on the trigger didn't change.
    if (focused) (invoker.current ?? trigger.current)?.focus({ preventScroll: true });
  });
  const [attachSheet] = useState(() => (dialog: HTMLDialogElement | null) => {
    sheetElement.current = dialog;
    // It may mount after it opened.
    syncSheet(latest.current.open);
  });
  // No longer modal once it closes, so the next Back is for what is below. It still slides out.
  // React would undo a change of focus before its layout effects.
  useLayoutEffect(() => syncSheet(open), [open, syncSheet]);
  // Base UI gives the focus back only once it has faded out, and keys pressed until then would be lost.
  useLayoutEffect(() => {
    if (open || !element.current?.contains(document.activeElement)) return;
    (invoker.current ?? trigger.current)?.focus({ preventScroll: true });
  }, [open]);

  return {
    open,
    change,
    trigger,
    invoker,
    sheet,
    /** For Base UI's Select, which keeps a closed popup in the page: `onOpenChangeComplete`. */
    complete: (open: boolean) => open || setShown((shown) => ({ ...shown, visible: shown.open })),
    portal: {
      container,
      // A press inside isn't one on what the trigger is in, such as a row.
      onClick: stopClick,
      render: sheet ? (
        <dialog
          ref={attachSheet}
          {...{ [POPUP]: '' }}
          tabIndex={-1}
          aria-label={label}
          className={cn(
            // Also as it slides out, when it is no longer open. Only Chromium keeps it in the top layer then.
            visible && 'z-50 flex',
            'fixed top-auto right-(--safe-right) left-(--safe-left) bottom-[calc(100dvh-var(--btm-viewport-height,100dvh))] m-0 mx-auto max-h-[calc(var(--btm-viewport-height,100dvh)*0.85)] ' +
              'w-auto max-w-xl flex-col overflow-hidden rounded-t-xl bg-popover p-0 pb-(--safe-bottom) text-primary shadow-lg outline-none ' +
              // What a context menu puts over the page, which here is over the sheet.
              '[&>[role=presentation][data-base-ui-inert]]:hidden ' +
              'transition-[translate,overlay] transition-discrete duration-medium ease-standard backdrop:bg-overlay ' +
              'not-open:pointer-events-none not-open:duration-fast motion-safe:not-open:translate-y-full motion-safe:starting:open:translate-y-full',
          )}
        >
          {/* As a portal in this one, a context menu doesn't hide it from screen readers. */}
          <div
            data-base-ui-portal=""
            className="flex shrink-0 items-center gap-2 border-b border-border py-1 ps-4 pe-2"
          >
            <span className="min-w-0 flex-1 truncate type-label">{label}</span>
            <IconButton
              icon={<X />}
              label="Close"
              tooltip={false}
              size="lg"
              className="pointer-coarse:min-w-11"
              onClick={() => change(false)}
            />
          </div>
        </dialog>
      ) : undefined,
    },
    positioner: {
      ref: visible ? attach : undefined,
      [POPUP]: '',
      popover: sheet ? undefined : ('manual' as const),
      positionMethod: 'fixed' as const,
      collisionPadding: edges,
      sideOffset: 4,
      style: sheet ? IN_SHEET : undefined,
      // Undoes the browser's own style of a popover.
      className: cn(
        'outline-none',
        !sheet && 'inset-auto m-0 max-w-(--available-width) overflow-visible border-0 bg-transparent p-0',
      ),
    },
    /** The panel's classes: a card at the trigger, or the sheet's content. */
    panel: cn(
      surface,
      sheet
        ? 'w-full overflow-y-auto overscroll-contain rounded-none shadow-none forced-colors:border-0'
        : 'max-h-(--available-height) max-w-(--available-width) overflow-y-auto overscroll-contain',
    ),
  };
}
