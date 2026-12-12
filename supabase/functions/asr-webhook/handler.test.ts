import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { createHandler, HEADER_NAME } from './handler.ts';
import {
  fakeFetch,
  fakeSupabase,
  type FakeHandlers,
  hasOp,
  jsonRequest,
  type QueryCall,
} from '../_test/fake-supabase.ts';

const SECRET = 'test-webhook-secret';
const MEETING_ID = '00000000-0000-0000-0000-000000000001';

function isLookup(call: QueryCall): boolean {
  return call.table === 'meetings' && hasOp(call, 'select');
}
function isUpdate(call: QueryCall): boolean {
  return call.table === 'meetings' && hasOp(call, 'update');
}

function setup(meetingStatus: string | null, handlers: FakeHandlers = {}) {
  const db = fakeSupabase({
    query: (call) => {
      if (isLookup(call) && !isUpdate(call)) {
        return {
          data: meetingStatus === null ? null : { id: MEETING_ID, status: meetingStatus },
          error: null,
        };
      }
      if (isUpdate(call) && hasOp(call, 'select')) {
        return { data: [{ id: MEETING_ID }], error: null };
      }
      return { data: null, error: null };
    },
    ...handlers,
  });
  const vendor = fakeFetch(
    () =>
      new Response(JSON.stringify({ id: 'tr_1', status: 'completed', text: 'hello' }), {
        status: 200,
      }),
  );
  const handler = createHandler({
    supabase: db.client,
    webhookSecret: SECRET,
    asrApiKey: 'test-asr-key',
    fetch: vendor.fetch,
  });
  return { db, vendor, handler };
}

function webhook(body: unknown, secret: string | null = SECRET): Request {
  return jsonRequest(body, secret === null ? {} : { [HEADER_NAME]: secret });
}

Deno.test('rejects a missing auth header before any side effect', async () => {
  const { db, vendor, handler } = setup('transcribing');
  const res = await handler(webhook({ transcript_id: 'tr_1', status: 'completed' }, null));
  strictEqual(res.status, 401);
  strictEqual(db.queries.length, 0);
  strictEqual(db.uploads.length, 0);
  strictEqual(vendor.urls.length, 0);
});

Deno.test('rejects a wrong auth header before any side effect', async () => {
  const { db, vendor, handler } = setup('transcribing');
  const res = await handler(webhook({ transcript_id: 'tr_1', status: 'completed' }, 'nope'));
  strictEqual(res.status, 401);
  strictEqual(db.queries.length, 0);
  strictEqual(vendor.urls.length, 0);
});

Deno.test('rejects a non-POST method', async () => {
  const { db, handler } = setup('transcribing');
  const res = await handler(jsonRequest(null, { [HEADER_NAME]: SECRET }, 'GET'));
  strictEqual(res.status, 405);
  strictEqual(db.queries.length, 0);
});

Deno.test('rejects a payload without transcript_id', async () => {
  const { db, handler } = setup('transcribing');
  const res = await handler(webhook({ status: 'completed' }));
  strictEqual(res.status, 400);
  strictEqual(db.queries.length, 0);
});

Deno.test('completed: stores the transcript, then advances only a transcribing row', async () => {
  const { db, vendor, handler } = setup('transcribing');
  const res = await handler(webhook({ transcript_id: 'tr_1', status: 'completed' }));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { ok: true });
  deepStrictEqual(vendor.urls, ['https://api.assemblyai.com/v2/transcript/tr_1']);
  deepStrictEqual(db.uploads, [
    { bucket: 'meeting-artifacts', path: `meetings/${MEETING_ID}/transcript.json` },
  ]);
  const updates = db.queries.filter(isUpdate);
  strictEqual(updates.length, 1);
  const update = updates[0]!;
  strictEqual(
    hasOp(update, 'update', {
      transcript_url: `meetings/${MEETING_ID}/transcript.json`,
      status: 'segmenting',
    }),
    true,
  );
  strictEqual(hasOp(update, 'eq', 'id', MEETING_ID), true);
  strictEqual(hasOp(update, 'eq', 'status', 'transcribing'), true);
});

Deno.test('duplicate delivery after the row moved on is a no-op', async () => {
  const { db, vendor, handler } = setup('segmenting');
  const res = await handler(webhook({ transcript_id: 'tr_1', status: 'completed' }));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { ok: true, note: 'already_processed' });
  strictEqual(db.queries.filter(isUpdate).length, 0);
  strictEqual(db.uploads.length, 0);
  strictEqual(vendor.urls.length, 0);
});

Deno.test('unknown transcript_id is acknowledged without writes', async () => {
  const { db, handler } = setup(null);
  const res = await handler(webhook({ transcript_id: 'tr_x', status: 'completed' }));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { ok: true, note: 'no_meeting' });
  strictEqual(db.queries.filter(isUpdate).length, 0);
});

Deno.test(
  'vendor error marks only a transcribing row failed, with the vendor message',
  async () => {
    const { db, vendor, handler } = setup('transcribing');
    const res = await handler(
      webhook({ transcript_id: 'tr_1', status: 'error', error: 'audio too short' }),
    );
    strictEqual(res.status, 200);
    deepStrictEqual(await res.json(), { ok: true, note: 'marked_failed' });
    strictEqual(vendor.urls.length, 0);
    const updates = db.queries.filter(isUpdate);
    strictEqual(updates.length, 1);
    const update = updates[0]!;
    const fields = update.ops.find((o) => o.op === 'update')!.args[0] as Record<string, unknown>;
    strictEqual(fields.status, 'failed');
    strictEqual(fields.last_error, 'audio too short');
    strictEqual(typeof fields.failed_at, 'string');
    strictEqual(hasOp(update, 'eq', 'status', 'transcribing'), true);
  },
);

Deno.test('storage failure leaves the row in transcribing', async () => {
  const { db, handler } = setup('transcribing', {
    upload: () => ({ data: null, error: { message: 'bucket gone' } }),
  });
  const res = await handler(webhook({ transcript_id: 'tr_1', status: 'completed' }));
  strictEqual(res.status, 500);
  strictEqual(db.queries.filter(isUpdate).length, 0);
});
