import { describe, expect, it, vi } from 'vitest';
import { fetchThsText, type ThsFetch } from './fetch.js';

describe('fetchThsText', () => {
  it('sends the generic User-Agent and a timeout signal, and returns status and body', async () => {
    const fetchImpl = vi.fn<ThsFetch>(async () => ({
      status: 200,
      text: async () => '#EXTM3U',
    }));
    const result = await fetchThsText('https://townhallstreams.com/town.php?id=140', fetchImpl);
    expect(result).toEqual({ status: 200, text: '#EXTM3U' });
    const init = fetchImpl.mock.calls[0]![1];
    expect(init.headers).toEqual({ 'User-Agent': 'Mozilla/5.0 (compatible)' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns a 404 instead of throwing, so callers can treat it as "not recorded yet"', async () => {
    const fetchImpl: ThsFetch = async () => ({ status: 404, text: async () => 'Not Found' });
    await expect(fetchThsText('https://cdn.townhallstreams.com/x', fetchImpl)).resolves.toEqual({
      status: 404,
      text: 'Not Found',
    });
  });
});
