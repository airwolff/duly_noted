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
]);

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

const NUMBER_PATTERN = /\d+(?:,\d{3})*(?:\.\d+)?/g;

function normalizeNumber(raw: string): string {
  return raw.replace(/,/g, '');
}

/** Capitalized words (hyphen-split, possessive stripped) and normalized numbers. */
export function extractTerms(text: string): string[] {
  const terms: string[] = [];
  const cleaned = text.replace(/['’]s\b/g, '');
  for (const token of cleaned.split(/[^A-Za-z0-9$,.]+|-/)) {
    const word = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (/^[A-Z][A-Za-z]+$/.test(word)) terms.push(word);
  }
  for (const m of text.matchAll(NUMBER_PATTERN)) terms.push(normalizeNumber(m[0]));
  return terms;
}

function addWords(set: Set<string>, text: string): void {
  for (const w of text.toLowerCase().split(/[^a-z]+/)) {
    if (w) set.add(w);
  }
  for (const m of text.matchAll(NUMBER_PATTERN)) set.add(normalizeNumber(m[0]));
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
    if (seen.has(key) || GROUNDING_STOPLIST.has(key)) continue;
    seen.add(key);
    const isMonth = (MONTHS as readonly string[]).includes(key);
    const pool = isMonth && monthHaystack ? monthHaystack : haystack;
    if (pool.has(key)) continue;
    flags.push({
      check: 'ungrounded-term',
      severity: 'high',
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
