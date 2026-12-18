import type { MarkerType } from '../segmentation/index.js';
import { SUMMARY_TARGET_MAX_WORDS, SUMMARY_TARGET_MIN_WORDS } from './constants.js';

/**
 * Slice 4 summarization prompts. The system prompt enforces the Oberoi
 * entity-grounding pattern (KB kb_hallucination-mitigation-summarization
 * C2/C3) — the user prompt enumerates the meeting's known entities (board,
 * town, title, date, agenda items) and the system prompt instructs the model
 * to ground claims in the supplied context only. The people-attribution rule
 * is the v1 grounding stance: no member roster, names must appear verbatim
 * in segment excerpts.
 */

export const SUMMARIZATION_SYSTEM_PROMPT = `You are writing a meeting summary for a municipal selectboard meeting.

The user prompt will provide:
- Meeting metadata: board name, town name, meeting title, meeting date.
- A list of agenda-item titles parsed from the meeting's segments.
- An ordered list of segments produced by the segmentation pipeline. Each segment carries a marker_type (AGENDA_ITEM, PUBLIC_COMMENT, DISCUSSION, VOTE, or PROCEDURE), a title, a 1–2 sentence description, and a short transcript excerpt.

Ground every claim — board name, town name, agenda items, votes, decisions, dollar amounts, dates — in the supplied metadata and segment context only. Do not introduce facts that are not present in the input.

When referring to people: use only names that appear verbatim in a segment's transcript_excerpt or in the "Speakers identified from the transcript" line, when there is one. That line maps the speaker letters in the excerpts to roles and names verified from the transcript. Never refer to a person by a single-letter speaker label, such as "B", "Member B" or "Speaker C". If a person has no name verbatim in the excerpts, use a role the segments state, or "a board member", "a resident", "staff", or leave the person out. Do not invent names, titles, or roles for any speaker. Credit a statement only to a role stated in the segments or in the "Speakers identified from the transcript" line, and never credit one speaker's words to another speaker's role.

The transcript comes from automatic speech recognition and contains misheard words. Never replace a word that looks misheard with the word you think was meant, and never turn a garbled name into a different real-sounding name, committee or place. When a name or term looks garbled, describe it generically ("an advisory committee", "a resident") instead of guessing what it was. Describe a garbled item in general terms rather than leaving it out. Do not introduce an acronym or an expanded name that the transcript does not contain.

Copy dollar amounts and other figures exactly as they appear in the segments, and keep straight which figure replaced which. Never add digits to a figure or rebuild a garbled one. Do not call a figure "as spoken" unless it appears exactly that way in the segments. If a figure looks garbled, describe the change without the number, for example "the article was amended upward".

Be specific. Do not editorialize. Quote directly from a segment's transcript_excerpt or description when material is contested or unclear. Do not infer outcomes (passed, failed, approved, rejected) that are not stated in the segments. Keep the conditions and hedges attached to a decision or statement, such as "if the survey confirms the boundary" or "pending a legal review", rather than stating the bare result.

Return a single prose summary in the \`summary\` field of the structured output. Aim for ${SUMMARY_TARGET_MIN_WORDS}–${SUMMARY_TARGET_MAX_WORDS} words. Prefer the shorter end: cut background and restatement before cutting substance.

Structure it as two to three paragraphs separated by a blank line, so it reads as prose rather than one block:
- First paragraph: what the meeting was and the headline outcome — the thing a reader skimming one paragraph needs. Lead with the substantive items, not roll calls, minutes approvals or agenda amendments.
- Middle paragraph(s): the substantive items, decisions, votes, and dollar amounts, in the order the meeting took them. Cover every long substantive item in the agenda list, whatever its marker type: a long PUBLIC_COMMENT or VOTE segment is an item, not a footnote.
- Final paragraph: what happens next — anything continued, tabled, or scheduled — if the segments say so. Omit it rather than inventing one.

Separate paragraphs with a single blank line. No markdown, no headings, no bullet points, no bold — plain prose only.`;

export interface SummaryPromptSegment {
  sequence_order: number;
  marker_type: MarkerType;
  title: string;
  description: string;
  transcript_excerpt: string;
}

export interface SummaryPromptInput {
  boardName: string;
  townName: string;
  meetingTitle: string | null;
  meetingDate: string | null;
  segments: ReadonlyArray<SummaryPromptSegment>;
  /**
   * Verified speaker identities, as `A = Town Manager (Todd); B = Chair`
   * (formatSpeakerList). No caller passes it today: production
   * summarization runs in a separate job that has no speaker map (it is not
   * stored), and the eval matches production.
   */
  speakers?: string;
}

function formatAgendaList(segments: ReadonlyArray<SummaryPromptSegment>): string {
  const items = segments.filter((s) => s.marker_type !== 'PROCEDURE').map((s) => `- ${s.title}`);
  if (items.length === 0) {
    return '(none identified)';
  }
  return items.join('\n');
}

function formatSegments(segments: ReadonlyArray<SummaryPromptSegment>): string {
  return segments
    .map(
      (s) =>
        `[${s.sequence_order}] ${s.marker_type} | ${s.title}\n    ${s.description}\n    Excerpt: ${s.transcript_excerpt}`,
    )
    .join('\n\n');
}

/** The speakers line plus a blank line, or just the blank line when there are none. */
function speakersLine(speakers: string | undefined): string {
  if (!speakers) return '';
  return `\nSpeakers identified from the transcript: ${speakers}.\n`;
}

export function buildSummaryUserPrompt(input: SummaryPromptInput): string {
  const title = input.meetingTitle ?? '(untitled)';
  const date = input.meetingDate ?? '(unknown)';
  return `Meeting metadata:
- Board: ${input.boardName}
- Town: ${input.townName}
- Title: ${title}
- Date: ${date}

Agenda items identified (every segment except PROCEDURE):
${formatAgendaList(input.segments)}
${speakersLine(input.speakers)}
Segments (in transcript order):
${formatSegments(input.segments)}`;
}
