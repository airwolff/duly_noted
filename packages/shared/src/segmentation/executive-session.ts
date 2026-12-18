// Imported by t-tokens.ts, which Deno can load by relative path; keep
// relative imports on `.ts` extensions.
import type { Utterance } from './t-tokens.ts';

export const EXECUTIVE_SESSION_PLACEHOLDER = '(executive session: not recorded here)';

const ENTRY_PHRASE_RE =
  /(?:enter(?:\s+into)?|go(?:ing)?\s+into|move\s+into)\s+(?:an?\s+)?executive session/i;
const MOTION_CUE_RE = /\b(?:motion|move|moved)\b/i;
const EXIT_RE =
  /\b(?:exit|leave|come out of|out of|returning from|return from)\s+(?:the\s+)?executive session|\breturn(?:ing)? to (?:regular|open|public) session|\bback in (?:regular |open |public )?session/i;
const VOTE_RE = /\bsecond\b|all in favor|\baye\b/i;
const MAX_VOTE_LINES = 3;
const MAX_VOTE_LINE_WORDS = 8;

/** A kept vote line is short and matches the vote pattern; longer text is private. */
function isVoteLine(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return words <= MAX_VOTE_LINE_WORDS && VOTE_RE.test(text);
}

/** An entry needs the entry phrase and a motion cue in the same sentence. */
function isEntry(text: string): boolean {
  return text
    .split(/[.?!]/)
    .some((sentence) => ENTRY_PHRASE_RE.test(sentence) && MOTION_CUE_RE.test(sentence));
}

/**
 * Replaces the text of utterances recorded inside a closed executive session
 * with a placeholder. Privacy guard: apply before any text reaches an LLM.
 * Does not mutate the input.
 */
export function redactExecutiveSessions(utterances: Utterance[]): {
  utterances: Utterance[];
  redactedCount: number;
  unclosed: boolean;
} {
  const out = utterances.map((x) => ({ ...x }));
  let redactedCount = 0;
  let unclosed = false;
  let i = 0;
  while (i < utterances.length) {
    const entry = utterances[i];
    if (!entry || !isEntry(entry.text)) {
      i++;
      continue;
    }
    let start = i + 1;
    for (let k = 0; k < MAX_VOTE_LINES; k++) {
      const next = utterances[start];
      if (!next || !isVoteLine(next.text)) break;
      start++;
    }
    let exit = -1;
    for (let j = i + 1; j < utterances.length; j++) {
      if (EXIT_RE.test(utterances[j]?.text ?? '')) {
        exit = j;
        break;
      }
    }
    const end = exit === -1 ? utterances.length : exit;
    for (let j = start; j < end; j++) {
      const target = out[j];
      if (target) {
        target.text = EXECUTIVE_SESSION_PLACEHOLDER;
        redactedCount++;
      }
    }
    if (exit === -1) {
      unclosed = true;
      break;
    }
    i = exit + 1;
  }
  return { utterances: out, redactedCount, unclosed };
}
