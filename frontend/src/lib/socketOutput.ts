/** Serve reaches the server over loopback, but the tab sees its public hostname. */
export function outputUrl(address: string): string {
  if (typeof DecompressionStream === 'undefined') return address;
  const url = new URL(address);
  const host = url.hostname.replace(/\.$/, '');
  const local =
    host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);
  url.searchParams.set('deflate', local ? 'relay' : 'remote');
  return url.href;
}

export function openOutputSocket(address: string): WebSocket {
  const socket = new WebSocket(outputUrl(address));
  socket.binaryType = 'arraybuffer';
  return socket;
}

type Handlers = {
  text: (data: string) => void;
  /** Only pane sockets carry terminal bytes. */
  binary?: (bytes: Uint8Array) => void;
};

/** Keep text and raw bytes synchronous unless an earlier frame is still inflating. */
export function receiveOutput(socket: WebSocket, { text, binary }: Handlers): () => void {
  let tagged = false;
  let disposed = false;
  let pending: Promise<void> | undefined;
  // Report application errors as a native message listener would. Keep draining the queue.
  const deliver = (data: string | Uint8Array) => {
    try {
      if (typeof data === 'string') text(data);
      else binary?.(data);
    } catch (error) {
      if (typeof reportError === 'function') reportError(error);
      else
        queueMicrotask(() => {
          throw error;
        });
    }
  };
  const handle = (data: string | ArrayBuffer) => {
    if (disposed) return;
    if (typeof data === 'string') {
      if (binary && data === '{"type":"compression","format":"deflate"}') tagged = true;
      else deliver(data);
      return;
    }
    if (binary) {
      const bytes = new Uint8Array(data);
      if (!tagged) return deliver(bytes);
      if (bytes[0] === 0) return deliver(bytes.subarray(1));
      if (bytes[0] !== 1) return Promise.reject(new Error('invalid pane compression tag'));
    }
    return inflate(data, binary ? 1 : 0).then((decoded) => {
      if (disposed) return;
      deliver(binary ? new Uint8Array(decoded) : new TextDecoder('utf-8', { fatal: true }).decode(decoded));
    });
  };
  socket.onmessage = ({ data }) => {
    if (disposed) return;
    const work = pending ? pending.then(() => handle(data)) : handle(data);
    if (!work) return;
    pending = work;
    work.then(
      () => {
        if (pending === work) pending = undefined;
      },
      (error) => {
        if (disposed) return;
        disposed = true;
        console.warn('oodi: failed to decode socket output', error);
        socket.close();
      },
    );
  };
  return () => {
    disposed = true;
  };
}

async function inflate(data: ArrayBuffer, offset: number) {
  const input = new Blob([new Uint8Array(data, offset)]);
  return new Response(input.stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
}
