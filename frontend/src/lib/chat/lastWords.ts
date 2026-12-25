import { plain } from '../plain';
import type { ChatView } from './model';

/** What a chat came to last, in plain text: the agent's words, or what it does now. */
export function lastWords(view: ChatView): string | null {
  for (const row of [...view.rows].reverse()) {
    switch (row.kind) {
      case 'assistant': {
        const text = plain(
          row.text
            .trimEnd()
            .split(/\n\s*\n/)
            .pop()!,
        );
        if (text) return text;
        break;
      }
      case 'user':
        // oodi's own instructions, not something the user said.
        if (/\boodi (task|epic) [TE]\d/.test(row.text)) return null;
        return `You: ${plain(row.text) || 'an image'}`;
      case 'error':
        return row.message;
      case 'tool':
        if (row.status === 'pending' || row.status === 'running') return `Now: ${row.title}`;
    }
  }
  return null;
}
