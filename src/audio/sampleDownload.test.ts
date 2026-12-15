import { describe, expect, it } from 'vitest';
import {
  downloadStyleSamples,
  isStyleDownloaded,
  prefetchSampleUrls,
  styleInstrumentIds,
  styleSampleUrls,
} from './sampleDownload';

/**
 * The offline download the player asked for: select a style, press Download,
 * and every sample that style needs is in the app's local storage — close,
 * reopen, offline, it plays. These tests run against an in-memory Cache API
 * stand-in because the whole point is what ends up IN that store.
 */

function fakeCacheStorage() {
  const stores = new Map<string, Map<string, Response>>();
  const storage = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        match: async (url: string) => store.get(url) ?? undefined,
        put: async (url: string, res: Response) => {
          store.set(url, res);
        },
      } as unknown as Cache;
    },
  } as unknown as CacheStorage;
  const countKeys = () => [...stores.values()].reduce((n, s) => n + s.size, 0);
  return { storage, countKeys };
}

function okFetch(calls: string[]): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    return new Response(new Uint8Array([1, 2, 3, 4]).buffer, {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    });
  }) as typeof fetch;
}

describe('style sample downloads', () => {
  it('collects exactly the instruments a style plays — palette plus its own parts', () => {
    const star = styleInstrumentIds('telugu-christmas-star');
    // The celebration band's palette
    expect(star).toContain('bright-piano');
    expect(star).toContain('clean-electric-guitar');
    expect(star).toContain('pick-bass');
    expect(star).toContain('warm-strings');
    // Its drum parts
    for (const d of ['kick', 'snare', 'hihat', 'cymbals', 'acoustic-kit']) expect(star).toContain(d);
    // Its pattern uses bells, sleigh bells and shaker
    expect(star).toContain('tubular-bells');
    expect(star).toContain('sleigh-bells');
    expect(star).toContain('shaker');
    // A style with tabla in its patterns must carry the tabla samples
    const tablaStyle = styleInstrumentIds('telugu-christmas-sandadi');
    expect(tablaStyle).toContain('dholak'); // its palette drum voice
  });

  it('styleSampleUrls lists every file once, kit files included', () => {
    const urls = styleSampleUrls('christmas-lights');
    expect(urls.length).toBeGreaterThan(20);
    expect(new Set(urls).size).toBe(urls.length);
    // The vendored drum files travel with the download too.
    expect(urls.some((u) => u.includes('./audio/samples/oramics/'))).toBe(true);
  });

  it('downloads a style once and then serves it from local storage without fetching again', async () => {
    const { storage, countKeys } = fakeCacheStorage();
    const calls: string[] = [];
    const fetchFn = okFetch(calls);

    expect(await isStyleDownloaded('christmas-lights', { cacheStorage: storage })).toBe(false);

    const first = await downloadStyleSamples('christmas-lights', { cacheStorage: storage, fetchFn });
    expect(first.total).toBeGreaterThan(20);
    expect(first.downloaded).toBe(first.total);
    expect(first.failed).toBe(0);
    expect(first.bytes).toBeGreaterThan(0);
    expect(countKeys()).toBe(first.total);

    // Second run: everything is cached — not one network call.
    const callsAfterFirst = calls.length;
    const second = await downloadStyleSamples('christmas-lights', { cacheStorage: storage, fetchFn });
    expect(second.cached).toBe(second.total);
    expect(second.downloaded).toBe(0);
    expect(calls.length).toBe(callsAfterFirst);

    expect(await isStyleDownloaded('christmas-lights', { cacheStorage: storage })).toBe(true);
  });

  it('reports progress that only moves forward', async () => {
    const { storage } = fakeCacheStorage();
    const seen: number[] = [];
    await downloadStyleSamples('christmas-lights', {
      cacheStorage: storage,
      fetchFn: okFetch([]),
      onProgress: (p) => seen.push(p.done),
    });
    expect(seen.length).toBeGreaterThan(2);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    // The run ends with every sample counted.
    expect(seen[seen.length - 1]).toBe(Math.max(...seen));
    expect(seen[seen.length - 1]).toBeGreaterThan(20);
  });

  it('one missing file never sinks the rest of the download', async () => {
    const { storage } = fakeCacheStorage();
    let n = 0;
    const fetchFn = (async (input: RequestInfo | URL) => {
      n += 1;
      if (n === 2) return new Response('', { status: 404 });
      return new Response(new Uint8Array([7]).buffer, { status: 200 });
    }) as typeof fetch;
    const report = await prefetchSampleUrls(['a', 'b', 'c', 'd', 'e'], { cacheStorage: storage, fetchFn });
    expect(report.downloaded).toBe(4);
    expect(report.failed).toBe(1);
    expect(report.failures).toEqual(['b']);
    // And a retry after the file comes back finishes the job.
    const retry = await prefetchSampleUrls(['a', 'b', 'c', 'd', 'e'], {
      cacheStorage: storage,
      fetchFn: okFetch([]),
    });
    expect(retry.cached).toBe(4);
    expect(retry.downloaded).toBe(1);
    expect(retry.failed).toBe(0);
  });
});
