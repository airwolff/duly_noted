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

/**
 * How a self-identification quote must start. The quote must also start a
 * sentence; "this is" must open the line and be a whole sentence.
 */
export const SELF_ID_CUE = /^(?:i'?m|i am|my name is|this is)\b/i;

/** Thanking or referring to someone, which is not calling on the next speaker. */
export const CALL_ON_REJECT = /\b(?:thank|thanks|said|says|mentioned|agree|agreed|like|per)\b/i;

/**
 * A call-on's final sentence is a question or carries one of these. An
 * acknowledgment such as "Good point, Todd." has neither.
 */
export const CALL_ON_CUE =
  /\b(?:next|go ahead|the floor|recognize|you're up|over to|your report)\b|'s report\b/i;

/**
 * Words dropped from a call-on's closing words before they are compared,
 * exactly, with the claimed name or role. A possessive "'s" is dropped too.
 */
export const CALL_ON_FILLERS: ReadonlySet<string> = new Set([
  'next',
  'is',
  'item',
  'up',
  'the',
  'our',
  'your',
  'mr',
  'mrs',
  'ms',
  'dr',
  'madam',
  'please',
  'report',
]);

/**
 * Words that make a call-on's closing words a role rather than a name, for
 * the transcript-wide check of names a label answers to.
 */
const ROLE_WORDS: ReadonlySet<string> = new Set([
  'administrator',
  'agent',
  'assessor',
  'assistant',
  'attorney',
  'board',
  'chair',
  'chairman',
  'chairperson',
  'chairwoman',
  'chief',
  'city',
  'clerk',
  'commissioner',
  'committee',
  'council',
  'councilor',
  'counsel',
  'deputy',
  'director',
  'engineer',
  'finance',
  'inspector',
  'manager',
  'mayor',
  'member',
  'moderator',
  'officer',
  'planner',
  'president',
  'secretary',
  'select',
  'selectman',
  'selectperson',
  'selectwoman',
  'superintendent',
  'town',
  'treasurer',
  'vice',
  'warden',
]);

/**
 * One-word questions a chair asks the room. A label answering one is not
 * answering to a name.
 */
const PROCEDURAL_WORDS: ReadonlySet<string> = new Set([
  'abstentions',
  'all',
  'any',
  'anybody',
  'anyone',
  'anything',
  'aye',
  'ayes',
  'comment',
  'comments',
  'correct',
  'discussion',
  'everybody',
  'everyone',
  'motion',
  'nay',
  'nays',
  'no',
  'nobody',
  'nothing',
  'objection',
  'objections',
  'ok',
  'okay',
  'opposed',
  'others',
  'present',
  'question',
  'questions',
  'ready',
  'right',
  'second',
  'seconded',
  'so',
  'yes',
]);

/** Sentence-ending punctuation, not counting the period of Mr, Mrs, Ms or Dr. */
const SENTENCE_END = String.raw`(?<!\b(?:mr|mrs|ms|dr))[.?!]`;
/** A sentence break inside a line: the punctuation, whitespace, then more text. */
const SENTENCE_BREAK_RE = new RegExp(String.raw`${SENTENCE_END}\s+(?=\S)`, 'giu');
const FIRST_SENTENCE_END_RE = new RegExp(SENTENCE_END, 'iu');
/** Text that ends just after a sentence break, so what follows starts a sentence. */
const AFTER_BREAK_RE = new RegExp(String.raw`${SENTENCE_END}\s+$`, 'iu');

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
  - On the speaker's own line, a self-introduction: the quote must start at the beginning of a sentence with "I'm", "I am" or "my name is", followed only by the name, the role, or the name, a comma and the role ("I'm Todd, the town manager"), and the line must not go on with more words in that part of the sentence. "I am the treasurer for the library trustees" does not make the speaker the treasurer, and "If I'm the town manager" or "I'm sorry, Tom" is not a self-introduction. "This is" counts only as a whole sentence opening the line ("This is Todd."): "This is Ferris Pike, our new finance director" is usually the chair introducing someone else.
  - On another person's line, a call-on: the line's last sentence is a question or a "next"-style call (with "next", "go ahead", "the floor", "recognize", "you're up", "over to" or "your report"), and its closing words, after its last comma, name only the person or the role called on ("Next item, Todd?", "Mr. Pike?", "Next is the town manager's report."). The speaker must be the next person to speak after that line, within ${SPEAKER_EVIDENCE_WINDOW} lines.
- Thanking or referring to someone is not calling on the next speaker. Thanks and acknowledgments are not call-ons: "Thank you, Mr. Pike", "Good point, Todd" and "Welcome back, Todd" speak to someone who has just spoken, and "as the town manager said" refers to someone else.
- A narrower or wider title is a different role: "vice chair" or "planning board chair" is not "Chair", and "assistant town manager" is not "Town Manager".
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

/** Apostrophes straightened and whitespace collapsed; case kept. */
function caseNormalize(text: string): string {
  return text.replace(/’/g, "'").replace(/\s+/g, ' ').trim();
}

function normalize(text: string): string {
  return caseNormalize(text).toLowerCase();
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

/** Whether position i of the line starts a sentence. */
function startsSentence(lineText: string, i: number): boolean {
  return i === 0 || AFTER_BREAK_RE.test(lineText.slice(0, i));
}

/**
 * Self-identification on the label's own line, by exact coverage.
 * - The quote starts with SELF_ID_CUE, and starts a sentence in the line.
 * - The run is the quote after the cue, up to its first sentence end. In
 *   the line, the run must end at a comma, a sentence end or the end of the
 *   line, so a quote cut short ("I am the treasurer" from "…for the
 *   library trustees") fails.
 * - "this is" must open the line and be a whole sentence with no comma: it
 *   is often the chair introducing someone else.
 * - The run holds no possessive and at most one comma. Setting aside "the",
 *   "your" and "a", it must be exactly the claimed name and/or role: as
 *   "<name>, [the] <role>" around a comma, otherwise with no word left over.
 */
function selfIdSupport(quote: string, lineText: string, claim: Claim): Support {
  const cue = SELF_ID_CUE.exec(quote);
  if (!cue) return NO_SUPPORT;
  const thisIs = cue[0].startsWith('this');
  const rest = quote.slice(cue[0].length);
  const end = FIRST_SENTENCE_END_RE.exec(rest);
  const run = end ? rest.slice(0, end.index) : rest;
  const bounded = (i: number): boolean => {
    if (end) return true;
    const after = lineText.slice(i + quote.length).trimStart();
    return after === '' || (thisIs ? /^[.?!]/ : /^[,.?!]/).test(after);
  };
  const at = wordAlignedOccurrences(lineText, quote).filter(
    (i) => (thisIs ? i === 0 : startsSentence(lineText, i)) && bounded(i),
  );
  if (at.length === 0) return NO_SUPPORT;
  if (thisIs && run.includes(',')) return NO_SUPPORT;

  if (tokens(run).some((t) => /(?:'s|s')$/.test(t))) return NO_SUPPORT;
  const parts = run.split(',');
  if (parts.length > 2) return NO_SUPPORT;
  const content = (text: string): string[] => words(text).filter((w) => !RUN_IGNORED.has(w));
  const name = claim.name?.filter((w) => !RUN_IGNORED.has(w)) ?? null;
  const role = claim.role?.filter((w) => !RUN_IGNORED.has(w)) ?? null;

  if (parts.length === 2) {
    const ok =
      name !== null &&
      role !== null &&
      sameWords(content(parts[0] ?? ''), name) &&
      sameWords(content(parts[1] ?? ''), role);
    return ok ? { name: true, role: true, conflict: false } : NO_SUPPORT;
  }
  const runWords = content(run);
  const inRun = new Set(runWords);
  const hasName = name !== null && subset(name, inRun);
  const hasRole = role !== null && subset(role, inRun);
  const covered = new Set([...(hasName ? (name ?? []) : []), ...(hasRole ? (role ?? []) : [])]);
  if ((!hasName && !hasRole) || !subset(runWords, covered)) return NO_SUPPORT;
  return { name: hasName, role: hasRole, conflict: false };
}

/** A call-on's shape in one line, from callOnShape. */
interface CallOn {
  /** Where the line's final sentence starts. */
  finalStart: number;
  /** The closing words, fillers dropped, case kept. */
  closing: string[];
}

/** Lowercased words with fillers dropped, for exact comparison. */
function withoutFillers(ws: readonly string[]): string[] {
  return ws.map((w) => w.toLowerCase()).filter((w) => !CALL_ON_FILLERS.has(w));
}

/**
 * The call-on in a line (whitespace and apostrophes normalized, case kept),
 * or null. The final sentence is the text after the last sentence break.
 * It must end with "?" or carry CALL_ON_CUE. Its closing words are those
 * after its last comma, or the whole sentence without one. Neither they nor
 * the clause just before them may match CALL_ON_REJECT, and at least one
 * must remain once fillers are dropped.
 */
function callOnShape(text: string): CallOn | null {
  let finalStart = 0;
  for (const m of text.matchAll(SENTENCE_BREAK_RE)) finalStart = m.index + m[0].length;
  const finalSentence = text.slice(finalStart);
  if (!finalSentence.trimEnd().endsWith('?') && !CALL_ON_CUE.test(finalSentence)) return null;
  const clauses = finalSentence.split(',');
  const tail = clauses[clauses.length - 1] ?? '';
  const before = clauses.length > 1 ? (clauses[clauses.length - 2] ?? '') : '';
  if (CALL_ON_REJECT.test(tail) || CALL_ON_REJECT.test(before)) return null;
  const closing = (tail.match(/[\p{L}\p{N}']+/gu) ?? [])
    .map((w) => w.replace(/'s$/i, '').replace(/^'+|'+$/g, ''))
    .filter((w) => w.length > 0 && !CALL_ON_FILLERS.has(w.toLowerCase()));
  return closing.length > 0 ? { finalStart, closing } : null;
}

/** Whether the label is the next speaker after line idx, within the window. */
function answeredBy(idx: number, label: string, utterances: Utterance[]): boolean {
  const caller = utterances[idx]?.speaker;
  if (caller === label) return false;
  for (let j = idx + 1; j <= idx + SPEAKER_EVIDENCE_WINDOW; j += 1) {
    const speaker = utterances[j]?.speaker;
    if (speaker === label) return true;
    if (speaker !== caller) return false;
  }
  return false;
}

function sameMultiset(a: readonly string[], b: readonly string[]): boolean {
  return a.length > 0 && [...a].sort().join(' ') === [...b].sort().join(' ');
}

/**
 * A call-on on another speaker's line, answered by the label (answeredBy),
 * with the quote inside the line's final sentence. The closing words must
 * be EXACTLY the claimed name or EXACTLY the claimed role, fillers dropped
 * from both. A call-on of the right shape that gives any other words is a
 * conflict.
 */
function callOnSupport(
  quote: string,
  text: string,
  idx: number,
  label: string,
  utterances: Utterance[],
  claim: Claim,
): Support {
  if (!answeredBy(idx, label, utterances)) return NO_SUPPORT;
  const shape = callOnShape(text);
  if (!shape) return NO_SUPPORT;
  const lineText = text.toLowerCase();
  if (!wordAlignedOccurrences(lineText, quote).some((i) => i >= shape.finalStart)) {
    return NO_SUPPORT;
  }
  const closing = withoutFillers(shape.closing);
  const name = claim.name !== null && sameMultiset(closing, withoutFillers(claim.name));
  const role = claim.role !== null && sameMultiset(closing, withoutFillers(claim.role));
  return name || role ? { name, role, conflict: false } : { name, role, conflict: true };
}

/**
 * Name-like call-ons anywhere in the transcript that the label answered:
 * closing words that are all capitalized, hold no role word, and are not a
 * single procedural word ("Second?"). Catches a merged label even when the
 * model cited only one of the names it answers to.
 */
function answeredNames(label: string, utterances: Utterance[]): string[][] {
  const found: string[][] = [];
  utterances.forEach((u, idx) => {
    if (!answeredBy(idx, label, utterances)) return;
    const shape = callOnShape(caseNormalize(u.text));
    if (!shape) return;
    const lower = withoutFillers(shape.closing);
    const nameLike =
      shape.closing.every((w) => /^\p{Lu}/u.test(w)) &&
      !lower.some((w) => ROLE_WORDS.has(w)) &&
      !(lower.length === 1 && PROCEDURAL_WORDS.has(lower[0] ?? ''));
    if (nameLike) found.push(lower);
  });
  return found;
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
  const text = caseNormalize(line.text);
  const lineText = text.toLowerCase();
  if (quote.length === 0 || !lineText.includes(quote)) return NO_SUPPORT;
  return line.speaker === label
    ? selfIdSupport(quote, lineText, claim)
    : callOnSupport(quote, text, idx, label, utterances, claim);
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
 * - the label is dropped when a call-on it cites gives other words than the
 *   claim, or when across the transcript it answers name-like call-ons for
 *   more than one name or for a name other than the claimed one
 *   (answeredNames): a merged diarization label is ambiguous;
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
      role: role === null ? null : words(role),
    };
    const supports = entry.evidence.map((e) => evidenceSupport(e, entry.label, utterances, claim));
    if (supports.some((s) => s.conflict)) continue;
    const answered = answeredNames(entry.label, utterances).map((ws) => ws.sort().join(' '));
    const claimedName =
      claim.name === null ? null : [...withoutFillers(claim.name)].sort().join(' ');
    if (
      new Set(answered).size > 1 ||
      (claimedName !== null && answered.some((n) => n !== claimedName))
    ) {
      continue;
    }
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
