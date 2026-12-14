// Imported by Node (apps/worker, via dist) and by Deno
// (supabase/functions/search, by relative path). Keep relative imports in
// this directory on `.ts` extensions: Deno does not resolve `./x.js` to
// `x.ts`, and tsc rewrites `.ts` to `.js` on emit
// (rewriteRelativeImportExtensions). External imports must be
// Deno-compatible and mapped in supabase/functions/search/deno.json.
export { EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } from './constants.ts';
export { buildEmbeddingInput, EMBEDDING_INPUT_MAX_CHARS } from './inputs.ts';
export type { EmbeddingInputFields } from './inputs.ts';
export { openaiEmbeddingResponseSchema } from './schemas.ts';
export type { OpenAIEmbeddingResponse } from './schemas.ts';
