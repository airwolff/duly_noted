'use client';
// client: <video> element + hls.js attach; seeks by currentTime and drives the dead-stream fallback.

import { useEffect, useRef, useState } from 'react';
import { isUnavailableHlsError, isUnavailableNativeError } from '@/lib/hls-error.js';
import { formatTimestamp } from '@/lib/format-duration.js';

interface HlsPlayerProps {
  /** Master playlist (`meetings.ths_hls_url`). */
  src: string;
  /** THS stream page (`meetings.ths_page_url`), for the fallback link. */
  pageUrl: string;
  startSeconds: number;
  /** Bumped by MeetingPlayer on every cue; 0 means nothing is cued yet. */
  cueId: number;
  /** Start playing after seeking. Only for click-initiated cues. */
  autoplay: boolean;
  transcriptExcerpt: string;
  className?: string;
}

type PlayerState = 'ok' | 'unavailable' | 'unsupported';

const HLS_MIME = 'application/vnd.apple.mpegurl';

/**
 * One persistent `<video>` for a Town Hall Streams meeting (apps/web/CLAUDE.md
 * §5). Browsers with native HLS (Safari, recent desktop Chrome) play it
 * directly; elsewhere hls.js is loaded with a dynamic
 * import, so YouTube pages never fetch it. Agenda cues seek by `currentTime`
 * instead of remounting: HLS has no `?start=` parameter, and a remount would
 * re-fetch the manifest and rebuffer on every jump.
 */
export function HlsPlayer({
  src,
  pageUrl,
  startSeconds,
  cueId,
  autoplay,
  transcriptExcerpt,
  className = 'mt-3 aspect-video w-full',
}: HlsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [state, setState] = useState<PlayerState>('ok');

  // Attach the stream once per source.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;

    if (video.canPlayType(HLS_MIME) !== '') {
      const onError = () => {
        if (isUnavailableNativeError(video.error?.code, video.readyState)) {
          setState('unavailable');
        }
      };
      video.addEventListener('error', onError);
      video.src = src;
      destroy = () => {
        video.removeEventListener('error', onError);
        video.removeAttribute('src');
        video.load();
      };
    } else {
      void import('hls.js/light').then(({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) {
          setState('unsupported');
          return;
        }
        const hls = new Hls();
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (isUnavailableHlsError(data)) {
            setState('unavailable');
            hls.destroy();
          } else if (data.fatal) {
            // hls.js's documented recovery: reload on network trouble, reset
            // the decoder on media trouble, give up otherwise.
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
            else hls.destroy();
          }
        });
        hls.loadSource(src);
        hls.attachMedia(video);
        destroy = () => hls.destroy();
      });
    }

    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [src]);

  // Seek on every cue. Waits for metadata when the stream isn't ready yet.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || cueId === 0) return;
    const seek = () => {
      video.currentTime = startSeconds;
      if (autoplay) {
        // A rejected play() (autoplay policy) just leaves the video paused at the cue.
        video.play()?.catch(() => undefined);
      }
    };
    if (video.readyState >= 1) {
      seek();
      return;
    }
    video.addEventListener('loadedmetadata', seek, { once: true });
    return () => video.removeEventListener('loadedmetadata', seek);
    // Keyed on cueId alone: startSeconds and autoplay always change with it,
    // and re-running on them separately would seek twice.
  }, [cueId]);

  if (state !== 'ok') {
    return (
      <div
        role="alert"
        data-testid="hls-fallback"
        className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm"
      >
        <p className="font-medium">
          {state === 'unavailable'
            ? 'Source video no longer available on Town Hall Streams'
            : 'This browser can’t play the video here'}
        </p>
        {cueId > 0 && <p className="mt-1 text-slate-600">From {formatTimestamp(startSeconds)}</p>}
        {transcriptExcerpt && (
          <pre className="mt-2 whitespace-pre-wrap text-slate-800">{transcriptExcerpt}</pre>
        )}
        <a
          href={pageUrl}
          className="mt-2 inline-block text-blue-700 hover:underline"
          rel="noreferrer"
        >
          Open on Town Hall Streams
        </a>
      </div>
    );
  }

  return (
    <div className={`${className} overflow-hidden rounded-md bg-black`}>
      <video
        ref={videoRef}
        data-testid="hls-video"
        controls
        playsInline
        preload="metadata"
        className="h-full w-full"
      />
    </div>
  );
}
