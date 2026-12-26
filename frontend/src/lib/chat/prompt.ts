import type { ChatConnectionState } from './connection';

/** A prompt this tab sent: its text, and the last event before it. */
export interface SentPrompt {
  text: string;
  seq: number;
}

/** What became of it. A `failed` one is neither with the agent nor on its way, so it can be sent again. */
export function promptState(
  { view, connected }: Pick<ChatConnectionState, 'view' | 'connected'>,
  { text, seq }: SentPrompt,
): 'sending' | 'arrived' | 'failed' {
  const later = view?.rows.filter((row) => Number(row.key) > seq) ?? [];
  if (later.some((row) => row.kind === 'user' && row.text.trim() === text)) return 'arrived';
  // Its host answers with an error, the server by ending `prompted`.
  if (!connected || !view?.prompted || later.some((row) => row.kind === 'error')) return 'failed';
  return 'sending';
}
