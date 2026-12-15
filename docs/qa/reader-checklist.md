# Reader QA checklist

Manual checks for what a script can't see: playback, seeking, sign-in email
and layout. Run it before a demo or launch, and after any change to the reader,
auth or players. It takes about 20 minutes. Record each run in the table at
the bottom.

Start with the automated check, which covers page loads, the root and admin
redirects, search and anonymous data exposure:

```
pnpm smoke                              # production
pnpm smoke https://<preview>.pages.dev  # a Cloudflare preview
```

All checks should pass before you start the manual list.

Use a private/incognito window for "signed out" steps. Check in **Chrome**
and **Safari** (desktop), plus one phone (iOS Safari or Android Chrome).

---

## 1. Signed out

| #    | Do this                                                                                  | Expect                                                                                                                                   |
| ---- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1  | Open the site root (`/`).                                                                | You land on `/demo` (the public publication).                                                                                            |
| 1.2  | Click a town, then a board.                                                              | Each page lists its boards or meetings. A board with no published meetings shows "0 meetings", not an error.                             |
| 1.3  | Open a YouTube meeting.                                                                  | The video player, summary and agenda items show. "Watch the full meeting on YouTube" opens the video on YouTube.                         |
| 1.4  | Click an agenda item's play button.                                                      | The player jumps to that item's start time and plays. Try a second item: it jumps again without reloading the page.                      |
| 1.5  | Open a Town Hall Streams meeting (Thomaston, Union or Searsport), once one is published. | The video plays from the start. "Watch the full meeting" opens the meeting on townhallstreams.com.                                       |
| 1.6  | On the THS meeting, click two agenda items' play buttons.                                | The video seeks to each start time and plays. Check this in **Safari** too (it uses Safari's own HLS player).                            |
| 1.7  | Search for a common word (e.g. "budget").                                                | Results list agenda items with town, board and date. Clicking one opens the meeting scrolled to that item, and the player is cued to it. |
| 1.8  | Search for nonsense (e.g. "zzqxv").                                                      | **Known gap:** today this returns up to 20 unrelated results instead of "No agenda items matched" (see Known gaps). Note it and move on. |
| 1.9  | Submit an empty search.                                                                  | The search page with no results and no error.                                                                                            |
| 1.10 | Open `/demo/admin/members`.                                                              | You're sent to the login page.                                                                                                           |

## 2. Signing in

Use an email that has an account, plus one that doesn't.

| #   | Do this                                                                                                    | Expect                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1 | On `/login`, enter an email **without** an account and any password. Then click "Email me a sign-in link". | "That email and password don't match" for the password, and "not recognized" for the link. No account is created and no email arrives. |
| 2.2 | Enter an email **with** an account and click "Email me a sign-in link".                                    | A "check your email" message. The email arrives within a minute.                                                                       |
| 2.3 | Click the link in the email. Set a password (10+ characters) on the page it opens.                         | "Set your password" for your email, then "Password saved". "Continue" goes back to where you were.                                     |
| 2.4 | Sign out, then sign in with the email and the new password. Also try a wrong password.                     | The right password signs you in straight away, with no email. A wrong one says the email and password don't match.                     |
| 2.5 | Click "Sign out" in the header of any reader page.                                                         | You're back on the login page. Reader pages still work signed out, and the header shows no account links.                              |
| 2.6 | Click the email link from step 2.2 a second time.                                                          | It fails cleanly with a "link has expired" message on the login page, not a crash.                                                     |
| 2.7 | Invite a new email from the Admin page and click the link in the invite email.                             | You're signed in and land on "Set your password". (This is the step most likely to break: report what you see.)                        |

## 3. Signed in

| #   | Do this                                                    | Expect                                                                                                                                        |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1 | Signed in as a user **with no membership**, open `/`.      | You land on `/demo` and see the same content as a signed-out visitor (ADR 0027).                                                              |
| 3.2 | Signed in as a member, browse your publication and search. | Same as section 1. The header shows "Sign out" (and "Admin" only for admins). Nothing from a private publication you don't belong to appears. |

## 4. Admin (needs an admin account)

| #   | Do this                                                   | Expect                                                                                                       |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 4.1 | From any reader page, click "Admin" in the header.        | The members page, with the invite form and the pending-invitations list.                                     |
| 4.2 | Invite a test email you control.                          | It appears in the pending list. The invite email arrives, and accepting it signs you in with the right role. |
| 4.3 | Invite the same email again.                              | A clear "already invited" message, with no second invitation.                                                |
| 4.4 | Signed in as a **non-admin**, open `/demo/admin/members`. | A 404 page.                                                                                                  |

## 5. Phone and keyboard

| #   | Do this                                                           | Expect                                                                                                                |
| --- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 5.1 | On a phone, open a meeting page.                                  | The player fits the screen, text is readable without zooming, and play buttons are easy to tap.                       |
| 5.2 | On a phone, play a THS meeting.                                   | It plays inline, not only in full screen.                                                                             |
| 5.3 | On desktop, press Tab through a meeting page, then the home page. | You can reach the play buttons, and on the home page the search box and filters, with the keyboard. Focus is visible. |

## Covered by automated tests, not this list

- **Video fallback panels.** The YouTube error panel (codes 100, 101, 150 and 153) and the THS "no longer available" panel are covered by `apps/web` tests (`hls-player.test.tsx`, `hls-error.test.ts` and the YouTube embed tests). They're hard to trigger by hand.
- **Tenant isolation and data exposure.** These run in CI on every PR (`packages/db/src/tenant-isolation.test.ts`), and `pnpm smoke` checks them against production.
- **The pipeline, from pending to published.** Covered in CI by `apps/worker/src/pipeline/e2e.test.ts`, with vendors faked. The `asr-webhook` Edge Function itself is not covered.

## Known gaps (2026-12-11)

- **No sign-in link on reader pages.** Signed-out readers reach sign-in only at `/login` (by design: the minimal login item, 2026-12-11, added "Sign out" and "Admin" for signed-in users only).
- **No THS meeting is published yet.** The cron is paused until there's a buyer, so steps 1.5, 1.6 and 5.2 wait until then.
- **Nonsense searches return unrelated results.** The semantic arm of `search_segments` always returns the nearest embeddings, with no similarity cut-off, so a query that matches nothing still gets 20 results. The page's "No agenda items matched" state is effectively unreachable. Logged for the full-app audit.
- **Sign-ups are off locally and in CI** (`signup-disabled.test.ts`). Production depends on the dashboard setting "Allow new users to sign up" being off; `pnpm smoke` doesn't check it.

## Runs

| Date | Who | Browsers / devices | Result | Notes |
| ---- | --- | ------------------ | ------ | ----- |
|      |     |                    |        |       |
