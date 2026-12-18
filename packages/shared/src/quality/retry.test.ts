import { describe, expect, it } from 'vitest';
import { RETRY_TRIGGER_CHECKS, isRetryTrigger } from './retry.js';
import type { QualityCheckName, QualityFlag, QualitySeverity } from './types.js';

function flag(check: QualityCheckName, severity: QualitySeverity): QualityFlag {
  return { check, severity, where: { segment: 0 }, detail: 'detail' };
}

describe('RETRY_TRIGGER_CHECKS', () => {
  it('names only the two wording checks', () => {
    expect(Object.keys(RETRY_TRIGGER_CHECKS).sort()).toEqual([
      'bare-speaker-label',
      'ungrounded-term',
    ]);
  });
});

describe('isRetryTrigger', () => {
  it('triggers on a high ungrounded term but not a warn one', () => {
    expect(isRetryTrigger(flag('ungrounded-term', 'high'))).toBe(true);
    expect(isRetryTrigger(flag('ungrounded-term', 'warn'))).toBe(false);
  });

  it('triggers on a bare speaker label at any severity', () => {
    expect(isRetryTrigger(flag('bare-speaker-label', 'warn'))).toBe(true);
    expect(isRetryTrigger(flag('bare-speaker-label', 'high'))).toBe(true);
  });

  it('never triggers on a structural check', () => {
    const structural: QualityCheckName[] = [
      'uncovered-motion',
      'duplicate-start',
      'coverage-gap',
      'generic-vote-title',
      'long-segment',
      'executive-session',
    ];
    for (const check of structural) {
      expect(isRetryTrigger(flag(check, 'high'))).toBe(false);
      expect(isRetryTrigger(flag(check, 'warn'))).toBe(false);
    }
  });
});
