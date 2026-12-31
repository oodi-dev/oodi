import { useEffect, useRef, useCallback } from 'react';
import { useStore } from '../state/store';
import { followRenames, taskPath } from '../lib/views';
import { applyWorkspaces } from '../lib/workspaces';
import { applyTasks, taskGroup, waitsOnUser } from '../lib/tasks';
import { ClientMessage, ControlRequest, NotificationLevel, ServerMessage } from '../protocol/messages';
import type { PaneAlert, PaneSnapshot, SandboxHealth, SessionSnapshot, TaskView as Task } from '../generated/protocol';
import { windowAttended } from '../lib/windowAttention';
import { needsPasskey } from '../components/AuthGate';
import { openInEditor } from '../lib/openInEditor';
import { isPhone } from '../lib/touch';
import { revealInEditor } from '../lib/nativeEditor/reveal';
import { vscodeRequestEditor } from '../lib/vscodeFallback';
import { plainNotification } from '../lib/notificationText';
import { atLeast, dismissNotification } from '../lib/notifications';
import { capitalize } from '../lib/actionLabel';
import { DISPLAY_PREFIX } from '../state/displayPreferences';
import { SYSTEM_LIGHT_QUERY, systemColorMode } from '../state/startupTheme';
import { openOutputSocket, receiveOutput } from '../lib/socketOutput';
import { onWake, PING, resuming, watchSocket } from '../lib/liveness';
import { commandNotSent, type ControlOutage, UNANSWERED } from '../lib/connectionState';

const BROWSER_MODES = { files: 'Files are', git: 'Git is' };
/** Instead of what phones don't have. The toast offers its pane. */
const onComputer = (what: string, paneId: string) =>
  useStore.getState().showToast(`${what} on a computer`, 'info', { id: `computer:${paneId}`, paneId });

let nextRequestId = 0;
// Callers awaiting a command's result, by request id.
const pendingRequests = new Map<string, { resolve: (error: string | null) => void; inlineError: boolean }>();
const notSent = () => commandNotSent(useStore.getState().controlOutage);
const RECONNECT_GRACE_MS = 3000;
const RETRY_GUARD_MS = 5000;
let osNotificationsOffered = false;

// Shown toasts of panes and tasks that need the user, dismissed once they
// don't, whichever client dealt with them. By pane: whether its agent was
// working when last seen, its task, and the unread alert the toast is for.
const paneToasts = new Map<string, { working: boolean; taskId?: number; alert: PaneAlert | null }>();
// Task toasts that go once the task stops waiting: by task, whether for its
// attention or for its pull request being ready to merge.
const taskToasts = new Map<number, 'attention' | 'ready'>();
const paneToastId = (paneId: string) => `pane-${paneId}`;
const taskToastId = (taskId: number) => `task-${taskId}`;

function findPane(sessions: SessionSnapshot[], paneId: string): PaneSnapshot | undefined {
  for (const session of sessions)
    for (const window of session.windows) {
      const pane = window.panes.find((p) => p.id === paneId);
      if (pane) return pane;
    }
  return undefined;
}

// A page can unmount SessionView before a switch arrives. The reply follows
// its broadcasts, and only the latest switch can finish the wait.
function trackWindowSwitch(requestId: string, sessionId: string, index: number) {
  const { allSessions, pendingWindowSwitches } = useStore.getState();
  const windowId = allSessions.find((s) => s.id === sessionId)?.windows[index]?.id;
  if (!windowId) return;
  const pending = { windowId };
  useStore.setState({ pendingWindowSwitches: new Map(pendingWindowSwitches).set(sessionId, pending) });
  pendingRequests.set(requestId, {
    inlineError: false,
    resolve: () => {
      const current = useStore.getState().pendingWindowSwitches;
      if (current.get(sessionId) !== pending) return;
      const next = new Map(current);
      next.delete(sessionId);
      useStore.setState({ pendingWindowSwitches: next });
    },
  });
}

const sameAlert = (a: PaneAlert | null, b: PaneAlert | null) =>
  a?.neutral === b?.neutral && a?.level === b?.level && a?.title === b?.title && a?.body === b?.body;

/**
 * Dismisses pane toasts once the pane is gone, acknowledged, or working again.
 * After a reconnect (`resync`), also those whose alert was replaced meanwhile:
 * it was acknowledged while this client missed it. Live, a new alert's state
 * comes just before its notification, which replaces the toast.
 */
function clearPaneToasts(sessions: SessionSnapshot[], resync: boolean) {
  for (const [paneId, seen] of paneToasts) {
    const pane = findPane(sessions, paneId);
    const working = pane?.agent_status.state === 'working';
    if (
      !pane ||
      pane.unread == null ||
      (working && !seen.working) ||
      (resync && seen.alert && !sameAlert(pane.unread, seen.alert))
    ) {
      paneToasts.delete(paneId);
      dismissNotification(paneToastId(paneId));
    } else seen.working = working;
  }
}

/** Dismisses task toasts once the task no longer needs the user. */
function clearTaskToasts(tasks: Task[]) {
  const attention = new Set(tasks.filter((task) => task.attention != null).map((task) => task.id));
  const ready = new Set(tasks.filter((task) => ['ready', 'accept'].includes(taskGroup(task))).map((task) => task.id));
  for (const [taskId, kind] of taskToasts)
    if (!(kind === 'ready' ? ready : attention).has(taskId)) {
      taskToasts.delete(taskId);
      dismissNotification(taskToastId(taskId));
    }
  for (const [paneId, seen] of paneToasts)
    if (seen.taskId != null && !attention.has(seen.taskId)) {
      paneToasts.delete(paneId);
      dismissNotification(paneToastId(paneId));
    }
}

const SANDBOX_TOAST = 'sandbox-health';

/** Says once that the sandbox stopped answering, until it recovers or stops. */
function reportSandbox(last: SandboxHealth | null, health: SandboxHealth | null) {
  const failing = health?.level === 'failing';
  if (failing === (last?.level === 'failing' && last.instance === health?.instance)) return;
  if (!failing) {
    dismissNotification(SANDBOX_TOAST);
    return;
  }
  useStore.getState().showToast('The sandbox stopped answering', 'error', {
    id: SANDBOX_TOAST,
    body: capitalize(health.summary.replace(/^not answering: /, '')),
    literalBody: true,
    persistent: true,
    action: {
      label: 'Show sandbox',
      run: (dismiss) => {
        useStore.getState().setOverlay({ mode: 'sandbox' });
        dismiss();
      },
    },
  });
}

// Browsers ignore permission requests outside a user gesture, so ask from a toast button.
function offerOsNotifications(showToast: ReturnType<typeof useStore.getState>['showToast']) {
  if (osNotificationsOffered || typeof Notification === 'undefined' || Notification.permission !== 'default') return;
  osNotificationsOffered = true;
  showToast('Enable desktop notifications?', 'info', {
    body: 'Get alerted when an agent needs you while oodi is in the background.',
    persistent: true,
    action: {
      label: 'Enable',
      // Request within the click; dismiss once the user decides.
      run: (dismiss) =>
        void Notification.requestPermission().then((permission) => {
          if (permission !== 'default') dismiss();
        }),
    },
  });
}

export function useControlSocket() {
  const retryRef = useRef<(() => void) | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const setSessions = useStore((s) => s.setSessions);
  const setAllSessions = useStore((s) => s.setAllSessions);
  const setAgentPanes = useStore((s) => s.setAgentPanes);
  const setConfig = useStore((s) => s.setConfig);
  const setControlConnectionState = useStore((s) => s.setControlConnectionState);
  const showToast = useStore((s) => s.showToast);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let retryGuard: number | undefined;
    let graceTimer: number | undefined;
    let disposed = false;
    // This connection's id; the server names the client that shows OS notifications.
    let clientId: number | null = null;
    // Set while reconnecting; attempts that fail add to it.
    let outage: ControlOutage | null = null;
    const clearGrace = () => {
      clearTimeout(graceTimer);
      graceTimer = undefined;
    };
    const updateGrace = () => {
      // Give a resumed page the grace period once it is visible.
      if (!outage || outage.blocking || (outage.resumed && document.visibilityState === 'hidden')) {
        clearGrace();
        return;
      }
      graceTimer ??= window.setTimeout(() => {
        graceTimer = undefined;
        if (!outage || (outage.resumed && document.visibilityState === 'hidden')) return;
        outage = { ...outage, blocking: true };
        setControlConnectionState('reconnecting', outage);
      }, RECONNECT_GRACE_MS);
    };
    // While `appearance` is `auto`, the server shows the scheme the system of the
    // last focused client prefers, and ignores other clients' reports.
    const reportColorMode = () => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'system_color_mode', mode: systemColorMode() }));
      }
    };
    const reportFocus = () => {
      if (clientId != null && ws?.readyState === WebSocket.OPEN && windowAttended()) {
        ws.send(JSON.stringify({ type: 'focus_client' }));
        // After it, as the server only takes the focused client's mode.
        reportColorMode();
      }
    };
    window.addEventListener('focus', reportFocus);
    document.addEventListener('visibilitychange', reportFocus);
    document.addEventListener('visibilitychange', updateGrace);
    const systemLight = window.matchMedia?.(SYSTEM_LIGHT_QUERY);
    const onSystemChange = () => {
      const { serverConfig } = useStore.getState();
      if (serverConfig?.team_url) useStore.getState().setConfig(serverConfig);
      reportColorMode();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(DISPLAY_PREFIX)) useStore.getState().refreshDisplay();
    };
    window.addEventListener('storage', onStorage);
    systemLight?.addEventListener('change', onSystemChange);

    function connect() {
      if (disposed) return;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      reconnectTimer = null;
      const socket = openOutputSocket(
        `${protocol}//${window.location.host}/ws/control?color_mode=${systemColorMode()}`,
      );
      ws = socket;
      wsRef.current = socket;
      if (outage) {
        outage = { ...outage, attempting: true };
        setControlConnectionState('reconnecting', outage);
        retryGuard = window.setTimeout(() => {
          if (ws !== socket || !outage) return;
          outage = { ...outage, attempting: false };
          setControlConnectionState('reconnecting', outage);
        }, RETRY_GUARD_MS);
      }
      // Got the state, so its loss is a new outage rather than a failed attempt.
      let established = false;

      socket.onopen = () => {
        console.log('[oodi] control socket connected');
      };

      // Show an OS notification if preferences allow and this client is the target.
      // Whether the user is looking at the task a notification is about.
      const taskShown = (taskId: number | undefined, away: boolean) =>
        taskId != null && !away && window.location.pathname === taskPath(taskId);
      const notifyOs = (
        msg: { literal_body: boolean; level: NotificationLevel; body: string | null; os_client: number | null },
        title: string,
        tag?: string,
        onClick?: () => void,
      ) => {
        const prefs = useStore.getState().config?.notifications;
        const osWanted = (prefs?.os ?? true) && atLeast(msg.level, prefs?.['os-level'] ?? 'attention');
        const osTarget = msg.os_client == null || msg.os_client === clientId;
        // Some webviews (e.g. WKWebView) lack the Notification API.
        if (
          osWanted &&
          osTarget &&
          !windowAttended() &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          const notification = new Notification(plainNotification(title), {
            body: msg.body == null ? undefined : plainNotification(msg.body, msg.literal_body),
            tag,
          });
          notification.onclick = () => {
            window.focus();
            onClick?.();
            notification.close();
          };
        }
        if (osWanted) offerOsNotifications(showToast);
      };

      const receive = (data: string) => {
        if (disposed || ws !== socket) return;
        const msg: ServerMessage = JSON.parse(data);
        if (msg.type === 'client') {
          clientId = msg.id;
          useStore.getState().updateAgentTelemetry([], true);
          // Sent again after it on connect, if the server has it.
          useStore.getState().setTailscale(null);
          useStore.getState().setConnect(null);
          reportFocus();
        } else if (msg.type === 'state') {
          // The owners of this connection's windows follow in the workspace snapshot.
          if (!established) useStore.setState({ workspacesLoaded: false });
          setSessions(msg.sessions);
          // Before anything renders the new names.
          followRenames(msg.all_sessions);
          setAllSessions(msg.all_sessions);
          setAgentPanes(msg.agent_panes);
          clearPaneToasts(msg.all_sessions, !established);
          established = true;
          clearTimeout(retryGuard);
          outage = null;
          clearGrace();
          setControlConnectionState('connected');
        } else if (msg.type === 'agent_telemetry') {
          useStore.getState().updateAgentTelemetry(msg.panes, msg.replace, msg.removed_panes);
        } else if (msg.type === 'command_result') {
          const pending = msg.request_id ? pendingRequests.get(msg.request_id) : undefined;
          if (msg.error && !pending?.inlineError) showToast(msg.error, 'error');
          if (msg.request_id) {
            pending?.resolve(msg.error);
            pendingRequests.delete(msg.request_id);
          }
        } else if (msg.type === 'config') {
          const previous = useStore.getState().config?.version;
          setConfig(msg.config);
          // On reconnect after an upgrade or restart.
          if (previous && previous !== msg.config.version) {
            showToast(`oodi server updated to ${msg.config.version}`, 'success', { body: `Was ${previous}` });
          }
        } else if (msg.type === 'toast') {
          showToast(msg.message, msg.level, { persistent: msg.persistent });
        } else if (msg.type === 'pane_notification') {
          const away = !windowAttended();
          const paneId = msg.pane_id;
          // tag per pane so a burst from one pane coalesces into a single
          // updating banner instead of stacking N popups (renotify
          // defaults to false, so updates don't re-alert).
          const taskId = msg.task_id ?? undefined;
          notifyOs(msg, msg.title || `Agent: ${msg.event}`, `oodi-pane-${paneId}`, () =>
            taskId != null ? useStore.getState().navigateToTask(taskId) : useStore.getState().showPane(paneId),
          );
          if (msg.level === 'attention' || msg.level === 'error') {
            // Show an in-app toast unless the user is looking at the notified pane or task.
            const state = useStore.getState();
            const match = window.location.pathname.match(/^\/s\/([^/]+)/);
            const activeSessionName = match ? decodeURIComponent(match[1]) : null;
            const activeSession = activeSessionName
              ? state.allSessions.find((s) => s.name === activeSessionName)
              : null;
            const focusedPaneId = activeSession
              ? activeSession.windows[activeSession.active_window]?.panes[
                  activeSession.windows[activeSession.active_window]?.active_pane
                ]?.id
              : null;
            if ((away || msg.pane_id !== focusedPaneId) && !taskShown(taskId, away)) {
              const pane = findPane(state.allSessions, paneId);
              const label = msg.title || msg.event;
              // One per pane: a newer one replaces it, as the OS notification's tag does.
              showToast(label, msg.level, {
                neutral: msg.neutral,
                body: msg.body ?? undefined,
                literalBody: msg.literal_body,
                // A more severe unread alert can outlive this one.
                hasOtherTrace:
                  sameAlert(pane?.unread ?? null, msg) ||
                  (taskId != null && state.tasks.some((task) => task.id === taskId && waitsOnUser(task))),
                paneId: msg.pane_id,
                taskId,
                id: paneToastId(paneId),
              });
              // The pane's state, sent just before, has the alert it keeps.
              const working = pane?.agent_status.state === 'working';
              // A neutral wait follows the pane even while the task needs no attention.
              paneToasts.set(paneId, {
                working,
                taskId: msg.neutral ? undefined : taskId,
                alert: pane?.unread ?? null,
              });
            }
          }
        } else if (msg.type === 'notification') {
          const taskId = msg.task_id ?? undefined;
          notifyOs(
            msg,
            msg.title,
            undefined,
            taskId != null ? () => useStore.getState().navigateToTask(taskId) : undefined,
          );
          if (!taskShown(taskId, !windowAttended())) {
            // The task's state came first. Others, like a merge, just expire.
            const task = useStore.getState().tasks.find((t) => t.id === taskId);
            showToast(msg.title, msg.level, {
              hasOtherTrace: task != null && waitsOnUser(task),
              literalBody: msg.literal_body,
              neutral: msg.neutral,
              body: msg.body ?? undefined,
              taskId,
              ...(taskId != null && { id: taskToastId(taskId) }),
            });
            if (task?.attention) taskToasts.set(task.id, 'attention');
            else if (task && ['ready', 'accept'].includes(taskGroup(task))) taskToasts.set(task.id, 'ready');
            else if (taskId != null) taskToasts.delete(taskId);
          }
        } else if (msg.type === 'focus_pane' || (msg.type === 'open_native_editor' && !isPhone())) {
          useStore.getState().navigateToPane(msg.pane_id);
        } else if (isPhone() && (msg.type === 'open_file_browser' || msg.type === 'open_nvim')) {
          onComputer(msg.type === 'open_nvim' ? 'Neovim is' : BROWSER_MODES[msg.mode], msg.pane_id);
        } else if (isPhone() && msg.type === 'open_native_editor') {
          onComputer('The editor is', msg.pane_id);
        } else if (isPhone() && msg.type === 'open_vscode') {
          // Not if another page has the focus, as on a computer.
          if (vscodeRequestEditor(useStore.getState().config, msg.explicit, document.hasFocus()))
            onComputer('The editor is', msg.pane_id);
        } else if (msg.type === 'open_file_browser') {
          useStore.getState().navigateToPane(msg.pane_id);
          useStore.getState().setFileBrowserOpen(true, msg.path, msg.pane_id, msg.mode, msg.focus_file);
        } else if (msg.type === 'editor_reveal') {
          revealInEditor(msg.pane_id, msg.path, msg.line);
        } else if (msg.type === 'open_nvim') {
          useStore.getState().navigateToPane(msg.pane_id);
          useStore.getState().setNvimOpen(true, msg.pane_id);
        } else if (msg.type === 'open_vscode') {
          const store = useStore.getState();
          const editor = vscodeRequestEditor(store.config, msg.explicit, document.hasFocus());
          if (editor) {
            store.navigateToPane(msg.pane_id);
            // VS Code already has the file; another editor is asked for it here.
            if (editor === 'vscode') store.setVscodeOpen(true, msg.pane_id);
            else openInEditor((m) => wsRef.current?.send(JSON.stringify(m)), msg.pane_id, msg.path, msg.line, editor);
          }
        } else if (msg.type === 'editor_shut_down') {
          if (useStore.getState().editorShutDown(msg.editor, msg.id) && !msg.replay)
            showToast(`${msg.editor === 'vscode' ? 'VS Code' : 'Neovim'} shut down`, 'info');
        } else if (msg.type === 'update') {
          useStore.getState().setUpdateStatus(msg.status);
        } else if (msg.type === 'tailscale') {
          useStore.getState().setTailscale(msg.status);
        } else if (msg.type === 'sandbox') {
          reportSandbox(useStore.getState().sandboxHealth, msg.health);
          useStore.getState().setSandboxHealth(msg.health);
        } else if (msg.type === 'connect') {
          useStore.getState().setConnect(msg.status);
        } else if (msg.type === 'chat_contexts') {
          useStore.getState().updateChatContexts(msg.contexts, msg.replace);
        } else if (msg.type === 'widgets') {
          useStore.getState().setWidgets(msg.widgets);
        } else if (msg.type === 'popups') {
          useStore.getState().setPopups(msg.popups);
        } else if (msg.type === 'forge') {
          useStore.getState().setForges(msg.statuses);
        } else if (msg.type === 'tasks') {
          const store = useStore.getState();
          const tasks = applyTasks(store.tasks, msg);
          store.setTasks(tasks, msg.slots);
          clearTaskToasts(tasks);
        } else if (msg.type === 'workspaces') {
          const store = useStore.getState();
          store.setWorkspaces(applyWorkspaces(store.workspaces, msg));
        } else if (msg.type === 'epics') {
          useStore.getState().setEpics(msg.epics);
        } else if (msg.type === 'task_profiles') {
          useStore.getState().setTaskProfiles(msg.profiles);
        } else if (msg.type === 'members') {
          useStore.getState().setMembers(msg.members);
        }
      };

      const disposeOutput = receiveOutput(socket, { text: receive });
      socket.onerror = (ev) => {
        console.error('[oodi] control socket error:', ev);
      };

      const lost = (reason: 'close' | 'wake' | 'timeout' | 'manual') => {
        disposeOutput();
        if (ws !== socket) return;
        ws = null;
        clearTimeout(retryGuard);
        if (!disposed && reason !== 'manual')
          fetch('/api/sessions', { cache: 'no-store' })
            .then((response) => {
              if (disposed || needsPasskey(response)) return;
              if (response.status === 401) window.dispatchEvent(new Event('oodi-auth-required'));
            })
            .catch(() => {});
        wsRef.current = null;
        clientId = null;
        // A socket the suspension closed (iOS closes them while the page is
        // hidden) reconnects at once; its `close` can come after the wake.
        const resumed = established && resuming();
        for (const { resolve } of pendingRequests.values()) resolve(resumed ? UNANSWERED.resumed : UNANSWERED.lost);
        pendingRequests.clear();
        if (!disposed) {
          if (established) {
            outage = { resumed, failures: 0, blocking: false };
          } else if (!outage) {
            outage = { resumed: false, failures: 1, blocking: true };
          } else {
            outage = { ...outage, attempting: false };
            if (
              (reason === 'close' || reason === 'timeout') &&
              (!outage.resumed || document.visibilityState === 'visible')
            ) {
              outage.failures++;
              outage.blocking = true;
            }
          }
          setControlConnectionState('reconnecting', outage);
          updateGrace();
          const delay = resumed ? 0 : 2000;
          console.log(`[oodi] control socket closed, reconnecting in ${delay / 1000}s...`);
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };
      socket.onclose = () => lost('close');
      const restart = (reason: 'wake' | 'timeout' | 'manual') => {
        if (disposed || ws !== socket) return;
        stopWatching();
        lost(reason);
        socket.close();
        if (reconnectTimer !== null) clearTimeout(reconnectTimer);
        connect();
      };
      const stopWatching = watchSocket(socket, PING, restart);
      // An open socket can still be waiting for its first snapshot.
      retryRef.current = () => {
        if (!outage?.blocking || outage.attempting || disposed) return;
        if (ws === socket) restart('manual');
        else if (!ws && reconnectTimer !== null) {
          clearTimeout(reconnectTimer);
          connect();
        }
      };
    }

    connect();
    // The network is back: retry now rather than after the delay.
    const offWake = onWake(() => {
      if (disposed || ws || reconnectTimer === null) return;
      clearTimeout(reconnectTimer);
      connect();
    });

    return () => {
      disposed = true;
      retryRef.current = null;
      clearTimeout(retryGuard);
      offWake();
      window.removeEventListener('focus', reportFocus);
      document.removeEventListener('visibilitychange', reportFocus);
      document.removeEventListener('visibilitychange', updateGrace);
      window.removeEventListener('storage', onStorage);
      systemLight?.removeEventListener('change', onSystemChange);
      clearGrace();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [setSessions, setAllSessions, setAgentPanes, setConfig, setControlConnectionState, showToast]);

  const send = useCallback((msg: ClientMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      const id = String(++nextRequestId);
      wsRef.current.send(JSON.stringify({ ...msg, request_id: id }));
      if (msg.type === 'switch_window') trackWindowSwitch(id, msg.session_id, msg.index);
    } else {
      useStore.getState().showToast(notSent(), 'error');
    }
  }, []);

  /** Like `send`, resolving with the command's error, or null once it succeeded. */
  const request = useCallback<ControlRequest>(
    (msg, { inlineError = false } = {}) =>
      new Promise<string | null>((resolve) => {
        if (wsRef.current?.readyState !== WebSocket.OPEN) {
          const message = notSent();
          if (!inlineError) useStore.getState().showToast(message, 'error');
          return resolve(message);
        }
        const id = String(++nextRequestId);
        pendingRequests.set(id, { resolve, inlineError });
        wsRef.current.send(JSON.stringify({ ...msg, request_id: id }));
      }),
    [],
  );

  useEffect(() => {
    // Browser tests' handle on this tab's control socket (`settled` in browser-test-utils.ts).
    if (!import.meta.env.VITE_OODI_TEST) return;
    const w = window as { __oodiTest?: { connected(): boolean; request: typeof request } };
    w.__oodiTest = { connected: () => wsRef.current?.readyState === WebSocket.OPEN, request };
    return () => void delete w.__oodiTest;
  }, [request]);

  return { send, request, retry: () => retryRef.current?.() };
}
