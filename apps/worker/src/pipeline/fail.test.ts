import { describe, expect, it } from 'vitest';
import { failRun, markFailed } from './fail.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@duly-noted/db';

interface UpdateCall {
  patch: Record<string, unknown>;
  filters: { column: string; value: string }[];
}

// Mimics `.update(patch).eq(...).eq(...).select('id')`. `matched` is the
// rows the guarded update finds: empty when the row left its status.
function makeStubClient(options: { matched?: boolean; error?: string } = {}): {
  client: SupabaseClient<Database>;
  calls: UpdateCall[];
} {
  const calls: UpdateCall[] = [];
  const client = {
    from() {
      return {
        update(patch: Record<string, unknown>) {
          const filters: { column: string; value: string }[] = [];
          const chain = {
            eq(column: string, value: string) {
              filters.push({ column, value });
              return chain;
            },
            select() {
              calls.push({ patch, filters });
              if (options.error) {
                return Promise.resolve({ data: null, error: { message: options.error } });
              }
              const id = filters[0]?.value;
              return Promise.resolve({
                data: options.matched === false ? [] : [{ id }],
                error: null,
              });
            },
          };
          return chain;
        },
      };
    },
  } as unknown as SupabaseClient<Database>;
  return { client, calls };
}

describe('markFailed', () => {
  it('writes status, last_error and failed_at, filtered by id and the claimed status', async () => {
    const { client, calls } = makeStubClient();
    expect(await markFailed(client, 'meeting-1', 'yt-dlp died', 'extracting')).toBe(true);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.patch.status).toBe('failed');
    expect(call.patch.last_error).toBe('yt-dlp died');
    expect(typeof call.patch.failed_at).toBe('string');
    expect(call.filters).toEqual([
      { column: 'id', value: 'meeting-1' },
      { column: 'status', value: 'extracting' },
    ]);
  });

  it('returns false when the row has left the claimed status', async () => {
    const { client } = makeStubClient({ matched: false });
    expect(await markFailed(client, 'meeting-4', 'boom', 'chaptering')).toBe(false);
  });

  it('truncates last_error at 4000 chars', async () => {
    const { client, calls } = makeStubClient();
    await markFailed(client, 'meeting-2', 'x'.repeat(5000), 'extracting');
    expect((calls[0]!.patch.last_error as string).length).toBe(4000);
  });

  it('throws when the update returns an error', async () => {
    const { client } = makeStubClient({ error: 'rls denied' });
    await expect(markFailed(client, 'meeting-3', 'boom', 'extracting')).rejects.toThrow(
      /rls denied/,
    );
  });
});

describe('failRun', () => {
  it('reports failed when the row was marked', async () => {
    const { client } = makeStubClient();
    expect(await failRun(client, 'meeting-5', 'boom', 'summarizing_inflight')).toEqual({
      kind: 'failed',
      meetingId: 'meeting-5',
      message: 'boom',
    });
  });

  it('reports lost when the row had moved on', async () => {
    const { client } = makeStubClient({ matched: false });
    expect(await failRun(client, 'meeting-6', 'boom', 'summarizing_inflight')).toEqual({
      kind: 'lost',
      meetingId: 'meeting-6',
      message: 'boom',
    });
  });
});
