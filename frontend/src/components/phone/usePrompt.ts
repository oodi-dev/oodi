import { useEffect, useEffectEvent, useState } from 'react';
import { useChat } from '../../hooks/useChat';
import { chatConnection } from '../../lib/chat/connection';
import { promptState, type SentPrompt } from '../../lib/chat/prompt';

/** How long the task may take to see that its agent works again. */
const SETTLE_MS = 5000;

/** Sends words to an agent, and follows them until they arrive. */
export function usePrompt(onArrived: () => void) {
  const [sent, setSent] = useState<(SentPrompt & { pane: string; about: string; id: number }) | null>(null);
  const [settling, setSettling] = useState(false);
  const chat = useChat(sent?.pane ?? null);
  const state = sent && promptState(chat, sent);
  const arrived = useEffectEvent(onArrived);
  const id = sent?.id;
  useEffect(() => {
    if (id === undefined) return;
    setSettling(true);
    const timer = window.setTimeout(() => setSettling(false), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [id]);
  useEffect(() => {
    if (state !== 'arrived') return;
    arrived();
    const timer = window.setTimeout(() => setSent(null), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [state, id]);
  return {
    /** What it answered, and what became of it. */
    about: sent?.about,
    state,
    /** For a moment, unless it failed, as the task can still show the agent as stopped. */
    settling: settling && state !== null && state !== 'failed',
    send: (pane: string, text: string, about: string) => {
      const connection = chatConnection(pane);
      const seq = connection.state.view?.lastSeq ?? 0;
      connection.send({ type: 'prompt', text, images: [], delivery: 'steer' });
      setSent({ pane, about, text, seq, id: (sent?.id ?? 0) + 1 });
    },
  };
}
