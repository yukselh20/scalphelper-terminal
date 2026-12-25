import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { makeFetcher } from './listing';
import { runCommand } from './pipeline';

// `npm run backtest -- <command>`: the cache goes to `.cache/backtest`, runs to `backtest-out`,
// both at the repository root and both ignored by git.

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

function commit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    console.log(`${question} (not a terminal: pass --yes to proceed)`);
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

const code = await runCommand(process.argv.slice(2), {
  fetch: makeFetcher(),
  root: join(repoRoot, '.cache', 'backtest'),
  outDir: join(repoRoot, 'backtest-out'),
  now: () => Date.now(),
  log: (msg) => console.log(msg),
  confirm,
  commit: commit(),
});
process.exitCode = code;
