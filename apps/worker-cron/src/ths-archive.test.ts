import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseThsArchive } from './ths-archive.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

const THOMASTON = fixture('town-141-thomaston.html');
const UNION = fixture('town-140-union.html');
const SEARSPORT = fixture('town-175-searsport.html');

describe('parseThsArchive', () => {
  it('parses upcoming and archived rows with ids, titles and dates', () => {
    const rows = parseThsArchive(UNION, 140);
    expect(rows).toHaveLength(12);
    expect(rows).toContainEqual({
      streamId: 77989,
      title: 'Select Board',
      meetingDate: '2026-12-15',
    });
    expect(rows).toContainEqual({
      streamId: 77324,
      title: 'Select Board',
      meetingDate: '2026-11-17',
    });
  });

  it('keeps a raw & in titles', () => {
    const rows = parseThsArchive(THOMASTON, 141);
    expect(rows.find((r) => r.streamId === 78151)?.title).toBe(
      'Thomaston Select Board & Economic & Community Development Meeting',
    );
  });

  it('parses every row on all three towns', () => {
    expect(parseThsArchive(THOMASTON, 141)).toHaveLength(15);
    expect(parseThsArchive(SEARSPORT, 175)).toHaveLength(10);
  });

  it('decodes an encoded ampersand the same as a raw one', () => {
    const encoded = UNION.replace(
      '<h5>Parks & Recreation Committee</h5>',
      '<h5>Parks &amp; Recreation Committee</h5>',
    );
    expect(parseThsArchive(encoded, 140).find((r) => r.streamId === 77991)?.title).toBe(
      'Parks & Recreation Committee',
    );
  });

  it('throws when the row markup changes and fewer rows parse than there are links', () => {
    const changed = UNION.replace(/class="evbox"/g, 'class="event-card"');
    expect(() => parseThsArchive(changed, 140)).toThrow(/layout changed/);
  });

  it('throws on a page with no stream links (error or maintenance page)', () => {
    expect(() => parseThsArchive('<html><body>Down for maintenance</body></html>', 140)).toThrow(
      /no stream links/,
    );
  });

  it('throws when a row belongs to another location', () => {
    expect(() => parseThsArchive(UNION, 141)).toThrow(/under location 140/);
  });

  it('throws when a row has no date', () => {
    const undated = UNION.replace('<p>December 01, 2026 - ', '<p>TBD - ');
    expect(() => parseThsArchive(undated, 140)).toThrow(/failed validation/);
  });

  it('throws when a title is empty', () => {
    const empty = UNION.replace('<h5>Cemetery Trustees</h5>', '<h5>  </h5>');
    expect(() => parseThsArchive(empty, 140)).toThrow(/failed validation/);
  });
});
