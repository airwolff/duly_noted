import { describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { AuthenticationError, RateLimitError } from '@anthropic-ai/sdk';
import { createAnthropicCaller, MAX_RETRY_AFTER_MS, retryAfterMs } from './anthropic.js';

const ARGS = {
  systemPrompt: 'system',
  userPrompt: 'user',
  jsonSchema: { type: 'object' },
  maxTokens: 4096,
};

function message(overrides: Partial<Anthropic.Message>): Anthropic.Message {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-4-7',
    content: [],
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 1, output_tokens: 1 },
    ...overrides,
  } as unknown as Anthropic.Message;
}

function rateLimited(headers: Record<string, string>): RateLimitError {
  return new RateLimitError(429, undefined, 'rate limited', new Headers(headers));
}

describe('createAnthropicCaller', () => {
  it('requests adaptive thinking and parses the text block after thinking', async () => {
    const create = vi.fn<
      (params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>
    >(async () =>
      message({
        content: [
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'text', text: '{"ok":true}', citations: null },
        ] as Anthropic.ContentBlock[],
      }),
    );
    const call = createAnthropicCaller('key', { create, sleep: async () => {} });

    expect(await call(ARGS)).toEqual({ ok: true });
    const params = create.mock.calls[0]![0];
    expect(params.thinking).toEqual({ type: 'adaptive' });
    expect(params.max_tokens).toBe(4096);
    expect(params.model).toBe('claude-opus-4-7');
  });

  it('names a refusal and its category instead of failing to parse', async () => {
    const create = vi.fn(async () =>
      message({
        stop_reason: 'refusal',
        stop_details: {
          type: 'refusal',
          category: 'cyber',
          explanation: 'declined',
        } as Anthropic.Message['stop_details'],
        content: [{ type: 'text', text: '{"par', citations: null }] as Anthropic.ContentBlock[],
      }),
    );
    const call = createAnthropicCaller('key', { create, sleep: async () => {} });
    await expect(call(ARGS)).rejects.toThrow('anthropic refusal (category=cyber): declined');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('names a max_tokens truncation', async () => {
    const create = vi.fn(async () =>
      message({
        stop_reason: 'max_tokens',
        content: [{ type: 'text', text: '{"trunc', citations: null }] as Anthropic.ContentBlock[],
      }),
    );
    const call = createAnthropicCaller('key', { create, sleep: async () => {} });
    await expect(call(ARGS)).rejects.toThrow('truncated at max_tokens=4096');
  });

  it('waits for retry-after on a 429, then succeeds', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const create = vi
      .fn<(params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>>()
      .mockRejectedValueOnce(rateLimited({ 'retry-after': '7' }))
      .mockResolvedValueOnce(
        message({
          content: [{ type: 'text', text: '{"a":1}', citations: null }] as Anthropic.ContentBlock[],
        }),
      );
    const call = createAnthropicCaller('key', { create, sleep });

    expect(await call(ARGS)).toEqual({ a: 1 });
    expect(sleep).toHaveBeenCalledWith(7000);
  });

  it('falls back to the fixed schedule without a header, and clamps long waits', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const create = vi
      .fn<(params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>>()
      .mockRejectedValueOnce(rateLimited({}))
      .mockRejectedValueOnce(rateLimited({ 'retry-after': '3600' }))
      .mockRejectedValueOnce(rateLimited({}))
      .mockRejectedValueOnce(rateLimited({}));
    const call = createAnthropicCaller('key', { create, sleep });

    await expect(call(ARGS)).rejects.toBeInstanceOf(RateLimitError);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, MAX_RETRY_AFTER_MS, 16000]);
    expect(create).toHaveBeenCalledTimes(4);
  });

  it('does not retry an auth error', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const create = vi
      .fn<(params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>>()
      .mockRejectedValue(new AuthenticationError(401, undefined, 'bad key', new Headers()));
    const call = createAnthropicCaller('key', { create, sleep });

    await expect(call(ARGS)).rejects.toBeInstanceOf(AuthenticationError);
    expect(create).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('retryAfterMs', () => {
  it('prefers retry-after-ms', () => {
    expect(retryAfterMs(rateLimited({ 'retry-after-ms': '250', 'retry-after': '9' }))).toBe(250);
  });

  it('reads retry-after as seconds or an HTTP-date', () => {
    expect(retryAfterMs(rateLimited({ 'retry-after': '1.5' }))).toBe(1500);
    const now = Date.parse('2026-12-12T12:00:00Z');
    expect(retryAfterMs(rateLimited({ 'retry-after': 'Sat, 12 Dec 2026 12:00:30 GMT' }), now)).toBe(
      30_000,
    );
  });

  it('returns null when there is nothing usable', () => {
    expect(retryAfterMs(rateLimited({}))).toBeNull();
    expect(retryAfterMs(rateLimited({ 'retry-after': 'soon' }))).toBeNull();
    expect(retryAfterMs(new Error('not an API error'))).toBeNull();
  });
});
