import type { ClientMsg, ServerMsg } from '@scalphelper/shared';

interface Options {
  url: string;
  onMessage: (message: ServerMsg) => void;
  /** Called with true when the backend connection opens and false when it is lost. */
  onConnection: (up: boolean) => void;
  WebSocketCtor?: typeof WebSocket;
  retryMs?: number;
}

export interface Backend {
  /**
   * Tells the backend what this window shows and wants kept warm. The message always carries the
   * whole state, so it is remembered and simply sent again after a reconnect.
   */
  view(message: ClientMsg): void;
  /**
   * Sends the current view again although it has not changed. The server drops entries for symbols
   * it does not know yet (right after it started), so the view is repeated once it has them.
   */
  resend(): void;
  close(): void;
}

/** The single WebSocket to our backend. Reconnects on its own. */
export function connectBackend(options: Options): Backend {
  const Ctor = options.WebSocketCtor ?? WebSocket;
  const retryMs = options.retryMs ?? 2000;
  let socket: WebSocket | null = null;
  let current: string | null = null;
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const sendView = () => {
    if (current && socket && socket.readyState === Ctor.OPEN) socket.send(current);
  };

  const connect = () => {
    if (closed) return;
    const ws = new Ctor(options.url);
    socket = ws;
    ws.onopen = () => {
      options.onConnection(true);
      sendView();
    };
    ws.onmessage = (event) => {
      let message: unknown;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message && typeof message === 'object' && typeof (message as { type?: unknown }).type === 'string') {
        options.onMessage(message as ServerMsg);
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (closed) return;
      options.onConnection(false);
      retryTimer = setTimeout(connect, retryMs);
    };
  };

  connect();

  return {
    view(message) {
      const text = JSON.stringify(message);
      if (text === current) return;
      current = text;
      sendView();
    },
    resend() {
      sendView();
    },
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      socket?.close();
    },
  };
}
