import { describe, expect, it } from 'vitest';
import { dateFromText, meetingDate, meetingZoneDate } from './meeting-date.js';

describe('meetingDate', () => {
  it('reads the date from a title like "Select Board - August 10, 2026"', () => {
    expect(meetingDate('Select Board - August 10, 2026', '2026-08-11T03:00:00Z')).toBe(
      '2026-08-10',
    );
  });

  it('accepts abbreviated months and a missing comma', () => {
    expect(meetingDate('Select Board Sept 8 2026', '2026-09-09T00:00:00Z')).toBe('2026-09-08');
    expect(meetingDate('Select Board - Jan. 5, 2026', '2026-01-06T00:00:00Z')).toBe('2026-01-05');
  });

  it('prefers the title over the upload time', () => {
    expect(meetingDate('Select Board - May 11, 2026', '2026-05-20T12:00:00Z')).toBe('2026-05-11');
  });

  it('falls back to the upload date in the fixed meeting time zone when the title has no date', () => {
    // 01:30 UTC on Aug 11 is still Aug 10 in America/New_York.
    expect(meetingDate('Lincolnville Select Board Meeting', '2026-08-11T01:30:00Z')).toBe(
      '2026-08-10',
    );
  });

  it('ignores an impossible calendar date in the title', () => {
    expect(meetingDate('Select Board - February 30, 2026', '2026-03-01T15:00:00Z')).toBe(
      '2026-03-01',
    );
  });

  it('returns null when neither source yields a date', () => {
    expect(meetingDate('Select Board', 'not a timestamp')).toBeNull();
  });
});

describe('dateFromText (THS archive rows)', () => {
  it.each([
    ['December 09, 2026 - 06:00 pm to 09:00 pm (EST)', '2026-12-09'],
    ['December 14, 2026 - 06:00 pm to 09:00 pm  (EST)', '2026-12-14'],
    ['August 12, 2026 - 09:01 am to 09:02 am (EST)', '2026-08-12'],
  ])('reads %s', (text, expected) => {
    expect(dateFromText(text)).toBe(expected);
  });

  it('ignores the static "(EST)" label on a summer date', () => {
    expect(dateFromText('June 25, 2025 - 06:00 pm to 09:00 pm (EST)')).toBe('2025-06-25');
  });

  it('returns null when there is no date', () => {
    expect(dateFromText('06:00 pm to 09:00 pm (EST)')).toBeNull();
  });
});

describe('meetingZoneDate', () => {
  it('uses the Eastern calendar date, not UTC', () => {
    // 03:00 UTC on Dec 10 is still Dec 9 in Maine.
    expect(meetingZoneDate(new Date('2026-12-10T03:00:00Z'))).toBe('2026-12-09');
  });
});
