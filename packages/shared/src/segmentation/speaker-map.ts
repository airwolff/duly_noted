import { z } from 'zod';
import {
  parseTTokenIndex,
  speakerIdentityText,
  type SpeakerIdentity,
  type SpeakerMap,
  type Utterance,
} from './t-tokens.js';

/**
 * Speaker identification. The transcript labels speakers only by
 * diarization letter, and the chapter and summary prompts used to guess who
 * a letter was. One LLM call names a letter only from explicit evidence (a
 * roll call, a self-introduction, being addressed or called on), returning
 * the exact words and the line they are on. verifySpeakerMap then checks that
 * evidence in code and keeps only what passes. The model's answer is
 * untrusted: nothing reaches a prompt without passing the verifier.
 */

export type { SpeakerIdentity, SpeakerMap } from './t-tokens.js';

/**
 * A call-on line may sit this many lines before the speaker's line, with
 * only the caller speaking in between.
 */
export const SPEAKER_EVIDENCE_WINDOW = 2;

/** A call-on quote must end within this many characters of the end of its line. */
export const CALL_ON_TAIL_CHARS = 40;

/**
 * Words with which a speaker identifies themselves. On the speaker's own
 * line, only the words after this cue in the quote can identify them.
 */
export const SELF_ID_CUE = /\b(?:i'?m|i am|my name is|this is|speaking as|as (?:the|your))\b/i;

/** A sentence break, not counting the period of a common title ("Mr. Smith"). */
const SENTENCE_BREAK_RE = /(?<!\b(?:mr|mrs|ms|dr|st))[.?!]\s+(?=[\p{L}\p{N}])/iu;

const ROLE_STOPWORDS: ReadonlySet<string> = new Set(['the', 'of', 'a']);

/**
 * A kept role or name is rendered inside a transcript line, so it may hold
 * only letters, digits, spaces, apostrophes, hyphens and periods.
 */
const IDENTITY_CHARS_RE = /^[\p{L}\p{N}' .\-’]+$/u;

export const SPEAKER_MAP_SYSTEM_PROMPT = `You are identifying the speakers in a municipal selectboard meeting transcript.

Each line looks like "[T12] B: text". The token in brackets numbers the line. The letter after it is a speaker label from automatic speaker separation. It is not a person's name or initial, and the same letter is meant to mark the same voice throughout the meeting.

Your task is to say who a speaker label is, by role (such as "Chair", "Town Manager" or "Treasurer") or by name, only from explicit evidence in the transcript. These are the only kinds of evidence:
- A roll call: a name is called, and the speaker answers right after it ("Todd?" then "Here.").
- A speaker introduces themselves by name or role ("I'm Todd, the town manager").
- A speaker is addressed by name or role right before they speak ("Todd, your report").
- The chair calls on a role ("Next is the town manager's report"), and that speaker speaks next.

Rules:
- Never infer a role or a name from what someone says or how they talk. Running the meeting does not make a speaker the chair, and giving a report does not make a speaker the town manager, unless the transcript says so.
- Automatic speaker separation sometimes merges several people under one label. If a label seems to cover more than one person, for example it answers to two different names, or it both calls the roll and answers it, return null for both role and name.
- For each piece of evidence, return the token of the line it appears on and a quote: the exact words, copied from that line, that show who the speaker is. Only two kinds of quote count. On the speaker's own line, the quote must start with the words they introduce themselves with, such as "I'm", "my name is" or "as your", followed by the name or role. On another person's line, the quote must be the closing words of that line, and the speaker must be the next person to speak after it, within ${SPEAKER_EVIDENCE_WINDOW} lines.
- Every word of a role or name you return must appear in your quotes. Spell a name exactly as it appears in the transcript; never correct or complete it.
- List each speaker label at most once.
- Unknown is fine. When the transcript does not say who a label is, leave it out. Most residents will be unknown. So will many board members.

Return speakers: one entry for each speaker label you can identify, with label (the letter only, such as "B"), role (or null), name (or null) and evidence.`;

const T_TOKEN_PATTERN = '^\\[T\\d+\\]$';

const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] } as const;

export const speakerMapJsonSchema = {
  type: 'object',
  properties: {
    speakers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          role: nullableString,
          name: nullableString,
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                token: { type: 'string', pattern: T_TOKEN_PATTERN },
                quote: { type: 'string' },
              },
              required: ['token', 'quote'],
              additionalProperties: false,
            },
          },
        },
        required: ['label', 'role', 'name', 'evidence'],
        additionalProperties: false,
      },
    },
  },
  required: ['speakers'],
  additionalProperties: false,
} as const;

/**
 * Shape only. A bad token or quote is the verifier's to drop, one evidence
 * entry at a time, rather than a reason to reject the whole answer.
 */
export const speakerMapOutputSchema = z.object({
  speakers: z.array(
    z.object({
      label: z.string(),
      role: z.string().nullable(),
      name: z.string().nullable(),
      evidence: z.array(z.object({ token: z.string(), quote: z.string() })),
    }),
  ),
});

export type SpeakerMapOutput = z.infer<typeof speakerMapOutputSchema>;

function normalize(text: string): string {
  return text.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim();
}

/** Lowercased words, with curly apostrophes straightened and a possessive "'s" dropped. */
function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/’/g, "'")
      .match(/[\p{L}\p{N}']+/gu) ?? []
  )
    .map((w) => w.replace(/'s$/, '').replace(/^'+|'+$/g, ''))
    .filter((w) => w.length > 0);
}

/**
 * Self-identification on the label's own line: the words after the cue, up
 * to the end of that sentence. Empty when the quote has no cue.
 */
function selfIdWords(quote: string): string[] {
  const cue = SELF_ID_CUE.exec(quote);
  if (!cue) return [];
  const after = quote.slice(cue.index + cue[0].length);
  return words(after.split(SENTENCE_BREAK_RE)[0] ?? '');
}

/**
 * A call-on on another speaker's line: the label must be the next speaker
 * after that line, within SPEAKER_EVIDENCE_WINDOW lines (only the caller may
 * speak in between), and the quote must be among the line's closing words,
 * ending within CALL_ON_TAIL_CHARS of the end and in its last sentence. Only
 * the quote's last sentence counts. Empty when any of that fails.
 */
function callOnWords(
  quote: string,
  idx: number,
  lineText: string,
  label: string,
  utterances: Utterance[],
): string[] {
  const caller = utterances[idx]?.speaker;
  let answered = false;
  for (let j = idx + 1; j <= idx + SPEAKER_EVIDENCE_WINDOW; j += 1) {
    const speaker = utterances[j]?.speaker;
    if (speaker === label) {
      answered = true;
      break;
    }
    if (speaker !== caller) break;
  }
  if (!answered) return [];
  const remainder = lineText.slice(lineText.lastIndexOf(quote) + quote.length);
  if (remainder.length > CALL_ON_TAIL_CHARS || SENTENCE_BREAK_RE.test(remainder)) return [];
  return words(quote.split(SENTENCE_BREAK_RE).at(-1) ?? '');
}

/**
 * The words a piece of evidence can verify, or none if it fails: the token
 * must exist, the quote (case-insensitive, whitespace collapsed) must be in
 * that line, and the quote must be a self-identification on the label's own
 * line or a call-on on another speaker's line just before the label speaks.
 */
function evidenceWords(
  evidence: { token: string; quote: string },
  label: string,
  utterances: Utterance[],
): string[] {
  const idx = parseTTokenIndex(evidence.token);
  if (idx === null) return [];
  const line = utterances[idx];
  if (!line) return [];
  const quote = normalize(evidence.quote);
  const lineText = normalize(line.text);
  if (quote.length === 0 || !lineText.includes(quote)) return [];
  return line.speaker === label
    ? selfIdWords(quote)
    : callOnWords(quote, idx, lineText, label, utterances);
}

/** The value, whitespace-collapsed, if every counted word is in the quotes; else null. */
function verifiedValue(
  value: string | null,
  quoteWords: ReadonlySet<string>,
  stopwords: ReadonlySet<string>,
): string | null {
  if (value === null) return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!IDENTITY_CHARS_RE.test(collapsed)) return null;
  const counted = words(collapsed).filter((w) => !stopwords.has(w));
  if (counted.length === 0) return null;
  return counted.every((w) => quoteWords.has(w)) ? collapsed : null;
}

/**
 * Keeps only identities whose evidence checks out against the transcript:
 * - the label speaks in the utterances, and appears once in the output;
 * - an evidence entry counts only if its token exists, its quote
 *   (case-insensitive, whitespace collapsed) is in that line, and it is
 *   either a self-identification (SELF_ID_CUE) on the label's own line or a
 *   call-on closing another speaker's line just before the label speaks
 *   (evidenceWords);
 * - a name is kept only if each of its words is in a valid quote; a role
 *   likewise, ignoring "the", "of" and "a";
 * - a label left with neither role nor name is omitted.
 */
export function verifySpeakerMap(raw: SpeakerMapOutput, utterances: Utterance[]): SpeakerMap {
  const speakers = new Set(utterances.map((u) => u.speaker).filter((s) => s !== undefined));
  const counts = new Map<string, number>();
  for (const entry of raw.speakers) {
    counts.set(entry.label, (counts.get(entry.label) ?? 0) + 1);
  }

  const map: SpeakerMap = {};
  for (const entry of raw.speakers) {
    if (!speakers.has(entry.label) || counts.get(entry.label) !== 1) continue;
    const quoteWords = new Set(
      entry.evidence.flatMap((e) => evidenceWords(e, entry.label, utterances)),
    );
    const identity: SpeakerIdentity = {
      role: verifiedValue(entry.role, quoteWords, ROLE_STOPWORDS),
      name: verifiedValue(entry.name, quoteWords, new Set()),
    };
    if (identity.role !== null || identity.name !== null) {
      map[entry.label] = identity;
    }
  }
  return map;
}

/**
 * `A = Town Manager (Todd); B = Chair; C = Ferris`, sorted by letter, for the
 * summary prompt's speakers line. Empty for an empty map.
 */
export function formatSpeakerList(map: SpeakerMap): string {
  return Object.keys(map)
    .sort()
    .flatMap((label) => {
      const identity = map[label];
      if (!identity || speakerIdentityText(identity) === null) return [];
      const text =
        identity.role !== null && identity.name !== null
          ? `${identity.role} (${identity.name})`
          : (identity.role ?? identity.name);
      return [`${label} = ${text}`];
    })
    .join('; ');
}
