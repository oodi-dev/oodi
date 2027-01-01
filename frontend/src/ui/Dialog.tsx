import { X } from 'lucide-react';
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { DIALOG_HEIGHTS, DIALOG_MAX_HEIGHT, DIALOG_WIDTHS, type DialogSize } from '../lib/dialogSize';
import { PHONE_QUERY } from '../lib/touch';
import { Button, IconButton } from './Button';
import { cn } from './cn';
import { useKeyboardOpen } from './keyboard';
import { BackButton, DoneButton } from './Screen';
import { addLayer, hasEscape, rememberFocus, takeEscape } from './layers';
import { Text } from './Text';
import { useMediaQuery } from './useMediaQuery';

/** On phones, what the place under a dialog is called, which its Back goes to. */
export const DialogOver = createContext('oodi');

interface Frame {
  back: string;
  onBack: (() => void) | null;
  /** A footer of the dialog's content, which then has its Back. */
  addFooter: () => () => void;
}
const FrameContext = createContext<Frame | null>(null);

/** Whether the dialog around is a phone's place, whose bar has room for Back and one action. */
export const useFramed = () => useContext(FrameContext) !== null;

export interface DialogProps extends Omit<ComponentProps<'dialog'>, 'title' | 'open' | 'onClose' | 'ref' | 'style'> {
  open: boolean;
  /** The user asks to close it: Escape, Back, a press outside, or its Close button. */
  onClose: () => void;
  /**
   * How the user can ask, as in HTML: also with a press outside (`any`), only with
   * Escape and Back, so a form isn't lost to a stray press (`closerequest`), or not at all.
   */
  closedBy?: 'any' | 'closerequest' | 'none';
  /** S for prompts, M for small forms and info, L for lists and settings, XL for the file browser. */
  size?: DialogSize;
  /** One height, however much it shows, for tabs and lists that change. XL always has one. */
  fixed?: boolean;
  /** Bottom sheet with room for navigation below the scrolling content. */
  sheet?: boolean;
  /** Fills the screen below 768px. By default L and XL do. With a title, it is a place of its own on phones. */
  fullscreen?: boolean | 'always';
  /** Keep a live preview visible behind the dialog. */
  clearBackdrop?: boolean;
  /** Close directly when Escape and Back go up a level. */
  onCloseButton?: () => void;
  /** On phones, what Back goes up to in the dialog. */
  backTo?: string;
  /** Names it, in a header with a Close button. Without one, pass `aria-label`. */
  title?: ReactNode;
  subtitle?: ReactNode;
  /** In the header: before the title, such as a Back button, and before Close. */
  start?: ReactNode;
  actions?: ReactNode;
  /** Its buttons, at the end. */
  footer?: ReactNode;
  /** The children lay themselves out over the whole width, and scroll themselves, for example in a `DialogBody`. */
  flush?: boolean;
  /** Keeps the children while it is closed, such as a form whose request still runs. */
  keepMounted?: boolean;
  /** What gets the focus first. Else a field with `autoFocus`, or the title. */
  initialFocus?: RefObject<HTMLElement | null>;
  ref?: RefObject<HTMLDialogElement | null>;
}

/**
 * A modal dialog, on the browser's own. Menus, tooltips, toasts, and other dialogs
 * open over it. Keys pressed in it don't reach what is around it in React.
 */
export function Dialog({
  open,
  onClose,
  closedBy = 'any',
  size = 'M',
  fixed = false,
  sheet = false,
  clearBackdrop,
  onCloseButton,
  backTo,
  fullscreen = size === 'L' || size === 'XL',
  title,
  subtitle,
  start,
  actions,
  footer,
  flush = false,
  keepMounted = false,
  initialFocus,
  className,
  children,
  ref,
  onKeyDown,
  onPointerDown,
  onClick,
  ...props
}: DialogProps) {
  const phone = useMediaQuery(PHONE_QUERY);
  const framed = phone && !!fullscreen && title != null;
  const keyboard = useKeyboardOpen() && framed;
  const under = useContext(DialogOver);
  const back = backTo ?? under;
  const closes = closedBy === 'any' || (closedBy === 'closerequest' && props.role !== 'alertdialog');
  const [footers, setFooters] = useState(0);
  const own = useRef<HTMLDialogElement>(null);
  const dialog = ref ?? own;
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const latest = useRef({ onClose, closedBy, initialFocus });
  useLayoutEffect(() => {
    latest.current = { onClose, closedBy, initialFocus };
  });

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const returnFocus = rememberFocus(element);
    element.showModal();
    // React's own `autoFocus` ran while the dialog was still hidden.
    const marked = [...element.querySelectorAll<HTMLElement>('[data-autofocus]')];
    const first = marked.find((target) => target.closest('dialog') === element && target.checkVisibility());
    (latest.current.initialFocus?.current ?? first ?? heading.current ?? element).focus({ preventScroll: true });
    const remove = addLayer({
      element,
      isOpen: () => element.open,
      close: () => latest.current.closedBy !== 'none' && latest.current.onClose(),
    });
    return () => {
      remove();
      // Not if a dialog over it has it, or something else took it.
      const active = document.activeElement;
      const focused = !active || active === document.body || element.contains(active);
      element.close();
      if (focused) returnFocus();
    };
  }, [open, dialog]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      // A popup over the dialog takes it before the dialog's own handler.
      if (!hasEscape(event.nativeEvent, dialog.current)) {
        takeEscape(event.nativeEvent);
        return event.stopPropagation();
      }
    }
    onKeyDown?.(event);
    takeEscape(event.nativeEvent);
    event.stopPropagation();
  };

  // A press that starts and ends outside, not the end of a text selection.
  const outside = useRef(false);
  const isOutside = ({ target, currentTarget, clientX, clientY }: PointerEvent | React.MouseEvent) => {
    if (target !== currentTarget) return false;
    const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
    return clientX < left || clientX > right || clientY < top || clientY > bottom;
  };

  const frame = useMemo<Frame | null>(
    () =>
      framed
        ? {
            back,
            onBack: closes ? () => latest.current.onClose() : null,
            addFooter: () => {
              setFooters((count) => count + 1);
              return () => setFooters((count) => count - 1);
            },
          }
        : null,
    [framed, back, closes],
  );

  if (!open && !keepMounted) return null;
  const isFixed = fixed || size === 'XL';
  return (
    <dialog
      aria-labelledby={title != null && !props['aria-label'] ? titleId : undefined}
      {...props}
      ref={dialog}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        outside.current = isOutside(event);
      }}
      onClick={(event) => {
        onClick?.(event);
        event.stopPropagation();
        if (outside.current && isOutside(event) && closedBy === 'any') onClose();
        outside.current = false;
      }}
      style={
        {
          '--dialog-width': `min(${DIALOG_WIDTHS[size]}, 100vw - 2rem - var(--safe-left) - var(--safe-right))`,
          '--dialog-height': isFixed ? DIALOG_HEIGHTS[size] : 'fit-content',
          '--dialog-max-height': `min(${DIALOG_MAX_HEIGHT}, var(--btm-viewport-height, 100dvh) - 2rem - var(--safe-top) - var(--safe-bottom))`,
        } as CSSProperties
      }
      className={cn(
        // Centered in what the on-screen keyboard and the safe area leave.
        'fixed top-(--safe-top) right-(--safe-right) left-(--safe-left) m-auto p-0',
        'bottom-[calc(100dvh-var(--btm-viewport-height,100dvh)+var(--safe-bottom))]',
        'h-(--dialog-height) max-h-(--dialog-max-height) w-(--dialog-width) max-w-none',
        'flex-col overflow-hidden rounded-lg bg-surface font-sans type-body text-start text-primary shadow-lg open:flex',
        'outline-none backdrop:bg-overlay forced-colors:border transition-opacity duration-medium ease-standard starting:open:opacity-0',
        clearBackdrop && 'btm-clear-backdrop',
        fullscreen === 'always' || framed
          ? 'inset-x-0 top-0 m-0 h-[var(--btm-viewport-height,100dvh)] max-h-none w-full rounded-none pt-(--safe-top) pr-(--safe-right) pb-(--safe-bottom) pl-(--safe-left)'
          : fullscreen &&
              'max-md:inset-x-0 max-md:top-0 max-md:m-0 max-md:h-[var(--btm-viewport-height,100dvh)] max-md:max-h-none max-md:w-full ' +
                'max-md:rounded-none max-md:pt-(--safe-top) max-md:pr-(--safe-right) max-md:pb-(--safe-bottom) max-md:pl-(--safe-left)',
        framed && 'sideways:flex-row',
        sheet &&
          'top-auto bottom-[calc(100dvh-var(--btm-viewport-height,100dvh))] mb-0 max-h-[min(85dvh,var(--btm-viewport-height,100dvh)-var(--safe-top))] w-auto max-w-xl rounded-b-none pb-(--safe-bottom) motion-safe:starting:open:translate-y-full transition-[translate,opacity]',
        className,
      )}
    >
      {title != null && (
        <header
          data-place={framed || undefined}
          className={cn(
            'flex shrink-0 items-start gap-2 px-4',
            framed
              ? 'border-b border-border bg-body py-2.5 sideways:w-80 sideways:border-e sideways:border-b-0'
              : sheet
                ? 'items-center border-b border-border py-1 pe-2'
                : 'py-3',
          )}
        >
          {!framed && start}
          <div className="flex min-w-0 flex-1 flex-col">
            <h2
              ref={heading}
              id={titleId}
              tabIndex={-1}
              data-place-title={framed || undefined}
              className={cn(
                'wrap-anywhere outline-none',
                framed ? 'type-heading-4' : sheet ? 'type-label' : 'type-heading-3',
              )}
            >
              {title}
            </h2>
            {subtitle != null && (
              <Text variant="supporting" as="div">
                {subtitle}
              </Text>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {actions}
            {keyboard && <DoneButton className="-my-2 -me-3" />}
            {/* A phone's question has its button to go back alone. */}
            {closes && !framed && !(phone && props.role === 'alertdialog') && (
              <IconButton
                className={sheet ? 'min-h-11 min-w-11' : phone ? 'min-w-11' : undefined}
                size="sm"
                icon={<X />}
                label="Close"
                shortcut={onCloseButton ? undefined : 'esc'}
                onClick={onCloseButton ?? onClose}
              />
            )}
          </div>
        </header>
      )}
      <FrameContext value={frame}>
        <DialogOver value={typeof title === 'string' ? title : under}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* Leave room inside the scroller for a first field's info button and focus ring. */}
            {flush ? children : <DialogBody className={title == null ? undefined : 'pt-2.5'}>{children}</DialogBody>}
            {footer != null && <DialogFooter>{footer}</DialogFooter>}
            {framed && footers === 0 && <DialogFooter own />}
          </div>
        </DialogOver>
      </FrameContext>
    </dialog>
  );
}

/** What scrolls. For a `flush` dialog whose content has a footer of its own, such as one form of several. */
export function DialogBody({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-4',
        props.tabIndex === -1 ? 'outline-none' : 'focus-visible:keyboard-cursor',
        className,
      )}
      {...props}
    />
  );
}

/** The same dialog's buttons, at the end. On phones, after Back, and hidden beside the keyboard. */
export function DialogFooter({
  className,
  own = false,
  children,
  ...props
}: ComponentProps<'footer'> & {
  /** The dialog's, as its content has none. */
  own?: boolean;
}) {
  const frame = useContext(FrameContext);
  const keyboard = useKeyboardOpen();
  const add = own ? undefined : frame?.addFooter;
  useLayoutEffect(() => add?.(), [add]);
  if (frame)
    return (
      <footer
        data-screen-bar
        className={cn(
          'flex shrink-0 items-end justify-between gap-2 border-t border-border bg-surface px-3 py-2',
          // Under the place, as a page's. The footer can be anywhere in the content.
          'sideways:fixed sideways:start-(--safe-left) sideways:bottom-(--safe-bottom) sideways:w-80 sideways:border-e',
          keyboard && 'hidden',
        )}
        {...props}
      >
        {frame.onBack && <BackButton to={frame.back} onClick={frame.onBack} />}
        <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2 *:min-h-11">{children}</div>
      </footer>
    );
  return (
    <footer
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3',
        className,
      )}
      {...props}
    >
      {children}
    </footer>
  );
}

export interface ConfirmDialogProps extends Pick<DialogProps, 'open' | 'onClose' | 'onKeyDown'> {
  /** Names the action, as `action` does: "Kill pane?". */
  title: string;
  /** What it leads to. */
  description: ReactNode;
  /** What it does: "Kill pane". */
  action: string;
  onConfirm: () => void;
  cancel?: string;
  /** For an action that destroys nothing. */
  harmless?: boolean;
  /** Its request runs. */
  loading?: boolean;
  /** Can't be confirmed yet. */
  disabled?: boolean;
  /** Can also be refused with a Close button and a press outside. */
  dismissible?: boolean;
  /** `KeyHint`s for the keys that do the same as its buttons, where there is room. */
  hints?: ReactNode;
  /** Below the description, such as an option. */
  children?: ReactNode;
}

/** Asks before an action. Focus starts on Cancel, so Enter is safe, and a press outside does nothing unless `dismissible`. */
export function ConfirmDialog({
  title,
  description,
  action,
  onConfirm,
  cancel = 'Cancel',
  harmless = false,
  loading = false,
  disabled = false,
  dismissible = false,
  hints,
  onClose,
  children,
  ...props
}: ConfirmDialogProps) {
  const refuse = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  const { open } = props;
  // It may ask something else while open, and Enter has to stay safe then.
  useLayoutEffect(() => {
    if (open) refuse.current?.focus({ preventScroll: true });
  }, [open, title]);
  return (
    <Dialog
      {...props}
      role="alertdialog"
      aria-describedby={descriptionId}
      size="S"
      closedBy={dismissible ? 'any' : 'closerequest'}
      onClose={onClose}
      title={title}
      initialFocus={refuse}
      footer={
        <>
          {hints != null && <div className="me-auto flex items-center gap-4.5 max-sm:hidden">{hints}</div>}
          <Button ref={refuse} onClick={onClose}>
            {cancel}
          </Button>
          <Button
            variant={harmless ? 'primary' : 'destructive'}
            loading={loading}
            disabled={disabled}
            onClick={onConfirm}
          >
            {action}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 wrap-anywhere">
        <div id={descriptionId}>{description}</div>
        {children}
      </div>
    </Dialog>
  );
}
