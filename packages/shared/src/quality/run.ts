import type { Utterance } from '../segmentation/t-tokens.js';
import { buildHaystack, checkBareSpeakerLabels, checkUngroundedTerms } from './grounding.js';
import {
  checkCoverageGaps,
  checkDuplicateStarts,
  checkGenericVoteTitles,
  checkLongSegments,
  checkUncoveredMotions,
} from './structure.js';
import type { QualityFlag, QualityMetadata, QualitySegment } from './types.js';

const MONTH_WINDOW = 3;

function order(flag: QualityFlag): number {
  return 'segment' in flag.where ? flag.where.segment : Number.MAX_SAFE_INTEGER;
}

export function checkSegments(input: {
  utterances: Utterance[];
  segments: QualitySegment[];
  metadata: QualityMetadata;
  executiveSessionUnclosed?: boolean;
}): QualityFlag[] {
  const { utterances, segments, metadata } = input;
  const flags: QualityFlag[] = [
    ...checkDuplicateStarts(segments),
    ...checkCoverageGaps(segments),
    ...checkLongSegments(segments),
    ...checkGenericVoteTitles(segments),
    ...checkUncoveredMotions(utterances, segments),
  ];

  const haystack = buildHaystack(
    utterances.map((u) => u.text),
    metadata,
  );
  for (const s of segments) {
    const inside: number[] = [];
    utterances.forEach((u, i) => {
      const sec = Math.floor(u.start / 1000);
      if (sec >= s.start_time_seconds && sec <= s.end_time_seconds) inside.push(i);
    });
    let monthHaystack: Set<string>;
    if (inside.length === 0) {
      // No utterances in range: months can only ground via the meeting date.
      monthHaystack = buildHaystack([], metadata);
    } else {
      const lo = Math.max(0, (inside[0] ?? 0) - MONTH_WINDOW);
      const hi = Math.min(utterances.length - 1, (inside.at(-1) ?? 0) + MONTH_WINDOW);
      monthHaystack = buildHaystack(
        utterances.slice(lo, hi + 1).map((u) => u.text),
        metadata,
      );
    }
    const where = { segment: s.sequence_order };
    flags.push(
      ...checkUngroundedTerms({ text: s.title, where, field: 'title', haystack, monthHaystack }),
      ...checkUngroundedTerms({
        text: s.description,
        where,
        field: 'description',
        haystack,
        monthHaystack,
      }),
      ...checkBareSpeakerLabels(s.description, where),
    );
  }

  if (input.executiveSessionUnclosed) {
    flags.push({
      check: 'executive-session',
      // Recordings routinely stop when a board goes into executive session.
      severity: 'warn',
      where: { meeting: true },
      detail: 'An executive session was entered but never closed',
    });
  }

  return flags
    .map((f, i) => ({ f, i }))
    .sort((a, b) => {
      const sev = Number(b.f.severity === 'high') - Number(a.f.severity === 'high');
      return sev || order(a.f) - order(b.f) || a.i - b.i;
    })
    .map(({ f }) => f);
}

export function checkSummary(input: {
  summary: string;
  sourceText: string;
  metadata: QualityMetadata;
}): QualityFlag[] {
  const where = { summary: true } as const;
  const haystack = buildHaystack([input.sourceText], input.metadata);
  return [
    ...checkUngroundedTerms({
      text: input.summary,
      where,
      field: 'summary',
      haystack,
      monthHaystack: haystack,
    }),
    ...checkBareSpeakerLabels(input.summary, where),
  ];
}
