import { ZodError } from 'zod';
import { isRetryTrigger, type QualityFlag } from '@duly-noted/shared';

/**
 * Shared pieces of the quality retry gate (segment.ts and summarize.ts): a
 * chapter or summary that fails a wording check (RETRY_TRIGGER_CHECKS) is
 * regenerated once with the problems named. Like the length retry, this is a
 * retry of one LLM call inside a stage, not a retry of a failed meeting.
 */

/** The trigger flags among `flags`, keeping their order. */
export function retryTriggers(flags: QualityFlag[]): QualityFlag[] {
  return flags.filter(isRetryTrigger);
}

/** One line per flag: its detail text. */
export function problemLines(flags: QualityFlag[]): string {
  return flags.map((f) => f.detail).join('\n');
}

/**
 * A log-safe description of a failed LLM call or parse. Parse errors are
 * reduced to their issue paths and codes, and JSON errors to a fixed string,
 * because their messages can quote model output, which can quote the
 * transcript.
 */
export function describeLlmError(err: unknown, step: string): string {
  if (err instanceof ZodError) {
    return `invalid ${step} output (${err.issues.map((i) => `${i.path.join('.')}:${i.code}`).join(', ')})`;
  }
  if (err instanceof SyntaxError) return `invalid JSON in ${step} output`;
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/\s+/g, ' ').slice(0, 200);
}

/**
 * One line per retry. Never pass titles, descriptions, terms or transcript
 * text: they can name residents. A retry that threw or failed validation
 * logs flags_after=failed and a log-safe error.
 */
export function logQualityRetry(args: {
  meetingId: string;
  target: string;
  flagsBefore: number;
  flagsAfter: number | 'failed';
  kept: 'retry' | 'original';
  error?: string;
}): void {
  const line = `quality-retry meeting_id=${args.meetingId} target=${args.target} flags_before=${args.flagsBefore} flags_after=${args.flagsAfter} kept=${args.kept}`;
  if (args.error === undefined) console.log(line);
  else console.warn(`${line} error=${args.error}`);
}
