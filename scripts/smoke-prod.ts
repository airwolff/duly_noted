// Production smoke check (B7). Read-only: GET requests to the site and
// read-only REST queries with the public (publishable) key the site already
// ships. It never signs in, never writes, and never calls a worker RPC
// (claim_* functions claim real rows even when "just checking").
//
// The search check costs one OpenAI embedding call (a fraction of a cent).
//
//   pnpm smoke                          # https://duly-noted.pages.dev
//   pnpm smoke https://<preview>.pages.dev
//
// The Supabase URL and publishable key are read from the site's own JS
// bundle; override with SMOKE_SUPABASE_URL and SMOKE_SUPABASE_KEY.
// Exits 1 if any check fails.

const BASE = (process.argv[2] ?? 'https://duly-noted.pages.dev').replace(/\/+$/, '');
const PUBLICATION = process.env.SMOKE_PUBLICATION ?? 'demo';
const SEARCH_QUERY = process.env.SMOKE_SEARCH_QUERY ?? 'budget';
// Generic, with no project or personal identifiers.
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible)' };

interface Result {
  name: string;
  ok: boolean;
  detail: string;
}

const results: Result[] = [];

async function check(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    results.push({ name, ok: true, detail: await fn() });
  } catch (err) {
    results.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err) });
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function get(path: string, redirect: RequestRedirect = 'follow'): Promise<Response> {
  return fetch(path.startsWith('http') ? path : `${BASE}${path}`, { headers: HEADERS, redirect });
}

async function page(path: string): Promise<string> {
  const res = await get(path);
  assert(res.status === 200, `GET ${path} returned ${res.status}`);
  return res.text();
}

function links(html: string, pattern: RegExp): string[] {
  return [...new Set([...html.matchAll(pattern)].map((m) => m[1] ?? ''))].filter(Boolean);
}

async function bundleText(): Promise<string> {
  const html = await page('/login');
  const scripts = links(html, /src="(\/_next\/static\/[^"]+\.js)"/g);
  assert(scripts.length > 0, 'no JS bundles found on /login');
  const bodies = await Promise.all(scripts.map(async (src) => (await get(src)).text()));
  return bodies.join('\n');
}

function jwtRole(token: string): string | undefined {
  const payload = token.split('.')[1];
  if (!payload) return undefined;
  try {
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: unknown;
    };
    return typeof json.role === 'string' ? json.role : undefined;
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  console.log(`smoke: ${BASE} (publication "${PUBLICATION}")\n`);

  // --- Site ---------------------------------------------------------------

  await check('root redirects a signed-out visitor to the public publication', async () => {
    const res = await get('/', 'manual');
    const location = res.headers.get('location') ?? '';
    assert(res.status >= 300 && res.status < 400, `GET / returned ${res.status}, not a redirect`);
    assert(location.endsWith(`/${PUBLICATION}`), `GET / redirected to ${location}`);
    return `${res.status} -> ${location}`;
  });

  await check('admin route redirects a signed-out visitor to /login', async () => {
    const res = await get(`/${PUBLICATION}/admin/members`, 'manual');
    const location = res.headers.get('location') ?? '';
    assert(res.status >= 300 && res.status < 400, `returned ${res.status}, not a redirect`);
    assert(location.includes('/login'), `redirected to ${location}`);
    return `${res.status} -> ${location}`;
  });

  await check('login page loads', async () => {
    await page('/login');
    return '200';
  });

  // Publication → town → board → meeting, following the pages' own links.
  let meetingPath: string | undefined;
  await check('publication, town, board and meeting pages load', async () => {
    const pub = await page(`/${PUBLICATION}`);
    const towns = links(pub, new RegExp(`href="(/${PUBLICATION}/[a-z0-9-]+)"`, 'g'));
    assert(towns.length > 0, 'publication page lists no towns');
    for (const town of towns) {
      const townHtml = await page(town);
      const boards = links(townHtml, new RegExp(`href="(${town}/[a-z0-9-]+)"`, 'g'));
      for (const board of boards) {
        const boardHtml = await page(board);
        const meetings = links(boardHtml, new RegExp(`href="(${board}/[0-9a-f-]{36})"`, 'g'));
        if (meetings[0]) {
          meetingPath = meetings[0];
          return `${towns.length} towns; first meeting found on ${board}`;
        }
      }
    }
    throw new Error('no board lists a published meeting');
  });

  await check('meeting page shows a player, agenda segments and the source link', async () => {
    assert(meetingPath, 'no meeting page to check (previous check failed)');
    const html = await page(meetingPath);
    const segments = (html.match(/id="segment-[0-9a-f-]{36}"/g) ?? []).length;
    const player = /data-testid="(youtube-iframe|hls-video)"/.exec(html)?.[1];
    assert(player, 'no youtube-iframe or hls-video player');
    assert(segments > 0, 'no agenda segments');
    assert(html.includes('Watch the full meeting'), 'no "Watch the full meeting" link');
    return `${meetingPath}: ${player}, ${segments} segments`;
  });

  await check(`search for "${SEARCH_QUERY}" returns results`, async () => {
    const html = await page(`/${PUBLICATION}/search?q=${encodeURIComponent(SEARCH_QUERY)}`);
    assert(!html.includes('Search failed'), 'page shows "Search failed"');
    const hits = links(html, new RegExp(`href="(/${PUBLICATION}/[^"]+#segment-[0-9a-f-]+)"`, 'g'));
    assert(hits.length > 0, 'no result links');
    return `${hits.length} results`;
  });

  // --- Data exposure (anon, through the publishable key) ------------------

  let bundle = '';
  await check('web bundle holds no service-role or secret key', async () => {
    bundle = await bundleText();
    assert(!/sb_secret_[A-Za-z0-9_-]+/.test(bundle), 'found an sb_secret_ key');
    const jwts = bundle.match(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) ?? [];
    const roles = jwts.map(jwtRole);
    assert(!roles.includes('service_role'), 'found a service_role JWT');
    return `${jwts.length} JWT(s) in bundle, none service_role`;
  });

  const supabaseUrl =
    process.env.SMOKE_SUPABASE_URL ?? /https:\/\/[a-z0-9]{20}\.supabase\.co/.exec(bundle)?.[0];
  const anonKey =
    process.env.SMOKE_SUPABASE_KEY ??
    /sb_publishable_[A-Za-z0-9_-]+/.exec(bundle)?.[0] ??
    /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.exec(bundle)?.[0];

  async function rest(query: string): Promise<{ status: number; body: unknown }> {
    assert(supabaseUrl && anonKey, 'Supabase URL or publishable key not found in the bundle');
    const res = await fetch(`${supabaseUrl}/rest/v1/${query}`, {
      headers: { ...HEADERS, apikey: anonKey },
    });
    return { status: res.status, body: (await res.json()) as unknown };
  }

  const isDenied = (body: unknown) =>
    typeof body === 'object' && body !== null && (body as { code?: unknown }).code === '42501';

  for (const [label, query] of [
    ['meetings.audio_url', 'meetings?select=audio_url&limit=1'],
    ['meetings.last_error', 'meetings?select=last_error&limit=1'],
    ['meetings.ths_location_id', 'meetings?select=ths_location_id&limit=1'],
    ['meetings select=*', 'meetings?select=*&limit=1'],
    ['boards.youtube_channel_id', 'boards?select=youtube_channel_id&limit=1'],
  ] as const) {
    await check(`anon cannot read ${label}`, async () => {
      const { status, body } = await rest(query);
      assert(isDenied(body), `expected 42501, got ${status} ${JSON.stringify(body).slice(0, 120)}`);
      return `${status} 42501`;
    });
  }

  for (const [label, query] of [
    ['unpublished meetings', 'meetings?select=id&status=neq.published&limit=1'],
    ['private publications', 'publications?select=slug&public_read=eq.false&limit=1'],
    ['memberships', 'memberships?select=user_id&limit=1'],
    ['invitations', 'invitations?select=id&limit=1'],
  ] as const) {
    await check(`anon sees no ${label}`, async () => {
      const { status, body } = await rest(query);
      const empty = Array.isArray(body) && body.length === 0;
      assert(empty || isDenied(body), `got ${status} ${JSON.stringify(body).slice(0, 120)}`);
      return empty ? `${status} []` : `${status} 42501`;
    });
  }

  // --- Report -------------------------------------------------------------

  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}\n      ${r.detail}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

await main();

export {};
