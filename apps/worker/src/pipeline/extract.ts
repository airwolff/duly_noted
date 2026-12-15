import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const YT_DLP_BINARY = process.env.YT_DLP_PATH ?? 'yt-dlp';
const FFMPEG_BINARY = process.env.FFMPEG_PATH ?? 'ffmpeg';

/**
 * Re-encode the downloaded audio to mono 24 kbps opus (~11 MB/hour). The
 * Supabase project is on the Free plan, whose 50 MB per-file Storage limit is
 * fixed; YouTube's smallest stream (~50 kbps, ~22 MB/hour) put meetings over
 * ~2.2 hours past it ("The object exceeded the maximum allowed size"). Mono
 * 24 kbps with opus's voip tuning is ample for speech; AssemblyAI downmixes
 * and resamples to 16 kHz mono anyway. Constrained VBR holds the rate: plain
 * VBR overshot to ~45 kbps on tonal input in testing. About 4 hours fits.
 *
 * `inputArgs` are input options and go before `-i`; the output side is the
 * same for every source. THS uses this with an HLS URL as `inPath` and
 * `-vn` drops its video track, so no video file is ever written (ADR 0026).
 */
export function buildTranscodeArgs(
  inPath: string,
  outPath: string,
  inputArgs: readonly string[] = [],
): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    ...inputArgs,
    '-i',
    inPath,
    '-vn',
    '-ac',
    '1',
    '-c:a',
    'libopus',
    '-b:a',
    '24k',
    '-vbr',
    'constrained',
    '-application',
    'voip',
    outPath,
  ];
}

/**
 * The smallest audio stream: YouTube's ~50 kbps opus (itag 249) where it
 * exists, else the smallest audio of any codec. yt-dlp's default `bestaudio`
 * is ~130 kbps, so a 2.3-hour meeting was ~130 MB through the residential
 * proxy — slow enough that downloads 403'd partway, and billed per GB.
 * Speech transcribes fine at 50 kbps; AssemblyAI resamples to 16 kHz anyway.
 *
 * Original-language track first: YouTube auto-dubbing adds translated audio
 * tracks, and a bare `worstaudio` can pick one (a French dub of an English
 * meeting was once transcribed and published). The original track's
 * `format_note` contains "original", e.g. "English (US) original (default),
 * medium". Videos with no track labels fall through to the unfiltered pair.
 */
export const AUDIO_FORMAT =
  'worstaudio[acodec=opus][format_note*=original]/worstaudio[format_note*=original]/worstaudio[acodec=opus]/worstaudio';

/**
 * Input options for reading a THS HLS stream. `-nostdin` keeps ffmpeg from
 * reading the worker's stdin; `-rw_timeout` (microseconds) fails a stalled
 * segment fetch after 30 s instead of hanging the tick. ffmpeg's hls demuxer
 * passes `rw_timeout` on to each segment request.
 */
export function buildHlsInputArgs(): string[] {
  return ['-nostdin', '-rw_timeout', '30000000'];
}

/**
 * Upper bound on one THS extraction. Step 0 pulled at ~20× realtime from
 * Render, so a 4-hour meeting takes ~12 minutes; an hour means something is
 * wrong.
 */
export const HLS_EXTRACT_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * Build yt-dlp's argv. Split out from `extractYouTubeAudio` so the proxy wiring is
 * unit-testable without spawning the binary. `--proxy` leads because yt-dlp
 * reads global options before the target url.
 */
export function buildYtDlpArgs(url: string, outPath: string, proxyUrl?: string): string[] {
  const proxyArgs = proxyUrl ? ['--proxy', proxyUrl] : [];
  return [...proxyArgs, '-f', AUDIO_FORMAT, '-x', '--audio-format', 'opus', '-o', outPath, url];
}

/** Attempts per meeting before extraction fails the row. */
export const EXTRACT_ATTEMPTS = 3;

/**
 * Swap the ProxyWing `-session-<id>` in the proxy username for a new id, so
 * the attempt is pinned to a different exit node. The id in the
 * `YT_DLP_PROXY_URL` secret is fixed, so without this every extraction rides
 * the same node, and once YouTube flags that node every meeting 403s or gets
 * "Sign in to confirm you're not a bot" (seen 2026-10-31: 4 of 6 demo meetings
 * failed this way while 2 succeeded). A URL with no session suffix is
 * returned unchanged.
 */
export function withProxySession(proxyUrl: string, sessionId: string): string {
  const url = new URL(proxyUrl);
  if (!/-session-[^-]+/.test(url.username)) return proxyUrl;
  url.username = url.username.replace(/-session-[^-]+/, `-session-${sessionId}`);
  return url.toString();
}

/**
 * YouTube's IP-level refusals. Worth another attempt on a different exit node;
 * anything else (video removed, private, yt-dlp crash) is not.
 */
export function isBlockedByYouTube(detail: string): boolean {
  return /HTTP Error 403|HTTP Error 429|confirm you.re not a bot/i.test(detail);
}

/**
 * Extract opus audio from a YouTube video into the given output path. The
 * worker container ships yt-dlp at /usr/local/bin/yt-dlp via the Dockerfile.
 * Throws an Error carrying yt-dlp's stderr when the binary exits non-zero —
 * the orchestrator catches and writes it to `meetings.last_error`.
 *
 * `proxyUrl` routes egress through the ADR 0019 residential gateway. YouTube
 * fingerprints Render's datacenter range and answers direct requests with
 * HTTP 429 + "Sign in to confirm you're not a bot", so extraction without it
 * fails for every meeting in production.
 *
 * The proxy URL must pin a single exit IP for the whole yt-dlp run. YouTube
 * binds each `googlevideo` media URL to the IP that requested it (the URL
 * carries `&ip=<addr>`), so a gateway that rotates per request mints the URL
 * on one IP and fetches it from another, and the download 403s. ProxyWing
 * pins via username suffixes: `-session-<id>` holds one node, `-country-us`
 * keeps that node somewhere that can reach YouTube at all. Both are required;
 * without `-country-us` a session can pin to a node that fails TLS outright.
 * The suffixes live in the `YT_DLP_PROXY_URL` value, not here, so this code
 * stays vendor-agnostic — but a proxy URL without them fails at the download
 * step while metadata extraction still succeeds, which is a confusing shape.
 *
 * When YouTube refuses an attempt, the next one runs on a fresh session (see
 * `withProxySession`), up to EXTRACT_ATTEMPTS. This is a retry inside one
 * claim, like the vendor-call retries; a row that exhausts it still fails and
 * waits for a manual reset.
 */
export async function extractYouTubeAudio(
  youtubeId: string,
  outPath: string,
  proxyUrl?: string,
): Promise<void> {
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  // yt-dlp writes the source stream beside the final file; ffmpeg then
  // re-encodes it to `outPath` (see buildTranscodeArgs).
  const sourcePath = `${outPath}.source.opus`;
  await downloadAudio(youtubeId, url, sourcePath, proxyUrl);
  try {
    await execFileAsync(FFMPEG_BINARY, buildTranscodeArgs(sourcePath, outPath), {
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const detail = e.stderr?.trim() || e.message || 'unknown ffmpeg failure';
    throw new Error(`ffmpeg transcode failed for ${youtubeId}: ${detail}`);
  } finally {
    await rm(sourcePath, { force: true });
  }
}

/**
 * Extract opus audio straight from a Town Hall Streams HLS playlist. ffmpeg
 * reads the stream and writes the transcoded audio in one pass: no yt-dlp
 * (it has no THS extractor) and no proxy (root CLAUDE.md §6; THS serves
 * Render directly, and full-video pulls through a per-GB proxy are a cost
 * change). Throws with ffmpeg's stderr on failure.
 */
export async function extractHlsAudio(hlsUrl: string, outPath: string): Promise<void> {
  try {
    await execFileAsync(FFMPEG_BINARY, buildTranscodeArgs(hlsUrl, outPath, buildHlsInputArgs()), {
      timeout: HLS_EXTRACT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stderr?: string; message?: string; killed?: boolean };
    const detail = e.killed
      ? `timed out after ${HLS_EXTRACT_TIMEOUT_MS / 60_000} minutes`
      : e.stderr?.trim() || e.message || 'unknown ffmpeg failure';
    throw new Error(`ffmpeg HLS extraction failed for ${hlsUrl}: ${detail}`);
  }
}

async function downloadAudio(
  youtubeId: string,
  url: string,
  outPath: string,
  proxyUrl?: string,
): Promise<void> {
  const attempts = proxyUrl ? EXTRACT_ATTEMPTS : 1;
  let detail = 'unknown yt-dlp failure';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const attemptProxy = proxyUrl
      ? withProxySession(proxyUrl, randomBytes(4).toString('hex'))
      : proxyUrl;
    try {
      await execFileAsync(YT_DLP_BINARY, buildYtDlpArgs(url, outPath, attemptProxy), {
        maxBuffer: 64 * 1024 * 1024,
      });
      return;
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      detail = e.stderr?.trim() || e.message || 'unknown yt-dlp failure';
      if (!isBlockedByYouTube(detail)) break;
      if (attempt < attempts) {
        console.warn(
          `yt-dlp blocked for ${youtubeId} (attempt ${attempt}/${attempts}); retrying on a new proxy session`,
        );
      }
    }
  }
  throw new Error(`yt-dlp failed for ${youtubeId}: ${detail}`);
}
