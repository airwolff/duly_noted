import { z } from 'zod';
import { dateFromText } from './meeting-date.js';

export interface ThsArchiveRow {
  streamId: number;
  title: string;
  /** YYYY-MM-DD, read from the row's "Month DD, YYYY - …" line. */
  meetingDate: string;
}

/**
 * One row on a THS `town.php` page, upcoming or archived:
 *
 *   <a href="/stream.php?location_id=141&id=78330">
 *   <div class="evbox" style="…">
 *     <h5>Thomaston Conservation Commission Meeting</h5>
 *     <p>December 09, 2026 - 06:00 pm to 09:00 pm (EST)</p>
 *
 * Upcoming rows have a bare `class="evbox"`; archived rows add a style.
 * Both parse; future-dated rows are dropped later, by date.
 */
const ROW_RE =
  /<a href="\/stream\.php\?location_id=(\d+)&(?:amp;)?id=(\d+)">\s*<div class="evbox"[^>]*>\s*<h5>([\s\S]*?)<\/h5>\s*<p>([\s\S]*?)<\/p>/g;
const LINK_RE = /stream\.php\?location_id=/g;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Decode the few entities THS titles could carry. Titles mostly use a raw `&`. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

const rowSchema = z.object({
  locationId: z.number().int().positive(),
  streamId: z.number().int().positive(),
  title: z.string().min(1).max(300),
  meetingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/**
 * Parse every meeting row on a THS archive page. Scraped HTML is untrusted
 * (root CLAUDE.md §6), so every value is validated, and a layout change
 * throws instead of returning a partial list:
 *
 * - no `stream.php` links at all (an error or maintenance page);
 * - fewer parsed rows than `stream.php` links (the row markup moved);
 * - a row for another location, a non-numeric id, an empty or oversized
 *   title, or a date line with no date.
 *
 * The caller inserts nothing for the location when this throws.
 */
export function parseThsArchive(html: string, locationId: number): ThsArchiveRow[] {
  const linkCount = html.match(LINK_RE)?.length ?? 0;
  if (linkCount === 0) {
    throw new Error(`THS archive for location ${locationId} has no stream links`);
  }

  const byId = new Map<number, ThsArchiveRow>();
  let parsedCount = 0;
  for (const match of html.matchAll(ROW_RE)) {
    parsedCount += 1;
    const [, loc, id, rawTitle, dateLine] = match;
    const title = decodeEntities(rawTitle ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const parsed = rowSchema.safeParse({
      locationId: Number(loc),
      streamId: Number(id),
      title,
      meetingDate: dateFromText(decodeEntities(dateLine ?? '')),
    });
    if (!parsed.success) {
      throw new Error(
        `THS archive row failed validation (location ${locationId}, id ${id}): ${parsed.error.message}`,
      );
    }
    if (parsed.data.locationId !== locationId) {
      throw new Error(
        `THS archive for location ${locationId} lists stream ${id} under location ${loc}`,
      );
    }
    const { streamId, meetingDate } = parsed.data;
    if (!byId.has(streamId))
      byId.set(streamId, { streamId, title: parsed.data.title, meetingDate });
  }

  if (parsedCount < linkCount) {
    throw new Error(
      `THS archive layout changed for location ${locationId}: ${linkCount} stream links but ${parsedCount} parsed rows`,
    );
  }
  return [...byId.values()];
}
