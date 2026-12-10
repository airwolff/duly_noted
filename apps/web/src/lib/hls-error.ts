// Errors that mean a Town Hall Streams recording is gone (retention expiry,
// takedown, a moved file), and so drive the dead-stream fallback panel
// (apps/web/CLAUDE.md §5, ADR 0026). Mirrors youtube-error.ts.
//
// hls.js: a *fatal* failure to load or parse the master playlist. Later
// fatal errors (a segment failing mid-playback) are network or decode
// trouble the player tries to recover from, not a missing recording.
const UNAVAILABLE_HLS_DETAILS = new Set([
  'manifestLoadError',
  'manifestLoadTimeOut',
  'manifestParsingError',
]);

export function isUnavailableHlsError(data: { fatal: boolean; details: string }): boolean {
  return data.fatal && UNAVAILABLE_HLS_DETAILS.has(data.details);
}

// Native HLS (Safari): a network or "source not supported" MediaError before
// any metadata loaded. MediaError.MEDIA_ERR_NETWORK = 2,
// MEDIA_ERR_SRC_NOT_SUPPORTED = 4; HTMLMediaElement.HAVE_METADATA = 1.
const UNAVAILABLE_MEDIA_ERROR_CODES = new Set([2, 4]);
const HAVE_METADATA = 1;

export function isUnavailableNativeError(code: number | undefined, readyState: number): boolean {
  return (
    code !== undefined && UNAVAILABLE_MEDIA_ERROR_CODES.has(code) && readyState < HAVE_METADATA
  );
}
