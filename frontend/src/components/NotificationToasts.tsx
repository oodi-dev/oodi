import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAnnounce, type AnnouncePoliteness } from '@astryxdesign/core/hooks';
import { Toast } from '@astryxdesign/core/Toast';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Bell } from 'lucide-react';
import { dialogSize } from '../lib/dialogSize';
import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import {
  type Notification,
  MAX_VISIBLE_TOASTS,
  dotVariant,
  dismissAllNotifications,
  subscribeNotifications,
} from '../lib/notifications';
import { notificationParts, plainNotification } from '../lib/notificationText';
import { windowAttended } from '../lib/windowAttention';
import { useStore } from '../state/store';
import { useToastLayer } from './ToastLayer';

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

type Row = Notification & { key: number };

// Reparenting the host does not put the portal under the dialog's React
// provider. The page announcer is inert there, so keep a channel in the modal.
function announceInDialog(dialog: HTMLDialogElement, text: string, urgency: AnnouncePoliteness) {
  let region = dialog.querySelector<HTMLElement>(`:scope > [data-toast-live="${urgency}"]`);
  if (!region) {
    region = document.createElement('div');
    region.className = 'sr-only';
    region.dataset.toastLive = urgency;
    region.setAttribute('aria-live', urgency);
    dialog.appendChild(region);
  }
  const channel = region;
  // Mount empty first. Separate additions keep simultaneous arrivals distinct.
  requestAnimationFrame(() => {
    const item = document.createElement('div');
    item.textContent = text;
    channel.appendChild(item);
    setTimeout(() => item.remove(), 2000);
  });
}

// The visible cards are always the tail. Browsing rotates the queue, so
// dismissing any card (including expiry) naturally reveals its predecessor.
function enqueue(rows: Row[], next: Row, visible: Set<number>, pinned: boolean, attended: boolean) {
  const previous = next.id ? rows.find((row) => row.id === next.id) : undefined;
  if (previous && visible.has(previous.key) && (pinned || attended)) {
    return rows.map((row) => (row === previous ? { ...next, key: previous.key } : row));
  }

  // Resume chronological order on arrival unless someone is interacting.
  const updated = rows.filter((row) => row !== previous);
  const first = pinned ? updated.findIndex((row) => visible.has(row.key)) : -1;
  updated.splice(first < 0 ? updated.length : first, 0, next);
  const chronological = (pinned ? updated.slice() : updated).sort((a, b) => a.key - b.key);
  const cutoff = chronological[chronological.length - MAX_VISIBLE_TOASTS]?.key ?? 0;
  // Only a matching unread alert or Needs you entry can stand in for a toast.
  return updated.filter(
    (row) =>
      row.key >= cutoff ||
      (pinned && visible.has(row.key)) ||
      !row.hasOtherTrace ||
      row.level === 'error' ||
      row.persistent ||
      row.action,
  );
}

export function NotificationToasts() {
  const [rows, setRows] = useState<Row[]>([]);
  const keepCard = useCallback(
    (key: number) =>
      setRows((rows) => {
        const next = rows.findIndex((row) => row.key === key) + 1;
        return next === 0 || next === rows.length ? rows : [...rows.slice(next), ...rows.slice(0, next)];
      }),
    [],
  );
  const { host, probe, capacity } = useToastLayer(rows, keepCard);
  const [review, setReview] = useState(false);
  const back = useRef<HTMLElement | null>(null);
  const focused = useRef<HTMLElement | null>(null);
  const serial = useRef(0);
  const announce = useAnnounce();

  const show = useEffectEvent((next: Row) => {
    const visible = capacity ? rows.slice(-capacity) : [];
    const mounted = new Set(visible.map((row) => row.key));
    const attended = windowAttended();
    const pinned =
      host.contains(document.activeElement) ||
      (attended &&
        matchMedia('(hover: hover)').matches &&
        !!host.querySelector('.astryx-toast:hover, [data-toast-controls]:hover'));
    setRows((rows) => enqueue(rows, next, mounted, pinned, attended));

    const text = [plainNotification(next.message), next.body && plainNotification(next.body, next.literalBody)]
      .filter(Boolean)
      .join(' ');
    const urgency = next.level === 'error' ? 'assertive' : 'polite';
    const dialog = host.closest('dialog');
    if (dialog) announceInDialog(dialog, text, urgency);
    else announce(text, urgency);
  });

  useEffect(() => {
    return subscribeNotifications({
      dismiss: (id) => setRows((rows) => rows.filter((row) => row.id !== id)),
      dismissAll: () => setRows([]),
      show: (notification) => show({ ...notification, key: ++serial.current }),
    });
  }, []);

  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !host.contains(event.target)) {
        focused.current = null;
        return;
      }
      if (!focused.current) back.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
      focused.current = event.target;
    };
    const jump = (event: KeyboardEvent) => {
      if (event.key !== 'F6' || host.contains(document.activeElement)) return;
      const newest = host.querySelector<HTMLElement>('[data-toast-id]:last-of-type button, [data-toast-summary]');
      if (!newest) return;
      event.preventDefault();
      event.stopPropagation();
      newest.focus();
    };
    document.addEventListener('focusin', onFocus);
    window.addEventListener('keydown', jump, true);
    return () => {
      document.removeEventListener('focusin', onFocus);
      window.removeEventListener('keydown', jump, true);
    };
  }, [host]);

  // A dismissal, repeat or smaller viewport can remove a focused control.
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    if (document.activeElement === document.body) {
      // Keep keyboard review in the stack on expansion. Never transfer a
      // pending Enter on Dismiss to another card's Dismiss.
      const target = focused.current.hasAttribute('data-toast-summary')
        ? host.querySelector<HTMLElement>('[data-btm-toast]')
        : null;
      (target ?? back.current)?.focus({ preventScroll: true });
    }
    if (!host.contains(document.activeElement)) focused.current = null;
  });

  useEffect(() => {
    if (!rows.length) setReview(false);
  }, [rows.length]);

  if (!rows.length) return null;
  const buttonStyle = 'pointer-events-auto border border-border bg-popover';
  const changeReview = (open: boolean) => {
    setReview(open);
    // The opener remounts only after the stack leaves the dialog.
    if (!open)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) host.querySelector<HTMLElement>('[data-toast-summary]')?.focus();
      });
  };
  const stack = (count: number) => {
    const split = Math.max(0, rows.length - count);
    const hidden = rows.slice(0, split);
    const errors = hidden.filter((row) => row.level === 'error').length;
    const errorCount = errors ? ` · ${errors} error${errors === 1 ? '' : 's'}` : '';
    return (
      <>
        {count === 0 ? (
          <Button
            data-toast-summary
            icon={<Bell />}
            size="sm"
            className={buttonStyle}
            label={`${rows.length}${errorCount}`}
            aria-label={`Review notifications (${rows.length})${errorCount}`}
            aria-haspopup="dialog"
            onClick={() => setReview(true)}
          />
        ) : (
          <div className="btm-toast-cards">
            {rows.slice(split).map((row) => (
              <NotificationCard
                key={row.key}
                row={row}
                measuring={capacity === 0}
                dismiss={() => setRows((rows) => rows.filter((item) => item !== row))}
                onNavigate={() => {
                  // A different pane or page owns focus after navigation.
                  setReview(false);
                  if (
                    row.taskId != null ||
                    !row.paneId ||
                    back.current?.closest<HTMLElement>('[data-pane-id]')?.dataset.paneId !== row.paneId
                  )
                    focused.current = null;
                }}
              />
            ))}
          </div>
        )}
        {rows.length > 1 && (
          <HStack data-toast-controls gap={2} wrap="wrap" hAlign="center" className="max-w-full shrink-0">
            {count > 0 && hidden.length > 0 && (
              <Button
                data-more-toasts
                label={`+${hidden.length} more${errorCount}`}
                size="sm"
                className={buttonStyle}
                elevation="med"
                onClick={() => setRows((rows) => [...rows.slice(-capacity), ...rows.slice(0, -capacity)])}
              />
            )}
            <span data-btm-dismiss-all>
              <Button
                label={`Dismiss all (${rows.length})`}
                className={buttonStyle}
                size="sm"
                elevation="med"
                onClick={dismissAllNotifications}
              />
            </span>
          </HStack>
        )}
      </>
    );
  };
  return (
    <>
      {createPortal(stack(capacity), host)}
      {capacity === 0 && createPortal(stack(1), probe)}
      {review && (
        <Dialog isOpen onOpenChange={changeReview} className="btm-toast-dialog" padding={2} {...dialogSize('S')}>
          <DialogHeader title="Notifications" onOpenChange={changeReview} />
        </Dialog>
      )}
    </>
  );
}

function NotificationCard({
  row,
  measuring,
  dismiss,
  onNavigate,
}: {
  row: Row;
  measuring: boolean;
  dismiss: () => void;
  onNavigate: () => void;
}) {
  const { key, level, persistent, message, neutral, body, literalBody, paneId, taskId, action } = row;
  // Re-arm Astryx's timer on replacement without remounting the focused card.
  const [timedRow, setTimedRow] = useState(row);
  useLayoutEffect(() => setTimedRow(row), [row]);
  return (
    <div data-toast-id={key}>
      <Toast
        type={level === 'error' ? 'error' : 'info'}
        isAutoHide={!measuring && timedRow === row && level !== 'error' && !persistent}
        autoHideDuration={5000}
        onDismiss={dismiss}
        body={
          <VStack gap={1} data-btm-toast={key} tabIndex={0} className="overflow-auto">
            <HStack gap={2} align="start">
              {/* Center the dot on the first title line. */}
              <HStack align="center" className="h-lh shrink-0">
                <StatusDot label={level} variant={dotVariant(level, neutral)} />
              </HStack>
              <Text weight="semibold">{linkify(message)}</Text>
            </HStack>

            {body && (
              <Text className={literalBody ? 'whitespace-pre-wrap' : undefined}>{linkify(body, literalBody)}</Text>
            )}
          </VStack>
        }
        endContent={
          action ? (
            <Button label={action.label} variant="ghost" onClick={() => action.run(dismiss)} />
          ) : taskId != null ? (
            <Button
              label="View task"
              variant="ghost"
              onClick={() => {
                useStore.getState().navigateToTask(taskId, () => {
                  onNavigate();
                  dismiss();
                });
              }}
            />
          ) : paneId ? (
            <Button
              label="View pane"
              variant="ghost"
              onClick={() => {
                onNavigate();
                dismiss();
                useStore.getState().navigateToPane(paneId);
              }}
            />
          ) : undefined
        }
      />
    </div>
  );
}
