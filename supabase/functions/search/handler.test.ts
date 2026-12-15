import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { createHandler, DEFAULT_MATCH_COUNT, MAX_MATCH_COUNT } from './handler.ts';
import { fakeFetch, fakeSupabase, jsonRequest } from '../_test/fake-supabase.ts';
import { EMBEDDING_DIMENSIONS } from '../../../packages/shared/src/embedding/index.ts';

const AUTH = { Authorization: 'Bearer caller-jwt' };

function setup(embeddingLength = EMBEDDING_DIMENSIONS) {
  const db = fakeSupabase({ rpc: () => ({ data: [{ segment_id: 's1' }], error: null }) });
  const openai = fakeFetch(
    () =>
      new Response(
        JSON.stringify({ data: [{ embedding: Array.from({ length: embeddingLength }, () => 0) }] }),
        { status: 200 },
      ),
  );
  const forwarded: string[] = [];
  const handler = createHandler({
    callerClient: (authHeader) => {
      forwarded.push(authHeader);
      return db.client;
    },
    openaiApiKey: 'test-openai-key',
    fetch: openai.fetch,
  });
  return { db, openai, forwarded, handler };
}

Deno.test('405 for a non-POST method', async () => {
  const { openai, handler } = setup();
  const res = await handler(jsonRequest(null, AUTH, 'GET'));
  strictEqual(res.status, 405);
  strictEqual(openai.urls.length, 0);
});

Deno.test('401 without a bearer token', async () => {
  const { openai, handler } = setup();
  const res = await handler(jsonRequest({ query: 'budget' }));
  strictEqual(res.status, 401);
  strictEqual(openai.urls.length, 0);
});

const invalidBodies: Array<[string, unknown]> = [
  ['an empty query', { query: '' }],
  ['a query over 500 characters', { query: 'x'.repeat(501) }],
  ['a missing query', {}],
  ['a non-integer match_count', { query: 'budget', match_count: 1.5 }],
  ['a zero match_count', { query: 'budget', match_count: 0 }],
  ['a match_count over the cap', { query: 'budget', match_count: MAX_MATCH_COUNT + 1 }],
  ['a board slug over 64 characters', { query: 'budget', board: 'a'.repeat(65) }],
  ['from after to', { query: 'budget', from: '2026-12-31', to: '2026-01-01' }],
  ['an unknown type', { query: 'budget', types: ['BOGUS'] }],
  ['a malformed date', { query: 'budget', from: '2026-1-1' }],
  ['an impossible from date', { query: 'budget', from: '2026-02-30' }],
  ['an impossible to date', { query: 'budget', to: '2026-13-01' }],
  ['an empty types array', { query: 'budget', types: [] }],
];
for (const [label, body] of invalidBodies) {
  Deno.test(`400 for ${label}, before any vendor call`, async () => {
    const { db, openai, handler } = setup();
    const res = await handler(jsonRequest(body, AUTH));
    strictEqual(res.status, 400);
    deepStrictEqual(await res.json(), { error: 'bad_request' });
    strictEqual(openai.urls.length, 0);
    strictEqual(db.rpcs.length, 0);
  });
}

Deno.test('400 for a body that is not JSON', async () => {
  const { openai, handler } = setup();
  const res = await handler(
    new Request('http://localhost/fn', { method: 'POST', headers: AUTH, body: 'not json' }),
  );
  strictEqual(res.status, 400);
  strictEqual(openai.urls.length, 0);
});

Deno.test('valid query runs search_segments as the caller', async () => {
  const { db, forwarded, handler } = setup();
  const res = await handler(jsonRequest({ query: 'budget' }, AUTH));
  strictEqual(res.status, 200);
  deepStrictEqual(await res.json(), { results: [{ segment_id: 's1' }] });
  deepStrictEqual(forwarded, ['Bearer caller-jwt']);
  strictEqual(db.rpcs.length, 1);
  const rpc = db.rpcs[0]!;
  strictEqual(rpc.name, 'search_segments');
  const args = rpc.args as Record<string, unknown>;
  strictEqual(args.query_text, 'budget');
  strictEqual(args.match_count, DEFAULT_MATCH_COUNT);
});

Deno.test('passes filters to search_segments', async () => {
  const { db, handler } = setup();
  const res = await handler(
    jsonRequest(
      {
        query: 'budget',
        town: 'alpha',
        board: 'select-board',
        from: '2026-01-01',
        to: '2026-12-31',
        types: ['VOTE'],
      },
      AUTH,
    ),
  );
  strictEqual(res.status, 200);
  const args = db.rpcs[0]!.args as Record<string, unknown>;
  deepStrictEqual(args, {
    query_text: 'budget',
    query_embedding: args.query_embedding,
    match_count: DEFAULT_MATCH_COUNT,
    p_town_slug: 'alpha',
    p_board_slug: 'select-board',
    p_date_from: '2026-01-01',
    p_date_to: '2026-12-31',
    p_marker_types: ['VOTE'],
  });
});

Deno.test('passes a board without a town through', async () => {
  const { db, handler } = setup();
  const res = await handler(jsonRequest({ query: 'budget', board: 'select-board' }, AUTH));
  strictEqual(res.status, 200);
  const args = db.rpcs[0]!.args as Record<string, unknown>;
  deepStrictEqual(args, {
    query_text: 'budget',
    query_embedding: args.query_embedding,
    match_count: DEFAULT_MATCH_COUNT,
    p_board_slug: 'select-board',
  });
});

Deno.test('omits filter args when none are given', async () => {
  const { db, handler } = setup();
  await handler(jsonRequest({ query: 'budget' }, AUTH));
  const args = db.rpcs[0]!.args as Record<string, unknown>;
  deepStrictEqual(Object.keys(args).sort(), ['match_count', 'query_embedding', 'query_text']);
});

Deno.test('502 when the embedding has the wrong length', async () => {
  const { db, handler } = setup(EMBEDDING_DIMENSIONS - 1);
  const res = await handler(jsonRequest({ query: 'budget' }, AUTH));
  strictEqual(res.status, 502);
  deepStrictEqual(await res.json(), { error: 'embedding_invalid' });
  strictEqual(db.rpcs.length, 0);
});
