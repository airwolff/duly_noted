import Anthropic, {
  APIConnectionError,
  APIError,
  InternalServerError,
  RateLimitError,
} from '@anthropic-ai/sdk';

/**
 * Thin wrapper around the Anthropic SDK that issues a single structured-output
 * call (ADR 0018: native `output_config.format`, no instructor-style
 * post-processing). Returns the parsed JSON as `unknown` so the caller is
 * forced to Zod-validate before any DB write per CLAUDE.md §6.
 *
 * Adaptive thinking is on (SPEC §Stage 4; audit 2026-12-11 Q1). On Opus 4.7
 * it must be requested explicitly: with no `thinking` field the model runs
 * without thinking. Thinking tokens count against `max_tokens`, so every
 * caller's cap includes headroom for them; the cap is a ceiling, and only
 * generated tokens are billed.
 *
 * Implements SPEC §Stage 4's retry policy — three retries scoped to
 * transient errors only: connection errors (incl. timeout subclass), 5xx,
 * and 429. Each wait honors the response's `retry-after-ms` / `retry-after`
 * header when present (capped), else the fixed 1s, 4s, 16s schedule.
 * Auth/4xx/parse errors propagate immediately. The SDK is configured with
 * `maxRetries: 0` so its own retry behavior does not stack on top.
 *
 * A refusal or a `max_tokens` truncation throws an error naming the stop
 * reason before any parse, so the meeting's `last_error` says what happened
 * (audit 2026-12-11 Q5).
 */

export interface CallStructuredArgs {
  systemPrompt: string;
  userPrompt: string;
  jsonSchema: Readonly<Record<string, unknown>>;
  maxTokens?: number;
}

export type CallStructured = (args: CallStructuredArgs) => Promise<unknown>;

type CreateMessage = (
  params: Anthropic.MessageCreateParamsNonStreaming,
) => Promise<Anthropic.Message>;

export interface AnthropicCallerDeps {
  /** Test seam: replaces `client.messages.create`. */
  create?: CreateMessage;
  /** Test seam: replaces the real timer between retries. */
  sleep?: (ms: number) => Promise<void>;
}

const MODEL = 'claude-opus-4-7';
const DEFAULT_MAX_TOKENS = 16000;
const RETRY_DELAYS_MS = [1000, 4000, 16000];
// A server-suggested wait longer than this is clamped, so one header can't
// stall the worker's single tick for minutes.
export const MAX_RETRY_AFTER_MS = 60_000;

async function realSleep(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isRetriable(err: unknown): boolean {
  return (
    err instanceof APIConnectionError ||
    err instanceof InternalServerError ||
    err instanceof RateLimitError
  );
}

/**
 * The wait the server asked for, in ms, or null when it gave none we can
 * read. `retry-after-ms` first, then `retry-after` as seconds or an
 * HTTP-date.
 */
export function retryAfterMs(err: unknown, now: number = Date.now()): number | null {
  if (!(err instanceof APIError) || !err.headers) return null;
  const ms = err.headers.get('retry-after-ms');
  if (ms !== null) {
    const value = Number.parseFloat(ms);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const after = err.headers.get('retry-after');
  if (after !== null) {
    const seconds = Number.parseFloat(after);
    if (Number.isFinite(seconds) && seconds >= 0 && /^\s*[\d.]+\s*$/.test(after)) {
      return seconds * 1000;
    }
    const date = Date.parse(after);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  return null;
}

async function withRetry<T>(
  fn: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetriable(err)) throw err;
      lastErr = err;
      if (attempt === RETRY_DELAYS_MS.length) break;
      const suggested = retryAfterMs(err);
      const delay =
        suggested !== null ? Math.min(suggested, MAX_RETRY_AFTER_MS) : RETRY_DELAYS_MS[attempt];
      if (delay !== undefined) {
        await sleep(delay);
      }
    }
  }
  throw lastErr;
}

function describeStop(response: Anthropic.Message, maxTokens: number): string | null {
  if (response.stop_reason === 'refusal') {
    const details = response.stop_details;
    const category = details?.category ?? 'unspecified';
    const explanation = details?.explanation ? `: ${details.explanation}` : '';
    return `anthropic refusal (category=${category})${explanation}`;
  }
  if (response.stop_reason === 'max_tokens') {
    return `anthropic response truncated at max_tokens=${maxTokens}`;
  }
  return null;
}

/**
 * Build a CallStructured function bound to a given API key. The factory
 * shape is what gets injected into the segmentation handler's deps so tests
 * can substitute a stub implementation directly.
 */
export function createAnthropicCaller(
  apiKey: string,
  deps: AnthropicCallerDeps = {},
): CallStructured {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const create: CreateMessage = deps.create ?? ((params) => client.messages.create(params));
  const sleep = deps.sleep ?? realSleep;
  return async function callStructured(args: CallStructuredArgs): Promise<unknown> {
    const maxTokens = args.maxTokens ?? DEFAULT_MAX_TOKENS;
    return withRetry(async () => {
      const response = await create({
        model: MODEL,
        max_tokens: maxTokens,
        thinking: { type: 'adaptive' },
        system: args.systemPrompt,
        messages: [{ role: 'user', content: args.userPrompt }],
        output_config: {
          format: {
            type: 'json_schema',
            schema: args.jsonSchema,
          },
        },
      });
      const stopped = describeStop(response, maxTokens);
      if (stopped) throw new Error(stopped);
      // Thinking blocks come first; the structured output is the text block.
      const textBlock = response.content.find((block) => block.type === 'text');
      if (!textBlock || textBlock.type !== 'text') {
        throw new Error(
          `anthropic response missing text block (stop_reason=${String(response.stop_reason)})`,
        );
      }
      return JSON.parse(textBlock.text) as unknown;
    }, sleep);
  };
}
