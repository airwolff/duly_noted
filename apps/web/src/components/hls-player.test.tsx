import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, cleanup } from '@testing-library/react';
import { HlsPlayer } from './hls-player.js';

type ErrorHandler = (
  event: string,
  data: { fatal: boolean; type: string; details: string },
) => void;

const hoisted = vi.hoisted(() => {
  const instances: {
    loadSource: ReturnType<typeof vi.fn>;
    attachMedia: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    startLoad: ReturnType<typeof vi.fn>;
    recoverMediaError: ReturnType<typeof vi.fn>;
    onError?: ErrorHandler;
  }[] = [];
  const isSupported = vi.fn(() => true);
  return { instances, isSupported };
});

vi.mock('hls.js/light', () => {
  class FakeHls {
    static isSupported = hoisted.isSupported;
    static Events = { ERROR: 'hlsError' };
    static ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };
    loadSource = vi.fn();
    attachMedia = vi.fn();
    destroy = vi.fn();
    startLoad = vi.fn();
    recoverMediaError = vi.fn();
    onError?: ErrorHandler;
    constructor() {
      hoisted.instances.push(this);
    }
    on(event: string, fn: ErrorHandler) {
      if (event === 'hlsError') this.onError = fn;
    }
  }
  return { default: FakeHls };
});

const SRC =
  'https://cdn.townhallstreams.com/vod/_definst_/mp4:union_me/2026-11-17_7879809_Select_Board.mp4/playlist.m3u8';
const PAGE = 'https://townhallstreams.com/stream.php?location_id=140&id=77324';

const baseProps = {
  src: SRC,
  pageUrl: PAGE,
  startSeconds: 0,
  cueId: 0,
  autoplay: false,
  transcriptExcerpt: '',
};

let canPlay: CanPlayTypeResult = '';
let readyState = 0;
const play = vi.fn(() => Promise.resolve());

beforeEach(() => {
  hoisted.instances.length = 0;
  hoisted.isSupported.mockReturnValue(true);
  canPlay = '';
  readyState = 0;
  play.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(() => canPlay);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockImplementation(() => readyState);
});

afterEach(() => {
  // Unmount while load() is still stubbed: the player's cleanup calls it.
  cleanup();
  vi.restoreAllMocks();
});

async function attached() {
  await waitFor(() => expect(hoisted.instances).toHaveLength(1));
  return hoisted.instances[0]!;
}

describe('HlsPlayer', () => {
  it('attaches hls.js to the video where HLS is not native', async () => {
    render(<HlsPlayer {...baseProps} />);
    const hls = await attached();
    expect(hls.loadSource).toHaveBeenCalledWith(SRC);
    expect(hls.attachMedia).toHaveBeenCalledWith(screen.getByTestId('hls-video'));
  });

  it('uses the native player (no hls.js) when the browser plays HLS itself', async () => {
    canPlay = 'maybe';
    render(<HlsPlayer {...baseProps} />);
    const video = screen.getByTestId('hls-video') as HTMLVideoElement;
    expect(video.src).toBe(SRC);
    // Give a stray dynamic import a chance to resolve before asserting it never ran.
    await new Promise((r) => setTimeout(r, 0));
    expect(hoisted.instances).toHaveLength(0);
  });

  it('seeks by currentTime on a cue and plays only when the cue asks for autoplay', async () => {
    readyState = 1;
    const { rerender } = render(<HlsPlayer {...baseProps} />);
    await attached();
    const video = screen.getByTestId('hls-video') as HTMLVideoElement;

    rerender(<HlsPlayer {...baseProps} startSeconds={754} cueId={1} autoplay={false} />);
    expect(video.currentTime).toBe(754);
    expect(play).not.toHaveBeenCalled();

    rerender(<HlsPlayer {...baseProps} startSeconds={1200} cueId={2} autoplay />);
    expect(video.currentTime).toBe(1200);
    expect(play).toHaveBeenCalledTimes(1);
    // The same element throughout: cues never remount the player.
    expect(screen.getByTestId('hls-video')).toBe(video);
    expect(hoisted.instances).toHaveLength(1);
  });

  it('waits for loadedmetadata before seeking when the stream is not ready', async () => {
    readyState = 0;
    render(<HlsPlayer {...baseProps} startSeconds={300} cueId={1} autoplay />);
    const video = screen.getByTestId('hls-video') as HTMLVideoElement;
    expect(play).not.toHaveBeenCalled();
    act(() => {
      video.dispatchEvent(new Event('loadedmetadata'));
    });
    expect(video.currentTime).toBe(300);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('shows the dead-stream fallback on a fatal manifest error', async () => {
    render(
      <HlsPlayer
        {...baseProps}
        startSeconds={754}
        cueId={1}
        transcriptExcerpt="Motion to approve the warrant."
      />,
    );
    const hls = await attached();
    act(() => {
      hls.onError!('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    });
    const panel = await screen.findByTestId('hls-fallback');
    expect(panel).toHaveTextContent('Source video no longer available on Town Hall Streams');
    expect(panel).toHaveTextContent('From 12:34');
    expect(panel).toHaveTextContent('Motion to approve the warrant.');
    expect(screen.getByRole('link', { name: /open on town hall streams/i })).toHaveAttribute(
      'href',
      PAGE,
    );
    expect(hls.destroy).toHaveBeenCalled();
  });

  it('recovers from a fatal mid-playback network error instead of giving up', async () => {
    render(<HlsPlayer {...baseProps} />);
    const hls = await attached();
    act(() => {
      hls.onError!('hlsError', { fatal: true, type: 'networkError', details: 'fragLoadError' });
    });
    expect(hls.startLoad).toHaveBeenCalled();
    expect(screen.queryByTestId('hls-fallback')).not.toBeInTheDocument();
  });

  it('ignores a non-fatal manifest error (hls.js is retrying)', async () => {
    render(<HlsPlayer {...baseProps} />);
    const hls = await attached();
    act(() => {
      hls.onError!('hlsError', {
        fatal: false,
        type: 'networkError',
        details: 'manifestLoadError',
      });
    });
    expect(screen.queryByTestId('hls-fallback')).not.toBeInTheDocument();
  });

  it('shows the fallback from a native MediaError before metadata loads', async () => {
    canPlay = 'maybe';
    render(<HlsPlayer {...baseProps} />);
    const video = screen.getByTestId('hls-video') as HTMLVideoElement;
    // jsdom has no MediaError support, so give this element one.
    Object.defineProperty(video, 'error', { configurable: true, value: { code: 4 } });
    act(() => {
      video.dispatchEvent(new Event('error'));
    });
    expect(await screen.findByTestId('hls-fallback')).toBeInTheDocument();
  });

  it('offers the THS link when the browser can play HLS neither way', async () => {
    hoisted.isSupported.mockReturnValue(false);
    render(<HlsPlayer {...baseProps} />);
    const panel = await screen.findByTestId('hls-fallback');
    expect(panel).toHaveTextContent('can’t play the video here');
    expect(screen.getByRole('link', { name: /open on town hall streams/i })).toHaveAttribute(
      'href',
      PAGE,
    );
  });
});
