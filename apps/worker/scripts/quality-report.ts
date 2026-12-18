import { createServiceClient } from '@duly-noted/db';
import {
  checkSegments,
  checkSummary,
  formatHms,
  redactExecutiveSessions,
  type QualityCheckName,
  type QualityFlag,
  type QualitySegment,
} from '@duly-noted/shared';
import { loadEnv } from '../src/env.js';
import { downloadTranscript } from '../src/pipeline/transcript.js';

/**
 * Read-only quality report: recomputes quality flags for published meetings
 * from their stored segments, summary and transcript, and prints markdown to
 * stdout. Writes nothing to the database, calls no RPC and no model vendor.
 *
 * Segment checks run on the transcript after executive-session redaction, so
 * the report sees what the pipeline would send to the LLM. The summary is
 * grounded against the concatenated segment transcript_text.
 *
 * The output quotes transcripts: keep it out of git and commit messages.
 *
 * A failure on one meeting is logged and counted, and the run continues with
 * the next meeting; the process exits 1 at the end if any meeting failed.
 *
 * Invoke with: pnpm -F worker quality:report [meetingId ...]
 * (defaults to every published meeting)
 */

type SegmentRow = QualitySegment & { id: string; transcript_text: string | null };

function whereLabel(flag: QualityFlag, segments: SegmentRow[]): string {
  if ('segment' in flag.where) {
    const order = flag.where.segment;
    const s = segments.find((x) => x.sequence_order === order);
    if (!s) return `segment ${order}`;
    return `segment ${order} (${s.id.slice(0, 8)}, ${formatHms(s.start_time_seconds)}, "${s.title}")`;
  }
  if ('summary' in flag.where) return 'summary';
  return 'meeting';
}

async function main(): Promise<void> {
  const env = loadEnv();
  const supabase = createServiceClient({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  });
  const ids = process.argv.slice(2);

  let query = supabase
    .from('meetings')
    .select('id, meeting_date, title, summary, transcript_url, board_id')
    .order('meeting_date', { ascending: true })
    .order('id', { ascending: true });
  query = ids.length > 0 ? query.in('id', ids) : query.eq('status', 'published');
  const { data: meetingRows, error: meetingsError } = await query;
  if (meetingsError) throw new Error(`meetings fetch failed: ${meetingsError.message}`);
  const meetings = meetingRows ?? [];

  const boardIds = [...new Set(meetings.map((m) => m.board_id))];
  const { data: boardRows, error: boardsError } = await supabase
    .from('boards')
    .select('id, name, town_id')
    .in('id', boardIds);
  if (boardsError) throw new Error(`boards fetch failed: ${boardsError.message}`);
  const boards = new Map((boardRows ?? []).map((b) => [b.id, b]));
  const townIds = [...new Set((boardRows ?? []).map((b) => b.town_id))];
  const { data: townRows, error: townsError } = await supabase
    .from('towns')
    .select('id, name')
    .in('id', townIds);
  if (townsError) throw new Error(`towns fetch failed: ${townsError.message}`);
  const towns = new Map((townRows ?? []).map((t) => [t.id, t.name]));

  console.log(`# Quality report\n\n${meetings.length} meetings\n`);

  const totals = new Map<QualityCheckName, { high: number; warn: number }>();
  let done = 0;
  const failed: string[] = [];
  for (const meeting of meetings) {
    const board = boards.get(meeting.board_id);
    const townName = board ? (towns.get(board.town_id) ?? '?') : '?';
    const boardName = board?.name ?? '?';
    console.log(
      `## ${meeting.id} · ${townName} ${boardName} · ${meeting.meeting_date ?? 'no date'}\n`,
    );
    try {
      if (!meeting.transcript_url) throw new Error('no transcript_url');
      const { data: segmentRows, error: segmentsError } = await supabase
        .from('segments')
        .select(
          'id, sequence_order, marker_type, title, description, start_time_seconds, end_time_seconds, transcript_text',
        )
        .eq('meeting_id', meeting.id)
        .order('sequence_order', { ascending: true });
      if (segmentsError) throw new Error(`segments fetch failed: ${segmentsError.message}`);
      const segments: SegmentRow[] = segmentRows ?? [];

      const raw = await downloadTranscript(supabase, meeting.transcript_url);
      const redacted = redactExecutiveSessions(raw);
      const metadata = {
        townName,
        boardName,
        meetingTitle: meeting.title,
        meetingDate: meeting.meeting_date,
      };

      const flags = checkSegments({
        utterances: redacted.utterances,
        segments,
        metadata,
        executiveSessionUnclosed: redacted.unclosed,
      });
      if (meeting.summary) {
        flags.push(
          ...checkSummary({
            summary: meeting.summary,
            sourceText: segments.map((s) => s.transcript_text ?? '').join('\n'),
            metadata,
          }),
        );
      }
      const ordered = [
        ...flags.filter((f) => f.severity === 'high'),
        ...flags.filter((f) => f.severity !== 'high'),
      ];

      console.log(
        `${segments.length} segments, ${raw.length} utterances, ${redacted.redactedCount} redacted${redacted.unclosed ? ' (unclosed)' : ''}, summary ${meeting.summary ? 'yes' : 'no'}\n`,
      );
      if (ordered.length === 0) console.log('No flags.');
      for (const f of ordered) {
        console.log(`- **${f.severity}** \`${f.check}\` ${whereLabel(f, segments)}: ${f.detail}`);
        const t = totals.get(f.check) ?? { high: 0, warn: 0 };
        t[f.severity] += 1;
        totals.set(f.check, t);
      }
      console.log('');
      done += 1;
    } catch (err) {
      failed.push(meeting.id);
      console.log(`FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
      console.error(
        `quality-report: ${meeting.id} FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  console.log('## Totals by check\n');
  console.log('| check | high | warn |');
  console.log('|---|---|---|');
  for (const [check, t] of [...totals].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`| ${check} | ${t.high} | ${t.warn} |`);
  }
  console.log(`\n${done} meetings ok, ${failed.length} failed`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
