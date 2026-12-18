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

/** A name called this many lines or fewer before a speaker's line can identify them. */
export const SPEAKER_EVIDENCE_WINDOW = 2;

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
- For each piece of evidence, return the token of the line it appears on and a quote: the exact words, copied from that line, that show who the speaker is. Evidence must be on the speaker's own line or on one of the ${SPEAKER_EVIDENCE_WINDOW} lines just before a line the speaker speaks.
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
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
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

function isValidEvidence(
  evidence: { token: string; quote: string },
  label: string,
  utterances: Utterance[],
): boolean {
  const idx = parseTTokenIndex(evidence.token);
  if (idx === null) return false;
  const line = utterances[idx];
  if (!line) return false;
  const quote = normalize(evidence.quote);
  if (quote.length === 0 || !normalize(line.text).includes(quote)) return false;
  if (line.speaker === label) return true;
  for (let j = idx + 1; j <= idx + SPEAKER_EVIDENCE_WINDOW; j += 1) {
    if (utterances[j]?.speaker === label) return true;
  }
  return false;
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
 *   (case-insensitive, whitespace collapsed) is in that line, and the line is
 *   the label's own or within SPEAKER_EVIDENCE_WINDOW lines before one of
 *   the label's lines;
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
      entry.evidence
        .filter((e) => isValidEvidence(e, entry.label, utterances))
        .flatMap((e) => words(e.quote)),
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
