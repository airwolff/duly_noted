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

/** A call-on counts at most this many closing words (after the last comma). */
export const CALL_ON_MAX_WORDS = 6;

/**
 * How a self-identification quote must start. "this is" also needs the
 * quote to open the line.
 */
export const SELF_ID_CUE = /^(?:i'?m|i am|my name is|this is)\b/i;

/** Thanking or referring to someone, which is not calling on the next speaker. */
export const CALL_ON_REJECT = /\b(?:thank|thanks|said|says|mentioned|agree|agreed|like|per)\b/i;

/** Sentence-ending punctuation, not counting the period of Mr, Mrs, Ms or Dr. */
const SENTENCE_END = String.raw`(?<!\b(?:mr|mrs|ms|dr))[.?!]`;
/** A sentence break inside a line: the punctuation, whitespace, then more text. */
const SENTENCE_BREAK_RE = new RegExp(String.raw`${SENTENCE_END}\s+(?=\S)`, 'giu');
const FIRST_SENTENCE_END_RE = new RegExp(SENTENCE_END, 'iu');

/** Words a self-identification run may hold beyond the claimed name and role. */
const RUN_IGNORED: ReadonlySet<string> = new Set(['the', 'your', 'a']);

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
- A speaker is addressed by name or role right before they speak ("Next item, Todd?").
- The chair calls on a role ("Next is the town manager's report."), and that speaker speaks next.

Rules:
- Never infer a role or a name from what someone says or how they talk. Running the meeting does not make a speaker the chair, and giving a report does not make a speaker the town manager, unless the transcript says so.
- Automatic speaker separation sometimes merges several people under one label. A label that answers to two different names gets null for both role and name. If a label seems to cover more than one person in any other way, for example it both calls the roll and answers it, return null for both role and name too.
- For each piece of evidence, return the token of the line it appears on and a quote: the exact words, copied from that line, that show who the speaker is. Only two kinds of quote count:
  - On the speaker's own line, a self-introduction: the quote must start with "I'm", "I am", "my name is", or "this is" at the very start of the line, followed only by the name, the role, or the name, a comma and the role ("I'm Todd, the town manager"). "I'm sorry, Tom" or "I'm with Todd" is not a self-introduction.
  - On another person's line, a call-on: the closing words of the line's last sentence, after its last comma, that name the person called on ("Next item, Todd?"). The speaker must be the next person to speak after that line, within ${SPEAKER_EVIDENCE_WINDOW} lines.
- Thanking or referring to someone is not calling on the next speaker. "Thank you, Mr. Pike" names the person who just spoke, and "as the town manager said" names someone else.
- Each piece of evidence must support the whole name or the whole role on its own. Spell a name exactly as it appears in the transcript; never correct or complete it.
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

/** Raw lowercased word tokens, apostrophes straightened, nothing dropped. */
function tokens(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/’/g, "'")
      .match(/[\p{L}\p{N}']+/gu) ?? []
  );
}

/** Lowercased words, with a possessive "'s" dropped and edge apostrophes trimmed. */
function words(text: string): string[] {
  return tokens(text)
    .map((w) => w.replace(/'s$/, '').replace(/^'+|'+$/g, ''))
    .filter((w) => w.length > 0);
}

const WORD_CHAR_RE = /[\p{L}\p{N}'-]/u;

/**
 * Where the quote occurs in the line without starting or ending inside a
 * word ("im Todd" is not in "Kim Todd"; "the chair" is not in "the
 * chair-elect").
 */
function wordAlignedOccurrences(lineText: string, quote: string): number[] {
  const found: number[] = [];
  const first = quote[0] ?? '';
  const last = quote[quote.length - 1] ?? '';
  for (let i = lineText.indexOf(quote); i !== -1; i = lineText.indexOf(quote, i + 1)) {
    const before = lineText[i - 1] ?? '';
    const after = lineText[i + quote.length] ?? '';
    const startOk = !WORD_CHAR_RE.test(first) || !WORD_CHAR_RE.test(before);
    const endOk = !WORD_CHAR_RE.test(last) || !WORD_CHAR_RE.test(after);
    if (startOk && endOk) found.push(i);
  }
  return found;
}

/** The claimed name and role as comparison words; null when not claimed. */
interface Claim {
  name: string[] | null;
  role: string[] | null;
}

/** What one evidence entry supports, or that it calls on someone else. */
interface Support {
  name: boolean;
  role: boolean;
  /** A valid call-on that names someone other than the claim. */
  conflict: boolean;
}

const NO_SUPPORT: Support = { name: false, role: false, conflict: false };

function subset(a: readonly string[], b: ReadonlySet<string>): boolean {
  return a.every((w) => b.has(w));
}

function sameWords(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  return setA.size === setB.size && [...setA].every((w) => setB.has(w));
}

/**
 * Self-identification on the label's own line, by exact coverage. The quote
 * starts with SELF_ID_CUE ("this is" only at the start of the line). The run
 * after the cue, up to the first sentence end or the end of the quote, must
 * hold no possessive and at most one comma, and once "the", "your" and "a"
 * are set aside it must be exactly the claimed name and/or role: as
 * "<name>, [the] <role>" around a comma, otherwise with no word left over.
 */
function selfIdSupport(quote: string, lineText: string, claim: Claim): Support {
  const cue = SELF_ID_CUE.exec(quote);
  if (!cue) return NO_SUPPORT;
  const at = wordAlignedOccurrences(lineText, quote);
  if (at.length === 0) return NO_SUPPORT;
  if (cue[0].startsWith('this') && !at.includes(0)) return NO_SUPPORT;

  const rest = quote.slice(cue[0].length);
  const end = FIRST_SENTENCE_END_RE.exec(rest);
  const run = end ? rest.slice(0, end.index) : rest;
  if (tokens(run).some((t) => /(?:'s|s')$/.test(t))) return NO_SUPPORT;
  const parts = run.split(',');
  if (parts.length > 2) return NO_SUPPORT;
  const content = (text: string): string[] => words(text).filter((w) => !RUN_IGNORED.has(w));

  if (parts.length === 2) {
    const ok =
      claim.name !== null &&
      claim.role !== null &&
      sameWords(content(parts[0] ?? ''), claim.name) &&
      sameWords(content(parts[1] ?? ''), claim.role);
    return ok ? { name: true, role: true, conflict: false } : NO_SUPPORT;
  }
  const runWords = content(run);
  const inRun = new Set(runWords);
  const name = claim.name !== null && subset(claim.name, inRun);
  const role = claim.role !== null && subset(claim.role, inRun);
  const covered = new Set([
    ...(name ? (claim.name ?? []) : []),
    ...(role ? (claim.role ?? []) : []),
  ]);
  if ((!name && !role) || !subset(runWords, covered)) return NO_SUPPORT;
  return { name, role, conflict: false };
}

/**
 * A call-on on another speaker's line. The label must be the next speaker
 * after the line, within SPEAKER_EVIDENCE_WINDOW lines (only the caller may
 * speak in between), and the quote must lie in the line's last sentence.
 * Only the words after that sentence's last comma count, at most
 * CALL_ON_MAX_WORDS of them, and neither they nor the clause before them may
 * thank or refer to someone (CALL_ON_REJECT). A call-on that passes but
 * names neither the claimed name nor role is a conflict.
 */
function callOnSupport(
  quote: string,
  lineText: string,
  idx: number,
  label: string,
  utterances: Utterance[],
  claim: Claim,
): Support {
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
  if (!answered) return NO_SUPPORT;

  let finalStart = 0;
  for (const m of lineText.matchAll(SENTENCE_BREAK_RE)) finalStart = m.index + m[0].length;
  const finalSentence = lineText.slice(finalStart);
  if (!wordAlignedOccurrences(lineText, quote).some((i) => i >= finalStart)) return NO_SUPPORT;

  const clauses = finalSentence.split(',');
  const tail = clauses[clauses.length - 1] ?? '';
  const before = clauses.length > 1 ? (clauses[clauses.length - 2] ?? '') : '';
  if (CALL_ON_REJECT.test(tail) || CALL_ON_REJECT.test(before)) return NO_SUPPORT;
  const tailWords = words(tail);
  if (tailWords.length === 0 || tailWords.length > CALL_ON_MAX_WORDS) return NO_SUPPORT;

  const inTail = new Set(tailWords);
  const name = claim.name !== null && subset(claim.name, inTail);
  const role = claim.role !== null && subset(claim.role, inTail);
  if (name || role) return { name, role, conflict: false };
  const claimed = [...(claim.name ?? []), ...(claim.role ?? [])];
  const overlaps = tailWords.some((w) => !RUN_IGNORED.has(w) && claimed.includes(w));
  return { name: false, role: false, conflict: !overlaps };
}

/** What one evidence entry supports. Its token must exist and its quote be in that line. */
function evidenceSupport(
  evidence: { token: string; quote: string },
  label: string,
  utterances: Utterance[],
  claim: Claim,
): Support {
  const idx = parseTTokenIndex(evidence.token);
  if (idx === null) return NO_SUPPORT;
  const line = utterances[idx];
  if (!line) return NO_SUPPORT;
  const quote = normalize(evidence.quote);
  const lineText = normalize(line.text);
  if (quote.length === 0 || !lineText.includes(quote)) return NO_SUPPORT;
  return line.speaker === label
    ? selfIdSupport(quote, lineText, claim)
    : callOnSupport(quote, lineText, idx, label, utterances, claim);
}

/** The value, whitespace-collapsed, if it is safe to render and has a counted word; else null. */
function cleanValue(value: string | null, stopwords: ReadonlySet<string>): string | null {
  if (value === null) return null;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!IDENTITY_CHARS_RE.test(collapsed)) return null;
  return words(collapsed).some((w) => !stopwords.has(w)) ? collapsed : null;
}

/**
 * Keeps only identities whose evidence checks out against the transcript:
 * - the label speaks in the utterances, and appears once in the output;
 * - an evidence entry counts only if its token exists, its quote
 *   (case-insensitive, whitespace collapsed) is in that line, and it is a
 *   self-identification on the label's own line (selfIdSupport) or a
 *   call-on on another speaker's line just before the label speaks
 *   (callOnSupport);
 * - a name is kept only if ONE entry supports all of it, and a role
 *   likewise; words are never pooled across entries;
 * - a label with a call-on naming someone else is dropped, since a merged
 *   diarization label is ambiguous;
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
    const name = cleanValue(entry.name, new Set());
    const role = cleanValue(entry.role, ROLE_STOPWORDS);
    const claim: Claim = {
      name: name === null ? null : words(name),
      role: role === null ? null : words(role).filter((w) => !RUN_IGNORED.has(w)),
    };
    const supports = entry.evidence.map((e) => evidenceSupport(e, entry.label, utterances, claim));
    if (supports.some((s) => s.conflict)) continue;
    const identity: SpeakerIdentity = {
      role: supports.some((s) => s.role) ? role : null,
      name: supports.some((s) => s.name) ? name : null,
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
