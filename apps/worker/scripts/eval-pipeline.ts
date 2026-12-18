import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createServiceClient } from '@duly-noted/db';
import {
  checkSegments,
  checkSummary,
  formatHms,
  formatSpeakerList,
  type QualityFlag,
} from '@duly-noted/shared';
import { loadEnv } from '../src/env.js';
import { createAnthropicCaller } from '../src/pipeline/anthropic.js';
import { segmentTranscript } from '../src/pipeline/segment.js';
import { summarizeSegments } from '../src/pipeline/summarize.js';
import { downloadTranscript } from '../src/pipeline/transcript.js';

/**
 * Offline eval of the segmentation and summary pipeline. Runs the real
 * prompts on stored meetings and writes <out>/<id>.json and <out>/<id>.md.
 * It never writes to the database and calls no RPC: the only database and
 * storage traffic is read-only service-role GETs.
 *
 * Without --yes it prints meeting-hours and an estimated cost, makes no
 * Anthropic call, and exits 0. With --yes it spends money on the Anthropic API.
 *
 * The output quotes transcripts: keep it out of git (eval-out/ is ignored).
 *
 * Invoke with: pnpm -F worker eval:pipeline --out <dir> [--yes] <meetingId ...>
 */

const COST_PER_MEETING_HOUR_USD = 0.44;
const EXCERPT_CHARS = 300;

async function main(): Promise<void> {
  const { values, positionals: ids } = parseArgs({
    options: { out: { type: 'string' }, yes: { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  if (!values.out) throw new Error('--out <dir> is required');
  if (ids.length === 0) throw new Error('at least one meeting id is required');
  const outDir = values.out;

  const env = loadEnv();
  const supabase = createServiceClient({
    supabaseUrl: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  });

  const { data: meetingRows, error: meetingsError } = await supabase
    .from('meetings')
    .select('id, meeting_date, title, transcript_url, board_id, duration_seconds')
    .in('id', ids)
    .order('meeting_date', { ascending: true })
    .order('id', { ascending: true });
  if (meetingsError) throw new Error(`meetings fetch failed: ${meetingsError.message}`);
  const meetings = meetingRows ?? [];
  const missing = ids.filter((id) => !meetings.some((m) => m.id === id));
  if (missing.length > 0) throw new Error(`meetings not found: ${missing.join(', ')}`);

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

  // Meeting-hours: duration_seconds, else the last utterance's end (read-only download).
  let totalHours = 0;
  for (const m of meetings) {
    let seconds = m.duration_seconds;
    if (seconds === null) {
      if (!m.transcript_url) throw new Error(`${m.id}: no duration_seconds and no transcript_url`);
      const raw = await downloadTranscript(supabase, m.transcript_url);
      seconds = raw.reduce((max, u) => Math.max(max, u.end), 0);
    }
    const hours = seconds / 3600;
    totalHours += hours;
    console.log(
      `${m.id}  ${hours.toFixed(2)} h  ~$${(hours * COST_PER_MEETING_HOUR_USD).toFixed(2)}`,
    );
  }
  console.log(
    `total: ${meetings.length} meetings, ${totalHours.toFixed(2)} meeting-hours, estimated cost $${(totalHours * COST_PER_MEETING_HOUR_USD).toFixed(2)} (at $${COST_PER_MEETING_HOUR_USD.toFixed(2)}/hour)`,
  );

  if (!values.yes) {
    console.log('dry run: no Anthropic calls made. Re-run with --yes to spend.');
    return;
  }

  mkdirSync(outDir, { recursive: true });
  const callStructured = createAnthropicCaller(env.ANTHROPIC_API_KEY);
  const failed: string[] = [];
  for (const m of meetings) {
    try {
      if (!m.transcript_url) throw new Error('no transcript_url');
      const board = boards.get(m.board_id);
      const townName = board ? (towns.get(board.town_id) ?? '?') : '?';
      const boardName = board?.name ?? '?';
      const metadata = {
        townName,
        boardName,
        meetingTitle: m.title,
        meetingDate: m.meeting_date,
      };
      const raw = await downloadTranscript(supabase, m.transcript_url);
      const result = await segmentTranscript(callStructured, m.id, raw, metadata);
      const sourceText = result.segments.map((s) => s.transcript_text).join('\n');
      const speakers = formatSpeakerList(result.speakerMap);
      const summary = await summarizeSegments(
        callStructured,
        {
          boardName,
          townName,
          meetingTitle: m.title,
          meetingDate: m.meeting_date,
          // No speakers line: production summarization has no speaker map
          // (it is not stored), and the eval measures what production runs.
          segments: result.segments,
        },
        `eval summary meeting_id=${m.id}`,
        { sourceText, metadata, meetingId: m.id },
      );
      const flags: QualityFlag[] = [
        ...checkSegments({
          utterances: result.utterances,
          segments: result.segments,
          metadata,
          executiveSessionUnclosed: result.executiveSessionUnclosed,
        }),
        ...checkSummary({ summary, sourceText, metadata }),
      ];
      const ordered = [
        ...flags.filter((f) => f.severity === 'high'),
        ...flags.filter((f) => f.severity !== 'high'),
      ];

      writeFileSync(
        join(outDir, `${m.id}.json`),
        JSON.stringify(
          { speakerMap: result.speakerMap, segments: result.segments, summary, flags: ordered },
          null,
          2,
        ),
      );
      const lines = [
        `# ${townName} ${boardName} · ${m.meeting_date ?? 'no date'}`,
        '',
        `Meeting ${m.id}`,
        '',
        `Speakers: ${speakers || 'none identified'}`,
        '',
        '## Summary',
        '',
        summary,
        '',
        '## Flags',
        '',
        ...(ordered.length === 0
          ? ['No flags.']
          : ordered.map(
              (f) => `- **${f.severity}** \`${f.check}\` ${JSON.stringify(f.where)}: ${f.detail}`,
            )),
        '',
        '## Segments',
        '',
      ];
      result.segments.forEach((s, i) => {
        lines.push(
          `### [${i + 1}] ${s.marker_type} ${formatHms(s.start_time_seconds)}–${formatHms(s.end_time_seconds)}`,
          '',
          s.title,
          '',
          s.description,
          '',
          s.transcript_text.slice(0, EXCERPT_CHARS),
          '',
        );
      });
      writeFileSync(join(outDir, `${m.id}.md`), lines.join('\n'));
      console.log(
        `${m.id}: ${result.segments.length} segments, ${ordered.filter((f) => f.severity === 'high').length} high flags, ${ordered.length} total`,
      );
    } catch (err) {
      failed.push(m.id);
      console.error(
        `eval-pipeline: ${m.id} FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (failed.length > 0) process.exitCode = 1;
}

await main();
