import { EventEmitter } from 'node:events';
import type { Agent } from 'node:http';
import WebSocket from 'ws';

export interface ReconnectingSocketOptions {
  url: string;
  /** Proxy agent, when the connection must go through HTTPS_PROXY. */
  agent?: Agent;
  /** Reconnect on our own before the exchange's 24 h limit. Default 23 h. */
  maxAgeMs?: number;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  /** Reconnect if nothing (message or ping) arrives for this long. Default 60 s. */
  staleMs?: number;
  /** Give up on a connection attempt that has not completed its handshake in this long. Default 15 s. */
  handshakeTimeoutMs?: number;
  /** Multiplier applied to each backoff delay. Default: random in [0.5, 1]. */
  jitter?: () => number;
  onRetryScheduled?: (delayMs: number) => void;
}

/**
 * A WebSocket that keeps itself connected.
 * Events: 'open', 'close', 'message' (parsed JSON), 'status' ('up' | 'reconnecting').
 * Subscriptions are not remembered here: the owner re-sends them in its 'open' handler.
 */
export class ReconnectingSocket extends EventEmitter {
  private socket: WebSocket | null = null;
  private stopped = true;
  private attempts = 0;
  private status: 'up' | 'reconnecting' | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private ageTimer: NodeJS.Timeout | null = null;
  private staleTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: ReconnectingSocketOptions) {
    super();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.removeAllListeners();
      socket.on('error', () => {});
      socket.terminate();
    }
  }

  send(payload: unknown): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(payload));
    return true;
  }

  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private connect(): void {
    if (this.stopped) return;
    // Without a handshake timeout, a stalled proxy CONNECT or TLS upgrade would leave the socket
    // "connecting" forever, and nothing else would ever retry.
    const socket = new WebSocket(this.options.url, {
      agent: this.options.agent,
      handshakeTimeout: this.options.handshakeTimeoutMs ?? 15_000,
    });
    this.socket = socket;

    socket.on('open', () => {
      this.attempts = 0;
      this.ageTimer = setTimeout(() => this.drop(socket), this.options.maxAgeMs ?? 23 * 60 * 60 * 1000);
      this.touch(socket);
      this.setStatus('up');
      this.emit('open');
    });
    socket.on('message', (raw) => {
      this.touch(socket);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.emit('message', parsed);
    });
    socket.on('ping', () => this.touch(socket));
    socket.on('error', () => {
      // 'close' always follows; reconnecting is handled there.
    });
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearTimers();
      this.emit('close');
      if (this.stopped) return;
      this.setStatus('reconnecting');
      this.scheduleRetry();
    });
  }

  /** Force-close a connection that is too old or has gone quiet; 'close' then reconnects. */
  private drop(socket: WebSocket): void {
    if (this.socket === socket) socket.terminate();
  }

  private touch(socket: WebSocket): void {
    if (this.staleTimer) clearTimeout(this.staleTimer);
    this.staleTimer = setTimeout(() => this.drop(socket), this.options.staleMs ?? 60_000);
  }

  private scheduleRetry(): void {
    const min = this.options.backoffMinMs ?? 1000;
    const max = this.options.backoffMaxMs ?? 30_000;
    const jitter = this.options.jitter ?? (() => 0.5 + Math.random() * 0.5);
    const delay = Math.round(Math.min(max, min * 2 ** this.attempts) * jitter());
    this.attempts++;
    this.options.onRetryScheduled?.(delay);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private setStatus(status: 'up' | 'reconnecting'): void {
    if (this.status === status) return;
    this.status = status;
    this.emit('status', status);
  }

  private clearTimers(): void {
    if (this.ageTimer) clearTimeout(this.ageTimer);
    if (this.staleTimer) clearTimeout(this.staleTimer);
    this.ageTimer = null;
    this.staleTimer = null;
  }
}
