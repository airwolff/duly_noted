import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './service-client.js';
import type { Database } from './types.js';
import { localSupabaseEnv } from './test-env.js';
import { deletePublications, execSql, lit, querySql } from './test-sql.js';

// reap_stale_meetings (audit 2026-12-11 F3). Needs a local Supabase stack;
// the CI db-tests job provides one (see ./test-env.ts).

const env = localSupabaseEnv();

describe.skipIf(env === null)('reap_stale_meetings', () => {
  let admin: SupabaseClient<Database>;
  const stamp = Date.now();
  const publicationId = crypto.randomUUID();
  const townId = crypto.randomUUID();
  const boardId = crypto.randomUUID();

  beforeAll(async () => {
    admin = createServiceClient({ supabaseUrl: env!.url, serviceRoleKey: env!.serviceKey });
    await execSql(
      admin,
      `insert into public.publications (id, slug, name) values (${lit(publicationId)}, ${lit(`reap-${stamp}`)}, 'Reap test')`,
    );
    await execSql(
      admin,
      `insert into public.towns (id, publication_id, slug, name) values (${lit(townId)}, ${lit(publicationId)}, 'reap-town', 'Reap town')`,
    );
    await execSql(
      admin,
      `insert into public.boards (id, town_id, slug, name) values (${lit(boardId)}, ${lit(townId)}, 'reap-board', 'Reap board')`,
    );
  });

  afterAll(async () => {
    if (admin) await deletePublications(admin, [publicationId]);
  });

  // updated_at is set by a BEFORE UPDATE trigger only, so an insert can
  // back-date it.
  async function meeting(status: string, ageMinutes: number): Promise<string> {
    const id = crypto.randomUUID();
    await execSql(
      admin,
      `insert into public.meetings (id, board_id, youtube_id, status, updated_at)
       values (${lit(id)}, ${lit(boardId)}, ${lit(`reap${stamp}${id.slice(0, 8)}`)},
               ${lit(status)}, now() - make_interval(mins => ${ageMinutes}))`,
    );
    return id;
  }

  async function state(id: string) {
    const rows = await querySql<{
      status: string;
      last_error: string | null;
      failed_at: string | null;
    }>(admin, `select status, last_error, failed_at from public.meetings where id = ${lit(id)}`);
    return rows[0];
  }

  it('fails old in-flight rows and old transcribing rows, nothing else', async () => {
    const staleExtracting = await meeting('extracting', 90);
    const staleChaptering = await meeting('chaptering', 61);
    const freshExtracting = await meeting('extracting', 5);
    const staleTranscribing = await meeting('transcribing', 13 * 60);
    const recentTranscribing = await meeting('transcribing', 120);
    const oldPending = await meeting('pending', 600);
    const oldPublished = await meeting('published', 600);

    const { data, error } = await admin.rpc('reap_stale_meetings', {
      p_inflight_minutes: 60,
      p_transcribing_hours: 12,
    });
    expect(error).toBeNull();
    expect(data).toBeGreaterThanOrEqual(3);

    for (const id of [staleExtracting, staleChaptering, staleTranscribing]) {
      const row = await state(id);
      expect(row?.status).toBe('failed');
      expect(row?.failed_at).not.toBeNull();
      expect(row?.last_error).toMatch(
        /^stale: no progress in (extracting|chaptering|transcribing)/,
      );
    }
    expect((await state(freshExtracting))?.status).toBe('extracting');
    expect((await state(recentTranscribing))?.status).toBe('transcribing');
    expect((await state(oldPending))?.status).toBe('pending');
    expect((await state(oldPublished))?.status).toBe('published');
  });
});
