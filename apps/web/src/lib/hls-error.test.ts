import { describe, it, expect } from 'vitest';
import { isUnavailableHlsError, isUnavailableNativeError } from './hls-error.js';

describe('isUnavailableHlsError', () => {
  it.each(['manifestLoadError', 'manifestLoadTimeOut', 'manifestParsingError'])(
    'is true for a fatal %s',
    (details) => {
      expect(isUnavailableHlsError({ fatal: true, details })).toBe(true);
    },
  );

  it('is false when the same manifest error is not fatal (hls.js is retrying)', () => {
    expect(isUnavailableHlsError({ fatal: false, details: 'manifestLoadError' })).toBe(false);
  });

  it.each(['fragLoadError', 'bufferStalledError', 'levelLoadTimeOut'])(
    'is false for a fatal %s mid-playback (recoverable, not a missing recording)',
    (details) => {
      expect(isUnavailableHlsError({ fatal: true, details })).toBe(false);
    },
  );
});

describe('isUnavailableNativeError', () => {
  it.each([2, 4])('is true for MediaError %i before metadata loads', (code) => {
    expect(isUnavailableNativeError(code, 0)).toBe(true);
  });

  it('is false once metadata has loaded (a mid-playback hiccup)', () => {
    expect(isUnavailableNativeError(2, 1)).toBe(false);
  });

  it.each([1, 3])('is false for MediaError %i (aborted, decode)', (code) => {
    expect(isUnavailableNativeError(code, 0)).toBe(false);
  });

  it('is false with no error', () => {
    expect(isUnavailableNativeError(undefined, 0)).toBe(false);
  });
});
