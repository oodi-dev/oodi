import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useCallback, useEffect, useRef } from 'react';
import { usePlaceEntry } from '../hooks/useLevel';
import { correctAddress, placeNow } from '../lib/steps';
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

  // A killed session leaves the route.
  useEffect(() => {
    if (!session && allSessions.length) correct('/');
  }, [session, allSessions, correct]);

  // While reconnecting, such as on a phone just unlocked, nothing can be sent.
  const connected = useStore((s) => s.controlConnectionState === 'connected');
  // Earlier switches on the same socket can still arrive before the one we want.
  const wanted = useRef<{ id: string; from: string; via: string[] } | null>(null);
  const sessionId = session?.id;
  useEffect(() => {
    // Observe each selection even if React batches several broadcasts into one render.
    return useStore.subscribe((state, previous) => {
      const wait = wanted.current;
      if (!wait || state.allSessions === previous.allSessions || state.controlConnectionState !== 'connected') return;
      const current = state.allSessions.find((s) => s.id === sessionId);
      const active = current?.windows[current.active_window]?.id;
      if (active && active === wait.via[0]) {
        wait.from = active;
        wait.via.shift();
      } else if (active !== wait.from || wait.via.some((id) => !current?.windows.some((win) => win.id === id))) {
        // The switch completed, another selection won, or a window we were waiting for disappeared.
        wanted.current = null;
      }
    });
  }, [sessionId]);
  const show = useCallback(
    (name: string, switchSentTo?: string) => {
      const index = session?.windows.findIndex((win) => win.name === name) ?? -1;
      if (!session || index < 0) {
        wanted.current = null;
        return;
      }
      const id = session.windows[index].id;
      const from = session.windows[session.active_window]?.id;
      const pending = connected ? wanted.current : null;
      if (pending?.id === id) return;
      const via = pending && session.windows.some((win) => win.id === pending.id) ? [...pending.via, pending.id] : [];
      // Another client can have switched since the connection was lost, so the address still counts then.
      if (connected && !via.length && id === from) {
        wanted.current = null;
        return;
      }
      wanted.current = { id, from, via };
      if (connected && id !== switchSentTo) send({ type: 'switch_window', session_id: session.id, index });
    },
    [session, send, connected],
  );
  useEffect(() => {
    const name = connected && session?.windows.find((win) => win.id === wanted.current?.id)?.name;
    if (name) {
      wanted.current = null;
      show(name);
    }
    // Once it is connected, not on each change until the server has switched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  // Back and Forward can change windows without remounting. Only the original push
  // from openPlace already sent its switch and just needs to wait for the broadcast.
  const { state } = useLocation();
  const switchSentTo = type === 'PUSH' ? state?.switchSentTo : undefined;
  const entry = useRef<string | null>(null);
  useEffect(() => {
    if (entry.current === key || placeNow() !== key) return;
    const first = entry.current === null;
    entry.current = key;
    if (windowName && (first || type === 'POP' || switchSentTo)) show(windowName, switchSentTo);
    else if (type !== 'REPLACE') wanted.current = null;
  }, [key, type, windowName, switchSentTo, show]);

  // Keep the URL in sync with the active window (rename, switch, etc.)
  const active = session?.windows[session.active_window];
  const windowIds = session?.windows.map((win) => win.id).join();
  const lastWindow = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!session || !active) return;
    const wait = wanted.current;
    const waits = !!wait && (wait.id !== active.id || wait.via.length > 0);
    // Until the server has switched, the address changes only if a rename left it without a window.
    const next = waits && wait.from === active.id && session.windows.find((win) => win.id === wait.id);
    if (next && session.name === decodedSessionName && session.windows.some((win) => win.name === windowName)) return;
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
