import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionState } from '../lib/connectionState';
import type {
  ProcessKillRequest,
  ProcessServerMessage,
  ProcessSignal,
  ProcessSnapshot,
} from '../protocol/process-messages';
import { applyProcessFrame } from '../lib/processSnapshot';
import { useStore } from '../state/store';
import { useProcessStore } from '../state/processStore';

const RECONNECT_MS = 2000;

const toStore = (snapshot: ProcessSnapshot) => useProcessStore.getState().setSnapshot(snapshot);

/** Reads processes while mounted. `publish` gets each complete sample and must be stable. */
export function useProcessSocket(publish: (snapshot: ProcessSnapshot) => void = toStore) {
  const socketRef = useRef<WebSocket | null>(null);
  const [state, setState] = useState<ConnectionState>('connecting');

  useEffect(() => {
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    function connect() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/processes`);
      socketRef.current = ws;
      let snapshot: ProcessSnapshot | null = null;

      ws.onmessage = (event) => {
        if (socketRef.current !== ws || ws.readyState !== WebSocket.OPEN) return;
        try {
          const message = JSON.parse(event.data) as ProcessServerMessage;
          if (message.type === 'snapshot' || message.type === 'delta') {
            snapshot = applyProcessFrame(snapshot, message);
            publish(snapshot);
            setState('connected');
          } else if (message.type === 'kill_result') {
            useStore.getState().showToast(message.message, message.success ? 'success' : 'error');
          } else if (message.type === 'error') {
            useStore.getState().showToast(message.message, 'error');
          }
        } catch {
          // A gap or unreadable frame invalidates this connection's baseline.
          ws.close();
        }
      };
      ws.onclose = () => {
        if (socketRef.current !== ws) return;
        socketRef.current = null;
        setState('reconnecting');
        reconnectTimer = setTimeout(connect, RECONNECT_MS);
      };
    }
    connect();
    return () => {
      clearTimeout(reconnectTimer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [publish]);

  const sendKill = useCallback((pid: number, startTime: number, signal: ProcessSignal) => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      useStore.getState().showToast('Reconnecting… The signal was not sent.', 'error');
      return;
    }
    const request: ProcessKillRequest = { type: 'kill', pid, start_time: startTime, signal };
    ws.send(JSON.stringify(request));
  }, []);

  return { sendKill, state };
}
