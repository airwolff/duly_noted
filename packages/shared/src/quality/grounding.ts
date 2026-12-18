import type { QualityFlag, QualityMetadata, QualityWhere } from './types.js';

export const GROUNDING_STOPLIST: ReadonlySet<string> = new Set([
  'vote',
  'approve',
  'approved',
  'approval',
  'motion',
  'procedure',
  'discussion',
  'agenda',
  'item',
  'public',
  'comment',
  'hearing',
  'adjournment',
  'adjourn',
  'executive',
  'session',
  'chair',
  'member',
  'members',
  'board',
  'staff',
  'resident',
  'speaker',
  'consent',
  'unanimous',
  'unanimously',
  // Added from the 2026-12-18 baseline: summary connectives that start sentences,
  // generic agenda and role words, and standard abbreviations. None names a fact.
  'following',
  'during',
  'after',
  'headline',
  'outcome',
  'final',
  'entry',
  'attendees',
  'consultant',
  'comprehensive',
  'procedural',
  'appointment',
  'reappointment',
  'schedule',
  'selectboard',
  'mainedot',
  'fy',
  'ytd',
  'am',
  'pm',
  'vp',
]);

const STOPLIST_STEMS: ReadonlySet<string> = new Set([...GROUNDING_STOPLIST].map((w) => stem(w)));

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const;

/**
 * A missing number with at least this many integer digits is high: ASR
 * mangles short numbers, but a long figure that is not in the transcript is
 * likely rebuilt ("$739.90" written as "$739,490"). Two digits after a final
 * point are cents and are not counted; any other digits are.
 */
export const HIGH_NUMBER_MIN_DIGITS = 5;

/**
 * Numbers with at least this many digits also match on their digits alone,
 * so "$740,490" finds a transcript's "$740.490". Shorter numbers match
 * exactly, so "1.5" and "15" stay distinct.
 */
const DIGITS_MATCH_MIN_DIGITS = 4;

function digitsOnly(n: string): string {
  return n.replace(/[,.]/g, '');
}

/** The digit count used for severity: integer part only when the number ends in cents. */
function severityDigits(n: string): number {
  return digitsOnly(n.replace(/\.\d{2}$/, '')).length;
}

function addNumber(set: Set<string>, raw: string): void {
  const n = normalizeNumber(raw);
  set.add(n);
  const digits = digitsOnly(n);
  if (digits.length >= DIGITS_MATCH_MIN_DIGITS) set.add(digits);
}

const NUMBER_PATTERN = /\d+(?:,\d{3})*(?:\.\d+)?/g;

function normalizeNumber(raw: string): string {
  return raw.replace(/,/g, '');
}

const MONTH_ABBREVIATIONS: Readonly<Record<string, string>> = {
  Jan: 'January',
  Feb: 'February',
  Mar: 'March',
  Apr: 'April',
  Jun: 'June',
  Jul: 'July',
  Aug: 'August',
  Sep: 'September',
  Sept: 'September',
  Oct: 'October',
  Nov: 'November',
  Dec: 'December',
};

const WEEKDAY_ABBREVIATIONS: Readonly<Record<string, string>> = {
  Tue: 'Tuesday',
  Tues: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Thur: 'Thursday',
  Thurs: 'Thursday',
  Fri: 'Friday',
};

/** "Feb 27" -> "February 27"; only before a day, so a name like "Jan" is left alone. */
function expandAbbreviations(text: string): string {
  return text
    .replace(
      /\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b\.?(?=\s*\d)/g,
      (m, abbr: string) => MONTH_ABBREVIATIONS[abbr] ?? m,
    )
    .replace(
      /\b(Tues?|Wed|Thu(?:rs?)?|Fri)\b\.?/g,
      (m, abbr: string) => WEEKDAY_ABBREVIATIONS[abbr] ?? m,
    );
}

/**
 * Light inflection normalization, applied to both sides: strips one trailing
 * s, ing or ed, then a final e and a doubled final consonant, so culverts ~
 * culvert, sitting ~ sit, scheduling ~ schedule, trustee ~ trustees.
 */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  if (w.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(w)) w = w.slice(0, -1);
  return w;
}

/** Capitalized words (hyphen-split, possessive stripped) and normalized numbers. */
export function extractTerms(text: string): string[] {
  const terms: string[] = [];
  const cleaned = expandAbbreviations(text).replace(/['’]s\b/g, '');
  for (const token of cleaned.split(/[^A-Za-z0-9$,.]+|-/)) {
    const word = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (/^[A-Z][A-Za-z]+$/.test(word)) terms.push(word);
  }
  for (const m of text.matchAll(NUMBER_PATTERN)) terms.push(normalizeNumber(m[0]));
  return terms;
}

function addWords(set: Set<string>, text: string): void {
  for (const w of text.toLowerCase().split(/[^a-z]+/)) {
    if (w) {
      set.add(w);
      set.add(stem(w));
    }
  }
  for (const m of text.matchAll(NUMBER_PATTERN)) addNumber(set, m[0]);
}

export function buildHaystack(texts: string[], metadata: QualityMetadata): Set<string> {
  const set = new Set<string>();
  for (const t of texts) addWords(set, t);
  addWords(set, metadata.townName);
  addWords(set, metadata.boardName);
  if (metadata.meetingTitle) addWords(set, metadata.meetingTitle);
  const date = metadata.meetingDate?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (date) {
    set.add(String(Number(date[1])));
    const month = MONTHS[Number(date[2]) - 1];
    if (month) set.add(month);
    set.add(String(Number(date[3])));
  }
  return set;
}

export function checkUngroundedTerms(args: {
  text: string;
  where: QualityWhere;
  field: 'title' | 'description' | 'summary';
  haystack: Set<string>;
  monthHaystack?: Set<string>;
}): QualityFlag[] {
  const { text, where, field, haystack, monthHaystack } = args;
  const flags: QualityFlag[] = [];
  const seen = new Set<string>();
  for (const term of extractTerms(text)) {
    const key = term.toLowerCase();
    if (seen.has(key) || GROUNDING_STOPLIST.has(key) || STOPLIST_STEMS.has(stem(key))) continue;
    seen.add(key);
    const isMonth = (MONTHS as readonly string[]).includes(key);
    const pool = isMonth && monthHaystack ? monthHaystack : haystack;
    // Months match exactly; other words also match on their stem.
    if (pool.has(key) || (!isMonth && pool.has(stem(key)))) continue;
    const isNumber = /^\d/.test(key);
    if (isNumber) {
      const digits = digitsOnly(key);
      if (digits.length >= DIGITS_MATCH_MIN_DIGITS && pool.has(digits)) continue;
    }
    // ASR writes numbers loosely ("$740.490", "Section 4056A"), so a short
    // missing number is worth a look but is not presumed invented.
    const isShortNumber = isNumber && severityDigits(key) < HIGH_NUMBER_MIN_DIGITS;
    flags.push({
      check: 'ungrounded-term',
      severity: isShortNumber ? 'warn' : 'high',
      where,
      detail: isMonth
        ? `Month "${term}" in the ${field} does not appear near this segment's transcript`
        : `"${term}" in the ${field} does not appear in the transcript`,
    });
  }
  return flags;
}

const BARE_LABEL_PATTERN =
  /\b(?:Member|Speaker)\s+[A-Z]\b|\b[A-Z]\b(?=\s+(?:said|says|moved|seconded|asked|agreed|confirmed|confirming|explained|noted|noting|reported|suggested|suggesting|stated|proposed|responded|replied|added|raised|presented|questioned|urged|recommended|argued|announced|offered|read)\b)/g;

const EXCLUDED_PREFIX =
  /\b(?:Plan|Article|Measure|Option|Exhibit|Appendix|Phase|Question|Proposition|Zone|Ward|Section|Schedule|Lot|Map|Building)\s+$/;

export function checkBareSpeakerLabels(text: string, where: QualityWhere): QualityFlag[] {
  const flags: QualityFlag[] = [];
  for (const m of text.matchAll(BARE_LABEL_PATTERN)) {
    const before = text.slice(0, m.index);
    if (EXCLUDED_PREFIX.test(before)) continue;
    if (m[0] === 'A' && /(?:^|[.?!]\s+)$/.test(before)) continue; // article at sentence start
    flags.push({
      check: 'bare-speaker-label',
      severity: 'warn',
      where,
      detail: `Bare speaker label "${m[0]}" is not a name`,
    });
  }
  return flags;
}
