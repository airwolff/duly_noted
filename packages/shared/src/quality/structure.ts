import type { Utterance } from '../segmentation/t-tokens.js';
import { formatHms } from './time.js';
import type { QualityFlag, QualitySegment } from './types.js';

const MOTION_PATTERN =
  /\b(?:I(?:'d| would)?(?: like to)? move (?:that|to|the|we|for|approval|acceptance|adoption)|make a motion|so moved)\b/i;

const GENERIC_TITLE_PATTERN =
  /\b(?:prior|previous|preceding)\b|\bunspecified\b|\bunnamed\b|\bmotion carrie[sd]\b|\bon the motion\b|\bvote called\b|^vote$/i;

export function checkDuplicateStarts(segments: QualitySegment[]): QualityFlag[] {
  const flags: QualityFlag[] = [];
  const seen = new Map<number, QualitySegment>();
  for (const s of segments) {
    const first = seen.get(s.start_time_seconds);
    if (first) {
      flags.push({
        check: 'duplicate-start',
        severity: 'warn',
        where: { segment: s.sequence_order },
        detail: `Segments ${first.sequence_order} and ${s.sequence_order} both start at ${formatHms(s.start_time_seconds)}`,
      });
    } else {
      seen.set(s.start_time_seconds, s);
    }
  }
  return flags;
}

export function checkCoverageGaps(segments: QualitySegment[], minGapSeconds = 180): QualityFlag[] {
  const sorted = [...segments].sort((a, b) => a.start_time_seconds - b.start_time_seconds);
  const flags: QualityFlag[] = [];
  let maxEnd: number | null = null;
  for (const s of sorted) {
    if (maxEnd !== null && s.start_time_seconds - maxEnd >= minGapSeconds) {
      flags.push({
        check: 'coverage-gap',
        severity: 'warn',
        where: { segment: s.sequence_order },
        detail: `No segment covers ${formatHms(maxEnd)} to ${formatHms(s.start_time_seconds)}`,
      });
    }
    maxEnd = maxEnd === null ? s.end_time_seconds : Math.max(maxEnd, s.end_time_seconds);
  }
  return flags;
}

export function checkLongSegments(segments: QualitySegment[], maxSeconds = 1800): QualityFlag[] {
  const flags: QualityFlag[] = [];
  for (const s of segments) {
    const length = s.end_time_seconds - s.start_time_seconds;
    if (length > maxSeconds) {
      flags.push({
        check: 'long-segment',
        severity: 'warn',
        where: { segment: s.sequence_order },
        detail: `Segment runs ${formatHms(length)} (${formatHms(s.start_time_seconds)} to ${formatHms(s.end_time_seconds)})`,
      });
    }
  }
  return flags;
}

export function checkGenericVoteTitles(segments: QualitySegment[]): QualityFlag[] {
  const flags: QualityFlag[] = [];
  for (const s of segments) {
    if (s.marker_type === 'VOTE' && GENERIC_TITLE_PATTERN.test(s.title)) {
      flags.push({
        check: 'generic-vote-title',
        severity: 'warn',
        where: { segment: s.sequence_order },
        detail: `Vote title does not name the motion: "${s.title}"`,
      });
    }
  }
  return flags;
}

export function checkUncoveredMotions(
  utterances: Utterance[],
  segments: QualitySegment[],
): QualityFlag[] {
  if (segments.length === 0) return [];
  const first = Math.min(...segments.map((s) => s.start_time_seconds));
  const last = Math.max(...segments.map((s) => s.end_time_seconds));
  const flags: QualityFlag[] = [];
  for (const u of utterances) {
    const sec = Math.floor(u.start / 1000);
    // Coverage is judged at the utterance midpoint: a motion that only starts in a
    // segment's last second is not part of that segment.
    const mid = Math.floor((u.start + Math.max(u.start, u.end)) / 2000);
    if (mid < first || mid > last) continue;
    if (segments.some((s) => mid >= s.start_time_seconds && mid <= s.end_time_seconds)) continue;
    if (!MOTION_PATTERN.test(u.text)) continue;
    flags.push({
      check: 'uncovered-motion',
      severity: 'high',
      where: { meeting: true },
      detail: `Motion at ${formatHms(sec)} falls outside every segment: "${u.text.slice(0, 80)}"`,
    });
  }
  return flags;
}
