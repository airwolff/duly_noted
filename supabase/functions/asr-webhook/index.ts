// Supabase Edge Function: AssemblyAI webhook receiver.
// Runs at: ${SUPABASE_URL}/functions/v1/asr-webhook
//
// Verifies the X-DulyNoted-Webhook header against ASR_WEBHOOK_SECRET (no
// payload logging on rejection), looks up the meeting by asr_transcript_id,
// idempotently advances state. On AssemblyAI 'completed', fetches the
// transcript JSON, writes it to Storage, and conditionally updates the
// meeting row to 'segmenting'. The logic is in ./handler.ts.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ASR_VENDOR_API_KEY,
// ASR_WEBHOOK_SECRET.

import { createClient } from '@supabase/supabase-js';
import { createHandler } from './handler.ts';

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`asr-webhook: required env var ${name} is missing`);
  }
  return value;
}

const env = {
  SUPABASE_URL: requireEnv('SUPABASE_URL'),
  SUPABASE_SERVICE_ROLE_KEY: requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
  ASR_VENDOR_API_KEY: requireEnv('ASR_VENDOR_API_KEY'),
  ASR_WEBHOOK_SECRET: requireEnv('ASR_WEBHOOK_SECRET'),
};

const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

Deno.serve(
  createHandler({
    supabase,
    webhookSecret: env.ASR_WEBHOOK_SECRET,
    asrApiKey: env.ASR_VENDOR_API_KEY,
    fetch,
  }),
);
