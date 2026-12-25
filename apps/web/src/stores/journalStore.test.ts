import type { JournalReply } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { createJournalStore } from './journalStore';

const reply = (rev: number): JournalReply => ({ rev, now: null, trades: [], notices: [`rev ${rev}`] });

describe('journal store', () => {
  it('several changes during a read lead to one more read', async () => {
    const answers: ((r: JournalReply) => void)[] = [];
    const store = createJournalStore(() => new Promise((resolve) => answers.push(resolve)));
    const done = store.getState().refresh();
    void store.getState().refresh();
    void store.getState().refresh();
    answers[0]!(reply(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(answers).toHaveLength(2);
    answers[1]!(reply(3));
    await done;
    expect(store.getState()).toMatchObject({ notices: ['rev 3'], loaded: true });
    expect(answers).toHaveLength(2);
  });

  it('a failed read keeps what was there and says why', async () => {
    let fail = false;
    const store = createJournalStore(async () => {
      if (fail) throw new Error('Backend offline');
      return reply(1);
    });
    await store.getState().refresh();
    fail = true;
    await store.getState().refresh();
    expect(store.getState()).toMatchObject({ notices: ['rev 1'], problem: 'Backend offline' });
  });
});
