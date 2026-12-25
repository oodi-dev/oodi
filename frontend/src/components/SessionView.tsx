import { useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { useEffect, useRef } from 'react';
import { PHONE_QUERY } from '../lib/touch';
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
  const allSessions = useStore((s) => s.allSessions);

  const decodedSessionName = sessionName ?? ''; // useParams already decodes the route segment
  const session = allSessions.find((s) => s.name === decodedSessionName);

  // Follow the server's name on rename. A killed session leaves the route.
  const shown = useRef(session);
  useEffect(() => {
    if (session) shown.current = session;
    else if (allSessions.length) {
      const renamed = shown.current?.name === decodedSessionName && allSessions.find((s) => s.id === shown.current?.id);
      navigate(renamed ? sessionPath(renamed) : '/', { replace: true });
    }
  }, [session, decodedSessionName, allSessions, navigate]);

  // On first mount with a windowName param, switch to that window if it isn't active.
  const initialWindowSwitchDone = useRef(false);
  useEffect(() => {
    if (initialWindowSwitchDone.current || !session || !windowName) {
      initialWindowSwitchDone.current = true;
      return;
    }
    initialWindowSwitchDone.current = true;
    const decoded = windowName;
    const winIdx = session.windows.findIndex((w) => w.name === decoded);
    if (winIdx >= 0 && winIdx !== session.active_window) {
      send({ type: 'switch_window', session_id: session.id, index: winIdx });
    }
  }, [session, windowName, send]);

  // On a phone, Back between two windows of a session shows the other one.
  const phone = useMediaQuery(PHONE_QUERY);
  const traversed = useNavigationType() === 'POP';
  const { key } = useLocation();
  const entry = useRef(key);
  useEffect(() => {
    if (entry.current === key) return;
    entry.current = key;
    if (!phone || !traversed || !session) return;
    const index = session.windows.findIndex((win) => win.name === windowName);
    if (index >= 0 && index !== session.active_window) {
      send({ type: 'switch_window', session_id: session.id, index });
    }
  }, [key, phone, traversed, session, windowName, send]);

  // Keep the URL in sync with the active window (rename, switch, etc.)
  const activeWindowName = session?.windows[session?.active_window]?.name ?? null;
  useEffect(() => {
    if (!session || !activeWindowName) return;
    const target = `/s/${encodeURIComponent(session.name)}/w/${encodeURIComponent(activeWindowName)}`;
    if (window.location.pathname !== target) {
      navigate(target, { replace: true });
    }
  }, [session?.active_window, activeWindowName, session?.name, navigate]);

  // Renders nothing: the terminal grid (SessionPool), StatusBar and Overlay are
  // owned by AppInner so they persist across session switches. SessionView is an
  // effects-only route component.
  return null;
}
