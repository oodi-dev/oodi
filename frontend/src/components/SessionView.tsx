import { useNavigate, useParams } from 'react-router-dom';
import { useCallback, useEffect, useRef } from 'react';
import { usePlaceEntry } from '../hooks/useLevel';
import { correctAddress, leavePlace, placeNow, steps } from '../lib/steps';
import { isPhone } from '../lib/touch';
import { sessionNamed, sessionPath } from '../lib/views';
import { useStore } from '../state/store';
import { ClientMessage } from '../protocol/messages';

interface Props {
  send: (msg: ClientMessage) => void;
}

/**
 * The route component for /s/:sessionName[/w/:windowName]. It renders no
 * terminals: the keep-alive pool lives in SessionPool (mounted above the router
 * so it survives navigation), and StatusBar/Overlay are single instances in
 * AppInner. SessionView exists purely for its route-driven effects — keeping the
 * URL in sync with the active window, switching to the URL's window on entry,
 * leaving the route if the session was killed. Key bindings are AppInner's, so they also
 * work on the pages. These must stay in the route-mounted
 * component (not SessionPool, which never remounts).
 */
export function SessionView({ send }: Props) {
  const { sessionName, windowName } = useParams<{
    sessionName: string;
    windowName: string;
  }>();
  const navigate = useNavigate();
  const { key, type } = usePlaceEntry();
  /** Changes this place's address, unless the browser has left it and the page is only about to. */
  const correct = useCallback((to: string) => correctAddress(navigate, key, to), [key, navigate]);
  const allSessions = useStore((s) => s.allSessions);

  const decodedSessionName = sessionName ?? ''; // useParams already decodes the route segment
  const session = sessionNamed(allSessions, decodedSessionName);

  // Exiting the last shell creates a new session that can reuse the same name.
  const shown = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    if (!allSessions.length) return;
    if (session && shown.current?.key !== key) shown.current = { key, id: session.id };
    if (session && (shown.current?.id === session.id || !isPhone())) return;
    if (isPhone()) steps.after(() => placeNow() === key && leavePlace(navigate, '/'));
    else correct('/');
  }, [session, allSessions, correct, key, navigate]);

  // While reconnecting, such as on a phone just unlocked, nothing can be sent.
  const connected = useStore((s) => s.controlConnectionState === 'connected');
  const pending = useStore((s) => session && s.pendingWindowSwitches.get(session.id)?.windowId);
  const wanted = useRef<string | undefined>(undefined);
  const entry = useRef<string | null>(null);
  const wasConnected = useRef(connected);
  useEffect(() => {
    const reconnected = connected && !wasConnected.current;
    wasConnected.current = connected;
    if (!session || placeNow() !== key) return;
    const first = entry.current === null;
    if (entry.current !== key) {
      entry.current = key;
      if (!first && type === 'REPLACE' && !pending) return;
      wanted.current = session.windows.find((win) => win.name === windowName)?.id;
      // Direct opens send the switch before navigating.
      if (!first && type !== 'POP') return;
    } else if (!reconnected) return;

    // Back may undo an earlier command while the snapshot still shows the destination.
    const id = wanted.current;
    if (!connected || !id || id === (pending ?? session.windows[session.active_window]?.id)) return;
    const index = session.windows.findIndex((win) => win.id === id);
    if (index >= 0) send({ type: 'switch_window', session_id: session.id, index });
  }, [key, type, session, windowName, connected, pending, send]);

  // Keep the URL in sync with the active window (rename, switch, etc.)
  const active = session?.windows[session.active_window];
  const windowIds = session?.windows.map((win) => win.id).join();
  const lastWindow = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!session || !active) return;
    // A switch sent in the effect above is already in the store.
    const sent = useStore.getState().pendingWindowSwitches.get(session.id);
    const waiting = wanted.current && (!connected || sent?.windowId === wanted.current);
    const next = waiting && session.windows.find((win) => win.id === wanted.current);
    if (!next) wanted.current = undefined;
    const shows = next || active;
    const target = sessionPath(session, shows);
    // A renamed window keeps what else its address says.
    const search = !windowName || next || lastWindow.current === active.id ? window.location.search : '';
    lastWindow.current = shows.id;
    if (window.location.pathname !== target) correct(target + search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, active?.name, windowIds, session?.name, connected, pending, correct]);

  // Renders nothing: the terminal grid (SessionPool), StatusBar and Overlay are
  // owned by AppInner so they persist across session switches. SessionView is an
  // effects-only route component.
  return null;
}
