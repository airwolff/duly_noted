import type { QualityCheckName, QualityFlag, QualitySeverity } from './types.js';

/**
 * The checks whose flags make the pipeline regenerate a chapter title and
 * description, or the summary, once, with the severities that count. Only
 * wording checks: a high ungrounded term (a name, month or long number not in
 * the transcript) and a bare speaker label at any severity. Structural checks
 * such as coverage-gap or long-segment are about the chapter bounds, which a
 * rewrite of the wording cannot fix.
 */
export const RETRY_TRIGGER_CHECKS: Readonly<
  Partial<Record<QualityCheckName, readonly QualitySeverity[]>>
> = {
  'ungrounded-term': ['high'],
  'bare-speaker-label': ['high', 'warn'],
};

export function isRetryTrigger(flag: QualityFlag): boolean {
  return RETRY_TRIGGER_CHECKS[flag.check]?.includes(flag.severity) ?? false;
}
