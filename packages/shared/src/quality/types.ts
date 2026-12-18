import type { MarkerType } from '../segmentation/taxonomy.js';

export type QualitySeverity = 'high' | 'warn';

export type QualityWhere = { segment: number } | { summary: true } | { meeting: true };

export type QualityCheckName =
  | 'ungrounded-term'
  | 'uncovered-motion'
  | 'duplicate-start'
  | 'coverage-gap'
  | 'generic-vote-title'
  | 'long-segment'
  | 'bare-speaker-label'
  | 'executive-session';

export interface QualityFlag {
  check: QualityCheckName;
  severity: QualitySeverity;
  where: QualityWhere;
  detail: string;
}

export interface QualitySegment {
  sequence_order: number;
  marker_type: MarkerType;
  title: string;
  description: string;
  start_time_seconds: number;
  end_time_seconds: number;
}

export interface QualityMetadata {
  townName: string;
  boardName: string;
  meetingTitle: string | null;
  meetingDate: string | null; // YYYY-MM-DD
}
