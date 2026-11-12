import { describe, expect, it } from 'vitest';
import { PriorityLimiter } from './limiter';

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('PriorityLimiter', () => {
  it('never runs more than the concurrency at once', async () => {
    const limiter = new PriorityLimiter(3);
    let running = 0;
    let peak = 0;
    const jobs = Array.from({ length: 12 }, () =>
      limiter.run(async () => {
        running++;
        peak = Math.max(peak, running);
        await tick();
        running--;
      }, 'low'),
    );
    await Promise.all(jobs);
    expect(peak).toBe(3);
  });

  it('starts a later high-priority job before queued low-priority jobs', async () => {
    const limiter = new PriorityLimiter(2);
    const order: string[] = [];
    const gates = Array.from({ length: 20 }, () => deferred());
    const lows = gates.map((gate, i) =>
      limiter.run(async () => {
        order.push(`low${i}`);
        await gate.promise;
      }, 'low'),
    );
    const high = limiter.run(async () => {
      order.push('high');
    }, 'high');
    await tick();
    expect(order).toEqual(['low0', 'low1']);
    gates[0]!.resolve();
    await high;
    expect(order[2]).toBe('high');
    gates.forEach((g) => g.resolve());
    await Promise.all(lows);
    expect(order).toHaveLength(21);
  });

  it('frees the slot when a job rejects', async () => {
    const limiter = new PriorityLimiter(1);
    await expect(limiter.run(async () => Promise.reject(new Error('boom')), 'low')).rejects.toThrow('boom');
    await expect(limiter.run(async () => 'ok', 'low')).resolves.toBe('ok');
  });

  it('runs queued jobs in priority order: high, then normal, then low', async () => {
    const limiter = new PriorityLimiter(1);
    const order: string[] = [];
    const gate = deferred();
    const first = limiter.run(async () => {
      await gate.promise;
    }, 'low');
    const jobs = [
      limiter.run(async () => void order.push('low1'), 'low'),
      limiter.run(async () => void order.push('low2'), 'low'),
      limiter.run(async () => void order.push('normal'), 'normal'),
      limiter.run(async () => void order.push('high'), 'high'),
    ];
    gate.resolve();
    await Promise.all([first, ...jobs]);
    expect(order).toEqual(['high', 'normal', 'low1', 'low2']);
  });

  it('returns the job result', async () => {
    await expect(new PriorityLimiter(1).run(async () => 42, 'high')).resolves.toBe(42);
  });
});
