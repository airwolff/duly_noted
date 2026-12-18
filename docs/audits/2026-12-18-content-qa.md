# Content QA: summaries and segmentation of the 16 published meetings — 2026-12-18

**Scope.** Every published meeting as of 2026-12-18: 16 meetings, 328 segments, about 20.5 meeting-hours, across 5 towns and 7 boards. Both sources are covered: 5 meetings from THS, 11 from YouTube.

**Question.** Is the stored segmentation and summary output good enough to build topic overviews on? The overviews (plan `docs/superpowers/plans/2026-12-14-topic-overviews.md`) feed these segments to Claude.

**Method.**

- **Read-only, no cost.** Meetings, segments and `transcript.json` were read from cloud with PostgREST and Storage `GET`s. Nothing was re-run.
- **Review.** Five parallel reviewers each took 2–4 meetings, balanced by transcript size, and read every transcript in full. Each checked five things against the transcript: boundaries, coverage, accuracy, usefulness and marker types. Every finding cites a timestamped transcript line.
- **What the pipeline was asked to do.** The reviewers compared output with the prompts in `packages/shared/src/segmentation/prompts.ts` and `packages/shared/src/summarization/prompts.ts`.
- **Verification.** Every HIGH finding listed below was re-checked by grep against the published text and the transcript. In each case the invented word or name appears in the published segment and 0 times in the transcript.

This file is immutable like the other audits. Decisions about it go in a fix brief.

---

## Verdict

**Not yet. Fix the segment layer first, then build overviews.** The meeting summaries are mostly trustworthy. The segment titles and descriptions are not, and those are what search and the overviews read.

- **Summaries hold up on facts.** Reviewers checked every dollar figure, date, term and spoken vote count in the 16 summaries. Only one summary has a HIGH error (5bb160b9, a money figure credited to the wrong cemetery).
  - Their weaknesses are omission and over-claiming. They drop outcomes that the segments failed to carry, they turn consensus into decisions, and they lose conditions and hedges.
- **Segments carry 13 of the 14 HIGH findings.** These are:
  - invented names: "Burgess", "Todd Bagley", "Debbie", "Chris", "Norm"
  - invented vote subjects: "bond article", "approve consent agenda", "approve the treasurer's report", "dead-end sign", "approve the agenda" (for adjourn)
  - wrong dates: "July 4" for Nov 4, "March 19" for May 19
  - an ASR money figure copied 1000× too large ($556,555 for $556.55)
  - a reversed valuation change
- **The causes are systemic, not one-off.** Three prompt- and pipeline-level defects explain most findings at every severity (patterns 1–3 below). Fixing them, then re-running segmentation and summary, should clear most of the HIGH and MEDIUM list without touching ASR.

**Counts:** 14 HIGH, 65 MEDIUM, 86 LOW, from the reviewers' own tallies.

| Meeting    | Date       | Town / board        | Segs | H   | M   | L   | Verdict                        |
| ---------- | ---------- | ------------------- | ---- | --- | --- | --- | ------------------------------ |
| `a815ddec` | 2026-12-08 | Thomaston SB + ECDC | 2    | 0   | 2   | 6   | Re-run: 97-min segment         |
| `5bb160b9` | 2026-12-01 | Union SB            | 16   | 3   | 5   | 6   | Usable with fixes, near re-run |
| `6e6fe132` | 2026-12-01 | Searsport SB        | 23   | 0   | 5   | 5   | Usable with fixes              |
| `80f5df24` | 2026-11-17 | Searsport SB        | 16   | 0   | 2   | 5   | Good                           |
| `e13bcf52` | 2026-11-17 | Union SB            | 27   | 3   | 8   | 7   | Usable with fixes              |
| `c84f2c62` | 2026-10-22 | Rockport PB         | 8    | 0   | 3   | 4   | Usable with fixes              |
| `31161e9f` | 2026-09-14 | Rockport SB         | 27   | 3   | 6   | 6   | Usable with fixes              |
| `8e31c6df` | 2026-08-10 | Lincolnville SB     | 38   | 1   | 4   | 8   | Usable with fixes              |
| `df477ae6` | 2026-08-03 | Rockport SB         | 26   | 0   | 8   | 5   | Usable with fixes              |
| `16c73397` | 2026-07-13 | Lincolnville SB     | 27   | 0   | 2   | 7   | Good                           |
| `0f9de9ed` | 2026-06-25 | Lincolnville PB     | 6    | 0   | 2   | 4   | Usable with fixes              |
| `6796cf74` | 2026-06-22 | Lincolnville SB     | 29   | 0   | 4   | 5   | Usable with fixes              |
| `fdb16791` | 2026-05-28 | Rockport PB         | 11   | 0   | 4   | 5   | Usable with fixes              |
| `3b7a0e53` | 2026-05-11 | Lincolnville SB     | 40   | 3   | 5   | 5   | Usable with fixes              |
| `17ca2eb0` | 2026-04-13 | Lincolnville SB     | 27   | 1   | 4   | 5   | Usable with fixes              |
| `24dd1b5f` | 2026-03-25 | Lincolnville PB     | 5    | 0   | 1   | 3   | Good                           |

**Objective coverage numbers,** computed from stored times:

- **Coverage of airtime:** 13 meetings have 90–99% of their airtime inside a segment. `24dd1b5f` has 85% and `6e6fe132` 78%. `0f9de9ed` has 44%: its first 16 minutes are pre-meeting chatter, and leaving that out is correct.
- **Overlaps:** 72 adjacent pairs overlap by 1 s, which is rounding and harmless. Five pairs overlap by 21–36 s, and several pairs share an identical start token (pattern 4).
- **Segment length:** 104 of 328 segments (32%) run under 30 seconds. At the other extreme, the longest segments run 96, 51 and 45 minutes.

---

## Systemic patterns, in order of impact

### 1. VOTE chapters are cut off from their motions (main source of HIGH findings)

- **How the cut happens.** Step 1 opens a VOTE chapter at "all in favor?". The motion ("I move that…") stays in the previous chapter.
- **Why the vote subject gets guessed.** Step 3 sees only its own chapter (`STEP_3_SYSTEM_PROMPT`), so it either guesses the subject or writes a generic title. Every reviewer found this in nearly every select board meeting.
  - **Generic titles:** "Vote on prior item", "approve item (unspecified motion)", "Vote: motion carried unanimously".
  - **Wrong subjects:** "Vote to place bond article before voters" (3b7a0e53), "Vote: approve consent agenda" (8e31c6df), "Vote to approve the treasurer's report" (6796cf74), "dead-end sign" (17ca2eb0), "approve the agenda" for an adjournment (fdb16791), "liquor license 5-0" for the consent-agenda vote (31161e9f).
- **Downstream harm.**
  - The summarizer can't report an outcome the segments never named. Examples: the Rockport fee approval (31161e9f), the Searsport reserve transfers (6e6fe132) and the Union office closure (5bb160b9).
  - Search for "fire department policy vote" and similar misses.

### 2. Vote results and motions fall outside their chapter (gaps and spill-over)

- **Where the tally goes.** Chairs say "All in favor? 5-0. Okay, next is X" in **one ASR utterance**. A T-token marks a whole utterance, so the tally opens the next chapter. Step 3 then credits it to item X or drops it.
  - 31161e9f [8] and [20] credit 5-0 to the wrong item.
  - c84f2c62's summary never says either vote passed.
  - 0f9de9ed credits the main motion's result to the adjournment.
- **Gaps.** Step 2 also ends chapters early, leaving gaps that are short but hold the decision text:
  - uncovered motions in 17ca2eb0 (×2), 3b7a0e53, 8e31c6df, 6796cf74 and 16c73397
  - the 7-minute CEO-position item in 5bb160b9, with no segment at all
  - the "two" policies in 6796cf74's summary, where there were three; the third motion is in a gap
  - five roll-call results in 16c73397

### 3. Step 3 has none of the summary prompt's grounding rules

- **The gap.** The summary prompt requires verbatim names, no inferred outcomes and kept diarization labels. `STEP_3_SYSTEM_PROMPT` has none of these rules.
- **Invented and wrong content.** Step 3 invents surnames (5 cases above), fills in months ("the 4th" → "July 4"), and copies ASR numbers literally. It also invents roles ("Board member B" for the town manager; "the chair" where the administrator spoke).
- **Over-claiming.**
  - Step 3 adds "unanimously" when no tally was spoken.
  - It writes "members agreed" for one member's suggestion.
  - It reverses figures: 3b7a0e53, land "corrected to $248,200 from $242,200".
- **Why this matters for overviews.** Descriptions feed both the summary and the overviews, so these errors spread.

### 4. Duplicate segments at one start token

- **What happens.** Step 1 sometimes emits two markers at the same token (VOTE plus AGENDA_ITEM), and nothing de-duplicates them.
- **Where.** e13bcf52 87c8af70/6107e8de are identical. Others: 80f5df24, 31161e9f [8]/[9], 17ca2eb0 ×2, c84f2c62.
- **Fix.** This is a code-level fix.

### 5. Granularity swings both ways

- **Workshops come out far too coarse.** Workshop-style meetings with no formal item calls produce very few chapters. Thomaston a815ddec has 2 segments in 2h10m, one of them 97 minutes. That segment holds at least 7 separate topics and most of the meeting's money figures ($3.5M fire-station bond, ~$9.78M 30-year projection, $22.96M total cap), so neither its description nor the summary can carry them.
- **Long presentations stay in one segment.** Union 5bb160b9 has a 52-minute presentation plus Q&A in one segment, and Rockport 31161e9f has 31 minutes of liaison reports in one.
- **Quick housekeeping is split far too fine.**
  - Lincolnville 6796cf74 splits 78 seconds of minutes approvals into 8 segments, one of them 1 s long.
  - Union 5bb160b9 has four segments in its first 4 minutes.
- **Likely cause.** Step 1's "be conservative" suppresses DISCUSSION markers inside long items, but not VOTE markers in housekeeping.

### 6. Marker type decides what the summarizer sees

- **The agenda list.** The summary prompt's "Agenda items identified" list includes only AGENDA_ITEM segments. Long substantive items typed otherwise drop out of it:
  - e13bcf52's 30-minute crosswalk item is typed PUBLIC_COMMENT, and the summary leaves it out
  - its 16-minute Comprehensive Plan item is typed VOTE
  - a815ddec [0] is typed DISCUSSION
- **Low-value content in the summary.** Summaries also spend words on roll calls and minutes while omitting reports with real news. In e13bcf52 that was the SteelPro TIF (~$10M build), the denied $42,275 grant and the $256K brownfield estimate.

### 7. Diarization labels in published prose

- **Examples.** Published text includes "with E confirming", "F of Calderwood Farm", "D agreed to research", "Member A moved", and "with I suggesting", which reads as the pronoun.
- **Why it happens.** The summarizer's rule to "preserve the label unchanged" meets ~300-character excerpts that cut off the name. As a result a label appears in prose where the person was named nearby ("Brent", "Jan", "Todd").
- **Effect.** Reporters get noise. A role ("the town manager", "a resident") or nothing would read better.

### 8. ASR proper nouns go uncorrected, and entities split across meetings

- **Within a meeting.**
  - One Lincolnville business appears under five spellings: Selador/Salador/Cellardoor/Cellar Door/Cellador.
  - Some place and body names are ASR errors: "Lakeville Central School", "Poptown CSD", "Naperville", "Owlsboro", "Uniontown".
  - Some person names are ASR errors: "Brenda" for Linda, "Ryan Thomas"/"Orion" for one planner, "Andy/Sandy Cameron".
  - The model also expanded MMA to "Massachusetts Municipal Association".
- **Across meetings.** Rolf/Ralph Olsen and Al/L. Perry Fuel Fund in Searsport; Chris Backer/Packard in Union.
- **Why it matters for overviews.** They group by topic and entity, so they will split one entity into several unless names are normalized, for example with a per-town glossary passed to step 3 and the summary. A glossary is a scope question, not a quick fix.

---

## Note: executive-session audio in a source recording

- **What was found.** Meeting `6e6fe132` (Searsport, 2026-12-01) has one utterance, at 0:22:05, between the motion to enter executive session (6:18) and the motion to exit (6:25). The session covered general assistance cases, and the line describes an applicant's circumstances.
- **Where it lives.** The line is in the THS recording and in `transcript.json`.
- **Duly Noted does not publish it.**
  - The `meeting-artifacts` bucket is private.
  - Segment [19] ends at 0:21:47.
  - No segment's `transcript_text` contains it.
  - The reader does not serve transcripts.
- **The risk.** Any future feature that reads raw transcripts could surface such a passage. Overviews are segments-only, so they would not. A guard that drops utterances between "enter executive session" and "exit executive session" would be cheap insurance. Quoting the line here was deliberately avoided.

---

## Recommended fixes, before topic overviews

These are proposals for triage, not decisions.

1. **VOTE chapters own their motion and result** (patterns 1 and 2).
   - Step 1 starts a VOTE chapter at the motion ("I move…").
   - Step 2 extends the chapter through the tally line.
   - Step 3 forbids naming a subject that isn't in the chapter text.
   - Prompt-only change.
2. **Contiguous chapters** (pattern 2).
   - Each chapter ends where the next begins, with step 2 kept only for the last chapter or for trailing chatter. This removes the gaps that hold motions.
   - Changing step 2's role likely needs an ADR amendment (ADR 0014).
3. **Step-3 grounding rules** (pattern 3). Port the summary prompt's rules into `STEP_3_SYSTEM_PROMPT`:
   - use names only if they appear verbatim in the chapter
   - don't infer outcomes
   - don't say "unanimously" without a spoken tally
   - keep "considering" and "or" hedges
   - don't infer a month or year that isn't said
   - Prompt-only change.
4. **De-duplicate markers at one start token** (pattern 4). Code, with a unit test.
5. **Sentence-level T-tokens** (pattern 2, root cause). Split long utterances at sentence boundaries before injecting tokens, so "5-0. Next is X" can be split.
   - This touches `t-tokens.ts` and the lookup table, a larger change than 1–4.
   - Do it only if 1 and 2 don't fix spill-over.
6. **Granularity** (pattern 5). Allow DISCUSSION markers at topic shifts inside long items, or set a soft maximum chapter length. Fold trivial housekeeping VOTEs into their item.
7. **Summary prompt** (patterns 6 and 7).
   - Build the agenda list from every substantive segment, not AGENDA_ITEM only.
   - Lead with substance, not roll calls and minutes.
   - Never print a bare diarization label; use a role or omit it.
   - Keep the segments' hedges and conditions.
8. **Entity normalization** (pattern 8). Defer to the overview plan as a scope question. At minimum, the overview prompt should hedge where name variants exist.

**Re-run cost.** Segmentation and summary measured about $0.44 per meeting-hour (SPEC Stage 4, 2026-12-14). Re-running all 16 meetings (~20.5 h) is roughly **$9**. ASR is not repeated, but embeddings are regenerated (under $0.01).

**Iterate offline first.** Before re-running production, test prompt changes on 3–4 of these meetings in a local eval (the B5 eval-script idea), using this report's findings as the regression checklist. That is roughly $2 per pass. Good candidates:

- `3b7a0e53`: wrong vote subjects
- `5bb160b9`: gaps and attribution
- `a815ddec`: workshop granularity
- `c84f2c62`: vote outcomes, and it is short

**Not checked:** whether resetting a published meeting to `segmenting` re-runs cleanly on the stored transcript, replacing its old segments and embeddings. Verify that before any production re-run.

---

## Appendix: per-meeting findings (reviewer reports)

The five reviewers' reports follow, lightly cleaned. Timestamps are `[h:mm:ss]` into the meeting's audio. Segment ids are 8-character prefixes. Each batch ends with that reviewer's own pattern notes, which the synthesis above consolidates.

### Reviewer batch A



#### e13bcf52 — Union Select Board, 2026-11-17 (2:13, 27 segments)

**Verdict: usable with fixes.** The boundaries are mostly right. However, three published step-3 descriptions contain factual errors (two invented surnames and one money figure off by 1000x), and the summary should be regenerated: it puts minutes and warrants ahead of the three biggest substantive items. **Counts: HIGH 3 / MEDIUM 8 / LOW 7.**

##### HIGH
1. **41c61d2b** | accuracy | The description credits the Town Manager's report to "Burgess", a name that appears nowhere in the transcript. The person speaking is B, the town manager, who is addressed as "Todd".
   Published: "Burgess reported the Mount Pleasant culvert grant was denied…". Transcript [1:36:01] B: "And I'll try to go through this quickly…" A grep for "Burgess" finds 0 hits.
2. **9832b3bd** | accuracy | The description names "Todd Bagley". The surname "Bagley" does not appear in the transcript. The same description also carries the ASR misspelling "Chris Backer" for the CEO, whom segment a42cc742 calls Chris Packard.
   Published: "CEO Chris Backer and Todd Bagley updated the board…". Transcript [0:23:44] I: "Chris, Chris Packard, CEO, Town of Union"; [0:41:45] E: "…our code enforcement officer, Chris Backer."
3. **1749f35e** | accuracy | The farm-space penalty check is published as $556,555. It is $556.55, which is the figure the motion and the summary use.
   Published: "one with a $556,555 check in hand". Transcript [0:34:43] B: "We have a check in hand upstairs for $556,555" (ASR); [0:40:17] A: "in the amounts of $4,362.80 and $556.55."

##### MEDIUM
4. **summary** | accuracy | The summary says the board accepted Packard's resignation. No motion or vote was taken; the item was a status update.
   Published: "Headline actions included… accepting the resignation of Code Enforcement Officer Chris Packard". Transcript [1:13:09] E: "Thank you. And thank you for telling us too… we'll move on to tax payment policy."
5. **summary** | accuracy | The summary drops the condition on the court action. The motion authorizes proceedings only if the owners' survey confirms there is no easement and the violations exist.
   Published: "authorizing the town attorney to pursue court action on alleged violations at the Dean property". Transcript [0:56:45] G: "…that if, uh, if it deems that they do not have, uh, right-of-way or easement, uh, that we start proceedings"; [0:57:21] the motion is amended to "all violations".
6. **summary** | coverage | The longest item of the meeting (about 30 minutes) is missing from the summary. That is Chloe Rouse's crosswalk and speed-limit request, where the board agreed that Todd would contact DOT and look into signage. It was typed PUBLIC_COMMENT, so it was also left out of the summary's agenda list.
   Transcript [0:31:55] E: "the board could ask Todd to follow up on this… start to look at the signage options."
7. **summary** | coverage | The summary leaves out the whole Town Manager's report and the TCC report:
   - the $42,275 grant that was denied
   - a potential SteelPro TIF district and credit enhancement agreement that would need June town-meeting approval, for a roughly $10M build
   - a Brownfield remediation estimate of $256,000
   - $17,500 for Carroll Road engineering

   Meanwhile it spends about 60 words on minutes and warrants.
   Transcript [1:36:50] B: "we applied for the Main Infrastructure Adaptation Grant… $42,275… we did not receive that"; [1:40:05] "they're around a $10 million to build"; [1:58:29] "estimated about $256,000 in Brownfield mitigation".
8. **9c20e476** | accuracy | The title and description say "July 4". The meeting was November 4.
   Published: "Vote: approve minutes of July 4 special meeting". Transcript [0:01:22] E: "next, we'll take care of the November 4th"; [0:01:39] "the 5-minute meeting on the 4th".
9. **87c8af70 + 6107e8de** | coverage | These two segments are duplicates: same span (0:03:09–0:03:37) and same excerpt ([T46]), one typed VOTE and one AGENDA_ITEM.
10. **a27114de** | marker | A 16-minute Comprehensive Planning Committee item is typed VOTE. The item includes the opening, the debate and two motions. Because of the VOTE type it is absent from the summary's AGENDA_ITEM list, and the title ("Vote: appoint…") hides a failed motion to extend the deadline.
    Transcript [1:14:19] B: "Yep, so we listed out our process…"; [1:27:21] E: "All in favor of extending…? Okay, all opposed to extending it?"
11. **3b010f7d** | accuracy | The description calls B "Board member B". B is the town manager (Todd), who delivers the Town Manager's report two minutes later. This invents a role.
    Published: "Board member B reported that Bruce Cobb and Mary Thompson…". Transcript [1:36:01] B delivers the Town Manager's report; [0:15:24] E: "Todd, you had something" → B answers.

##### LOW
12. **486268e0** | accuracy | "Jeff's upcoming knee surgery" should be Wayne's (speaker G). "Jeff" is an unrelated interjection at [1:57:56]. The description also credits Todd with reporting the TCC's lack of a quorum; Steve (F) reported it.
    Transcript [2:11:49] G: "I'm getting a new knee"; [2:12:13] E: "See Wayne coming down with a motorized wheelchair"; [1:57:42] F: "we did not have a quorum".
13. **65fb24d9** | marker | The crosswalk request was a published agenda item but is typed PUBLIC_COMMENT.
    Transcript [0:04:02] C: "I says on the agenda, the crosswalk request".
14. **aa5f8bc2 / 1729e0b1** | accuracy/usefulness | The two adjacent segments have near-identical titles ("…supplemental tax warrant… account 1363"). The chair says the first one was the certificate.
    Transcript [0:39:02] E: "No, no, we did the certificate."
15. **f88eea25** | accuracy | "Martha moved and D seconded" is stated as fact. No motion is audible, and "I heard Martha first" is ambiguous (it may refer to the second). It should be hedged.
    Transcript [0:02:38] D: "Second." [0:02:41] E: "I heard Martha first on that one."
16. **summary** | usefulness | The summary says "with E confirming the MMA health benefits line is a quarterly payment". E asked the question and B confirmed. The bare label "E" is also meaningless to a reader.
    Transcript [0:02:41] E: "MMA health benefits. Is that a quarterly?" [0:03:01] B: "Yes."
17. **d97cf011** | accuracy | The title carries the ASR string "Uniontown" ("Union town").
    Transcript [0:36:27] G: "For the Uniontown Assessors adjustment."
18. **coverage gap 1:31:43–1:33:49** | coverage | Two minutes of Christmas in the Country details are uncovered, including the Historical Society send-off for the retiring Jeff and Betty Nims. Minor.
    Transcript [1:31:45] A: "since Jeff and Betty Nims are retiring from the Historical Society…"

---

#### 6e6fe132 — Searsport Selectboard, 2026-12-01 (0:24, 23 segments)

**Verdict: usable with fixes.** The segments are granular and well bounded. The summary over-claims one approval and garbles two money and date facts about the wharf grants, and one uncovered stretch hides a grant denial. **Counts: HIGH 0 / MEDIUM 5 / LOW 5.**

##### MEDIUM
1. **summary + 455eea08** | accuracy | The summary says the board approved the Town Manager's report, and the segment title reads "Vote: accept Town Manager's report". The motion was made and seconded, but no vote was called: questions followed and the chair moved on to board reports. The segment description's "proceeded to a vote" is also wrong.
   Published: "approved the Treasurer's warrants and Town Manager's report". Transcript [0:13:17] C: "Any comments or questions? Seeing none. Yes, Doug…" → holiday-lights Q&A → [0:14:22] C: "Thank you. Select Board members report."
2. **summary + b82891b8** | accuracy | The FEMA grant was extended to December 31 of next year. Both the summary and the description say "December 31", which reads as this month.
   Published: "with the FEMA grant extended to December 31". Transcript [0:15:48] B: "It's extended now… to December 31st. Of next year."
3. **summary + b82891b8** | accuracy | The $600,000 state grant is described as "pending". It was awarded; the money is released when construction starts.
   Published: "a $600,000 state grant pending". Transcript [0:16:19] B: "we also got a $600,000 grant from the state, which that will be triggered in at a future date when construction starts."
4. **coverage gap 0:18:51–0:19:53** | coverage | This uncovered stretch contains the chair's question about Cottage Street funding and the answer that the town's grant application was denied, with encouragement to reapply. It also contains the Historical Society house tour. Because it is uncovered, the item is unfindable and absent from the summary.
   Transcript [0:19:29] B: "We were not accepted for that grant… encouraged us to reapply next year."
5. **c624a76f** | usefulness/boundary | The vote on the $7,000 + $3,334.52 reserve transfers is titled "Vote on prior item" and described as "The motion being voted on is not identified". The result ("4-0. Approved.") lands in the next segment's excerpt. As a result, the summary never says the transfers were approved.
   Transcript [0:08:08] C: "…all in favor?" [0:08:16] C: "None opposed. 4-0. Approved. B, we have a poll."

##### LOW
6. **164913de / f4f0d6e2** | usefulness | Two vote titles are generic: "Vote: approve prior item (4-0)" (the $38,223.94 ambulance write-off) and "Vote: motion carried 4-0" (the gift cards). Separately, 164913de says the chair "called for a second", but the chair seconded the motion himself.
   Transcript [0:09:45] C: "I'll second that."
7. **dc5dc6bb** | accuracy | The segment calls general assistance case WP 26-41 a "warrant" and implies the vote covered only that case. The single 4-0 vote followed both motions.
   Transcript [0:23:23] C: "L. Perry on the WP2641, it comes from the L. Perry Fuel Fund. All in favor? Aye. 4-0."
8. **summary** | usefulness | The summary uses "B" for the town manager in the same paragraph where it names him "James", so a reader cannot connect the two.
   Published: "Linda thanked James… B said Woodard & Curran…"
9. **055c6c77 / summary** | accuracy | Two ASR names are carried into the published text: "North Surfport" (Searsport) and "Unitel" (probably Unitil). Separately, "Woodard & Curran" is a correct firm name, but the model supplied it: the transcript has "Woodard and Kern" [0:15:18], so it is not grounded.
10. **96de3330 / 766f890d** | boundary | Off by one utterance: the minutes vote sits in the "Acceptance of agenda" segment, and the agenda vote sits in the "Public comment" segment.
    Transcript [0:05:09] C: "…accept the agenda as amended?… 4-0. Okay, now it's time for public comment."

**Note (outside segmentation):** possible executive-session audio in the transcript; see the "Note: executive-session audio" section above. The quote is deliberately omitted here.

---

#### 80f5df24 — Searsport Selectboard, 2026-11-17 (0:38, 16 segments)

**Verdict: good.** The boundaries are accurate and every dollar figure, vote count and date in the summary checks out except one workshop date. The defects are the shared vote-split pattern and a few minor issues. **Counts: HIGH 0 / MEDIUM 2 / LOW 5.**

##### MEDIUM
1. **00f40e52 + summary** | usefulness/boundary | The fire department policy vote is titled "Vote: approve item (unspecified motion)". The 5-0 result is in the next segment. Because of that, the summary hedges ("voted in favor with no opposition recorded") even though the count was stated.
   Transcript [0:21:33] A: "Did you vote, uh, Steve? Yes. Okay, uh, 5-0 in favor of approval."
2. **summary** | accuracy | The summary gives the circulation workshop date as "December 8 or 9". The board settled on Wednesday, December 9 at 6 PM, which segment acaa8a00 gets right.
   Published: "for December 8 or 9 at 6 PM". Transcript [0:28:40] A: "So we're talking about 6 o'clock on Wednesday the the 9th of December… Are we all in agreement on that? Okay, so we've got that one solved."

##### LOW
3. **76c35387 / 03ddc5e7** | boundary | Overlapping segments: both start at 0:23:14 with the same [T54] excerpt (VOTE plus AGENDA_ITEM).
4. **18e8fa57 / 44f7d9f7, 8ab235ff / 22ffa3ca** | boundary | The same off-by-one pattern. "Treasurer's warrants introduced" has no vote, because the 5-0 result is in the department-reports segment. Likewise, the minutes vote sits in "Acceptance of agenda".
   Transcript [0:31:36] A: "All in favor of the treasurer's warrants? 5-0. Department head reports."
5. **f8ca8c40 / summary** | accuracy (entity) | The commenter's name is uncertain. ASR gives "Rolf Olsen", but staff refer to "Ralph", and the 12-01 meeting (6e6fe132) refers to the same tower letter as Ralph's. This matters for linking entities across meetings.
   Transcript [0:07:05] D: "my name is Rolf Olsen"; [0:17:25] B: "after we met with Ralph"; 6e6fe132 [0:11:08] "the letter that, um, Ralph brought last meeting… about assessing on the tower."
6. **15 (1a3c6823) / summary** | accuracy (entity) | This meeting has "Al Perry Fund"; 6e6fe132 has "L. Perry Fuel Fund". It is the same fund spelled two ways, which matters for cross-meeting overviews.
   Transcript [0:36:41] A: "100 gallons of fuel from the Al Perry, uh, fund".
7. **4f416a5d** | marker | One PROCEDURE segment merges the chair's report (the senior dinner and mock auction), the second public comment period and the executive-session motion.
   Transcript [0:35:05] A: "…senior citizens get-together… Let's see, public comment… I will make a motion at, uh, 6:31 that we exit regular session…"

---

#### 24dd1b5f — Lincolnville Planning Board public hearing, 2026-03-25 (0:26, 5 segments)

**Verdict: good.** The 5 segments fit a short single-topic hearing, and the notice dates, the 100-year storm baseline and the 65%/35% rule are all accurate. The summary misses the most quotable exchange. **Counts: HIGH 0 / MEDIUM 1 / LOW 3.**

##### MEDIUM
1. **73dd9889 + summary** | coverage | Both leave out the exchange about whether the ordinance would have kept out Dollar General. The board directly asked whether the moratorium-driven ordinance does its job, and the consultant answered yes in substance.
   Transcript [0:16:16] D: "if this ordinance were in effect in 2023, would it have kept out Dollar Store, Dollar General Store… dollar stores would— they would not enter into a review process where they were required to meet these kind of neighborhood standards."

##### LOW
2. **d880bf0a + summary** | accuracy | "Carried unanimously" is inferred: no ayes are audible. The published text also says "Member A moved", which uses a diarization label as if it were a title.
   Published: "Member A moved to adjourn and the motion carried unanimously". Transcript [0:24:44] E: "7. All in favor? We're done."
3. **summary** | coverage | The summary does not note that no member of the public commented before the hearing closed. That is a relevant fact for a public hearing.
   Transcript [0:24:18] D: "Any of the public?" [0:24:30] E: "So the hearing is closed at this point".
4. **summary** | accuracy | "Staff noted the board can require expert analysis": the speaker (D) is the Mid-Coast consultant, not town staff. Diarization is mixed here, so this is minor.
   Transcript [0:20:22] D: "they did give the planning board the authority to ask for or require expert analysis".

---

#### Patterns (systemic, prompt- or code-level)

1. **Votes are cut off from their motions.**
   - In all three selectboard meetings, a VOTE segment opens at "all in favor?" with the motion sitting in the previous segment.
   - Step 3 sees only the chapter text, so it writes generic titles: "Vote on prior item", "approve item (unspecified motion)", "approve prior item (4-0)", "motion carried 4-0".
   - Separately, the vote *result* often lands in the next segment, because one ASR utterance holds both the result and the opening of the next item ("4-0. Approved. B, we have a poll…"). Boundaries can only fall between utterances.
   - Downstream effects: the summary drops or hedges outcomes that were stated (6e6fe132 reserve transfers, 80f5df24 fire policy), and searches for "fire department policy vote" miss.
   - Possible fixes: pass the previous segment's title and description into step 3 for VOTE chapters, or attach VOTE to the preceding item; and split utterances into sentences before assigning T-tokens.
2. **Duplicate and overlapping segments from the same start token** (e13bcf52 87c8af70/6107e8de identical; 80f5df24 76c35387/03ddc5e7). Step 1 emits two marker types at one token and nothing removes the duplicate. This is a code-level fix.
3. **Step-3 descriptions are not grounded the way the summary is.**
   - The verbatim-names rule lives only in the summary prompt (packages/shared/src/summarization/prompts.ts), not in STEP_3_SYSTEM_PROMPT (packages/shared/src/segmentation/prompts.ts).
   - Step 3 introduced surnames that are not in the transcript ("Burgess", "Todd Bagley", and the correct-but-ungrounded "Woodard & Curran").
   - It also copies ASR numbers literally ($556,555), turns "the 4th" into "July 4", and invents a role ("Board member B" for the town manager).
   - These are all 3 HIGH findings in this batch, and they sit in descriptions, which the overview LLM will consume.
4. **Summaries over-claim formal actions and drop conditions,** despite the "do not infer outcomes" instruction:
   - a Town Manager's report "approved" with no vote
   - a resignation "accepted" with no vote
   - "carried unanimously" with no ayes audible
   - a conditional court authorization reported as unconditional
5. **Summaries favor items with votes over long substantive items that have none.** In e13bcf52 the summary covers minutes and warrants line by line but omits the 30-minute crosswalk item, the SteelPro TIF, the $42K grant denial and the $256K brownfield estimate. The agenda list given to the summarizer includes only AGENDA_ITEM segments, so long items typed PUBLIC_COMMENT or VOTE drop out of it.
6. **Diarization labels end up in published prose** ("B said", "with E confirming", "Member A moved"), even when a nearby segment names the person ("James", "Todd"). The rule to "preserve the label unchanged" yields text a reader can't use.
7. **Long items get the marker type of whatever opens them:** PUBLIC_COMMENT for a resident's request that was on the agenda, and VOTE for a 16-minute deliberation. Navigation and the agenda list suffer.
8. **Entities are inconsistent across meetings,** which matters for topic overviews: Rolf/Ralph, Al Perry/L. Perry, and Chris Backer/Packard (inconsistent even within one meeting). The overview step will need entity normalization or a hedge.
9. **What works well:** segment start times match real item changes to within one utterance in all four meetings. Dollar figures that ASR got right are carried accurately, and vote counts that were spoken are reported correctly. The 5–25 segments per meeting is the right granularity for these agendas.

### Reviewer batch B



#### 31161e9f: Rockport Select Board, 2026-09-14 (2:22, 27 segments)

**Verdict: usable with fixes.**
- Coverage is good, the agenda-item titles are specific, and every dollar figure, date and term in the summary checks out.
- The problems are around votes. Two vote counts are credited to the wrong item. One segment names people who do not appear in the transcript. One vote title says the board adopted something it only sent to voters.
- The summary is accurate apart from one conflation and one missing approval.

**Counts:** HIGH 3 · MEDIUM 6 · LOW 6

##### HIGH
1. **312c6a92 [8] · accuracy/boundary.**
   - Titled "Vote: Approve liquor license for Milan Togo restaurant", but the only vote in its span is the 5-0 **consent agenda** vote.
   - The liquor license vote is at 0:34:26 (segment [11]), and no count was stated for it. A reader would take "liquor license approved 5-0 at 0:29".
   - The segment also overlaps [9] completely: both start at 0:29:03 with the same excerpt.
   - Evidence: `[0:29:00] C: I move to approve consent agenda as presented.` / `[0:29:03] A: Kim. Any discussion? All those in favor? 5-0. Great. Okay, next is acting on the liquor license…`
2. **d9978df5 [14] · accuracy (invented names).**
   - Published text: "Debbie moved approval as presented; Chris seconded."
   - Neither name appears anywhere in the transcript (0 search hits for either). The motion came from speaker D and the second from speaker C.
   - Evidence: `[0:45:02] D: I move to approve the Midco Solid Waste Disposal disposal rate and bag fee increase as presented.` `[0:45:10] C: Second.`
3. **1dd061f3 [18] · accuracy.**
   - Published text: "Vote: approve land use ordinance amendments" and "The board voted in favor of the land use ordinance amendments."
   - The motion only approved the **warrant**, which sends the amendments to the November referendum. The board did not adopt them. The summary gets this right.
   - The motion is in [17]; the vote is in [18].
   - Evidence: `[0:56:51] J: I move to approve the special town meeting warrant for November 2026 referendum as presented.`

##### MEDIUM
4. **1ca256f3 [20] · accuracy/boundary.**
   - Published text: "Board unanimously approved using $9,141.07…"
   - The 5-0 at the start of this segment belongs to the **quitclaim** vote. No count was given for the EMS vote.
   - Because of this, [19] (quitclaim) ends at "a motion was made and seconded" and never records the outcome.
   - The EMS write-off has no AGENDA_ITEM segment. A single 3m50s VOTE segment holds the intro, the motion, the vote and the discussion after the vote.
   - Evidence: `[1:03:01] A: All those in favor? 5-0. Okay, next is the EMS write-off.` / `[1:04:06] A: Thank you. Uh, any discussion? All those in favor? Great.`
5. **7dd4ecdf [15] · usefulness/accuracy.**
   - Titled "Vote: approve item (unspecified)". It is clearly the Midcoast Solid Waste fee vote, and the chair names it.
   - The description is also wrong: it says the chair "moved to the next topic on disposal rate and bag fee".
   - Evidence: `[0:45:11] A: Okay, all those in favor? Great. Okay, done. Rate and bag fee. Disposal rate and bag fee.`
6. **summary · coverage.**
   - The summary says Bill Bowe "presented" the fee increases ($3 to $4 per bag, 12¢ to 13.5¢ per pound). It never says the board **approved** them, and that approval is the reason the item was on the agenda.
   - The approval was lost because of finding 5.
   - Evidence: `[0:41:43] L: …the only thing you all need to approve is the bag fee and the bulk disposal fee per the interlocal agreement`, followed by the vote at 0:45:11.
7. **summary · accuracy.**
   - "the Camden-Rockport police chief search" merges two separate things. The joint agreement is between Camden and Rockport; the chief search is for Rockport's own department.
   - Evidence: `[0:15:33] H: …approved the joint agreement between Camden and Rockport… we have our police chief search…` / `[0:16:34] H: …move the path forward for a Rockport Police Department.`
8. **640dfc35 [7] / 312c6a92 [8] / dd6ffffc [9] · boundary.**
   - [8] and [9] have the same start time, and [8] sits entirely inside [9].
   - [7] (consent agenda) ends before its own vote, so the consent agenda's segment never shows it was approved.
   - Spans: [7] 0:27:54–0:29:04, [8] 0:29:03–0:29:39, [9] 0:29:03–0:31:17.
9. **3248f69a [13] · usefulness.**
   - "Vote: approve item with Kim's second" does not name the motion, which was Craig Mitchell's appointment to the Regionalization Task Force.
   - Evidence: `[0:37:50] J: I move to approve Craig Mitchell's committee application for the Regionalization Task Force with the term ending June 2029.` (in [12]) / `[0:37:59] A: Kim, second… 5-0.`

##### LOW
10. **af663024 [11] · accuracy.**
    - "The chair noted Jordan was absent" suggests a board member was missing. Jordan is most likely the restaurant applicant.
    - Evidence: `[0:34:26] A: …I'm sorry Jordan's not here because it'd be fun to see him, but good luck and let's support our local businesses.`
11. **784d01b3 [10] · accuracy.**
    - "A former town office staffer confirmed…" Speaker K is a board member (Linda, who gives liaison reports at 1:43:17) speaking from her past job. The description makes her sound like a member of the public.
    - Evidence: `[0:34:02] K: So I dealt with the Liquor Commission a lot when I was working at the town office…`
12. **ed65fdec [2] · usefulness.**
    - The speaker appears as "A Warrington Street resident" because she introduced herself in segment [0], before this segment starts.
    - Evidence: `[0:01:17] B: My name is Linda Peeper. I live at 47 Warrington Street.`
13. **a71f083f [0] / 4b0f7125 [1] · boundary.**
    - The public hearing is split across a PROCEDURE segment and an AGENDA_ITEM segment, and both are titled as the hearing.
    - [1] also absorbs "amendments to the agenda" and the opening of non-agenda public comment.
14. **summary / [0] / [8–9] · accuracy (ASR).**
    - The restaurant is "Melon Togo" at 0:00:00 and "Milan Togo" at 0:29:03, and the summary prints both ("Melon Togo (also referenced as Milan Togo)").
    - Neither spelling can be confirmed; a human needs to check it.
15. **e043f25d [22] · coverage/granularity.**
    - One 31-minute segment holds six liaison reports.
    - The description leaves out the Comprehensive Plan Implementation Task Force's housing-plan working group discussion (about 1:51–1:57), where the board gave direction.
    - Evidence: `[1:54:45] A: I'm fine with that just sort of being a work item…`

**Checked and correct:**
- Money and rates: $9,141.07 across 20 accounts; mill rate held at 13.65 for a second year; bag fee $3 to $4; bulk rate 12¢ to 13.5¢.
- Votes and appointments: June 2029 term; quitclaim for Map T02 Lot C02-010 (Walker); unanimous Planning Board recommendation.
- Dates and other details: Route 1 TIF expires 2029; 1 M.R.S. §405; August 3 minutes; resignations of Paula Coyne and Megan Dwyer.
- Uncovered gaps are all trivial: each is under 40 seconds of chatter.

---

#### 5bb160b9: Union Select Board, 2026-12-01 (1:51, 16 segments)

**Verdict: usable with fixes, close to needing a re-run.**
- A 7-minute substantive item has no segment at all.
- A board vote is unlabeled, and its motion falls in an uncovered gap.
- The cemetery dollar breakdown is attributed to the wrong cemetery.
- One proposal is credited to the wrong official.
- The bridge content and the assessment content are accurate.

**Counts:** HIGH 3 · MEDIUM 5 · LOW 6

##### HIGH
1. **(no segment) 1:04:09–1:11:09 · coverage.**
   - The **CEO (code enforcement officer) position update** has no segment and is not in the summary.
   - What was reported:
     - Chris Packard is now working part-time.
     - A full-time job ad is due by the end of next week.
     - A hire is targeted for late January or early February.
     - The new CEO would be liaison to the Cemetery Committee.
   - The only trace is the excerpt of the following segment, [8].
   - Evidence: `[1:04:09] B: …CEO position update.` / `[1:04:16] A: …I've got a job description 99% done… I'm going to try to get something out by the end of next week…` / `[1:11:09] B: Any other questions on the CEO position?`
2. **summary + d206b209 [4] · accuracy (money attribution).**
   - Published text: "over $6,500 at Lakeview for wrought iron fence restoration, granite posts, and marker chain".
   - The wrought iron fence was at **Sidelinger**. Lakeview got the granite posts and marker chain. The $6,500 covered the fence, the sign and the granite work across both cemeteries.
   - The stakes are low, but a reporter could print it.
   - Evidence: `[0:01:55] A: …Sidelinger… And then that fence, that wrought iron fence, they, they sanded and painted the entire fence…` / `[0:02:22] A: Lakeview… we had them install 3 granite posts and a marker chain` / `[0:03:21] B: …the fence and the sign and the granite work was just over like 6,500 with the wrought iron.`
3. **ef527421 [13] · accuracy (wrong person).**
   - Published text: "The chair proposed formalizing a charge for the ad hoc Resiliency Committee and expanding its membership…" The proposal came from speaker A, the Town Manager (Todd), not the chair (B).
   - "The chair and Michael also recapped" the Comprehensive Planning Committee meeting: that recap was also given by A and Michael, not the chair.
   - Evidence: `[1:11:22] B: Town Manager's Report.` `[1:11:24] A: Yep…` / `[1:32:40] A: …So I'd like to propose meeting with them and working on creating an official charge… expanding their membership from 5 to 7 or 5 with a couple alternates` / `[1:34:47] B: …we'd love to have you guys continue the work`.

##### MEDIUM
4. **d6df0314 [11] · usefulness/coverage.**
   - "Vote: motion seconded and approved" does not say what was voted on: closing the **town office from 12:30 to 1 on December 21** for the staff holiday luncheon.
   - The motion (1:28:58–1:29:54) falls in an uncovered gap, and the summary leaves the action out.
   - "Approved" is inferred: no ayes or result were recorded.
   - Evidence: `[1:29:39] E: yeah, I make a motion close the town office between 12:30 and 1.` `[1:29:48] E: 12:30 and 1 for the annual Christmas party on December 21st.` `[1:29:55] B: Motion seconded. All in favor?` `[1:29:59] A: Okay, thank you.`
5. **(no segment) 1:29:58–1:31:56 · coverage.**
   - This uncovered stretch holds the rest of the Town Manager's report:
     - Steel Pro site: rough grading underway, DEP permits expected around year-end, possible TIF.
     - Well test results still pending.
     - Committee vacancies: Green Space, Tri-County, ZBA, and an advisory seat left by Becky Mountain's accepted resignation.
   - Evidence: `[1:30:35] A: …they're hopeful to get their DEP permits by end of the year, early January… potential TIF potential` / `[1:31:27] A: …we accepted the resignation of Becky, Becky Mountain…`
6. **summary · accuracy (over-claim).**
   - Published text: "The board agreed to bring back a formal charge and expanded membership (5 to 7) for the Resiliency Committee."
   - The expansion was only under consideration, either to 7 members or 5 plus alternates. The board agreed only that the Town Manager could start the work.
   - Segment [13] kept the hedge; the summary dropped it.
   - Evidence: `[1:32:40] A: …considering expanding their membership from 5 to 7 or 5 with a couple alternates…` / `[1:34:29] A: No, I just want to make sure it's something you'd be willing to consider.`
7. **0b8ba224 [1] / 8095e4f7 [2] / b61096ad [3] / d206b209 [4] · boundary/marker.**
   - The first 3.5 minutes of warrant business are split into four overlapping segments.
   - [3] is marked VOTE but holds only a motion and a second. The Dec 3 payroll vote is in [4].
   - [2]'s description says "A motion was made and seconded" for the Nov 26 warrant, but the chair said no motion was needed.
   - Evidence: `[0:00:54] B: No, no need for a motion on that. It's already approved.` / `[0:01:04] B: …Do we have any questions or comments on December 3rd payroll? All in favor?` (in [4]).
8. **4936d159 [5] · granularity.**
   - One 52-minute segment covers:
     - John Shepherd's introduction.
     - Ben Meter's 32-minute presentation.
     - About 13 minutes of board Q&A (fire ponds, CMP tree trimming, the Green Space Committee's role).
     - The motion to accept.
   - A reporter would want the presentation and the board discussion as separate segments.
   - Evidence: `[0:40:58] B: Thank you, Ben… Any questions from the board for Ben?` / `[0:54:04] E: Make a motion that we accept the severe weather risk assessment presentation.`

##### LOW
9. **summary · usefulness.**
   - "a MaineDOT pre-construction meeting with resident Glenn Philbrook" reads as if he lives in town. "Resident" is MaineDOT's job title for him; segment [7] says "MaineDOT's resident", which is correct.
   - Evidence: `[0:56:15] A: …Glenn Philbrook, who is the DOT project— they call it the resident…`
10. **summary / 1ab409d3 [7] · accuracy (hedge).**
    - "the permanent bridge is targeted for November 2027". The ASR line is garbled ("new bridge temporary bridge").
    - The reading is probably right (the temporary bridge opens April 27 and is removed by mid-2028), but nothing flags the uncertainty.
    - Evidence: `[0:56:58] A: They are hoping that the new bridge temporary bridge will be open around November of 2027.`
11. **d6d0b989 [9] · usefulness.**
    - The title says "Resiliency project", but the item is the Haley Ward **multimodal transportation** project.
    - The segment ends at 1:15:08 and leaves out the Town Manager's FY28 budget-goals question, which [10] then answers (gap 1:15:08–1:16:06).
    - Evidence: `[1:15:07] A: …I put on here FY28 budget goal discussions, and that is Question for you.`
12. **5cd3e12c [10] · coverage.**
    - The 12-minute DISCUSSION segment also contains the Town Manager's fund-balance policy review and his report on the MMA advocacy academy. The description mentions neither.
    - Evidence: `A: …Stacy and I are right now in the middle of reviewing our fund balance policy.` (in the 1:18:04 utterance, which runs to 1:22:11)
13. **416c3487 [12] · usefulness.** "A noted an upcoming Thursday meeting…" uses a raw diarization label where "the Town Manager" would be clearer.
14. **56b9adad [6] · usefulness.** "Vote: accept assessment" should name what was accepted, e.g. "Vote: accept Severe Weather Risk Assessment".

**Checked and correct:**
- Warrants and minutes: Nov 17 minutes; Nov 26 payroll pre-approved; Dec 3 payroll and Dec 1 AP warrant approved; $3,250 stone repair figure.
- Bridge and signal: temporary bridge open April 27; site restoration by mid-2028; signal work done in February, with fire-apparatus preemption.
- Events: open studio Feb 25–27; Christmas in the Country Sunday 5:30–7 on the Common; December 15 absence.
- Ben Meter, John Shepherd and Haley Ward are spelled consistently in the published text.

---

#### Patterns (systemic, prompt- or pipeline-level)

1. **Vote segments are cut off from their motions.**
   - Step 1 places the VOTE marker at "All those in favor", so the motion text ends up in the previous chapter. Step 3 only sees its own chapter and cannot name the motion.
   - Result: generic vote titles ("approve item (unspecified)", "approve item with Kim's second", "motion seconded and approved") that the summary then cannot use. This happened four times across the two meetings.
   - Fix options: start the VOTE chapter at the motion ("I move…"), or give Step 3 the preceding motion text.
2. **Vote results leak into the next item.**
   - Chairs say "All in favor? 5-0. Okay, next is X" in one ASR utterance, and a single [T] token cannot split it.
   - The 5-0 then sits at the start of the next item's segment, and Step 3 credits it to item X (31161e9f [8] and [20]).
   - Fix options: split utterances at sentence level before tokenizing, or tell Step 3 that a count at the very start of a chapter belongs to the previous motion.
3. **Step 3 has no rule about names.**
   - The summary prompt requires names to appear verbatim in the input; the segment description prompt does not.
   - Result: invented names (Debbie, Chris) and swapped roles (chair vs Town Manager; board member described as a "former staffer").
   - Descriptions feed both the summary and the planned topic overviews, so these errors spread. Add the verbatim-names rule and the keep-diarization-labels rule to Step 3.
4. **Nothing checks for gaps or overlaps after Step 2.**
   - What got through: a 7-minute uncovered agenda item, a 2-minute uncovered stretch containing a motion, and segments with identical start times ([8]/[9]; Union [1]–[4]).
   - A simple automated check could flag any gap over ~60 seconds that contains a motion, any gap over ~3 minutes, and any two segments that start at the same time.
5. **Errors in segment descriptions carry into the summary.**
   - The summary is built from the descriptions, so their errors reach the summary unchanged: the Lakeview fence, the missing fee approval in Rockport (caused by the unspecified vote), and the "5 to 7" decision.
   - The summary also sometimes drops a hedge the segment kept (Union, Resiliency Committee).
   - The summary prompt's rule against inferring outcomes is not enough. It should also say to keep qualifiers such as "considering" and "or" from the descriptions.
6. **Segment size is uneven.**
   - Routine business is split too finely (four segments in Union's first 4 minutes).
   - Long multi-part items stay in one segment (a 52-minute presentation plus Q&A; 31 minutes of liaison reports).
   - Step 1's "be conservative" instruction seems to suppress DISCUSSION markers inside long items, but not AGENDA_ITEM or VOTE markers in quick housekeeping.

### Reviewer batch C



#### df477ae6: Rockport Select Board, 2026-08-03 (26 segments, 2:15:50)

**Verdict: usable with fixes.** I checked every vote, dollar figure and date in the summary against the transcript and found no errors: agenda amendments 5-0, Camden ILA 5-0, Moore appointment 5-0 with a term ending June 2029, Roux $40,000 from the 3 TIFs passed 4-0 with the chair abstaining, the Neely appointment effective Sept 7, 2026, and the survey deadline of Jan 1, 2027. Titles are specific and most boundaries are right. The problems are vote tallies that land in the next segment, three uncovered stretches, and ASR name variants carried into published text.
**Counts: HIGH 0 · MEDIUM 8 · LOW 5**

##### MEDIUM
1. **c84f2df7 [17] · boundary/accuracy.** The VOTE segment ends before the tally, which falls on the first line of [18]. As a result the description gives no outcome ("Member C seconded the motion before the chair called for the vote").
   Evidence: `[1:04:03] A: any further discussion? All those in favor? 5-0. Great. Okay, next is the, uh, confirming appointment.` This line opens [18] at 1:04:03.
2. **00818829 [19] · boundary/accuracy.** Same defect. The confirmation vote's tally sits in [20], and the description only says "moved and seconded".
   Evidence: `[1:11:31] A: Okay, all those in favor? 5-0. Well, that's wonderful to have Shenley coming back.` This line opens [20]; [19] ends at 1:11:29.
3. **9bf593ab [21] · boundary.** The PUBLIC_COMMENT segment also takes in the board's decision on the goals item. [20]'s description gives a different outcome ("agreed to revisit goals periodically"), and the actual decision is in [21]'s description.
   Evidence: `[1:25:03] A: ...do we formally adopt these then? ... I don't think there's any need for an action` / `[1:26:16] ...we'll have that on the September agenda.`
4. **gap between 153b064e [23] and 3ea0a51b [24] (2:03:52–2:07:43) · coverage.** No segment covers the next steps for the road-acceptance ordinance: who works on it and the caution about the pending application.
   Evidence: `[2:05:43] A: OK, well, maybe John, you and I can talk with Orion a little bit about sort of getting some of the information we need` / `[2:06:38] B: ...that we don't do something to push that application out or make it impossible for that application to go through.`
5. **gap between db2870cc [7] and d3391783 [8] (0:26:51–0:28:41) · coverage.** A public-works project delay is not covered by any segment, so it can't be found in search.
   Evidence: `[0:27:14] E: ...we were delayed because largely we lost the contractor.` / `[0:27:46] G: So we don't have a date yet when it's going to be back on the schedule? [0:27:50] E: No`
6. **52a1003b [10] + summary · accuracy (ASR name).** The published text says "Brenda Greenlaw moved". The member making the correction is addressed as Linda and says she and Kim made the motion, so "Brenda" is almost certainly a mishearing of "Linda". This puts a misspelled board member's name on the published record.
   Evidence: `[0:29:46] C: ...it said Kim and I both made the motion.` / `[0:33:17] A: Okay, so Linda, you want to make that...` / `[0:33:39] C: ...Brenda Greenlaw made the motion, I believe, and Kim Graffin made the second.` The summary reads: "correct that Brenda Greenlaw moved and Kim Graffin seconded".
7. **summary + 9aeea920 [13], 73fe33df [15], 69d48195 [18] · accuracy (ASR name).** One departing planner appears under two names. The summary says "planner Ryan Thomas's departure", while the segments call him "staffer Orion" and say Neely will "succeed Orion". A reader will take them to be two people.
   Evidence: `[0:18:44] E: ...the last day of our planner, Ryan Thomas` / `[0:48:13] E: What Orion doesn't know is that his replacement is later on in the agenda` / `[0:47:09] A: So any questions for Ryan?` Speaker H is addressed by both names.
8. **summary · accuracy.** The summary says "a possible August 17 meeting awaits confirmation" and attaches it to the road-ordinance sentence. In the transcript it is an unrelated question from a member of the public during liaison reports, and the body meeting on the 17th is never named. It reads as if a road-ordinance or select board meeting is set for Aug 17.
   Evidence: `[2:13:44] E: Rick's asking whether he's waiting for some feedback from the town office. I'd heard that there was a date of the 17th, but I hadn't heard where that landed.`

##### LOW
9. **02a22b95 [25] · marker.** The adjournment is typed VOTE, but the executive-session exit in [0] (also moved, seconded and voted) is typed PROCEDURE. The prompt lists adjournment under PROCEDURE.
   Evidence: `[2:14:35] A: I might be ready for a motion to adjourn... All those in favor?`
10. **69d48195 [18] vs 00818829 [19]/summary · accuracy (spelling).** [18] spells the name "Shanley Neely" and [19] and the summary spell it "Shenley Neely". The transcript itself also has "Shenli" and "Shelly".
    Evidence: `[1:04:19] E: ...the name of Shanley Neely` / `[1:10:14] B: I move to confirm the appointment of Shenley Neely`
11. **summary · usefulness.** The lede's "headline outcome" is that two agenda amendments were added 5-0. The real headlines (the Camden police agreement, the $40k Roux deal, the new planning director) are pushed into paragraph 2.
12. **380da07d [20] · accuracy (minor overclaim).** The description says the board "agreed to revisit goals periodically with action commitments". One member suggested it, and the chair only said that one goal would benefit from more discussion.
    Evidence: `[1:23:02] C: ...maybe every other meeting, kind of relook at them` / `[1:23:50] A: Yeah, and that goal particularly ... would really benefit from a discussion`
13. **73fe33df [15] + summary · coverage.** Two things are left out. First, the description says "Staff recused", but it was specifically the town manager, and his conflict is that he lives on Hawthorne. Second, neither the description nor the summary mentions that the Hawthorne Drive/Bayberry road-acceptance application missed the November ballot under the 4-month rule. That is newsworthy context for the ordinance review.
    Evidence: `[0:51:24] E: ...the application for Hawthorne Drive and Bayberry would also be in this. That's subsequently been withheld... I also have a conflict ... because I live on Hawthorne` / `[0:54:23] A: ...this application is submitted too late... that can't be on our November ballot.`

---

#### a815ddec: Thomaston Select Board + ECDC workshop, 2026-12-08 (2 segments, 2:09:53)

**Verdict: needs re-run (segmentation). The summary's text is accurate.** Every checked fact is correct: the $9.6M cap from the 5% statutory limit shared with the Dragon TIF, Walmart left out at $18M, interviews Jan 11 at 4:30 with Jan 12 as backup, workshops Jan 19 and Feb 2, and the public hearing and town meeting on Feb 10. There were no votes, and none are claimed. The problem is that a 2h10m meeting became 2 segments, one of them 97 minutes long, which hides most of the content from search and from the overview stage.
**Counts: HIGH 0 · MEDIUM 2 · LOW 6**

##### MEDIUM
1. **134fc92d [1] · coverage/granularity.** A single 0:32:49–2:09:44 AGENDA_ITEM swallows at least 7 separable topics a reporter would want on their own:
   - the parcel presentation
   - closing out or amending the Dragon TIF (`[0:47:01]`)
   - fire-station bond eligibility (`[0:55:27] D: If the new fire station bond can be paid out of the CTF`)
   - the assessor's questions on the 5% cap and revaluation (`[1:01:13] C: ...my name is Lindsey Jenkins. I'm the assessor`)
   - abatement risk, tax shift and mill rate (`[1:34:39]`, `[1:37:43] C: Has there been any discussion about the tax shift?`)
   - affordable housing and credit enhancement (`[1:45:11]`)
   - TIF policy and the calendar (`[1:56:33]`)
2. **summary + 134fc92d [1] · coverage (figures dropped).** Apart from $9.6M and the dates, every money figure discussed is missing from the summary and the description:
   - the $22,961,000 total cap and the Dragon TIF's ~$13M (`[1:00:13]`)
   - the 30-year revenue projection of ~$9.78M, or ~$7.3M at 75% capture (`[1:16:01]`, `[1:18:56]`)
   - the $3.5M fire-station bond (`[1:29:51] D: So the bond's $3.5 million.`)
   - the 25%-of-captured-value cap for public safety, ~$2.44M (`[1:30:45]`)
   - savings of ~23 cents on the dollar (`[1:27:39]`)
   - the March 31, 2027 state filing deadline (`[1:24:33]`)

   This follows from the granularity problem: one 2-sentence description cannot hold 97 minutes.

##### LOW
3. **30a57081 [0] · marker.** The coordinator-selection item is typed DISCUSSION rather than AGENDA_ITEM, so it is missing from the summarizer's "Agenda items identified" list. The roll-call introductions also have no PROCEDURE marker.
   Evidence: `[0:00:55] A: So we all got the packet. We've all put in our scores.`
4. **30a57081 [0] + summary · accuracy (ASR name).** The published text names the candidate as "Lauren/Warren Hatch". The hedge is appropriate, since the transcript has "Warren" once and "Lauren" four times, but the slash form reads oddly.
   Evidence: `[0:02:09] D: Okay, so Joe Corrado and Warren Hatch.` / `[0:18:11] D: ...having Lauren and Joe come in and do a presentation.`
5. **summary · usefulness.** About 55 of 256 words go to the roll call, and that space displaces the dropped figures in finding 2.
6. **30a57081 [0] · coverage.** The coordinator budget is left out: $23,000 budgeted for the year, about $19,000 left for January to June, and next year's full-year cost still open.
   Evidence: `[0:10:01] D: ...the $23,000 is what we budgeted this whole year for this position.`
7. **summary · coverage.** The final paragraph lists the workshops but leaves out the Jan 7 ECDC meeting at 6 PM, which was set to settle the project list before the workshops. It also leaves out that the fire-station bond eligibility answer is still pending a call to the state.
   Evidence: `[2:07:05] D: So the 7th, January 7th, this is ECDC meeting at 6 PM.` / `[1:55:41] E: I'm gonna call Tina again tomorrow.`
8. **134fc92d [1] + summary · accuracy (minor).** The published text calls Max Johnson a "consultant". He introduced himself as staff of a regional council of governments. The summary also uses his name although it does not appear in any excerpt, which breaks the prompt's names-from-excerpts rule. The name is correct, though.
   Evidence: `[1:03:40] E: I'm Max Johnson, Deputy Director with Mid Coast Council of Governments.`

---

#### Patterns (likely prompt/pipeline-level)

1. **Vote tallies spill into the next segment.** When the chair says the tally and introduces the next item in one utterance ("All those in favor? 5-0. Great. Okay, next is…"), Step 1 opens the next chapter on that utterance. The VOTE segment then ends without its result, and the Step 3 description omits the outcome (df477ae6 [17] and [19]). Possible fixes: split utterances at sentence level before tokenizing, or tell Step 2 to include the tally line in the VOTE chapter.
2. **Deliberation after a speaker falls into a PUBLIC_COMMENT segment or a gap.** Board decisions made right after a public commenter are absorbed into the PUBLIC_COMMENT segment (df477ae6 [21]). Wrap-up discussion after a commenter can also be left uncovered (2:03:52–2:07:43). Step 2 end tokens tend to stop early before an unmarked continuation, and df477ae6 has 3 gaps totalling about 6 minutes.
3. **Workshop-format meetings come out far too coarse.** The prompt says "Be conservative" and defines markers around chair-run agenda transitions. A workshop with no formal item calls, which is common in the THS joint sessions, produced 2 segments (one of 97 minutes), against 26 for the formal Rockport meeting. This will flatten the overview stage's input. Step 1 needs guidance on topic shifts within a long item (DISCUSSION markers) or a maximum chapter length.
4. **ASR name variants pass through unnormalized.** Examples are Shanley/Shenley, Orion/Ryan, Lauren/Warren and Brenda/Linda. The summarizer's "names verbatim from excerpts" rule makes this worse: it requires copying whatever ASR spelling sits in the excerpt, and it never reconciles two variants of one person. Nothing in the pipeline flags it when one person appears under two names.
5. **Marker inconsistency for procedural votes.** The executive-session exit is typed PROCEDURE and the adjournment VOTE in the same meeting. When an item is not called as an agenda item, its opening defaults to DISCUSSION (a815ddec [0]), which removes it from the summary's agenda list.
6. **Summaries are accurate but drop figures as segments get longer.** Neither summary had a wrong vote, a wrong dollar figure or an invented outcome, and neither over-claimed. But money figures survive only when a segment is short enough for its description to carry them. Summary space also goes to low-value content: the roll call, and procedural amendments in the lede.

### Reviewer batch D



#### fdb16791 — Rockport Planning Board 2026-05-28 (1:18)

Verdict: usable with fixes. The summary is accurate on names, figures and the main outcomes. The problems are one wrong vote title, the pre-application being described as if the board took decisions, and one misplaced item.
Counts: HIGH 0 / MEDIUM 4 / LOW 5

- MEDIUM | 2a8eab4e | accuracy | The adjournment vote is titled "Vote: approve the agenda" and described as "the agenda was approved unanimously at 7:20". "Agenda" is ASR for "adjourned". The summary has it right.
  EVIDENCE: [1:17:34] A: "Is there a motion to adjourn?" ... [1:17:44] A: "Unanimous. Thank you. Agenda is 7:20."
- MEDIUM | summary + 2cfc8526 | accuracy | The informal pre-application consensus is stated as board decisions: "agreed to anticipated waivers ... confirmed per Chief Peasley that the existing parking lot could serve as the fire turnaround, waived a site walk". The chair said they were off the record. Peasley's OK is the applicant's account of a conversation, with nothing in writing yet.
  EVIDENCE: [0:19:30] A: "we're not on the record for any of these things because this hasn't come before us as an application"; [0:26:21] A: "We're not saying that today, but I'm pretty sure we'll say that"; [0:02:59] D: "We don't have anything in writing ... we'll have a letter from the Fire Chief" (also at [0:13:41]).
- MEDIUM | 211020a4 | marker/boundary | Marked PUBLIC_COMMENT, but the speaker is G, town planning staff, who was called "semi-public" as a joke. The segment also holds the board's actual conclusion on the Cross Street height question, so a reporter browsing for that outcome would skip it.
  EVIDENCE: [1:07:20] A: "We have public comment here." [1:07:22] G: "Well, somewhat semi-public." [1:08:50] A: "there's so much room for interpretation of this that we should really err on your side."
- MEDIUM | summary + 63d4ef1a | accuracy/usefulness | The private way plan belongs to the 6 Madeline Lane subdivision. The summary puts it right after Cross Street with no link ("G explained private way plan requirements, and D agreed to prepare that plan as a separate sheet"), so readers will attach it to the wrong project. "G" and "D" mean nothing to a reader.
  EVIDENCE: [0:38:06] D: "So the road is a private way ... it serves more than 2 lots ... which is a private way plan" (Madeline Lane); [1:09:56] G: "So the private way plan, just real quick."
- LOW | e4e293f6 | marker | A 9-second "Motion to approve April 30th minutes" segment is marked DISCUSSION. It should fold into the VOTE.
  EVIDENCE: [0:00:57] A: "Would anyone like to move to approve the minutes?"
- LOW | 325e4a39 / 2cfc8526 | boundary | The minutes tally (5-0-1) lands at the start of the subdivision segment, not in the VOTE segment.
  EVIDENCE: [0:01:19] A: "So we had 1, 2, 3, 4, 5, and 0, and 1 abstention. Okay. So our first action item..."
- LOW | 2cfc8526 | granularity | One 45-minute segment covers the applicant's history, the item-by-item requirements walk-through, the waivers and a separate policy question about serial subdivision ([0:40:26] E). It could be 2–3 chapters.
- LOW | f374c502 | usefulness | "with I suggesting a disclaimer" reads as the pronoun "I", not the diarization label.
  EVIDENCE: [1:11:56] I: "it should come with a disclaimer that says AI makes mistakes."
- LOW | summary | usefulness | The summary uses diarization labels "G" (staff, called Ryan/Orion in the transcript) and "D" (the applicant) even though it names "Ed and Caleb" a sentence earlier.

#### 17ca2eb0 — Lincolnville Select Board 2026-04-13 (1:28)

Verdict: usable with fixes. The summary's names, dates and figures check out (9.979%, $97,000, May 7, 2516 Atlantic Highway, April 10 list). The segment layer is weak: one invented motion, generic VOTE titles, one motion falling in a gap, and an ASR district name.
Counts: HIGH 1 / MEDIUM 4 / LOW 5

- HIGH | 446b004d | accuracy | The VOTE is titled "Vote: dead-end sign placement with further site review" and described as "The board moved and seconded action on a dead-end sign". There was no dead-end sign motion. This is the vote on the speed-limit request. Driving the road to look at the sign was an informal suggestion.
  EVIDENCE: [0:14:11] B: "I move to have the town administrator request the Maine DOT regional traffic engineer to establish a speed limit for Stancilly Road..." [0:14:25] A: "Moved and seconded. Any further discussion? ... All in favor?" [0:15:22] B: "we'll tackle one problem at a time."
- MEDIUM | 2dc73be0 | accuracy | The title "Approve Poptown CSD warrant and notice of election" carries an ASR error, almost certainly for Five Town CSD. The motion itself falls in the gap before the next segment (1:18:51–1:19:03), and the summary leaves the item out.
  EVIDENCE: [1:18:22] A: "We have the CSD, uh, Poptown CSD warrant"; [1:18:51] B: "...calling Bogtown Community School District budget validation referendum to be conducted on June 9th, 2023" (the year is also garbled).
- MEDIUM | 4a6a53a1 / 096d53d5 / summary | coverage/accuracy | The second Conservation Commission motion (1:03:42–1:04:02) is in no segment: it falls between [14] (ends 1:03:43) and [15] (starts 1:04:03). Neither VOTE title says what passed. The summary's "directed the Commission to pursue ownership" overstates a motion that only asks them to inquire about the process.
  EVIDENCE: [1:03:42] B: "I move that we ask the Conservation Commission in coordination with our town administrator to inquire of the state of Maine the details of the process to seek the transfer of the land to the town and the details of perpetual stewardship options."
- MEDIUM | b8b1d983 | accuracy | "Members agreed they do not want the town to take ownership or lead the project" is wrong on the lead part. Two members floated the town taking point; only B objected.
  EVIDENCE: [1:09:53] A: "maybe it is the town, needs maybe to take point"; [1:10:32] E: "I feel the town could probably take the lead, um, or point to rangle everybody up"; [1:11:18] B: "I wouldn't necessarily want town to take the lead."
- MEDIUM | e8e95940, e1dc861b, 871bdd9d, 4a6a53a1, 096d53d5, 344596f2 | usefulness/accuracy | Six VOTE titles don't name the motion: "Vote: prior motion (moved and seconded)", "Vote: motion carries (prior agenda item)", "Vote: approve item preceding Beach Fire Station discussion", "Vote: motion carried unanimously". Two also assert "unanimously" when no tally was spoken.
  EVIDENCE: [1:03:35] A: "Moved and seconded. Any further discussion? Seeing none, all in favor? Excellent." [1:27:43] A: "Move and seconded. All in favor? We have one last motion."
- LOW | e8e95940 / 2549a7fe, e1dc861b / fdb9333f | boundary | Overlapping segments with identical start times (0:08:09 twice, 0:16:33 twice) duplicate the minutes vote and the liquor vote. The summary omits the minutes approval.
- LOW | summary | usefulness | "Member B reported a 9.979% school budget increase and flagged a $97,000 boiler debt-service item." B is identifiable as Laidley. B's actual flag was unbudgeted anticipated overages; the boiler figure came from E's question.
  EVIDENCE: [0:02:28] A: "Laidley, would you really read the quote" → B reads; [1:22:57] B: "concerned ... a number that were not included in that budget"; [1:26:51] E: "So, Laidley, this would be for you ... did they roll the boiler expenses".
- LOW | summary | accuracy | Spellings are inconsistent: "Chair Stephen Hand" and "Chair Han" in the same summary; "Sheila Paulson" where the speaker introduced herself as Coulson; "Stancilly" in published text and "Stan Silly" in the excerpts.
  EVIDENCE: [1:21:34] "Chair Han"; [0:48:07] G: "Hi, Sheila Coulson."
- LOW | summary | accuracy | "declined to pursue grant funding this cycle" and "declined to take ownership of Overlook Road" were consensus, not votes. They need a hedge.
  EVIDENCE: [1:01:59] A: "I think we have a consensus"; [1:16:30] A: "we're a good neighbor ... we'll be at the table."
- LOW | 871bdd9d | usefulness | "One affirmative response ('Yes') is recorded." That "Yes" is the presenter (G), so the line tells a reader nothing. ([0:20:16] G: "Yes.")

#### 3b7a0e53 — Lincolnville Select Board 2026-05-11 (1:13)

Verdict: usable with fixes. In the summary, every abatement amount, $740,490, $3,177,489 and $50,000 checks out; its one error is the Elliott outcome. The segment layer has three HIGH errors (a date, an invented "bond", reversed valuation figures).
Counts: HIGH 3 / MEDIUM 5 / LOW 5

- HIGH | efb1352b | accuracy | "Members urged public attendance at the March 19 school budget meeting." The date is May 19.
  EVIDENCE: [0:09:09] D: "Special town meeting regarding the Lincolnville Central School budget ... is Tuesday, May 19th, 6:00 PM in the Walsh Common"; [0:30:35] B: "hopefully folks will show up on the 19th at 6 PM at Walsh Common."
- HIGH | f60a4581 | accuracy | Titled "Vote to place bond article before voters". No bond was discussed. The vote approves and signs the special town meeting warrant for the LCS budget.
  EVIDENCE: [0:28:48] C: "I move that the board approve and sign the special town meeting warrant for May 19th, 2026." [0:30:49] A: "this vote here gets it in front of the voters?"
- HIGH | 1a3cdd89 | accuracy | "recommending land value reduction (corrected to $248,200 from $242,200)" has the direction reversed: land went down from $248,200 to $242,200. The $303.62 abatement is correct.
  EVIDENCE: [0:42:51] C: "bringing the land from recommending $348,200 down to $242,200. That math doesn't look right." [0:43:49] A: "It's $248,000 in the original land assessment, not $348,000."
- MEDIUM | summary | accuracy | "while denying St. Clair, Patel, McGrath, Kosowski/Grobich, and the second Elliott request" is wrong for Elliott. The board voted to take no action, which matters legally because of the one-request-per-year statute. Segment 55cc00ce has it right.
  EVIDENCE: [0:48:21] B: "I move that the Board of Assessors take no action on the second abatement request of Stephanie and Daniel Elliott, as the state statute allows for only one abatement request per year."
- MEDIUM | 8dd488f2 | accuracy | Title and description say "Lakeville Central School", an ASR error for Lincolnville Central School. It is misleading and won't match searches.
  EVIDENCE: [0:28:12] A: "special town meeting warrant for the Lakeville Central School budget" vs [0:09:09] D: "Lincolnville Central School budget".
- MEDIUM | b99b4349 / d0ebbe1d | accuracy/boundary | One property is split across two segments under two ASR surnames ("heirs of Mildred Peter" / "Mildred Feener"), so a reader sees two different abatements. [29] also says "A motion was made and seconded" when none falls in its span. [30] merges the Feener vote with the separate Boach tree-growth item.
  EVIDENCE: [0:50:33] A: "And the heirs of Mildred Peter." [0:51:05] A: "I move that the Board of Assessors grant abatement number 2526-47 to the heirs of Mildred Feener..."
- MEDIUM | 520dc018 | accuracy | Titled "Vote to enter executive session", but it is the vote on the treasurer's and payroll warrants. The executive session motion is in the next segment.
  EVIDENCE: [1:11:25] A: "I move the board approve and sign the Treasurer's and payroll warrants." [1:11:30] A: "moved and seconded ... all in favor? Okay. At this point, our regular meeting is over".
- MEDIUM | summary + 8b05a3a4 | coverage | The board voted to authorize a letter of support for the Northport grant. The summary leaves it out ("presented an energy-efficiency grant partnership proposal" with no outcome), and the VOTE is titled "Vote on prior motion (motion approved)".
  EVIDENCE: [0:23:02] A: "We could have a motion to authorize David to write a letter. Support for their grant activity." [0:23:18] A: "moved and seconded ... all in favor?"
- LOW | f79926ec / eab9bb82 | boundary/accuracy | [16] says the board "moved and seconded to approve, then discussed". The order is inverted: the 0:32:14 "Second. All in favor?" closes the public hearing. The grant motion (0:33:50) and the approval (0:34:06) fall in the gap and in a segment titled "Move to item 8 after prior approval".
  EVIDENCE: [0:33:50] B: "I move that after having held a public hearing, that the board grant the liquor license..." [0:34:06] A: "Seeing none, approval."
- LOW | 323c0c20 / eab9bb82 | marker/usefulness | Two trivial AGENDA_ITEM segments, "Return to agenda item 7" and "Move to item 8 after prior approval", are really vote outcomes for the previous items. ([0:30:55] A: "All, all in favor? Thank you very much. We now may now move back to item number 7")
- LOW | summary | accuracy | "including granting ... a $17,464.20 tree growth withdrawal penalty for Tim Boach". This was a supplemental tax warrant imposing a penalty, so "granting" reads as relief.
  EVIDENCE: [0:52:21] A: "approve and sign the supplemental tax certificate and warrant, the TY25/26-02, in the tax amount of $17,464.20."
- LOW | ba4403f9, bbf67f07, 4788099e, 646e33d4 | accuracy | ASR spellings carried into descriptions: the same assessor's agent appears as "Kobe" and "Colby" ([0:37:31], [0:38:26]); "Vincy Patel" vs "Vincent Battelle" in the motion ([0:40:26]); "missed during the revote" for revaluation ([0:49:16]).
- LOW | d0bc726a | accuracy | "another member responded that recusal was not required". The answer came from the town administrator (D), not a board member.
  EVIDENCE: [1:00:46] D: "You don't have to recuse yourself from voting..."

#### c84f2c62 — Rockport Planning Board 2026-10-22 (0:28)

Verdict: usable with fixes. The figures and names in the summary check out (555 West Street, Tax Map 25 Lot 113, COGA 555 LLC, Aug 27 / Sept 10, 5:57). Its main flaw is that it never says either vote passed.
Counts: HIGH 0 / MEDIUM 3 / LOW 4

- MEDIUM | summary | coverage | Neither outcome appears. The minutes approval and the 4-0-0 approval of the 555 West Street findings are both missing: the summary stops at "Jan moved and Tom seconded".
  EVIDENCE: [0:13:21] A: "All those in favor? 4 present members."; [0:19:18] A: "All those in favor? 4-0-0."
- MEDIUM | 78abe76a / 9896b564 | boundary | Both VOTE segments end before the vote. The "all in favor" and tally lines land at the start of the next AGENDA_ITEM, which is why the summary never had the outcomes.
  EVIDENCE: [0:13:21] (starts segment 69ff1e81) "Any further discussion on the minutes? All those in favor?"; [0:19:18] (starts segment 6a92c4e8) "All those in favor? 4-0-0."
- MEDIUM | (gap 0:25:21–0:27:26) | coverage | The second Comp Plan task (tying developments into transit and bike infrastructure) is in no segment. It is also missing from the summary and from the segment title, which names only historic resources.
  EVIDENCE: [0:25:23] A: "And the other one was about developments tying in with transit infrastructure, which is, I think, a very interesting thing to discuss."
- LOW | 3101e540 | accuracy | "Members agreed minutes should fall between 3-5 pages" overstates it. Only Tom said that, and he then withdrew his complaint. The summary's softer "discussed" is fine.
  EVIDENCE: [0:07:15] B: "3 to 5 would be okay"; [0:10:35] B: "Can I withdraw my original comment?"
- LOW | summary | usefulness | "D agreed to research state laws": D is Jan, whom the summary names twice elsewhere.
  EVIDENCE: [0:13:18] D: "So moved." [0:13:19] A: "Thank you, Jan." [0:25:05] D: "I'll look it up. Read it and report back."
- LOW | 5305b74c | accuracy | "following Rob's remarks". Rob only seconded. ([0:27:38] A: "Thank you, Rob.")
- LOW | 9166f9b9 / 5305b74c | granularity | The adjournment is split into two overlapping segments of 13s and 6s (0:27:26–0:27:39 and 0:27:38–0:27:44).

#### Patterns (systemic, prompt-level)

1. **Vote outcomes fall into the next segment.** All four meetings show this. Chairs say "Moved and seconded ... all in favor? [Thank you.] Next item is..." in a single utterance, and step 2 ends the chapter at the second. The outcome and tally then open the next segment. Three things follow:
   - motion segments say "moved and seconded" with no result;
   - the c84f2c62 summary reports no outcome at all;
   - tiny junk AGENDA_ITEM segments such as "Return to agenda item 7" and "Move to item 8 after prior approval" appear.

   Possible fixes: split utterances at the item transition, or tell step 2 that the vote call and result belong to the vote chapter.
2. **VOTE segments are generic or name the wrong motion.** Step 3 sees only the vote chunk, not the motion text in the previous chapter, so it guesses. Wrong guesses: "approve the agenda" (fdb16791), "dead-end sign" (17ca2eb0), "bond article" and "enter executive session" (3b7a0e53). Elsewhere it writes "Vote: prior motion" and similar. Passing the preceding chapter's last ~3 utterances into step 3 for VOTE markers would likely fix most of these. This is the main source of HIGH findings.
3. **Motions fall into gaps between segments.** Examples: the 17ca2eb0 land-transfer motion, the 17ca2eb0 CSD warrant motion, and the 3b7a0e53 liquor grant motion. The gaps are a few seconds, but they hold the decision text, so search misses them.
4. **Over-claiming.** Descriptions and summaries turn informal consensus into decisions ("agreed to waivers", "declined", "members agreed") and add "unanimously" when no tally was spoken. The summary prompt's "do not infer outcomes" rule is not applied to the step-3 descriptions.
5. **Diarization labels leak into published prose.** Examples: "D agreed", "G explained", "Member B", "with I suggesting". Sometimes the same person appears under both a name and a label in one summary. The prompt rule to keep labels unchanged gives reporters noise; "a board member" or "town staff" would read better.
6. **ASR proper nouns go uncorrected into titles.** Examples: Lakeville, Poptown, Mildred Peter/Feener, Kobe/Colby, Chair Han/Hand, "revote", "agenda" for "adjourned". There is no cross-check against spellings used elsewhere in the same transcript.
7. **Overlapping segments** share start times (17ca2eb0 ×2, c84f2c62 ×1), which duplicates content.
8. **What holds up:** the meeting summaries are mostly reliable on dollar figures, dates and names. Every money figure in the four summaries checked out. The errors cluster in segment titles and descriptions, which is where search and the planned topic overviews will read from. Fix patterns 1–2 before feeding segments into overviews.

### Reviewer batch E



Every dollar figure, date, term and vote in the four summaries was checked against the transcripts. None is wrong. The errors are in the segments: one invented name, invented subjects in vote titles, motions that fall into gaps between segments, and diarization labels printed as if they were names. Three summary errors come from these segment errors.

---

#### 8e31c6df — Lincolnville Select Board, 2026-08-10

**Verdict:** usable with fixes. The summary's figures are correct. The segments have one invented name, a missing motion, and many small vote segments with generic or wrong titles.
**Counts:** HIGH 1 · MEDIUM 4 · LOW 8

| seg | sev | cat | finding | evidence |
|---|---|---|---|---|
| 88641528 | HIGH | accuracy | The description credits the MMA ballot motion to a "Norm". That name does not appear anywhere in the transcript; the mover is diarization speaker N. | Published: "Norm moved to cast Lincolnville's ballot…". Transcript: `[0:51:52] N: I move that the town of Lincolnville's ballot for MMA vice president be cast for Shiloh Lafreniere…`. A search of the transcript for "Norm" finds nothing. |
| 6d83176f / 90f12422 / summary | MEDIUM | coverage+accuracy | The liquor-license applicant is called "Nino LLC (Aster Road)". The motion names it "Camino LLC, doing business as Youngtown Inn", but that motion falls in an uncovered gap (0:43:04–0:43:23). The vote segment's title, "Vote on motion (second and approval)", does not name it either. A search for "Youngtown Inn" finds nothing in the published segments. | `[0:43:06] N: I move that the board approve the liquor license requested by Camino LLC, doing business as Youngtown Inn…`. Summary: "Nino LLC's liquor license renewal". |
| (gap 0:12:51–0:13:23) / summary | MEDIUM | coverage | The board's only response to the three food-sovereignty speakers is missing from the segments and from the summary. The summary's "what's next" paragraph omits it. | `[0:12:52] A: …it is, uh, going to be on an upcoming agenda, uh, of the select board to look further into the food sovereignty and your local ordinance…` |
| 4ae2de06 | MEDIUM | accuracy/usefulness | The title "Vote: approve consent agenda" names an item that does not exist. This is the vote on the MMA ballot. | The motion before it: `[0:51:52] N: I move that the town of Lincolnville's ballot for MMA vice president…`, then `[0:52:10] B: Any other discussion? Being none, all in favor? Excellent.` |
| 10937500, 631bfc61, 78677c55, 47317d4f, summary | MEDIUM | accuracy (ASR name) | One business appears under five names: Salador / Selador Farm LLC / Cellardoor / Cellar Door / Cellador. The summary treats the amusement permit ("Selador Farm LLC") and the "related Cellar Door liquor license extension" as if they were two businesses. It is one applicant, almost certainly Cellardoor (the winery on Youngtown Road). | `[0:34:01] D: …I work for Selador…`; `[0:40:49] A: …liquor license for the Cellador Farm…`. The 07-13 meeting calls it "Cellar Door Farm on Youngtown Road". |
| summary | LOW | accuracy/usefulness | The diarization label "F" appears in published prose as if it were a name: "Arlene Gerwitz-Layton…, F of Calderwood Farm, and Susan Silverio". The speaker is introduced by name. | `[0:01:07] E: …I'm going to introduce Brent from Calderwood Farms…` |
| b82112d9 | LOW | accuracy (ASR) | "August 10th Naperville Select Board meeting" repeats the ASR's "Naperville" instead of Lincolnville. | `[0:00:14] A: …Welcome to the August 10th Naperville Select Board meeting.` |
| 3dbca185 / summary | LOW | accuracy (ASR) | "Owlsboro" is published as a town name. It is Islesboro: the ferry is mentioned in the same passage. | `[0:44:20] B: …they also prefer for us to take the ferry out…` |
| 2ec84d1e, 9c20ca99, bb594bd1, 0f23a867, f7a45d8e, 01acd73c, 90f12422 | LOW | usefulness/boundary | Seven vote segments of 3–25 seconds have generic titles ("Vote called with no discussion", "Vote on the motion", "Vote: approve prior agenda item"). Several descriptions say "the transcript does not record… the underlying motion", but the motion sits in the segment just before. 01acd73c also takes in the introduction of the EMS item. | `[0:50:00] B: …all in favor? … Item number 13, uh, the requirement for reporting a method of transporting emergency medical services.` |
| 8ee61659 | LOW | accuracy | The description says the transcript "does not record the specific position". The motion in the segment just before names it. | `[0:21:44] C: I move the select board appoint Liz Laycock… as an alternate member to the Cemetery Trustees…` |
| 631bfc61 / 10937500 | LOW | marker/accuracy | Opening the hearing is split into two segments (AGENDA_ITEM, then PROCEDURE). The description also says "voted unanimously", but no count was given. | `[0:33:13] B: Any other discussion? All in favor? Excellent.` |
| 05922935 | LOW | accuracy | The description says switching to larger bags only is "possibl[e]". The transcript says that decision has already been made. | `[0:56:52] C: …The smaller bag, we have, uh, made the decision to let— [0:57:13] B: …we're not going to buy anymore… We'll go with the big ones only.` |
| f44e9064, 370958ca | LOW | usefulness | Diarization labels appear in descriptions as if they were names: "J explained", "C moved", "Member N moved". | — |

---

#### 16c73397 — Lincolnville Select Board, 2026-07-13

**Verdict:** good. The summary is fully accurate: $950, $150/hr after 5 hours, $75.80/ton, $1,028.36, $146.64, all appointment terms, July 20 and 27, and Sept 15 all check out. The problems are segments that end before the roll call finishes.
**Counts:** HIGH 0 · MEDIUM 2 · LOW 7

| seg | sev | cat | finding | evidence |
|---|---|---|---|---|
| f370baab | MEDIUM | boundary | A VOTE segment titled "Vote: approve item 5 motion" runs to 0:13:48 and takes in the opening of agenda item 6 (the Pub Chow / Cellar Door catering permits). The catering segment 5a389431 starts only at the resident's comment. The minutes motion itself (0:12:28) falls in a gap, and the title never says "minutes". | `[0:12:34] B: …Motion passes… Now moving along to agenda item number 6, we have, um, qualified catering permit applications by Blaze Blue Hill at the Cellar Door Farm…` |
| a9f7da79, 1275cadb, 08de8ee3, ca39c069, 38d0a134 | MEDIUM | boundary/coverage | Five motions have no recorded result in any segment because the roll call falls in the gap after the segment ends. a9f7da79 is titled "Vote begins on unnamed motion" (the motion is Kristen Collins as town attorney). The summary's outcomes are correct, but a reader moving between segments cannot find these results. | `[0:35:26] B: Yes. Sandy… Matt? Yes. And my vote is yes. Pass.` (no segment covers it); `[1:01:17] B: …My vote is yes. Motion passes.` (also outside every segment) |
| e263d931 | LOW | accuracy (ASR) | "yes votes from Steve, Cindy, and the mover": "Cindy" is the ASR's rendering of Sandy. | `[0:36:54] F: Yes. Cindy? Yes.`; the other roll calls in this meeting say "Sandy". |
| a6df7f00 | LOW | accuracy (ASR) | "Kern read the evening's quote": Kern is the ASR's rendering of Karen. | `[0:38:20] B: …Steve, what's your vote? Yes. Karen? Yes.` |
| d7c8212a | LOW | accuracy | The description says "returned from executive/other session". The board was reconvening from sitting as the Board of Assessors. "Mikko Solid Waste" is the ASR's rendering of Mid-Coast Solid Waste. | `[1:01:46] F: …suspend our meeting as the Board of Assessors and that we reconvene as the Select Board.` |
| f1604bda | LOW | marker | An AGENDA_ITEM is titled "Vote: …", and the description says "passed with Steve voting yes". The rest of the roll call is in the next segment. | `[1:00:47] B: Kern? Yes. Sandy? Yes. Pat? Yes. My vote is yes.` |
| f59c7d0a | LOW | usefulness | The title "Vote: motion approved unanimously" does not say which motion (the Pub Chow catering permits). | `[0:34:06] B: …Steve, what's your vote? Yes…` |
| 01fd1975 | LOW | accuracy | "The chair announced upcoming meetings": it was the administrator (G). | `[0:11:39] G: All meetings are here in the town office…` |
| summary | LOW | accuracy | "authorized engaging RHR Smith… from contingency" leaves out the conditions in the motion: "after conferring with the school" and "if necessary". The administrator then said he would sign, so the practical outcome is right. | `[0:45:49] F: …after conferring with the school representatives… If it is necessary to engage RHR Smith…` |

---

#### 6796cf74 — Lincolnville Select Board, 2026-06-22

**Verdict:** usable with fixes. One count in the summary is wrong, one organization is wrongly expanded, and two vote titles name the wrong subject.
**Counts:** HIGH 0 · MEDIUM 4 · LOW 5

| seg | sev | cat | finding | evidence |
|---|---|---|---|---|
| summary / (gap 0:51:04–0:51:17) | MEDIUM | accuracy+coverage | The summary says "two treasurer's disbursement warrant policies were adopted". There were three. The wages-and-benefits policy motion falls between 3cba8fb9 and 1a6d6923 and appears in no segment. | `[0:50:25] A: …The 3 here allow us to conduct business…`; `[0:51:05] D: I move that the select board approve the policy on Treasurer's disbursement warrants for employee wages and benefits dated June 22nd, 2026.` Published: "Rules of procedure and two treasurer's disbursement warrant policies were adopted." |
| ea5ec968 | MEDIUM | accuracy | "the annual Massachusetts Municipal Association ballot": it is the Maine Municipal Association. | `[0:38:33] D: I move the select board cast its main municipal association legislative policy committee ballot for James Kosak.` |
| 66949c0a | MEDIUM | accuracy/usefulness | The title "Vote to approve the treasurer's report" names an item that does not exist. This is the vote on the June 8 minutes. | `[0:07:51] B: …I move the board approve the June 8th, 2026 meeting minutes…` then `[0:08:04] A: Moved and seconded… all in favor?` |
| f254bc72 | MEDIUM | accuracy/usefulness | The title "Vote: approve appointment/matter under discussion" is the meeting's most contested vote: Pub Chow Chow LLC catering permits limited to June 24–July 11. Nothing in the title says so. | `[0:27:49] B: …I move that the board approve the catering permit special event liquor license requested by Pub Chow Chow LLC for… June 24th through July 11th…` |
| a371918e…6dcee5f7 (seg 5–12) | LOW | usefulness | Approval of four sets of minutes, 78 seconds in all, is split into 8 segments. dd712dfd ("Call for discussion") is 1 second long. | `[0:07:50] A: Any discussion?` |
| summary | LOW | accuracy (ASR) | New member "Andy Cameron" (0:01:35) and "Sandy Cameron" (0:42:22) are probably the same person. The summary uses both names, so it reads as two people. | `[0:01:35] A: …Andy Cameron and Matthew McGuire.`; `[0:42:22] D: …can I say Sandy Cameron…`; `[1:00:36] A: Yeah, Zandy…` |
| 0d471828, 3a298487 | LOW | accuracy | "The chair announced" / "A board member announced": it was the administrator (C). | `[0:05:33] C: Uh, all meetings are here at the town office…` |
| summary | LOW | accuracy | "$9,277.50 overcharge that will be credited against next year's bill": that is the CSD's proposal. The board only voiced no objection; it did not vote. | `[0:43:21] C: …they're proposing that they just deduct it off next year's bill.` |
| (gap 1:01:21–end) | LOW | coverage | The treasurer/payroll warrant and the adjournment are not covered. | `[1:01:21] B: I move the board approve and sign the treasurer's and payroll warrants.` |

---

#### 0f9de9ed — Lincolnville Planning Board, 2026-06-25 (special)

**Verdict:** usable with fixes. The road-width, sign and perk-test conditions are accurate. The result of the one vote that mattered is attached to the adjournment instead.
**Counts:** HIGH 0 · MEDIUM 2 · LOW 4

| seg | sev | cat | finding | evidence |
|---|---|---|---|---|
| 7594d987 | MEDIUM | accuracy/marker | The segment is titled "Vote to adjourn meeting", and the description says "motion passed with no opposition and the meeting was adjourned". That "No opposed?" is the vote on the main completeness motion, which had just been seconded and amended to add the perk test. Adjournment came 50 seconds later. | `[0:34:44] E: I'll second it.` … `[0:34:57] B: …we also need a perk test on Lot 13U.` … `[0:35:11] B: So, okay, any further discussion? All in favor? No opposed?`; the adjournment motion is at `[0:36:03]`. |
| summary | MEDIUM | accuracy | The summary never says the main motion passed ("The motion was seconded, with a clarifying revision…"). It credits "passed with no opposition" to the adjournment instead. The transcript records no result for the adjournment vote. | `[0:36:09] B: All in favor?` (transcript then jumps to 0:37:27 chatter). Published: "The board then moved to adjourn; the motion was seconded, passed with no opposition". |
| (gap 0:35:24–0:36:03) | LOW | coverage | An abutter asked whether neighbors would be notified of the next meeting. The chair said "Probably not", and staff then promised to notify them. No segment covers this. | `[0:35:26] F: Will adjacent homeowners be notified of the next meeting? [0:35:31] B: Probably not.` |
| 8cd9d6a7 / summary | LOW | accuracy | "amend an existing subdivision by joining three or four lots" can read as merging lots. The chair and the CEO describe it as adding new lots. | `[0:19:09] B: …this is an amendment to add 4 lots, is that correct?` |
| 788480a0 | LOW | boundary | The description ends "application deemed complete but not approved". That happens in the next segment. | `[0:31:04] C: I would suggest deeming it complete.` |
| a9286d0b + 7594d987 | LOW | marker | There are two adjournment segments (VOTE and PROCEDURE). This follows from the first finding. | — |

Note: the talk after adjournment (0:38:44–0:39:25) mentions the consent agreement ("got $15,000", "60 grand for violations"), and the chatter before the meeting mentions the applicant's taxes. Leaving both out of the segments was correct, but the post-adjournment remarks might interest a reporter.

---

#### Patterns (prompt-level)

1. **Vote segments split off from their motions, with no context.** Step 1 opens a new VOTE chapter at every "all in favor?". Step 3 then titles that 3–25 s chapter without seeing the motion in the previous segment. This produces generic titles ("Vote on the motion", "Call for discussion") and, worse, invented subjects ("approve consent agenda", "approve the treasurer's report", "approve appointment/matter"). It happened in 3 of the 4 meetings. Fix: fold the VOTE into the segment that holds its motion, or pass the previous segment's title and motion text to step 3, and forbid naming a subject that is not in the text.
2. **Step 2 ends a segment too early, leaving gaps that swallow motions and results.** A segment often ends at the "all in favor?" line. The roll call, or the next motion, then falls into a gap or into the next segment. Uncovered motions: 8e31c6df 0:43:06 (Camino/Youngtown Inn), 6796cf74 0:51:05 (wages policy), 16c73397 0:12:28 (minutes). Five roll-call results in 16c73397 are not covered. Two summary errors come straight from this: "two" policies instead of three, and the adjournment credited with the main vote. Fix: require full coverage (each segment ends where the next begins), and extend VOTE chapters through the result line.
3. **Diarization labels shown as names.** The summarizer rule "preserve that label unchanged", combined with excerpts truncated at about 300 characters, produced "F of Calderwood Farm" in a published summary even though "Brent" is in the transcript. Step 3 descriptions also say "J explained", "C moved", "Member D". Fix: never print a bare label in prose; use a role ("a Calderwood Farm owner", "the administrator") or a name that appears in the chapter text.
4. **One invented name in step 3 ("Norm").** Step 3 has no rule tying names to the chapter text, while the summarizer does. Add the same rule to step 3.
5. **ASR proper nouns are not made consistent within a meeting.** One business appears under five spellings (Selador/Salador/Cellardoor/Cellar Door/Cellador). Other misspellings: Nino vs Camino, Owlsboro, Naperville, Kern/Cindy for Karen/Sandy. The model also expanded MMA to "Massachusetts". The summary inherits these. Cross-meeting overviews will split one entity into several unless names are normalized, for example with a per-town glossary of boards, businesses and members passed into step 3 and the summary.
6. **Speaker roles mixed up.** "The chair announced" is used where the administrator spoke (2 meetings). This is minor, but it recurs.
7. **Positive.** All dollar figures, dates, terms and motion wording that appear in descriptions and summaries are correct. Summaries hedge outcomes the transcript does not state ("was moved", "considered"). Substantive agenda-item segments (county update, Cellar Door permits, fixed assets, MDOT, Black Brook, the road-width dispute) have specific titles and accurate descriptions. The underlying segmentation is good enough to build overviews on once patterns 1, 2 and 5 are fixed.
