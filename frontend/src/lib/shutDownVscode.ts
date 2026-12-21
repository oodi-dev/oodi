import type { EditorsStatus } from '../generated/protocol';
import type { ClientMessage } from '../protocol/messages';
import { useStore } from '../state/store';

const SHUT_DOWN: ClientMessage = { type: 'shut_down_editor', editor: 'vscode' };

/** Asks before stopping VS Code, which closes it in every client. */
export function confirmShutDownVscode(send: (msg: ClientMessage) => void) {
  useStore.getState().setOverlay({
    mode: 'confirm',
    title: 'Shut down VS Code?',
    description:
      'It closes for everyone connected. Its terminals close, and anything running in them stops. ' +
      'Unsaved edits come back at its next start, only in the browser where they were made.',
    actionLabel: 'Shut down VS Code',
    onConfirm: () => send(SHUT_DOWN),
  });
}

/** `shut-down-vscode`: asks while VS Code runs; otherwise the server says it isn't running. */
export async function shutDownVscode(send: (msg: ClientMessage) => void) {
  const running = await fetch('/api/editors')
    .then((r) => (r.ok ? (r.json() as Promise<EditorsStatus>) : Promise.reject(new Error(r.statusText))))
    .then((status) => status.running.includes('vscode'))
    .catch(() => true);
  if (running) confirmShutDownVscode(send);
  else send(SHUT_DOWN);
}
