import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Budget, type Lane } from './budget';
import { loadConfig } from './config';
import type { Cost } from './weights';

const ceilings = loadConfig({}).ceilings;
const W = (weight: number): Cost => ({ budget: 'weight', weight });
const OI: Cost = { budget: 'oiHist' };
/** Start of a minute, so tests control exactly where in the window they are. */
const T0 = 1_794_441_600_000;

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const tick = () => vi.advanceTimersByTimeAsync(0);

describe('Budget', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  const make = (concurrency = 50) => new Budget({ ceilings, concurrency });

  /** Spends weight at once through the active lane with requests that finish immediately. */
  async function spend(budget: Budget, weight: number) {
    await budget.run('active', W(weight), async () => {});
  }

  it('has the design ceilings by default', () => {
    expect(ceilings.weight).toEqual({ active: 0.95, reference: 0.9, preload: 0.85, alerts: 0.85, sweep: 0.8, backfill: null });
    expect(ceilings.oiHist).toEqual({ active: 0.9, reference: 0.85, preload: 0.6, alerts: 0.6, sweep: null, backfill: 0.4 });
  });

  it('reads the alerts lane ceilings from the environment too', () => {
    const custom = loadConfig({ CEIL_WEIGHT_ALERTS: '50', CEIL_OIHIST_ALERTS: '30' }).ceilings;
    expect(custom.weight.alerts).toBe(0.5);
    expect(custom.oiHist.alerts).toBe(0.3);
  });

  it('starts a queued alerts request after a preload request queued later', async () => {
    const budget = make(1);
    const gate = deferred();
    void budget.run('active', W(1), () => gate.promise);
    await tick();
    const order: Lane[] = [];
    const alerts = budget.run('alerts', W(1), async () => void order.push('alerts'));
    const preload = budget.run('preload', W(1), async () => void order.push('preload'));
    gate.resolve();
    await Promise.all([alerts, preload]);
    expect(order).toEqual(['preload', 'alerts']);
  });

  it('tells onStart the lane and cost of each request it starts, not of one dropped', async () => {
    const started: [Lane, string][] = [];
    const budget = new Budget({ ceilings, concurrency: 5, onStart: (lane, cost) => void started.push([lane, cost.budget]) });
    await budget.run('alerts', OI, async () => {});
    await budget.run('sweep', W(1), async () => {});
    await budget.run('alerts', OI, async () => {}, { wanted: () => false }).catch(() => {});
    expect(started).toEqual([
      ['alerts', 'oiHist'],
      ['sweep', 'weight'],
    ]);
  });

  it('the alerts lane stops at 60 % of the OI-history limit', async () => {
    const budget = make(2000);
    for (let i = 0; i < 600; i++) await budget.run('alerts', OI, async () => {});
    expect(budget.hasRoom('alerts', OI)).toBe(false);
    expect(budget.hasRoom('active', OI)).toBe(true);
    expect(budget.hasRoom('alerts', W(1))).toBe(true);
  });

  it('reads ceilings from the environment, in percent', () => {
    const custom = loadConfig({ CEIL_WEIGHT_SWEEP: '70', CEIL_OIHIST_PRELOAD: '50', CEIL_WEIGHT_ACTIVE: 'nonsense' }).ceilings;
    expect(custom.weight.sweep).toBe(0.7);
    expect(custom.oiHist.preload).toBe(0.5);
    expect(custom.weight.active).toBe(0.95);
  });

  it('runs a request and counts its weight', async () => {
    const budget = make();
    await expect(budget.run('active', W(5), async () => 'ok')).resolves.toBe('ok');
    expect(budget.snapshot()).toEqual({ weight: { used: 5, limit: 2400 }, oiHist: { used: 0, limit: 1000 } });
  });

  it('drops a queued request that is no longer wanted when its turn comes: not sent, not counted', async () => {
    const budget = make();
    await spend(budget, 2040); // the preload lane is at its 85 % ceiling
    let wanted = true;
    let sent = 0;
    const queued = budget.run('preload', W(20), async () => void sent++, { wanted: () => wanted });
    await tick();
    expect(sent).toBe(0);
    wanted = false;
    const settled = expect(queued).rejects.toThrow('no longer wanted');
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
    expect(sent).toBe(0);
    expect(budget.snapshot().weight.used).toBe(0);
  });

  it('runs a queued request that is still wanted', async () => {
    const budget = make();
    await expect(budget.run('preload', W(20), async () => 'ok', { wanted: () => true })).resolves.toBe('ok');
    expect(budget.snapshot().weight.used).toBe(20);
  });

  it('stops a burst at the ceiling from its own estimate, before any response arrives', async () => {
    const budget = make(5000);
    const gate = deferred();
    let started = 0;
    for (let i = 0; i < 2000; i++) {
      void budget.run('sweep', W(1), () => {
        started++;
        return gate.promise;
      });
    }
    await tick();
    expect(started).toBe(1920); // 80 % of 2,400
    gate.resolve();
  });

  it('applies each lane\'s weight ceiling', async () => {
    const budget = make();
    await spend(budget, 1900);
    expect(budget.hasRoom('sweep', W(20))).toBe(true);
    expect(budget.hasRoom('sweep', W(21))).toBe(false);
    await spend(budget, 140); // 2,040 = 85 %
    expect(budget.hasRoom('preload', W(1))).toBe(false);
    expect(budget.hasRoom('reference', W(120))).toBe(true);
    expect(budget.hasRoom('active', W(240))).toBe(true);
    expect(budget.hasRoom('active', W(241))).toBe(false);
  });

  it('takes the weight header as the truth when other programs spend too', async () => {
    const budget = make();
    await spend(budget, 10);
    budget.noteHeader(1500, Date.now());
    expect(budget.snapshot().weight.used).toBe(1500);
    // Requests still in flight are added to the header value.
    const gate = deferred();
    void budget.run('active', W(100), () => gate.promise);
    await tick();
    expect(budget.snapshot().weight.used).toBe(1600);
    gate.resolve();
    await tick();
    expect(budget.snapshot().weight.used).toBe(1500);
  });

  it('makes a blocked request wait for the next minute, then runs it', async () => {
    const budget = make();
    await spend(budget, 1920);
    let ran = false;
    const waiting = budget.run('sweep', W(1), async () => {
      ran = true;
    });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(ran).toBe(false);
    expect(budget.retryInMs('sweep', W(1))).toBe(1000);
    await vi.advanceTimersByTimeAsync(1100);
    await waiting;
    expect(ran).toBe(true);
    expect(budget.snapshot().weight.used).toBe(1);
  });

  it('ignores a header for a request that was sent in the previous minute', async () => {
    const budget = make();
    const sentAt = Date.now();
    await vi.advanceTimersByTimeAsync(60_500);
    budget.noteHeader(2300, sentAt);
    expect(budget.snapshot().weight.used).toBe(0);
    expect(budget.hasRoom('sweep', W(1))).toBe(true);
  });

  it('starts waiting requests in lane order when room appears', async () => {
    const budget = make();
    await spend(budget, 2280); // the active ceiling: everything waits
    const order: Lane[] = [];
    const lanes: Lane[] = ['sweep', 'preload', 'active', 'reference'];
    const all = lanes.map((lane) => budget.run(lane, W(1), async () => void order.push(lane)));
    await tick();
    expect(order).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all(all);
    expect(order).toEqual(['active', 'reference', 'preload', 'sweep']);
  });

  it('lets the active lane through while lower lanes wait', async () => {
    const budget = make();
    await spend(budget, 2040);
    let preloaded = false;
    void budget.run('preload', W(2), async () => void (preloaded = true));
    await expect(budget.run('active', W(2), async () => 'now')).resolves.toBe('now');
    expect(preloaded).toBe(false);
  });

  it('runs at most `concurrency` requests at once and starts the next when one finishes', async () => {
    const budget = make(2);
    const gates = [deferred(), deferred(), deferred()];
    let started = 0;
    for (const gate of gates) void budget.run('sweep', W(1), () => (started++, gate.promise));
    await tick();
    expect(started).toBe(2);
    gates[0]!.resolve();
    await tick();
    expect(started).toBe(3);
    gates[1]!.resolve();
    gates[2]!.resolve();
  });

  it('frees the slot of a failed request and keeps its weight counted', async () => {
    const budget = make(1);
    await expect(budget.run('active', W(5), async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(budget.run('active', W(1), async () => 'next')).resolves.toBe('next');
    expect(budget.snapshot().weight.used).toBe(6);
  });

  it('counts OI-history requests in a sliding 5-minute window per lane', async () => {
    const budget = make(2000);
    for (let i = 0; i < 400; i++) await budget.run('backfill', OI, async () => {});
    expect(budget.hasRoom('backfill', OI)).toBe(false);
    expect(budget.hasRoom('preload', OI)).toBe(true);
    for (let i = 0; i < 200; i++) await budget.run('preload', OI, async () => {});
    expect(budget.snapshot().oiHist).toEqual({ used: 600, limit: 1000 });
    expect(budget.hasRoom('preload', OI)).toBe(false);
    expect(budget.hasRoom('active', OI)).toBe(true);
    // OI history does not spend request weight, and the other way round.
    expect(budget.snapshot().weight.used).toBe(0);

    let ran = false;
    const waiting = budget.run('preload', OI, async () => void (ran = true));
    await vi.advanceTimersByTimeAsync(299_000);
    expect(ran).toBe(false);
    expect(budget.retryInMs('preload', OI)).toBe(1000);
    await vi.advanceTimersByTimeAsync(1100);
    await waiting;
    expect(ran).toBe(true);
  });

  it('rejects a lane that has no ceiling for that budget', async () => {
    const budget = make();
    await expect(budget.run('backfill', W(1), async () => {})).rejects.toThrow(/backfill/);
    await expect(budget.run('sweep', OI, async () => {})).rejects.toThrow(/sweep/);
    expect(budget.hasRoom('sweep', OI)).toBe(false);
  });

  it('uses the weight limit Binance reports', async () => {
    const budget = make();
    budget.setWeightLimit(1200);
    expect(budget.snapshot().weight.limit).toBe(1200);
    await spend(budget, 950);
    expect(budget.hasRoom('sweep', W(11))).toBe(false);
    budget.setWeightLimit(0); // nonsense from upstream is ignored
    expect(budget.snapshot().weight.limit).toBe(1200);
  });
});
