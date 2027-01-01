import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { PopupSummary } from '../generated/protocol';
import type { ClientMessage } from '../protocol/messages';
import { TerminalViewport } from './TerminalViewport';
import { usePaneTerminal } from '../hooks/usePaneTerminal';
import { recentWindowsCover, useStore } from '../state/store';
import { STARTUP_THEME } from '../state/startupTheme';
import { CONNECTION_STATE_LABEL } from '../lib/connectionState';
import { PHONE_QUERY, TOUCH_QUERY } from '../lib/touch';
import { useTerminalOptions } from './TerminalPane';
import { MobileKeyBar } from './MobileKeyBar';
import { PhoneKeys } from './phone/PhoneBar';
import { TypeButton } from './phone/PhoneWindow';
import { DoneButton } from '../ui/Screen';
import { PaneSearch } from './PaneSearch';
import { PaneWidget } from './PaneWidget';
import { ScrollPosition } from './ScrollPosition';
import { useControlReconnect } from '../hooks/useControlReconnect';
import { IconButton } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Divider } from '../ui/Divider';
import { isKeyboardOpen, useKeyboardOpen } from '../ui/keyboard';
import { LoadingText } from '../ui/LoadingText';
import { ScreenBar } from '../ui/Screen';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';

interface Props {
  popup: PopupSummary;
  sessionId: string;
  send: (msg: ClientMessage) => void;
}

/** Whether a modal surface, which a popup opened now would cover, is open. */
function useOtherModalOpen() {
  return useStore((s) => !!s.overlay || s.settingsOpen || s.goToOpen || s.fileBrowserOpen || recentWindowsCover(s));
}

/**
 * An `oodi popup` program over its pane's window, sized like the file browser.
 * It closes when the program exits; Esc and backdrop clicks go to the program.
 * It waits for a modal surface open before it to close, so it doesn't take
 * the keyboard from one in use.
 */
export function PopupDialog(props: Props) {
  const otherModalOpen = useOtherModalOpen();
  const [ready, setReady] = useState(!otherModalOpen);
  useEffect(() => {
    if (!otherModalOpen) setReady(true);
  }, [otherModalOpen]);
  return ready ? <OpenPopupDialog {...props} /> : null;
}

function OpenPopupDialog({ popup, sessionId, send }: Props) {
  const touch = useMediaQuery(TOUCH_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  const keyboard = useKeyboardOpen();
  const config = useStore((s) => s.config);
  const termOptions = useTerminalOptions(config);
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef(true);
  const recentWindowsCovered = useStore(recentWindowsCover);
  const terminal = usePaneTerminal({
    containerRef,
    paneId: popup.id,
    termOptions,
    visibleRef,
  });
  const { term, connection, connectionError, initialReplayRendered } = terminal;

  // By value: every `popups` broadcast brings new objects, and rerunning
  // would close this popup's search.
  const { id, pane_id: paneId, title } = popup;
  useEffect(() => {
    const store = useStore.getState();
    store.setPopupShown({ id, pane_id: paneId, title });
    // A pane's search would be hidden under the popup, yet own the keyboard.
    if (store.searchPaneId !== null && store.searchPaneId !== id) store.setSearchPaneId(null);
    return () => {
      const store = useStore.getState();
      if (store.popupShown?.id === id) store.setPopupShown(null);
      if (store.searchPaneId === id) store.setSearchPaneId(null);
    };
  }, [id, paneId, title]);

  useEffect(() => {
    term?.setTheme(config?.theme ?? STARTUP_THEME);
  }, [config?.theme, term]);

  // Until the replay shows, the dialog itself has the focus, so keys go nowhere.
  // Focus the program then, and again when a dialog over it closes.
  const otherModalOpen = useOtherModalOpen();
  // The connection banner, during an upgrade.
  const disconnected = useControlReconnect().blocking;
  const coveredByAnother = otherModalOpen || disconnected;
  // `oodi pick`, `confirm`, and `input` run in the popup, and search, show over it.
  const searchOpen = useStore((s) => s.searchPaneId === popup.id);
  const widget = useStore((s) => s.widgets.find((widget) => widget.pane_id === popup.id));
  const widgetId = widget?.id ?? null;
  useEffect(() => {
    // A phone's keyboard opens only for Type or a tap. An open one follows.
    if (phone && !widgetId && !isKeyboardOpen()) return;
    if (term && initialReplayRendered && !coveredByAnother && !searchOpen) term.focus();
  }, [term, initialReplayRendered, coveredByAnother, searchOpen, widgetId, phone]);

  const background = config?.theme?.background ?? STARTUP_THEME.background;
  // Modal, it would make the recent windows view inert; closed, its terminal stays.
  return (
    <Dialog
      open={!recentWindowsCovered}
      keepMounted
      onClose={() => {}}
      closedBy="none"
      size="XL"
      flush
      aria-label={popup.title}
    >
      <div className="flex min-h-0 flex-1 flex-col" data-popup={popup.id}>
        <div className="flex min-w-0 flex-none items-center gap-3 px-3 py-1.5">
          <Text variant="supporting" color="primary" mono lines={1} className="flex-1">
            {popup.title}
          </Text>
          {connection !== 'connected' && (
            <LoadingText loading={!connectionError}>
              {connectionError ?? CONNECTION_STATE_LABEL[connection]}
            </LoadingText>
          )}
          {term && initialReplayRendered && <ScrollPosition term={term} />}
          {phone && keyboard && <DoneButton />}
          <IconButton
            label="Close popup"
            icon={<X />}
            size="sm"
            className={phone ? 'min-h-11 min-w-11' : undefined}
            onClick={() => send({ type: 'close_popup', id: popup.id })}
          />
        </div>
        <Divider />
        <div className="relative min-h-0 flex-1" style={{ background }}>
          <TerminalViewport containerRef={containerRef} terminal={terminal} />
          {widget && term && initialReplayRendered && (
            <PaneWidget key={widget.id} id={widget.id} kind={widget.kind} term={term} shown send={send} />
          )}
          {searchOpen && term && (
            <PaneSearch
              term={term}
              theme={config?.theme ?? null}
              onClose={() => useStore.getState().setSearchPaneId(null)}
            />
          )}
        </div>
        {/* The dialog is modal, so the app's key bar can't be reached under it. */}
        {touch && !phone && <MobileKeyBar sessionId={sessionId} send={send} />}
        {phone && (
          <div className="shrink-0">
            <Divider />
            {keyboard ? (
              <PhoneKeys />
            ) : (
              <ScreenBar>
                <TypeButton terminalId={popup.id} />
              </ScreenBar>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
