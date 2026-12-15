/**
 * Explicit, durable sample downloads for styles and instruments.
 *
 * A style's samples used to be fetched one by one the first time it played —
 * slow on a weak network, and the first bar arrived late or not at all ("sample
 * unavailable", the error with the Dismiss button). A player can now press
 * Download ONCE per style (or per instrument) and every sample that style can
 * possibly ask for lands in the app's Cache API storage. From then on the
 * style plays locally — offline, after closing and reopening, with nothing
 * left to fetch. Drum kits, tabla, tanpura, guitars, strings: the same button
 * covers all of them.
 *
 * The cache key is the sample URL — exactly the key `instrumentEngine` reads
 * on play — so a download and a normal play hit the same store in both
 * directions: playing while online fills the cache, and a download makes the
 * first play instant.
 */
import { STYLE_VOICES, DEFAULT_VOICE, type StyleVoice } from './accompanimentEngine';
import { SECTIONS, getPattern, type Section } from './arranger';
import { getInstrumentSampleUrls, SAMPLE_CACHE_NAME } from './instruments';

/** Kit parts every style can hit regardless of palette (the `drums:` mapping). */
const CORE_DRUM_INSTRUMENTS = ['kick', 'snare', 'hihat', 'cymbals', 'acoustic-kit'] as const;

/** Pattern part -> the instrument that plays it when the style names no palette entry. */
const PART_DEFAULTS: Record<string, string[]> = {
  tabla: ['tabla'],
  tanpura: ['tanpura'],
  bells: ['tubular-bells'],
  sleighBells: ['sleigh-bells'],
  shaker: ['shaker'],
};

function mergedVoice(styleId: string): StyleVoice {
  return { ...DEFAULT_VOICE, ...(STYLE_VOICES[styleId] ?? {}) };
}

/**
 * Every instrument a style's patterns can play, from its palette and its parts.
 * A part that never appears in any section pulls nothing in, so one style's
 * download never carries another style's orchestra.
 */
export function styleInstrumentIds(styleId: string): string[] {
  const voice = mergedVoice(styleId);
  const ids = new Set<string>();

  const addPart = (part: string | undefined) => {
    if (!part) return;
    if (part === 'drums') {
      for (const d of CORE_DRUM_INSTRUMENTS) ids.add(d);
      ids.add(voice.drums);
      return;
    }
    if (part === 'piano') ids.add(voice.piano);
    else if (part === 'guitar') ids.add(voice.guitar);
    else if (part === 'bass') ids.add(voice.bass);
    else if (part === 'strings') ids.add(voice.strings);
    else if (part === 'brass') ids.add(voice.brass ?? 'brass-section');
    else if (part === 'lead') ids.add(voice.lead ?? 'solo-violin');
    else for (const id of PART_DEFAULTS[part] ?? []) ids.add(id);
  };

  let sawAnyStep = false;
  for (const section of SECTIONS) {
    const pattern = getPattern(styleId, section.id);
    for (const step of pattern) {
      if (step.drums?.length) {
        sawAnyStep = true;
        addPart('drums');
      }
      for (const part of [
        step.tabla ? 'tabla' : undefined,
        step.tanpura ? 'tanpura' : undefined,
        step.bass !== undefined ? 'bass' : undefined,
        step.guitar?.length ? 'guitar' : undefined,
        step.piano?.length ? 'piano' : undefined,
        step.strings?.length ? 'strings' : undefined,
        step.brass?.length ? 'brass' : undefined,
        step.bells?.length ? 'bells' : undefined,
        step.sleighBells ? 'sleighBells' : undefined,
        step.shaker ? 'shaker' : undefined,
        step.lead?.length ? 'lead' : undefined,
      ]) {
        if (part) {
          sawAnyStep = true;
          addPart(part);
        }
      }
    }
  }
  // An unknown/empty style: fall back to its whole palette so the download is
  // never silently empty.
  if (!sawAnyStep) {
    addPart('drums');
    addPart('piano');
    addPart('guitar');
    addPart('bass');
    addPart('strings');
  }
  return [...ids];
}

/** Every sample URL a style can ask for, in one list, for downloading. */
export function styleSampleUrls(styleId: string): string[] {
  const urls = new Set<string>();
  for (const instId of styleInstrumentIds(styleId)) {
    for (const url of getInstrumentSampleUrls(instId, true)) urls.add(url);
  }
  return [...urls];
}

export interface DownloadProgress {
  done: number;
  total: number;
  bytes: number;
}

export interface DownloadReport {
  total: number;
  /** Already in local storage before this run. */
  cached: number;
  /** Fetched and stored by this run. */
  downloaded: number;
  failed: number;
  bytes: number;
  failures: string[];
}

export interface DownloadOptions {
  onProgress?: (progress: DownloadProgress) => void;
  fetchFn?: typeof fetch;
  concurrency?: number;
  /** Test seam; defaults to the browser Cache API. */
  cacheStorage?: CacheStorage | null;
}

async function openSampleCache(storage: DownloadOptions['cacheStorage']): Promise<Cache | null> {
  const src = storage !== undefined ? storage : typeof caches !== 'undefined' ? caches : null;
  if (!src) return null;
  try {
    return await src.open(SAMPLE_CACHE_NAME);
  } catch {
    return null;
  }
}

/**
 * Fetches every URL into the sample cache, reporting progress. Individual
 * failures never abort the run — one missing file must not throw away the
 * other hundred — they are counted and returned so the UI can offer a retry.
 */
export async function prefetchSampleUrls(
  urls: string[],
  options: DownloadOptions = {},
): Promise<DownloadReport> {
  const fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));
  const cache = await openSampleCache(options.cacheStorage);
  const report: DownloadReport = { total: urls.length, cached: 0, downloaded: 0, failed: 0, bytes: 0, failures: [] };
  let done = 0;
  const progress = () => options.onProgress?.({ done, total: urls.length, bytes: report.bytes });

  const queue = [...urls];
  const concurrency = Math.max(1, options.concurrency ?? 6);
  progress();

  const worker = async () => {
    for (;;) {
      const url = queue.shift();
      if (url === undefined) return;
      try {
        if (cache && (await cache.match(url))) {
          report.cached += 1;
          done += 1;
          progress();
          continue;
        }
        const response = await fetchFn(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bytes = await response.arrayBuffer();
        if (!bytes || bytes.byteLength === 0) throw new Error('empty payload');
        report.bytes += bytes.byteLength;
        if (cache) {
          const contentType =
            response.headers?.get?.('content-type') ||
            (url.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg');
          await cache.put(
            url,
            new Response(bytes.slice(0), { status: 200, headers: { 'Content-Type': contentType } }),
          );
        }
        report.downloaded += 1;
      } catch {
        report.failed += 1;
        report.failures.push(url);
      }
      done += 1;
      progress();
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length || 1) }, worker));
  return report;
}

/** True when every sample the style needs is already in local storage. */
export async function isStyleDownloaded(
  styleId: string,
  options: Pick<DownloadOptions, 'cacheStorage'> = {},
): Promise<boolean> {
  const cache = await openSampleCache(options.cacheStorage);
  if (!cache) return false;
  const urls = styleSampleUrls(styleId);
  if (urls.length === 0) return false;
  for (const url of urls) {
    if (!(await cache.match(url))) return false;
  }
  return true;
}

/** Downloads every sample a style needs. Safe to press twice — cached items are skipped. */
export function downloadStyleSamples(
  styleId: string,
  options: DownloadOptions = {},
): Promise<DownloadReport> {
  return prefetchSampleUrls(styleSampleUrls(styleId), options);
}

/** Downloads every sample one instrument needs (its full recorded range). */
export function downloadInstrumentSamples(
  instrumentId: string,
  options: DownloadOptions = {},
): Promise<DownloadReport> {
  return prefetchSampleUrls(getInstrumentSampleUrls(instrumentId, true), options);
}

/** True when every sample one instrument needs is already in local storage. */
export async function isInstrumentDownloaded(
  instrumentId: string,
  options: Pick<DownloadOptions, 'cacheStorage'> = {},
): Promise<boolean> {
  const cache = await openSampleCache(options.cacheStorage);
  if (!cache) return false;
  const urls = getInstrumentSampleUrls(instrumentId, true);
  if (urls.length === 0) return false;
  for (const url of urls) {
    if (!(await cache.match(url))) return false;
  }
  return true;
}
