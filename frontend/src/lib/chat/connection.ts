// One `/ws/chat/{pane}` socket per chat pane shown in this tab: a snapshot,
// then live events. Reconnects resume from the last event seen.
import type { Answer, ChatServerMessage, HostCommand } from '../../generated/protocol';
import { openOutputSocket, receiveOutput } from '../socketOutput';
import { onWake, PING, watchSocket } from '../liveness';
import { apply, applySnapshot, fromSnapshot, prompted, settle, type ChatView, type RequestRow } from './model';

const KEEP_VIEW_MS = 5000;
const RECONNECT_MS = 1000;

/** Browser to server: the host's commands, and starting a host. */
export type ChatClientMessage =
  | HostCommand
  | { type: 'resume' }
  | { type: 'resume_now'; seq: number }
  | { type: 'dont_resume'; seq: number }
  | { type: 'close'; request_id?: string }
  | { type: 'ping' };

export interface ChatConnectionState {
  view: ChatView | null;
  connected: boolean;
  /** The socket can fail before the first snapshot. */
  reconnecting: boolean;
  /** Whether the first snapshot came. */
  loaded: boolean;
}

export const EMPTY_CHAT: ChatConnectionState = { view: null, connected: false, reconnecting: false, loaded: false };

type Listener = (state: ChatConnectionState) => void;

export class ChatConnection {
  private ws: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retained: ChatView | null = null;
  private expiry: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<Listener>();
  private closed = false;
  private stopWake: (() => void) | null = null;
  private stopWatch: (() => void) | null = null;
  state: ChatConnectionState = EMPTY_CHAT;
  /** Server errors, for a toast. */
  onError: ((message: string) => void) | null = null;
  /** Requests' own error handlers, by request id. */
  private failures = new Map<string, (message: string) => void>();
  private requests = 0;
  // The row identifies an occurrence, even when an agent reuses a request id.
  private answering = new WeakSet<RequestRow>();

  constructor(private paneId: string) {}

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      if (this.expiry !== null) clearTimeout(this.expiry);
      this.expiry = null;
      this.closed = false;
      this.stopWake = onWake(() => {
        if (this.timer !== null) this.connect();
      });
      this.connect();
    }
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.close();
    };
  }

  /** Sends to the chat's host; false if not connected. */
  send(message: ChatClientMessage): boolean {
    if (!this.state.connected || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    const view = this.state.view;
    if (message.type === 'prompt' && view) {
      prompted(view);
      this.emit({ view });
    }
    return true;
  }

  isAnswering(row: RequestRow) {
    return this.answering.has(row);
  }

  /** A phone can start a message before the host acknowledges the answer. */
  answer(row: RequestRow, fields: Answer): boolean {
    if (this.isAnswering(row) || !this.state.view?.pending.includes(row)) return false;
    if (!this.send({ type: 'answer', request_id: row.requestId, ...fields })) return false;
    this.answering.add(row);
    this.emit({});
    return true;
  }

  /** Ends the chat and closes its pane; `onError` gets a failure. False if not connected. */
  closePane(onError: (message: string) => void): boolean {
    const id = String(++this.requests);
    if (!this.send({ type: 'close', request_id: id })) return false;
    this.failures.set(id, onError);
    return true;
  }

  private emit(patch: Partial<ChatConnectionState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private url() {
    const view = this.state.view ?? this.retained;
    const since = view ? `?chat=${encodeURIComponent(view.id)}&since=${view.lastSeq}` : '';
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/chat/${this.paneId}${since}`;
  }

  private connect() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.ws || this.closed) return;
    const ws = openOutputSocket(this.url());
    this.ws = ws;
    const disposeOutput = receiveOutput(ws, {
      text: (data) => {
        if (this.ws === ws) this.receive(JSON.parse(data) as ChatServerMessage);
      },
    });
    const lost = () => {
      disposeOutput();
      if (this.ws !== ws) return;
      this.stopWatch?.();
      this.stopWatch = null;
      this.ws = null;
      this.failures.clear();
      this.answering = new WeakSet();
      this.emit({ connected: false, reconnecting: true });
      if (!this.closed) this.timer = setTimeout(() => this.connect(), RECONNECT_MS);
    };
    ws.onclose = lost;
    this.stopWatch = watchSocket(ws, PING, () => {
      lost();
      ws.close();
      this.connect();
    });
  }

  private receive(message: ChatServerMessage) {
    const view = this.state.view;
    switch (message.type) {
      case 'snapshot': {
        const previous = view ?? this.retained;
        this.retained = null;
        const chat = message.chat;
        let next: ChatView | null = null;
        if (chat?.partial && previous?.id === chat.id) {
          applySnapshot(previous, chat);
          next = previous;
        } else if (chat) {
          next = fromSnapshot(chat);
        }
        this.emit({ view: next, connected: true, reconnecting: false, loaded: true });
        return;
      }
      case 'events':
        if (view && apply(view, message.events)) this.emit({ view });
        return;
      case 'live':
        if (view) {
          view.live = message.live;
          // The host that made it ended.
          if (!message.live) {
            this.answering = new WeakSet();
            view.suggestion = null;
            // A prompt it hadn't echoed is lost.
            view.prompted = false;
          }
          // A new host's agent runs none; one reconnecting restates its own.
          view.background = [];
          view.version++;
          this.emit({ view });
        }
        return;
      case 'pause':
        if (view) {
          view.pause = message.pause;
          view.version++;
          this.emit({ view });
        }
        return;
      case 'request_done':
        if (view && settle(view, message.request_id, 'answered elsewhere', true)) this.emit({ view });
        return;
      case 'error': {
        const failed = message.request_id ? this.failures.get(message.request_id) : undefined;
        if (failed) {
          this.failures.delete(message.request_id!);
          failed(message.message);
          return;
        }
        this.onError?.(message.message);
        // Answer errors carry no request id. Restore any still-pending drafts.
        if (view?.pending.some((row) => this.isAnswering(row))) {
          this.answering = new WeakSet();
          this.emit({});
        }
        // A refused prompt never echoes.
        if (view?.prompted) {
          view.prompted = false;
          view.version++;
          this.emit({ view });
        }
        return;
      }
      case 'pong':
        return;
    }
  }

  private close() {
    this.closed = true;
    this.stopWake?.();
    this.stopWake = null;
    this.stopWatch?.();
    this.stopWatch = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.failures.clear();
    this.answering = new WeakSet();
    // Close immediately, but allow a quick return to resume without a full replay.
    this.retained = this.state.view ?? this.retained;
    if (this.retained) {
      this.expiry = setTimeout(() => {
        this.retained = null;
        this.expiry = null;
      }, KEEP_VIEW_MS);
    }
    this.state = EMPTY_CHAT;
  }
}

const connections = new Map<string, ChatConnection>();

/** The pane's connection, shared by everything showing its chat. */
export function chatConnection(paneId: string): ChatConnection {
  let connection = connections.get(paneId);
  if (!connection) {
    connection = new ChatConnection(paneId);
    connections.set(paneId, connection);
  }
  return connection;
}
