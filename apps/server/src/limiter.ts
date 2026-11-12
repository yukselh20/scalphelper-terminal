export type Priority = 'high' | 'normal' | 'low';

interface Job {
  start: () => void;
}

/** Runs at most `concurrency` jobs at once. Queued jobs start in priority order: high, normal, low. */
export class PriorityLimiter {
  private running = 0;
  private readonly queues: Record<Priority, Job[]> = { high: [], normal: [], low: [] };

  constructor(private readonly concurrency: number) {}

  run<T>(fn: () => Promise<T>, priority: Priority): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running++;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            this.running--;
            this.next();
          });
      };
      this.queues[priority].push({ start });
      this.next();
    });
  }

  private next(): void {
    while (this.running < this.concurrency) {
      const job = this.queues.high.shift() ?? this.queues.normal.shift() ?? this.queues.low.shift();
      if (!job) return;
      job.start();
    }
  }
}
