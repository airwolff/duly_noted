# apps/web conventions

Web-app-specific rules. Repo-root `CLAUDE.md` covers cross-surface rules
(secrets, queue patterns, LLM-output validation); this file covers the
Next.js / Cloudflare Pages surface.

## 1. Server vs client components

- Server components by default. Add `"use client"` only when the
  component needs browser APIs, event handlers, or React state.
- Data fetching happens in server components via the Supabase SSR helper
  (`createServerClient` from `@supabase/ssr`). The browser
  Supabase client is for client components that need to react to auth
  state changes — not for general data fetching.
- The session cookie is the single source of authenticated identity at
  the web layer. Do not pass user IDs through query params or props;
  read them from `auth.uid()` inside RLS-filtered queries.

## 2. Routing

- App Router only. No `pages/` directory.
- Tenant-explicit URLs from day one (see SPEC.md §Stage 8). The
  publication slug is the first dynamic segment of every reader URL.
- Meeting routes use `meeting.id` (uuid), not a slug. Future date-based
  slugs are additive, not replacements.
- Reader routes are readable without a session when the publication has
  `public_read = true` (ADR 0024); RLS is what decides, not the
  middleware. Auth routes sit outside the gate as well: `/login`,
  `/auth/callback`, and `POST /auth/signout`, which clears the session.
  `/account/password` (set or change a password, ADR 0028) gates itself:
  its server component redirects to `/login?redirectTo=…` when there is
  no session. Next.js asset paths are outside the gate too. Admin routes
  are the surface the middleware actually gates.
- Admin routes live under `/{publication.slug}/admin/*`. They require
  both an authenticated session (enforced by middleware) and an admin
  role membership for the requested publication (enforced by the page's
  server component; see §3). Only `/{publication.slug}/admin/members`
  ships: the invite form, the list of invitations not signed in yet, and
  Cancel invitation (audit 2026-12-14 Q3). Other admin surfaces stay in
  Backlog B4.

## 3. Auth gate

- `apps/web/src/middleware.ts` refreshes the Supabase session cookie on
  every non-asset request. It redirects unauthenticated requests to
  `/login` (preserving the requested URL as a `redirectTo` param) for
  **admin routes only**. Reader routes fall through unauthenticated and
  are scoped by RLS: a member sees their publication, an anonymous
  visitor sees publications flagged `public_read` and nothing else
  (ADR 0024).
- **The middleware file must live at `apps/web/src/middleware.ts`.**
  This app uses a `src/` directory, and Next.js only discovers
  middleware at `src/middleware.ts` in that layout — at the project
  root it is **silently ignored**, with no warning at build or dev time.
  It sat at `apps/web/middleware.ts` from the initial scaffold until
  2026-08-09 and therefore never ran in production: sessions were never
  refreshed, `resolve_pending_invitations()` never fired, and admin
  routes had no edge auth gate (they stayed protected by the page-level
  admin check and RLS). Verify with `pnpm -F web build` — the output
  must include a `ƒ Middleware` line, and
  `.next/server/middleware-manifest.json` must have a non-empty
  `middleware` key. An empty `middleware: {}` means it is not wired up.
- Invitations are accepted at sign-in. `/auth/callback` (email links),
  `/login` after `signInWithPassword`, and `AuthHashHandler` (invite and
  recovery links) each call `resolve_pending_invitations()` once the
  session exists; it creates any missing membership and marks the
  invitation accepted (SPEC.md §"Slice 7 schema deltas"). Middleware
  also calls it when the session cookie rotates, about once per token
  refresh. The RPC is idempotent and no-ops for users with no open
  invitations. Each call site logs an error and never blocks sign-in.
- Do not duplicate the auth check inside individual pages or layouts.
  The middleware is the single gate for admin routes. Reader pages must
  not assume an authenticated session — they query and render whatever
  RLS returns, which may be the anonymous view.
- Pages or server actions that mutate publication-level state
  (invitations, member roles, settings, operator review) must
  additionally verify `admin` role membership against the requested
  publication before any side effect. The check is a server-side
  `SELECT 1 FROM memberships WHERE user_id = auth.uid() AND
publication_id = $? AND role = 'admin'`. RLS on the underlying
  tables is defense-in-depth; the explicit role check is the
  contract-level boundary. Non-admin authenticated users navigating
  to admin routes receive `notFound()` — the route surfaces as 404,
  indistinguishable from a route that doesn't exist.
- Client components in `apps/web` post directly to Supabase Edge
  Functions for mutating admin operations, attaching the JWT from
  `supabase.auth.getSession()` (via `createBrowserClient`) in the
  `Authorization: Bearer ...` header. The Edge Function calls the
  privileged Supabase admin API (`auth.admin.inviteUserByEmail`,
  `auth.admin.createUser`, etc.). The web app does not hold
  `SUPABASE_SERVICE_ROLE_KEY`; the boundary is locked in root
  `CLAUDE.md` §6.
- Do not use Next.js Server Actions for cross-surface mutating calls.
  The `@cloudflare/next-on-pages` adapter does not reliably bundle
  Server Action POST handlers — Slice 7 smoke testing surfaced a 404
  from Cloudflare Pages (`x-matched-path: /404`) on the Server Action
  POST for the invite form, with no request ever reaching the Edge
  Function. The Slice 7 invite form was rewritten as a client
  component that fetches the `invite-user` Edge Function directly;
  use that pattern (`apps/web/src/app/[publication]/admin/members/invite-form.tsx`,
  and `cancel-invitation-button.tsx` beside it) for any future admin
  mutation. After a successful mutation, call
  `useRouter().refresh()` from `next/navigation` to re-render the
  parent server component and pick up the new DB state.
- Supabase Edge Functions called directly from the browser must handle
  the CORS preflight `OPTIONS` request and return `Access-Control-Allow-*`
  headers on every response (success and error paths). Edge Functions
  called only from server-side contexts (SSR fetches via
  `supabase.functions.invoke` from a server component, or vendor
  webhooks) do not need CORS handling. Be explicit about which surface
  calls each function and document it in the function's header comment
  — `supabase/functions/invite-user/index.ts` is the reference for the
  browser-called pattern; `supabase/functions/search/index.ts` and
  `supabase/functions/asr-webhook/index.ts` are the reference for the
  server-only and webhook patterns respectively.
- An authenticated session is not a sufficient authorization signal for
  any specific resource — RLS is the access boundary. Pages query and
  let the database return rows or not. A 404 from an RLS-hidden row is
  a feature, not an edge case.

## 4. Data fetching

- One server-component query per logical page concern. Use Supabase's
  related-table syntax to fetch a meeting and its segments in one round
  trip rather than two — but name the columns rather than using `*`.
  `select('*, segments(*)')` shipped every segment's 1536-float
  `embedding` to the browser, and `*` breaks outright under the
  column-scoped anon grants from ADR 0024.
- No client-side data fetching for the initial page render. Hydration
  receives data from the server component; client components handle
  post-render interactivity only.
- No caching layer at v1 beyond Next.js's default request-level
  memoization. Cloudflare Pages handles edge caching; introducing a
  separate cache layer is premature.

## 5. Video players

One player per meeting page, chosen by `meetings.source`. Both players sit
behind the same `MeetingPlayer` context, so agenda `PlayButton`s and search
`#segment-<id>` links cue them identically.

### YouTube (`source = 'youtube'`)

- YouTube `<iframe>` with `?start={seconds}` in the URL. Do NOT use
  the IFrame Player API for seek operations at v1 — the keyframe-aligned
  `?start=` parameter is the simpler and KB-justified path
  (`kb_video-timestamp-linking-ux`).
- The IFrame Player API IS used for one purpose only: listening for
  `onError` events to drive the B3 fallback. Wrap each iframe in a
  client component that handles error codes 100, 101, 150, 153 and
  renders the fallback panel.
- One player per meeting page. `MeetingPlayer` renders a single sticky
  `YouTubeEmbed` above the content; each agenda item's `PlayButton` cues it
  by remounting the iframe with that segment's `?start=` (and `autoplay=1`).
  That keeps the `?start=` pattern above — no API seek — while avoiding the
  ~30–40 players that one iframe per segment loaded on page open.

### Town Hall Streams HLS (`source = 'ths'`, ADR 0026)

- **One persistent element.** A single `<video controls playsInline>`
  plays `meetings.ths_hls_url` in a client component (`// client:` comment
  required).
- **Native HLS first.** Use native HLS when
  `video.canPlayType('application/vnd.apple.mpegurl')` is non-empty
  (Safari, and desktop Chrome as of 2026-12).
- **hls.js only where needed.** Otherwise load hls.js with a dynamic
  `import('hls.js/light')` inside the component, so the library is fetched
  only on THS meeting pages. Never import it statically, and never from a
  shared module that YouTube pages load. The light build (~117 KB gzipped
  against ~183 KB) leaves out subtitles, EME and alternate audio, which THS
  streams don't need. It ships no type declarations, so
  `src/types/hls-light.d.ts` re-exports the full build's types.
- **Seek by `currentTime`, not by remounting.** A `PlayButton` cue sets
  `video.currentTime` to the segment start, waiting for `loadedmetadata`
  if the media isn't ready, and calls `play()` only for click-initiated
  cues. A `#segment-` hash cue seeks without autoplay. This deliberately
  differs from the YouTube remount pattern: HLS has no `?start=` URL
  parameter, and remounting would re-fetch the manifest and rebuffer on
  every jump.
- **Dead-stream fallback.** Mirror the B3 fallback pattern rather than
  inventing a second one. When the manifest fails to load (hls.js fatal
  manifest errors, or a native `MediaError` before metadata loads),
  replace the player with a fallback panel. It reads "Source video no
  longer available on Town Hall Streams" and shows the cued timestamp, the
  cued excerpt and a link to `meetings.ths_page_url`. Agenda timestamps,
  transcript, summary and excerpts stay rendered. The panel never writes to
  the database.
- **"Watch the full meeting" link** points at `meetings.ths_page_url` for
  THS meetings.

## 6. Styling

- Tailwind utility classes are the default. Component-scoped CSS only
  when Tailwind cannot express the rule.
- No CSS-in-JS libraries. The Cloudflare Pages edge runtime constrains
  what runs at request time; keep styling static.

## 7. Out of scope at v1

<!-- The public reader surface was listed here as a locked "do not build"
     until 2026-08-08. ADR 0024 reverses that with a per-publication
     opt-in flag defaulting to false. Search UI was listed until
     2026-12; Slice 6 shipped it (SPEC.md Stage 9). -->

- Admin UI for member list view, role changes, removal of members who
  have signed in, resend invitations, audit log of past invitations,
  operator review. The admin surface ships only an invite form, the
  list of invitations not signed in yet, and Cancel invitation (a
  ratified B4b expansion, audit 2026-12-14 Q3) under
  `/{publication.slug}/admin/members`; other admin operations stay in
  Backlog B4.
- Client-side state management libraries (Redux, Zustand). React state
  and URL state are sufficient at the v1 page surface.
