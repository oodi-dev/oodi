import { X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react';
import { PHONE_QUERY } from '../lib/touch';
import { IconButton } from './Button';
import { cn } from './cn';
import { addLayer, POPUP } from './layers';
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

const stopClick = (e: MouseEvent) => e.stopPropagation();

function showSheet(dialog: HTMLDialogElement | null) {
  dialog?.showModal();
  // Not its Close button. Base UI then moves on to an item, but not to a search field on touchscreens.
  dialog?.focus();
  return () => dialog?.close();
}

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
  const change = (next: boolean) => {
    if (next && inactive) return;
    setOwn(next);
    if (next !== open) onOpenChange?.(next);
  };
  const latest = useRef({ open, change });
  useLayoutEffect(() => {
    latest.current = { open, change };
  });

  // As it opened, also while it closes.
  const [shown, setShown] = useState({ open: false, sheet: false, visible: false });
  if (shown.open !== open) {
    const phone = canBeSheet === 'always' || (canBeSheet && open && window.matchMedia(PHONE_QUERY).matches);
    setShown({ open, sheet: open ? phone : shown.sheet, visible: shown.visible || open });
  }
  const { sheet, visible } = shown;

  const [container] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return trigger.current?.closest('dialog') ?? document.body;
    },
  }));

  const [attach] = useState(() => (element: HTMLElement | null) => {
    if (!element) return;
    if (element.popover) element.showPopover();
    const remove = addLayer({
      element,
      isOpen: () => latest.current.open,
      close: () => latest.current.change(false),
      trigger: () => trigger.current,
    });
    return () => {
      remove();
      if (element.popover && element.isConnected) element.hidePopover();
    };
  });

  return {
    open,
    change,
    trigger,
    sheet,
    /** For Base UI's Select, which keeps a closed popup in the page: `onOpenChangeComplete`. */
    complete: (open: boolean) => open || setShown((shown) => ({ ...shown, visible: shown.open })),
    portal: {
      container,
      // A press inside isn't one on what the trigger is in, such as a row.
      onClick: stopClick,
      render: sheet ? (
        <dialog
          ref={visible ? showSheet : undefined}
          tabIndex={-1}
          aria-label={label}
          className={
            'fixed inset-x-0 top-auto bottom-[calc(100dvh-var(--btm-viewport-height,100dvh))] m-0 mx-auto max-h-[calc(var(--btm-viewport-height,100dvh)*0.85)] ' +
            'w-full max-w-xl flex-col overflow-hidden rounded-t-xl bg-popover p-0 text-primary shadow-lg outline-none open:flex ' +
            'px-[env(safe-area-inset-left,0px)] pb-[var(--btm-safe-bottom,env(safe-area-inset-bottom,0px))] ' +
            'transition-transform duration-medium ease-standard backdrop:bg-overlay ' +
            'motion-safe:has-data-ending-style:translate-y-full motion-safe:has-data-ending-style:duration-fast motion-safe:starting:open:translate-y-full'
          }
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border py-1 ps-4 pe-2">
            <span className="min-w-0 flex-1 truncate type-label">{label}</span>
            <IconButton icon={<X />} label="Close" tooltip={false} size="lg" onClick={() => change(false)} />
          </div>
        </dialog>
      ) : undefined,
    },
    positioner: {
      ref: visible ? attach : undefined,
      [POPUP]: '',
      popover: sheet ? undefined : ('manual' as const),
      positionMethod: 'fixed' as const,
      collisionPadding: 8,
      sideOffset: 4,
      style: sheet ? IN_SHEET : undefined,
      // Undoes the browser's own style of a popover.
      className: cn('outline-none', !sheet && 'inset-auto m-0 overflow-visible border-0 bg-transparent p-0'),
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
