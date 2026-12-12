import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./pipeline/run.js', () => ({
  runPipelineOnce: vi.fn(async () => ({ kind: 'idle' })),
}));

import { runPipelineOnce } from './pipeline/run.js';
import type { RunDeps } from './pipeline/run.js';
import { startPollLoop } from './poll-loop.js';

const deps = {} as RunDeps;

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('startPollLoop reaping (audit 2026-12-11 F3)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(runPipelineOnce).mockClear();
  });

  it('reaps before the first tick, then at most once per interval', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let clock = 0;
    const order: string[] = [];
    const reap = vi.fn(async () => {
      order.push('reap');
      return 0;
    });
    vi.mocked(runPipelineOnce).mockImplementation(async () => {
      order.push('tick');
      return { kind: 'idle' };
    });

    const handle = startPollLoop(deps, {
      intervalMs: 10,
      reap,
      reapIntervalMs: 100,
      now: () => clock,
    });
    await flush();
    expect(order).toEqual(['reap', 'tick']);

    // Ticks inside the reap interval don't reap.
    clock = 50;
    await vi.advanceTimersByTimeAsync(10);
    expect(reap).toHaveBeenCalledTimes(1);

    clock = 150;
    await vi.advanceTimersByTimeAsync(10);
    expect(reap).toHaveBeenCalledTimes(2);

    await handle.stop();
  });

  it('logs a reap failure and still runs the tick', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const reap = vi.fn(async () => {
      throw new Error('rpc down');
    });

    const handle = startPollLoop(deps, { intervalMs: 60_000, reap });
    await flush();
    await handle.stop();

    expect(runPipelineOnce).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls.some((c) => String(c[0]).includes('rpc down'))).toBe(true);
  });
});
