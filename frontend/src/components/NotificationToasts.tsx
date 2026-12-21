import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Toast } from '@astryxdesign/core/Toast';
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
import { notificationParts } from '../lib/notificationText';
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

export function NotificationToasts() {
  const [rows, setRows] = useState<Row[]>([]);
  const { host, capacity } = useToastLayer();
  // Browsing doesn't change which alerts are oldest or replace a pending action.
  const [last, setLast] = useState<number>();
  const end = last ? rows.findIndex((row) => row.key === last) + 1 : 0;
  const ordered = end ? [...rows.slice(end), ...rows.slice(0, end)] : rows;
  const visible = ordered.slice(-capacity);
  const hidden = ordered.slice(0, -capacity);
  const errors = hidden.filter((row) => row.level === 'error').length;
  const back = useRef<HTMLElement | null>(null);
  const focused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let serial = 0;
    return subscribeNotifications({
      dismiss: (id) => setRows((rows) => rows.filter((row) => row.id !== id)),
      dismissAll: () => {
        setLast(undefined);
        setRows([]);
      },
      show: (notification) => {
        if (!focused.current) setLast(undefined);
        const next = { ...notification, key: ++serial };
        setRows((rows) => {
          const updated = notification.id ? rows.filter((row) => row.id !== notification.id) : rows.slice();
          updated.push(next);
          // Only a matching unread alert or Needs you entry can stand in for a toast.
          return updated.filter(
            (row, i) =>
              i >= updated.length - MAX_VISIBLE_TOASTS ||
              !row.hasOtherTrace ||
              row.level === 'error' ||
              row.persistent ||
              row.action,
          );
        });
      },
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
      const newest = host.querySelector<HTMLElement>('[data-toast-id]:last-of-type button');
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
    const next = host.querySelector<HTMLElement>('[data-toast-id] button') ?? back.current;
    if (document.activeElement === document.body) next?.focus({ preventScroll: true });
    if (!host.contains(document.activeElement)) focused.current = null;
  });

  if (!rows.length) return null;
  const buttonStyle = 'pointer-events-auto border border-border bg-popover';
  return createPortal(
    <>
      <div className="btm-toast-cards" aria-live="polite">
        {visible.map((row) => (
          <NotificationCard
            key={row.key}
            row={row}
            dismiss={() => setRows((rows) => rows.filter((item) => item !== row))}
          />
        ))}
      </div>
      {rows.length > 1 && (
        <HStack data-toast-controls gap={2} wrap="wrap" hAlign="center" className="max-w-full shrink-0">
          {hidden.length > 0 && (
            <Button
              data-more-toasts
              label={`+${hidden.length} more${errors ? ` · ${errors} error${errors === 1 ? '' : 's'}` : ''}`}
              size="sm"
              className={buttonStyle}
              elevation="med"
              onClick={() => setLast(hidden[hidden.length - 1].key)}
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
    </>,
    host,
  );
}

function NotificationCard({ row, dismiss }: { row: Row; dismiss: () => void }) {
  const { key, level, persistent, message, neutral, body, literalBody, paneId, taskId, action } = row;
  return (
    <div data-toast-id={key}>
      <Toast
        type={level === 'error' ? 'error' : 'info'}
        isAutoHide={level !== 'error' && !persistent}
        autoHideDuration={5000}
        onDismiss={dismiss}
        body={
          <VStack
            gap={1}
            data-btm-toast={key}
            role={level === 'error' ? 'alert' : undefined}
            tabIndex={0}
            className="overflow-auto"
          >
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
                dismiss();
                useStore.getState().navigateToTask(taskId);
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
          ) : undefined
        }
      />
    </div>
  );
}
