import { useEffect, useState } from 'react';
import { chatConnection, EMPTY_CHAT, type ChatConnection, type ChatConnectionState } from '../lib/chat/connection';
import { useStore } from '../state/store';

/** A pane's chat, live while shown. */
export function useChat(paneId: string | null): ChatConnectionState {
  const connection = paneId === null ? null : chatConnection(paneId);
  // Views change in place: a new object per emit renders again.
  const [seen, setSeen] = useState<{ connection: ChatConnection; state: ChatConnectionState } | null>(null);
  useEffect(() => {
    if (!connection) return;
    connection.onError = (message) => useStore.getState().showToast(message, 'error');
    return connection.subscribe((state) => setSeen({ connection, state }));
  }, [connection]);
  if (!connection) return EMPTY_CHAT;
  return seen?.connection === connection ? seen.state : connection.state;
}
