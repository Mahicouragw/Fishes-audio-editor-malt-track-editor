import type { AutomationRegion, Track } from '../types';
import { isRegionActive } from './vocalAutomation';

/**
 * Decides, for one track, whether its vocal-automation regions can run on the
 * real-time chain instead of being baked into the clip buffer.
 *
 * The rule that makes this safe: a clip is either ENTIRELY live or ENTIRELY
 * baked. Never a mix. The offline chain interleaves effects with pitch
 * correction, harmony voices, panning and delay (see `processRegionSlice`), so
 * taking just the effects out and running them live would put them on the wrong
 * side of the harmony/pan stages and live playback would no longer match export.
 *
 * So the live chain is used only when a track has nothing but the stages the
 * live chain implements, in a form it can reproduce:
 *
 *   - EQ, de-esser, compressor, stereo widener, reverb: supported.
 *   - Chorus: supported (it needs delay memory only, not pitch tracking).
 *   - Doubler: NOT supported. It is built on a pitch shifter; running that
 *     block-by-block is a different algorithm, and a different algorithm means
 *     a preview that is not a preview of the export.
 *   - Auto-pitch, harmony, pan, delay: NOT supported live, and they must stay
 *     baked because the effects are ordered around them.
 *   - Ranged regions (a start/end inside the clip): NOT supported. Their edges
 *     are a raised-cosine crossfade computed against the whole clip, and they
 *     carry tails past the region end. Reproducing that per block is a separate
 *     piece of work.
 *
 * Anything unsupported simply keeps the existing baked path, so no project
 * loses its sound; it only misses live parameter tweaking.
 */
export function liveChainEligibleRegions(regions: AutomationRegion[] | undefined): AutomationRegion[] {
  const live = (regions ?? []).filter(
    (region) =>
      isRegionActive(region)
      && region.scope === 'whole-track'
      && !region.autoPitch.enabled
      && !region.harmony.enabled
      && !region.pan.enabled
      && !region.delay.enabled
      && !region.effects.doubler.enabled,
  );
  return live;
}

/** True when every audible region on the track can run on the live chain. */
export function trackFullyLive(track: Track): boolean {
  const active = (track.automationRegions ?? []).filter(isRegionActive);
  if (active.length === 0) return false;
  return liveChainEligibleRegions(active).length === active.length;
}
