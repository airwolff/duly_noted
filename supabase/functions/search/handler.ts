// Request handler for the search Edge Function. index.ts builds the
// dependencies from env and serves this; tests pass fakes (audit 2026-12-11
// F5).

import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
// Shared with apps/worker (B9, closes NI-009). The relative path reaches
// outside supabase/functions, so the deploy step uses --use-api, which
// bundles out-of-tree files; `zod` resolves through ./deno.json.
import {
  EMBEDDING_MODEL,
  openaiEmbeddingResponseSchema,
} from '../../../packages/shared/src/embedding/index.ts';

// Canonical marker list (pure TS, no imports, so Deno-safe).
import { MARKER_TYPES } from '../../../packages/shared/src/segmentation/taxonomy.ts';

export const DEFAULT_MATCH_COUNT = 20;
export const MAX_MATCH_COUNT = 50;

export interface SearchDeps {
  /** A client that runs as the caller: anon key plus the caller's JWT. */
  callerClient: (authHeader: string) => SupabaseClient;
  openaiApiKey: string;
  fetch: typeof fetch;
}

const slugSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  // Round-trip rejects impossible dates (2026-02-30, 2026-13-01) that would
  // otherwise fail the Postgres date cast as a 500.
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !isNaN(d.getTime()) && d.toISOString().startsWith(s);
  });

const requestSchema = z
  .object({
    query: z.string().min(1).max(500),
    match_count: z.number().int().positive().max(MAX_MATCH_COUNT).optional(),
    town: slugSchema.optional(),
    board: slugSchema.optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    types: z.array(z.enum(MARKER_TYPES)).min(1).optional(),
  })
  .refine((v) => !v.board || v.town, { message: 'board requires town' })
  // ISO dates compare correctly as strings.
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'from is after to' });

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function createHandler(deps: SearchDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'method_not_allowed' }, 405);
    }

    // Gateway-level JWT verification has already run. We still need the
    // header to forward downstream so PostgREST sees the caller's role.
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return jsonResponse({ error: 'unauthorized' }, 401);
    }

    let payload: z.infer<typeof requestSchema>;
    try {
      payload = requestSchema.parse(await request.json());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`search: bad request: ${message}`);
      return jsonResponse({ error: 'bad_request' }, 400);
    }

    // Generate query embedding via OpenAI. Single retry-less attempt: the
    // user is sitting on the search page; failure surfaces as a 502 and the
    // page renders an error state.
    const oaiResponse = await deps.fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${deps.openaiApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: EMBEDDING_MODEL,
        input: payload.query,
      }),
    });
    if (!oaiResponse.ok) {
      const text = await oaiResponse.text().catch(() => '');
      console.error(`search: openai embed failed: ${oaiResponse.status} ${text}`);
      return jsonResponse({ error: 'embedding_failed' }, 502);
    }

    let embedding: number[];
    try {
      const json: unknown = await oaiResponse.json();
      const parsed = openaiEmbeddingResponseSchema.parse(json);
      embedding = parsed.data[0]!.embedding;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`search: openai response invalid: ${message}`);
      return jsonResponse({ error: 'embedding_invalid' }, 502);
    }

    // Forward the caller's JWT so search_segments runs as the caller's role
    // (anon or authenticated) and RLS decides which segments come back.
    const supabase = deps.callerClient(authHeader);

    // Pass the embedding as a pgvector text literal so PostgREST's typed-
    // parameter encoding does not need to know about vector.
    const queryEmbedding = `[${embedding.join(',')}]`;

    const { data, error } = await supabase.rpc('search_segments', {
      query_text: payload.query,
      query_embedding: queryEmbedding,
      match_count: payload.match_count ?? DEFAULT_MATCH_COUNT,
      ...(payload.town && { p_town_slug: payload.town }),
      ...(payload.board && { p_board_slug: payload.board }),
      ...(payload.from && { p_date_from: payload.from }),
      ...(payload.to && { p_date_to: payload.to }),
      ...(payload.types && { p_marker_types: payload.types }),
    });
    if (error) {
      console.error(`search: rpc failed: ${error.message}`);
      return jsonResponse({ error: 'search_failed' }, 500);
    }

    return jsonResponse({ results: data ?? [] }, 200);
  };
}
