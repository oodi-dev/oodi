import { useNavigate, useParams } from 'react-router-dom';
import { useCallback, useEffect, useRef } from 'react';
import { PHONE_QUERY } from '../lib/touch';
import { usePlaceEntry } from '../hooks/useLevel';
import { placeNow } from '../lib/steps';
import { sessionPath } from '../lib/views';
import { useMediaQuery } from '../ui/useMediaQuery';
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
 * component (not SessionPool, which never remounts) so e.g. initialWindowSwitch
 * fires once per route entry.
 */
export function SessionView({ send }: Props) {
  const { sessionName, windowName } = useParams<{
    sessionName: string;
    windowName: string;
  }>();
  const navigate = useNavigate();
  const { key, type } = usePlaceEntry();
  /** Changes this place's address, unless the browser has left it and the page is only about to. */
  const correct = useCallback(
    (to: string) => {
      if (placeNow() === key) navigate(to, { replace: true });
    },
    [key, navigate],
  );
  const allSessions = useStore((s) => s.allSessions);

  const decodedSessionName = sessionName ?? ''; // useParams already decodes the route segment
  const named = allSessions.find((s) => s.name === decodedSessionName);
  /** The session as the address named it last. */
  const shown = useRef(named);
  // Under its new name after a rename, until the address has it too.
  const session =
    named ?? allSessions.find((s) => s.id === shown.current?.id && shown.current.name === decodedSessionName);

  // A killed session leaves the route.
  useEffect(() => {
    if (named) shown.current = named;
    else if (!session && allSessions.length) correct('/');
  }, [named, session, allSessions, correct]);

  // While reconnecting, such as on a phone just unlocked, nothing can be sent.
  const connected = useStore((s) => s.controlConnectionState === 'connected');
  // The window the address asked for, and the one shown until the server has switched.
  const wanted = useRef<{ id: string; from: string } | null>(null);
  const show = useCallback(
    (name: string) => {
      const index = session?.windows.findIndex((win) => win.name === name) ?? -1;
      if (!session || index < 0) return;
      wanted.current = null;
      // Another client can have switched since the connection was lost, so the address still counts then.
      if (connected && index === session.active_window) return;
      wanted.current = { id: session.windows[index].id, from: session.windows[session.active_window]?.id };
      if (connected) send({ type: 'switch_window', session_id: session.id, index });
    },
    [session, send, connected],
  );
  useEffect(() => {
    const name = connected && session?.windows.find((win) => win.id === wanted.current?.id)?.name;
    if (name) show(name);
    // Once it is connected, not on each change until the server has switched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  // On first mount with a windowName param, switch to that window if it isn't active.
  const initialWindowSwitchDone = useRef(false);
  useEffect(() => {
    if (initialWindowSwitchDone.current || !session || !windowName) {
      initialWindowSwitchDone.current = true;
      return;
    }
    initialWindowSwitchDone.current = true;
    show(windowName);
  }, [session, windowName, show]);

  // On a phone, Back between two windows of a session shows the other one.
  const phone = useMediaQuery(PHONE_QUERY);
  const entry = useRef(key);
  useEffect(() => {
    if (entry.current === key) return;
    entry.current = key;
    if (phone && type === 'POP' && windowName) show(windowName);
  }, [key, phone, type, windowName, show]);

  // Keep the URL in sync with the active window (rename, switch, etc.)
  const active = session?.windows[session.active_window];
  const windowIds = session?.windows.map((win) => win.id).join();
  const lastWindow = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!session || !active) return;
    const wait = wanted.current;
    const waits = !!wait && wait.id !== active.id;
    // Until the server has switched, the address changes only if a rename left it without a window.
    const next = waits && wait.from === active.id && session.windows.find((win) => win.id === wait.id);
    if (next && named && session.windows.some((win) => win.name === windowName)) return;
    if (!next && (waits || connected)) wanted.current = null;
    const shows = next || active;
    const target = sessionPath(session, shows);
    // A renamed window keeps what else its address says.
    const search = !windowName || next || lastWindow.current === active.id ? window.location.search : '';
    lastWindow.current = shows.id;
    if (window.location.pathname !== target) correct(target + search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, active?.name, windowIds, session?.name, correct]);

  // Renders nothing: the terminal grid (SessionPool), StatusBar and Overlay are
  // owned by AppInner so they persist across session switches. SessionView is an
  // effects-only route component.
  return null;
}
