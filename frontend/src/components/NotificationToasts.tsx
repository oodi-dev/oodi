import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  type Notification,
  RECENT_TOASTS,
  levelShape,
  dismissAllNotifications,
  subscribeNotifications,
} from '../lib/notifications';
import { notificationParts, plainNotification } from '../lib/notificationText';
import { windowAttended } from '../lib/windowAttention';
import { useStore } from '../state/store';
import { Button } from '../ui/Button';
import { Link } from '../ui/Link';
import { Toast } from '../ui/Toast';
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

/** How long a toast stays, in ms. */
const DURATION = 5000;

type Row = Notification & { key: number };

/** Announces it in the page, or in the modal dialog that makes the page inert. */
function announce(where: HTMLElement, text: string, urgency: 'polite' | 'assertive') {
  let region = where.querySelector<HTMLElement>(`:scope > [data-toast-live="${urgency}"]`);
  if (!region) {
    region = document.createElement('div');
    region.className = 'sr-only';
    region.dataset.toastLive = urgency;
    region.setAttribute('aria-live', urgency);
    where.appendChild(region);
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
  const cutoff = chronological[chronological.length - RECENT_TOASTS]?.key ?? 0;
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
  const { host, capacity } = useToastLayer(rows);
  const back = useRef<HTMLElement | null>(null);
  const focused = useRef<HTMLElement | null>(null);
  const serial = useRef(0);

  const show = useEffectEvent((next: Row) => {
    const visible = rows.slice(-capacity);
    const mounted = new Set(visible.map((row) => row.key));
    const attended = windowAttended();
    const pinned =
      host.contains(document.activeElement) ||
      (attended &&
        matchMedia('(hover: hover)').matches &&
        !!host.querySelector('[data-toast-id]:hover, [data-toast-controls]:hover'));
    setRows((rows) => enqueue(rows, next, mounted, pinned, attended));

    const text = [plainNotification(next.message), next.body && plainNotification(next.body, next.literalBody)]
      .filter(Boolean)
      .join(' ');
    const urgency = next.level === 'error' ? 'assertive' : 'polite';
    announce(host.closest('dialog') ?? document.body, text, urgency);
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
      const newest = host.querySelector<HTMLElement>('[data-toast-id] button');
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
      // Never transfer a pending Enter on Dismiss to another card's Dismiss.
      back.current?.focus({ preventScroll: true });
    }
    if (!host.contains(document.activeElement)) focused.current = null;
  });

  if (!rows.length) return null;
  const split = Math.max(0, rows.length - capacity);
  const hidden = rows.slice(0, split);
  const errors = hidden.filter((row) => row.level === 'error').length;
  const errorCount = errors ? ` · ${errors} error${errors === 1 ? '' : 's'}` : '';
  return createPortal(
    <>
      <div className="btm-toast-cards">
        {/* Newest on top. One arriving behind a card in use goes below it, so that card stays put. */}
        {rows
          .slice(split)
          .reverse()
          .map((row) => (
            <NotificationCard
              key={row.key}
              row={row}
              dismiss={() => setRows((rows) => rows.filter((item) => item !== row))}
              onNavigate={() => {
                // A different pane or page owns focus after navigation.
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
      {rows.length > 1 && (
        <div data-toast-controls className="flex max-w-full shrink-0 flex-wrap justify-end gap-2">
          {hidden.length > 0 && (
            <Button
              data-more-toasts
              variant="floating"
              size="sm"
              className="pointer-events-auto"
              onClick={() => setRows((rows) => [...rows.slice(-capacity), ...rows.slice(0, -capacity)])}
            >
              {`+${hidden.length} more${errorCount}`}
            </Button>
          )}
          <Button
            data-btm-dismiss-all
            variant="floating"
            size="sm"
            className="pointer-events-auto"
            onClick={dismissAllNotifications}
          >
            {`Dismiss all (${rows.length})`}
          </Button>
        </div>
      )}
    </>,
    host,
  );
}

function NotificationCard({ row, dismiss, onNavigate }: { row: Row; dismiss: () => void; onNavigate: () => void }) {
  const { key, level, persistent, message, neutral, body, literalBody, paneId, taskId, action } = row;
  const view = (label: string, onClick: () => void) => (
    <Button size="sm" variant="ghost" onClick={onClick}>
      {label}
    </Button>
  );
  return (
    <Toast
      data-toast-id={key}
      className="pointer-events-auto"
      shape={levelShape(level, neutral)}
      level={level}
      title={linkify(message)}
      duration={level === 'error' || persistent ? undefined : DURATION}
      // A replacement has its own time.
      timer={row}
      onDismiss={dismiss}
      action={
        action
          ? view(action.label, () => action.run(dismiss))
          : taskId != null
            ? view('View task', () =>
                useStore.getState().navigateToTask(taskId, () => {
                  onNavigate();
                  dismiss();
                }),
              )
            : paneId
              ? view('View pane', () =>
                  useStore.getState().showPane(paneId, () => {
                    onNavigate();
                    dismiss();
                  }),
                )
              : undefined
      }
    >
      {body && <span className={literalBody ? 'whitespace-pre-wrap' : undefined}>{linkify(body, literalBody)}</span>}
    </Toast>
  );
}
