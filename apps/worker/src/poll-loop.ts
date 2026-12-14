import type { RunDeps, RunOutcome } from './pipeline/run.js';
import { runPipelineOnce } from './pipeline/run.js';

const DEFAULT_INTERVAL_MS = 5000;
const DEFAULT_REAP_INTERVAL_MS = 15 * 60 * 1000;

export interface PollLoopHandle {
  stop: () => Promise<void>;
}

export interface PollLoopOptions {
  intervalMs?: number;
  onError?: (err: unknown) => void;
  /**
   * Fails meetings stranded in-flight (reap.ts). Runs on the first tick and
   * then at most every reapIntervalMs, before the pipeline step, so this
   * worker's own work is never in flight when it runs.
   */
  reap?: () => Promise<number>;
  reapIntervalMs?: number;
  now?: () => number;
}

function logOutcome(outcome: RunOutcome): void {
  switch (outcome.kind) {
    case 'idle':
      console.log(`worker tick ${new Date().toISOString()} no work`);
      return;
    case 'submitted':
      console.log(
        `worker tick ${new Date().toISOString()} submitted meeting=${outcome.meetingId} transcript=${outcome.transcriptId}`,
      );
      return;
    case 'segmented':
      console.log(
        `worker tick ${new Date().toISOString()} segmented meeting=${outcome.meetingId} segments=${outcome.segmentCount}`,
      );
      return;
    case 'summarized':
      console.log(
        `worker tick ${new Date().toISOString()} summarized meeting=${outcome.meetingId}`,
      );
      return;
    case 'embedded':
      console.log(
        `worker tick ${new Date().toISOString()} embedded meeting=${outcome.meetingId} segments=${outcome.segmentCount}`,
      );
      return;
    case 'failed':
      console.error(
        `worker tick ${new Date().toISOString()} failed meeting=${outcome.meetingId} message=${outcome.message}`,
      );
      return;
    case 'lost':
      console.error(
        `worker tick ${new Date().toISOString()} lost meeting=${outcome.meetingId} status changed while the worker held it; row left as is. message=${outcome.message}`,
      );
      return;
  }
}

/**
 * Continuous poll loop. Calls runPipelineOnce on each tick. The loop runs
 * sequentially — at most one meeting in flight per worker at a time, which
 * is what the Stage 1 throughput target needs (~6 meetings/day).
 */
export function startPollLoop(deps: RunDeps, options: PollLoopOptions = {}): PollLoopHandle {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const reapIntervalMs = options.reapIntervalMs ?? DEFAULT_REAP_INTERVAL_MS;
  const now = options.now ?? Date.now;
  let lastReapAt: number | null = null;
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let activeTick: Promise<void> = Promise.resolve();

  const maybeReap = async (): Promise<void> => {
    if (!options.reap) return;
    if (lastReapAt !== null && now() - lastReapAt < reapIntervalMs) return;
    lastReapAt = now();
    try {
      const reaped = await options.reap();
      if (reaped > 0) {
        console.warn(
          `worker reap ${new Date().toISOString()} marked ${reaped} stale in-flight meeting(s) failed`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`worker reap error ${new Date().toISOString()} ${message}`);
    }
  };

  const tick = async (): Promise<void> => {
    try {
      await maybeReap();
      const outcome = await runPipelineOnce(deps);
      logOutcome(outcome);
    } catch (err) {
      if (options.onError) {
        options.onError(err);
      } else {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`worker tick error ${new Date().toISOString()} ${message}`);
      }
    } finally {
      if (!stopping) {
        timer = setTimeout(() => {
          activeTick = tick();
        }, intervalMs);
      }
    }
  };

  activeTick = tick();

  return {
    stop: async () => {
      stopping = true;
      if (timer) clearTimeout(timer);
      await activeTick;
    },
  };
}
