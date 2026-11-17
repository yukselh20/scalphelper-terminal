import type { AlertCondition, AlertEntry } from '@scalphelper/shared';
import type { StoreApi } from 'zustand';
import type { AlertsState } from '../stores/alertsStore';

/** The parts of BroadcastChannel used here. */
export interface BroadcastChannelLike {
  postMessage(data: unknown): void;
  listen(cb: (data: unknown) => void): void;
}
interface AudioNodeLike {
  connect(node: unknown): unknown;
}
export interface AudioContextLike {
  currentTime: number;
  destination: unknown;
  state: string;
  resume(): Promise<void>;
  createOscillator(): AudioNodeLike & { frequency: { value: number }; type: string; start(at?: number): void; stop(at?: number): void };
  createGain(): AudioNodeLike & { gain: { value: number } };
}
/** Browser notifications, wrapped so tests can stand in for them. */
export interface NotificationLike {
  permission(): NotificationPermission | 'unsupported';
  request(): Promise<NotificationPermission>;
  show(title: string, options: { body: string; tag: string }, onClick: () => void): void;
}

const TONE_S = 0.15;
const VOLUME = 0.15;
const SETUP_TONES = [880, 660];
/** The delivering window says it is still there this often (`tick`). */
export const BEAT_MS = 3000;
/** Heard nothing from the delivering window for this long (two beats missed): another takes over. */
const QUIET_MS = 8000;
const OTHER_TONES = [740];

const mark = (held: boolean | null) => (held === true ? '✓' : held === false ? '✗' : '–');
/** '✓ Top gainer #3 of 412 crypto · +38.2 %'. */
export const conditionLine = (c: AlertCondition) => `${mark(c.held)} ${c.label} ${c.text}`;

interface Claim {
  id: string;
  t: number;
}

/**
 * Hands fired alerts to the user. Every window shows a toast; one window, the most recently focused
 * (windows tell each other over a BroadcastChannel), plays the tone and shows the browser
 * notification, so two windows never ring twice. That window holds a lease: it beats every 3 s, and
 * when it closes (`release`) or goes quiet the others claim at once, the latest claim winning. Sound needs the first click in the page (the
 * browser's rule); notification permission is asked only from a click (`askPermission`).
 */
export function createDelivery(deps: {
  store: StoreApi<AlertsState>;
  open(symbol: string): void;
  ack(seq: number): void;
  focus(): void;
  now(): number;
  channel?: BroadcastChannelLike;
  audio?: () => AudioContextLike;
  notify?: NotificationLike;
}) {
  const id = `${deps.now()}-${Math.random().toString(36).slice(2)}`;
  /** Every window's latest claim; the latest of them delivers. A released one is forgotten. */
  const claims = new Map<string, number>();
  let latest: Claim = { id, t: -Infinity };
  /** When the delivering window was last heard from. */
  let heardAt = deps.now();
  let ctx: AudioContextLike | null = null;

  const elect = () => {
    latest = { id: '', t: -Infinity };
    for (const [cid, t] of claims) if (t > latest.t || (t === latest.t && cid > latest.id)) latest = { id: cid, t };
  };
  const consider = (claim: Claim) => {
    claims.set(claim.id, Math.max(claim.t, claims.get(claim.id) ?? -Infinity));
    elect();
    if (latest.id === claim.id) heardAt = deps.now();
  };
  const claim = () => {
    const mine = { id, t: deps.now() };
    consider(mine);
    deps.channel?.postMessage({ type: 'claim', ...mine });
  };
  deps.channel?.listen((raw) => {
    const data = raw as { type?: unknown; id?: unknown; t?: unknown } | null;
    if (typeof data?.id !== 'string') return;
    if ((data.type === 'claim' || data.type === 'beat') && typeof data.t === 'number') consider({ id: data.id, t: data.t });
    else if (data.type === 'release') {
      const wasLatest = data.id === latest.id;
      claims.delete(data.id);
      elect();
      if (wasLatest) claim();
    }
  });
  // A new window is the latest one until another is focused.
  claim();
  deps.store.getState().setPermission(deps.notify?.permission() ?? 'unsupported');

  const tone = (setup: boolean) => {
    const state = deps.store.getState();
    if (!ctx || state.muted || !state.soundUnlocked) return;
    let at = ctx.currentTime;
    for (const frequency of setup ? SETUP_TONES : OTHER_TONES) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      gain.gain.value = VOLUME;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + TONE_S);
      at += TONE_S;
    }
  };

  return {
    /** On the first pointer press anywhere: the browser lets a page make sound only after one. */
    async unlockAudio(): Promise<void> {
      if (!deps.audio) return;
      try {
        ctx ??= deps.audio();
        await ctx.resume();
        deps.store.getState().setSoundUnlocked();
      } catch {
        // No audio here: toasts and notifications still work.
      }
    },

    /** On window focus: this window delivers from now on. */
    focusClaim: claim,

    /** Every `BEAT_MS`: the delivering window beats; another takes over when it has gone quiet. */
    tick(): void {
      if (latest.id === id) deps.channel?.postMessage({ type: 'beat', ...latest });
      else if (deps.now() - heardAt >= QUIET_MS) claim();
    },

    /** On `pagehide`: a delivering window hands over. */
    release(): void {
      if (latest.id === id) deps.channel?.postMessage({ type: 'release', id });
    },

    /** Asks for notification permission; only from a click, and only while the answer is open. */
    async askPermission(): Promise<void> {
      if (!deps.notify || deps.notify.permission() !== 'default') {
        deps.store.getState().setPermission(deps.notify?.permission() ?? 'unsupported');
        return;
      }
      try {
        deps.store.getState().setPermission(await deps.notify.request());
      } catch {
        deps.store.getState().setPermission(deps.notify.permission());
      }
    },

    deliver(entries: AlertEntry[], groupTitle?: string): void {
      if (entries.length === 0) return;
      const first = entries[0]!;
      const last = entries[entries.length - 1]!;
      const setup = entries.some((e) => e.kind === 'setup');
      const title = groupTitle ?? (entries.length === 1 ? first.title : `${entries.length} alerts`);
      const lines = entries.length === 1 ? first.conditions : undefined;
      deps.store.getState().pushToast({ title, symbol: first.symbol, seq: last.seq, ...(lines ? { lines } : {}) });
      if (latest.id !== id) return;
      tone(setup);
      if (!deps.notify || deps.notify.permission() !== 'granted') return;
      try {
        const body = lines ? lines.map(conditionLine).join('\n') : entries.length > 1 && !groupTitle ? entries.map((e) => e.title).join('\n') : '';
        deps.notify.show(title, { body, tag: String(last.seq) }, () => {
          deps.focus();
          deps.open(first.symbol);
          deps.ack(last.seq);
        });
      } catch {
        // A browser that refuses to show it: the toast is there.
      }
    },
  };
}

export type Delivery = ReturnType<typeof createDelivery>;

/** The browser's own notifications, or undefined where there are none. */
export function browserNotify(): NotificationLike | undefined {
  if (typeof Notification === 'undefined') return undefined;
  return {
    permission: () => Notification.permission,
    request: () => Notification.requestPermission(),
    show: (title, options, onClick) => {
      const note = new Notification(title, options);
      note.onclick = onClick;
    },
  };
}

/** A BroadcastChannel between this app's windows, or undefined where there is none. */
export function browserChannel(name: string): BroadcastChannelLike | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  const channel = new BroadcastChannel(name);
  return {
    postMessage: (data) => channel.postMessage(data),
    listen: (cb) => {
      channel.onmessage = (event) => cb(event.data);
    },
  };
}
