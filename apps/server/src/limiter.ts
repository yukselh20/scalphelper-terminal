export type Priority = 'high' | 'low';

interface Job {
  start: () => void;
}

/** Runs at most `concurrency` jobs at once. Queued high-priority jobs always start before low ones. */
export class PriorityLimiter {
  private running = 0;
  private readonly high: Job[] = [];
  private readonly low: Job[] = [];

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
      (priority === 'high' ? this.high : this.low).push({ start });
      this.next();
    });
  }

  private next(): void {
    while (this.running < this.concurrency) {
      const job = this.high.shift() ?? this.low.shift();
      if (!job) return;
      job.start();
    }
  }
}
