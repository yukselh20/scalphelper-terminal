import type { Cost } from './weights';

/** Who is asking. Listed from most to least important; background lanes are throttled first. */
export const LANES = ['active', 'reference', 'preload', 'alerts', 'sweep', 'backfill'] as const;
export type Lane = (typeof LANES)[number];

/** Fractions of each limit a lane may fill; null = the lane never uses that budget. */
export interface Ceilings {
  weight: Record<Lane, number | null>;
  oiHist: Record<Lane, number | null>;
}

export interface BudgetSnapshot {
  weight: { used: number; limit: number };
  oiHist: { used: number; limit: number };
}

interface Options {
  ceilings: Ceilings;
  /** Most requests in flight at once, across all lanes. */
  concurrency: number;
  weightLimit?: number;
  oiHistLimit?: number;
  now?: () => number;
  /** Diagnostics (`WEIGHT_LOG=1`): each request as it starts. */
  onStart?: (lane: Lane, cost: Cost) => void;
}

interface Job {
  cost: Cost;
  start: () => void;
  /** Asked when the job's turn comes; false drops it unsent and uncounted. */
  wanted?: () => boolean;
  drop: () => void;
}

export interface RunOptions {
  /**
   * For a request that may wait in its lane: asked when its turn comes. When it answers false the
   * request is not sent, costs nothing, and the promise rejects.
   */
  wanted?: () => boolean;
}

const MINUTE = 60_000;
const OI_WINDOW = 5 * MINUTE;

/**
 * Every Binance REST call goes through here. Tracks the two limits Binance enforces per IP
 * (request weight per minute, OI-history requests per 5 minutes) and makes a request wait while
 * starting it would take its lane past its ceiling. Lower lanes have lower ceilings, so background
 * work stops first and the active coin last.
 */
export class Budget {
  private readonly now: () => number;
  private readonly ceilings: Ceilings;
  private readonly concurrency: number;
  private weightLimit: number;
  private readonly oiHistLimit: number;
  private readonly onStart: Options['onStart'];

  private minute = -1;
  /** Weight of the requests we started in the current minute. */
  private local = 0;
  /** Largest used-weight header seen in the current minute. */
  private header = 0;
  /** Weight of requests that have started and not finished. */
  private inFlight = 0;
  /** Start times of OI-history requests inside the window, oldest first. */
  private oiStarts: number[] = [];

  private running = 0;
  private readonly queues: Record<Lane, Job[]> = { active: [], reference: [], preload: [], alerts: [], sweep: [], backfill: [] };
  private timer: NodeJS.Timeout | null = null;

  constructor(options: Options) {
    this.now = options.now ?? Date.now;
    this.ceilings = options.ceilings;
    this.concurrency = options.concurrency;
    this.weightLimit = options.weightLimit ?? 2400;
    this.oiHistLimit = options.oiHistLimit ?? 1000;
    this.onStart = options.onStart;
  }

  /** Waits for room in the lane, then runs `fn`. */
  run<T>(lane: Lane, cost: Cost, fn: () => Promise<T>, options: RunOptions = {}): Promise<T> {
    if (this.ceiling(lane, cost) === null) {
      return Promise.reject(new Error(`The ${lane} lane has no ${cost.budget} budget`));
    }
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.onStart?.(lane, cost);
        this.running++;
        const weight = cost.budget === 'weight' ? cost.weight : 0;
        if (cost.budget === 'weight') {
          this.local += weight;
          this.inFlight += weight;
        } else {
          this.oiStarts.push(this.now());
        }
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            this.running--;
            this.inFlight -= weight;
            this.pump();
          });
      };
      const drop = () => reject(new Error(`Dropped: the ${lane} request is no longer wanted`));
      this.queues[lane].push({ cost, start, drop, ...(options.wanted ? { wanted: options.wanted } : {}) });
      this.pump();
    });
  }

  /** True when a request of this cost could start now in this lane (concurrency aside). */
  hasRoom(lane: Lane, cost: Cost): boolean {
    this.roll();
    const ceiling = this.ceiling(lane, cost);
    if (ceiling === null) return false;
    if (cost.budget === 'weight') return this.usedWeight() + cost.weight <= ceiling * this.weightLimit;
    return this.oiStarts.length + 1 <= ceiling * this.oiHistLimit;
  }

  /** Milliseconds until room is expected for this request; 0 when there is room now. */
  retryInMs(lane: Lane, cost: Cost): number {
    if (this.hasRoom(lane, cost)) return 0;
    const now = this.now();
    if (cost.budget === 'weight') return (Math.floor(now / MINUTE) + 1) * MINUTE - now;
    const ceiling = this.ceiling(lane, cost) ?? 0;
    // Enough of the oldest requests must leave the window for one more to fit.
    const mustLeave = this.oiStarts.length + 1 - Math.floor(ceiling * this.oiHistLimit);
    const last = this.oiStarts[Math.min(Math.max(mustLeave, 1), this.oiStarts.length) - 1];
    return last === undefined ? OI_WINDOW : Math.max(1, last + OI_WINDOW - now);
  }

  /** Reports an `X-MBX-USED-WEIGHT-1M` header. Binance counts by the minute the request arrived in. */
  noteHeader(usedWeight: number, requestStartedAtMs: number): void {
    this.roll();
    if (!Number.isFinite(usedWeight) || Math.floor(requestStartedAtMs / MINUTE) !== this.minute) return;
    this.header = Math.max(this.header, usedWeight);
  }

  setWeightLimit(limit: number): void {
    if (Number.isFinite(limit) && limit > 0) this.weightLimit = limit;
  }

  snapshot(): BudgetSnapshot {
    this.roll();
    return {
      weight: { used: this.usedWeight(), limit: this.weightLimit },
      oiHist: { used: this.oiStarts.length, limit: this.oiHistLimit },
    };
  }

  private ceiling(lane: Lane, cost: Cost): number | null {
    return this.ceilings[cost.budget][lane];
  }

  /**
   * Our own count covers a burst before any response is back; the header covers what other
   * programs on this IP spend. Requests in flight may not be in the last header yet.
   */
  private usedWeight(): number {
    return Math.max(this.local, this.header + this.inFlight);
  }

  private roll(): void {
    const now = this.now();
    const minute = Math.floor(now / MINUTE);
    if (minute !== this.minute) {
      this.minute = minute;
      this.local = 0;
      this.header = 0;
    }
    const cutoff = now - OI_WINDOW;
    let drop = 0;
    while (drop < this.oiStarts.length && this.oiStarts[drop]! <= cutoff) drop++;
    if (drop > 0) this.oiStarts.splice(0, drop);
  }

  private pump(): void {
    let wake = Infinity;
    for (const lane of LANES) {
      const queue = this.queues[lane];
      // A request blocked on one budget must not hold up one behind it that uses the other.
      const blocked = new Set<Cost['budget']>();
      for (let i = 0; i < queue.length; ) {
        if (this.running >= this.concurrency) return; // a finishing request pumps again
        const job = queue[i]!;
        if (!blocked.has(job.cost.budget) && this.hasRoom(lane, job.cost)) {
          queue.splice(i, 1);
          if (job.wanted && !job.wanted()) job.drop();
          else job.start();
        } else {
          blocked.add(job.cost.budget);
          wake = Math.min(wake, this.retryInMs(lane, job.cost));
          i++;
        }
      }
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (wake !== Infinity) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, Math.max(1, wake));
      this.timer.unref?.();
    }
  }
}
