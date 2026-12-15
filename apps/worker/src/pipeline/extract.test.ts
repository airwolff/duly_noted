import { describe, expect, it } from 'vitest';
import {
  buildHlsInputArgs,
  buildTranscodeArgs,
  buildYtDlpArgs,
  isBlockedByYouTube,
  withProxySession,
} from './extract.js';

const OUT = '/tmp/duly-noted-x/meeting.opus';
const URL = 'https://www.youtube.com/watch?v=abc123';

describe('buildYtDlpArgs', () => {
  it('emits the SPEC §Stage 2 extraction command when no proxy is configured', () => {
    expect(buildYtDlpArgs(URL, OUT, undefined)).toEqual([
      '-f',

      'worstaudio[acodec=opus][format_note*=original]/worstaudio[format_note*=original]/worstaudio[acodec=opus]/worstaudio',
      '-x',
      '--audio-format',
      'opus',
      '-o',
      OUT,
      URL,
    ]);
  });

  it('passes --proxy ahead of the url when a proxy is configured (ADR 0019)', () => {
    expect(buildYtDlpArgs(URL, OUT, 'http://user:pass@gw.proxywing.example:8080')).toEqual([
      '--proxy',
      'http://user:pass@gw.proxywing.example:8080',
      '-f',

      'worstaudio[acodec=opus][format_note*=original]/worstaudio[format_note*=original]/worstaudio[acodec=opus]/worstaudio',
      '-x',
      '--audio-format',
      'opus',
      '-o',
      OUT,
      URL,
    ]);
  });

  it('treats an empty-string proxy as unset rather than passing an empty --proxy value', () => {
    expect(buildYtDlpArgs(URL, OUT, '')).not.toContain('--proxy');
  });
});

describe('withProxySession', () => {
  it('replaces the ProxyWing session id and keeps the other username suffixes', () => {
    const out = withProxySession(
      'http://acct-country-us-session-abc123:secret@gw.proxywing.example:8080',
      'ff00ee11',
    );
    expect(out).toContain('acct-country-us-session-ff00ee11:secret@');
    expect(out).toContain('gw.proxywing.example:8080');
  });

  it('handles a session suffix that is not last in the username', () => {
    const out = withProxySession(
      'http://acct-session-abc123-country-us:secret@gw.proxywing.example:8080',
      'ff00ee11',
    );
    expect(out).toContain('acct-session-ff00ee11-country-us:secret@');
  });

  it('returns a proxy url without a session suffix unchanged', () => {
    const plain = 'http://user:pass@gw.proxywing.example:8080';
    expect(withProxySession(plain, 'ff00ee11')).toBe(plain);
  });
});

describe('isBlockedByYouTube', () => {
  it.each([
    'ERROR: unable to download video data: HTTP Error 403: Forbidden',
    'WARNING: Unable to download webpage: HTTP Error 429: Too Many Requests',
    'ERROR: [youtube] abc: Sign in to confirm you’re not a bot.',
  ])('treats %s as a block worth retrying', (detail) => {
    expect(isBlockedByYouTube(detail)).toBe(true);
  });

  it('does not retry a video that is simply gone', () => {
    expect(isBlockedByYouTube('ERROR: [youtube] abc: Video unavailable')).toBe(false);
  });
});

describe('buildTranscodeArgs', () => {
  it('re-encodes to mono 24 kbps opus so long meetings fit the 50 MB Storage limit', () => {
    const args = buildTranscodeArgs('/tmp/in.source.opus', OUT);
    expect(args).toEqual(
      expect.arrayContaining(['-ac', '1', '-c:a', 'libopus', '-b:a', '24k', '-vbr', 'constrained']),
    );
    expect(args.indexOf('-i')).toBeLessThan(args.indexOf('/tmp/in.source.opus'));
    expect(args.at(-1)).toBe(OUT);
  });

  it('keeps the YouTube argv byte-identical when no input args are given', () => {
    expect(buildTranscodeArgs('/tmp/in.source.opus', OUT)).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      '/tmp/in.source.opus',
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
      OUT,
    ]);
  });

  it('puts input args before -i and leaves the output side unchanged (THS HLS)', () => {
    const hls =
      'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8';
    const args = buildTranscodeArgs(hls, OUT, buildHlsInputArgs());
    const i = args.indexOf('-i');
    expect(args.slice(0, i)).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-nostdin',
      '-rw_timeout',
      '30000000',
    ]);
    expect(args[i + 1]).toBe(hls);
    expect(args.slice(i + 2)).toEqual(buildTranscodeArgs('x', OUT).slice(6));
  });
});
