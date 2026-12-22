import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useToast } from '@astryxdesign/core/Toast';
import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { MAX_VISIBLE_TOASTS, dotVariant, dismissAllNotifications, subscribeNotifications } from '../lib/notifications';
import { notificationParts } from '../lib/notificationText';
import { windowAttended } from '../lib/windowAttention';
import { useStore } from '../state/store';
import { useToastPosition } from './ToastLayer';

function linkify(text: string, literal = false): ReactNode {
  return notificationParts(text, literal).map(({ text, url }, index) =>
    url ? (
      <Link key={index} href={url} target="_blank" className="break-all">
        {text}
      </Link>
    ) : (
      text
    ),
  );
}

/**
 * Astryx removes a dismissed toast once its row's collapse transition ends.
 * A dialog opening or closing meanwhile moves the toasts to another outlet,
 * which cancels the collapse or keeps it from starting, and the row would
 * stay for good, invisible. End it for Astryx then.
 */
async function finishExit(key: string) {
  const body = document.querySelector(`[data-btm-toast="${key}"]`);
  const row = body?.closest<HTMLElement>('[data-toast-id]');
  // An overwrite in place hands the row to its replacement: leave that be.
  const ours = () =>
    !!body?.isConnected && body.getAttribute('data-btm-toast') === key && !!row?.isConnected && row.contains(body);
  for (let tries = 0; row && ours() && tries < 30; tries++) {
    // Until React renders the row as exiting and its collapse starts.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const collapse = row
      .getAnimations()
      .find((a) => 'transitionProperty' in a && a.transitionProperty === 'grid-template-rows');
    if (collapse && (await collapse.finished.then(() => true).catch(() => false))) continue;
    if (ours())
      row.dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: 'grid-template-rows' }));
  }
}

let toastKeys = 0;

/** The toast viewport, which holds the toast rows. */
function toastViewport(): HTMLElement | null {
  return document.querySelector('[data-btm-toast]')?.closest('[data-toast-id]')?.parentElement ?? null;
}

// Where focus was before it entered the toasts, for Dismiss all to give it
// back: Astryx hands focus off only from a dismissed toast's own row.
let focusBefore: HTMLElement | null = null;

function noteFocusEntry(event: FocusEvent) {
  const viewport = toastViewport();
  const from = event.relatedTarget;
  if (!viewport || !(event.target instanceof Node) || !viewport.contains(event.target)) return;
  if (from instanceof Node && viewport.contains(from)) return;
  // Entered from nowhere (the body, another window): an older entry is stale.
  focusBefore = from instanceof HTMLElement ? from : null;
}

export function NotificationToasts() {
  const toast = useToast();
  // Toasts shown or queued past `maxVisible`, oldest first.
  const [count, setCount] = useState(0);
  useEffect(() => {
    document.addEventListener('focusin', noteFocusEntry);
    return () => document.removeEventListener('focusin', noteFocusEntry);
  }, []);
  useEffect(() => {
    // Astryx overwrites in place. Map.set keeps the same row order.
    const shown = new Map<
      string | number,
      { key: string; uniqueID: string; dismiss: () => void; discardable: boolean }
    >();
    return subscribeNotifications({
      dismiss: (id) => shown.get(id)?.dismiss(),
      dismissAll: () => {
        for (const row of shown.values()) row.dismiss();
      },
      show: ({ message, level, neutral, body, literalBody, paneId, taskId, persistent, id, action, hasOtherTrace }) => {
        const key = String(++toastKeys);
        const slot = id || toastKeys;
        // A repeat must surface even if its previous row is queued.
        // Preserve focus on visible rows and avoid moving the newest row.
        const previous = shown.get(slot);
        if (previous) {
          const visible = [...shown.values()].slice(-MAX_VISIBLE_TOASTS);
          if (!visible.includes(previous) || (!windowAttended() && previous !== visible[visible.length - 1]))
            previous.dismiss();
        }
        const uniqueID = shown.get(slot)?.uniqueID ?? `oodi-${key}`;
        const dismiss: () => void = toast({
          type: level === 'error' ? 'error' : 'info',
          ...(persistent && { isAutoHide: false }),
          uniqueID,
          onHide: () => {
            if (shown.get(slot)?.key === key) {
              shown.delete(slot);
              setCount(shown.size);
            }
            void finishExit(key);
          },
          body: (
            <VStack gap={1} data-btm-toast={key}>
              <HStack gap={2} align="start">
                {/* Center the dot on the first title line. */}
                <HStack align="center" className="h-lh shrink-0">
                  <StatusDot label={level} variant={dotVariant(level, neutral)} />
                </HStack>
                <Text weight="semibold">{linkify(message)}</Text>
              </HStack>
              {/* Agent reports can run long; the task or pane has the rest. */}
              {body && (
                <Text maxLines={6} className={literalBody ? 'whitespace-pre-wrap' : undefined}>
                  {linkify(body, literalBody)}
                </Text>
              )}
            </VStack>
          ),
          endContent: action ? (
            <Button label={action.label} variant="ghost" onClick={() => action.run(dismiss)} />
          ) : taskId != null ? (
            <Button
              label="View task"
              variant="ghost"
              onClick={() => {
                useStore.getState().navigateToTask(taskId, () => {
                  // A new notification may have replaced this one during confirmation.
                  if (shown.get(slot)?.key === key) dismiss();
                });
              }}
            />
          ) : paneId ? (
            <Button
              label="View pane"
              variant="ghost"
              onClick={() => {
                dismiss();
                useStore.getState().navigateToPane(paneId);
              }}
            />
          ) : undefined,
        });
        const discardable = !!hasOtherTrace && level !== 'error' && !persistent && !action;
        shown.set(slot, { key, uniqueID, dismiss, discardable });
        // Hidden rows would get a fresh timer when the visible ones expire.
        let hidden = shown.size - MAX_VISIBLE_TOASTS;
        for (const row of shown.values()) {
          if (hidden-- <= 0) break;
          if (row.discardable) row.dismiss();
        }
        setCount(shown.size);
      },
    });
  }, [toast]);
  return count >= 2 ? <DismissAll count={count} /> : null;
}

/**
 * Astryx has no control for all toasts, so this goes into its viewport,
 * which keeps it above modals and inside the safe area. At the stack's
 * anchored edge, it stays on screen however tall the stack grows.
 */
function DismissAll({ count }: { count: number }) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const position = useToastPosition();
  useLayoutEffect(() => {
    if (viewport?.isConnected) return;
    const found = toastViewport();
    if (found) {
      setViewport(found);
      return;
    }
    // Rows render after the toast is added.
    const frame = requestAnimationFrame(() => setViewport(toastViewport()));
    return () => cancelAnimationFrame(frame);
  }, [viewport, count]);
  if (!viewport) return null;
  return createPortal(
    // At the anchored edge: last in a bottom stack, first in a top one (stacked in reverse).
    <HStack
      justify="end"
      className={`order-1 ${position === 'topEnd' ? 'mb-2' : 'mt-2'} w-full max-w-[400px]`}
      data-btm-dismiss-all
    >
      {/* The secondary fill is a translucent tint; sit on the toasts' surface instead. */}
      <Button
        label={`Dismiss all (${count})`}
        className="pointer-events-auto border border-border bg-popover"
        size="sm"
        elevation="med"
        onClick={() => {
          // The button goes too: give focus back rather than drop it to the body.
          const inside = viewport.contains(document.activeElement);
          const back = focusBefore;
          dismissAllNotifications();
          if (inside && back?.isConnected) back.focus({ preventScroll: true });
        }}
      />
    </HStack>,
    viewport,
  );
}
