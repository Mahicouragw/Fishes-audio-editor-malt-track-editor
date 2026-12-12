import { describe, it, expect } from 'vitest';
import {
  drumKitOptions,
  padsForKitId,
  effectivePadGain,
  velocityFromHit,
  padAriaLabel,
  DEFAULT_PAD_MIX,
  type PadMix,
} from './drumPads';
import { getInstrument } from './instruments';

describe('drum pad layout', () => {
  it('never offers a pad the kit cannot sound', () => {
    // A silent pad is worse than no pad for a blind player: there is no way to
    // tell "this kit has no ride" from "the app is broken".
    for (const kit of drumKitOptions()) {
      const map = getInstrument(kit.id)?.drumMap ?? {};
      const pads = padsForKitId(kit.id);
      expect(pads.length).toBeGreaterThan(0);
      for (const pad of pads) {
        expect(map[pad.midi], `${kit.id} pad ${pad.id} -> midi ${pad.midi}`).toBeDefined();
      }
    }
  });

  it('gives every kit a usable set of pads', () => {
    // The Indian kits do not use General MIDI numbers, so they are mapped from
    // their own maps. An earlier GM-style guess left tabla with zero pads.
    for (const kit of drumKitOptions()) {
      expect(padsForKitId(kit.id).length, kit.id).toBeGreaterThanOrEqual(5);
    }
  });

  it('names Indian strokes the way a player says them', () => {
    // A dholak does not have a "kick" and a "snare"; it has a dagga and a tar.
    const tabla = padsForKitId('tabla').map((p) => p.name);
    expect(tabla).toContain('Ge');
    expect(tabla).toContain('Na');
    expect(tabla).toContain('Tin');
    expect(padsForKitId('dholak').map((p) => p.name)).toContain('Dha');
    // ...and the Western kit keeps Western names.
    expect(padsForKitId('acoustic-kit').map((p) => p.name)).toContain('Kick');
  });

  it('has unique pad ids and shortcuts within a kit', () => {
    for (const kit of drumKitOptions()) {
      const pads = padsForKitId(kit.id);
      expect(new Set(pads.map((p) => p.id)).size, kit.id).toBe(pads.length);
      const keys = pads.map((p) => p.shortcut).filter(Boolean);
      expect(new Set(keys).size, kit.id).toBe(keys.length);
    }
  });

  it('includes the 11 pads asked for in the acoustic kit', () => {
    const names = padsForKitId('acoustic-kit').map((p) => p.name);
    for (const wanted of ['Kick', 'Snare', 'Hat', 'Open Hat', 'Crash', 'Ride', 'Tom 1', 'Tom 2', 'Floor Tom', 'Rim']) {
      expect(names).toContain(wanted);
    }
  });
});

describe('drum pad mixer', () => {
  it('silences a muted pad', () => {
    const mix: Record<string, PadMix> = { kick: { ...DEFAULT_PAD_MIX, muted: true } };
    expect(effectivePadGain('kick', mix)).toBe(0);
  });

  it('solos across the whole kit, not just the pad', () => {
    // If any pad is soloed, every other pad is silent. Soloing per-pad with no
    // kit-wide effect would look like a broken solo button.
    const mix: Record<string, PadMix> = {
      snare: { ...DEFAULT_PAD_MIX, soloed: true },
      kick: { ...DEFAULT_PAD_MIX },
    };
    expect(effectivePadGain('snare', mix)).toBeGreaterThan(0);
    expect(effectivePadGain('kick', mix)).toBe(0);
  });

  it('a muted pad stays silent even when soloed elsewhere', () => {
    const mix: Record<string, PadMix> = {
      snare: { ...DEFAULT_PAD_MIX, soloed: true },
      kick: { ...DEFAULT_PAD_MIX, muted: true, soloed: true },
    };
    expect(effectivePadGain('kick', mix)).toBe(0);
  });

  it('defaults to full volume for a pad with no saved state', () => {
    expect(effectivePadGain('ride', {})).toBe(DEFAULT_PAD_MIX.volume);
  });
});

describe('drum pad feel', () => {
  it('hits harder at the top of the pad than the bottom', () => {
    expect(velocityFromHit(0)).toBeGreaterThan(velocityFromHit(0.5));
    expect(velocityFromHit(0.5)).toBeGreaterThan(velocityFromHit(1));
  });

  it('keeps the softest hit audible', () => {
    // A hit that rounds to silence on a phone speaker reads as a dead pad.
    expect(velocityFromHit(1)).toBeGreaterThanOrEqual(0.3);
  });

  it('clamps coordinates outside the pad', () => {
    expect(velocityFromHit(-5)).toBe(velocityFromHit(0));
    expect(velocityFromHit(99)).toBe(velocityFromHit(1));
  });
});

describe('drum pad accessibility labels', () => {
  it('states the instrument and its volume', () => {
    const pad = padsForKitId('acoustic-kit').find((p) => p.id === 'snare')!;
    const label = padAriaLabel(pad, DEFAULT_PAD_MIX);
    expect(label).toContain('Snare drum');
    expect(label).toContain('80 percent');
  });

  it('says muted, soloed and pan rather than leaving them to a visual', () => {
    // TalkBack users get no colour cues, so state has to be in the name.
    const pad = padsForKitId('acoustic-kit').find((p) => p.id === 'snare')!;
    expect(padAriaLabel(pad, { ...DEFAULT_PAD_MIX, muted: true })).toContain('muted');
    expect(padAriaLabel(pad, { ...DEFAULT_PAD_MIX, soloed: true })).toContain('soloed');
    expect(padAriaLabel(pad, { ...DEFAULT_PAD_MIX, pan: -0.5 })).toContain('50 percent left');
    expect(padAriaLabel(pad, { ...DEFAULT_PAD_MIX, pan: 0.5 })).toContain('50 percent right');
  });

  it('does not mention pan when the pad is centred', () => {
    const pad = padsForKitId('acoustic-kit')[0];
    expect(padAriaLabel(pad, DEFAULT_PAD_MIX)).not.toContain('panned');
  });
});
