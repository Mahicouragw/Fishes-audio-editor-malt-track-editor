/**
 * Drum pad layout, per-kit mixer state and pad triggering.
 *
 * The drum kits in `instruments.ts` are MIDI maps: a note number points at a
 * sample path. That is the right shape for a sequencer, and the wrong shape for
 * a person hitting pads, because a GM map has no idea which of its 88 entries a
 * player actually wants under their fingers, nor what to call them.
 *
 * This module adds that missing layer: a hand-picked, named, ordered set of pads
 * per kit, plus per-pad volume, pan, mute and solo. Nothing here invents a
 * sound - every pad is a MIDI note that the kit's own map already resolves to a
 * genuinely recorded sample, so a pad can never play something the kit does not
 * have.
 */

import { getInstrument, isDrumInstrument } from './instruments';

/** One playable pad. */
export interface DrumPad {
  /** Stable id within a kit, e.g. 'kick'. Used for mixer state and a11y keys. */
  id: string;
  /** What the pad is called on screen and by TalkBack. */
  name: string;
  /** MIDI note the kit's map resolves to a real sample. */
  midi: number;
  /**
   * Spoken description for the accessible label, e.g. "Kick drum".
   * Kept separate from `name` so the visual chip can stay short.
   */
  description: string;
  /** Keyboard key that triggers the pad, if any (lower-case). */
  shortcut?: string;
}

/**
 * The 11 pads asked for: kick, snare, closed and open hat, crash, ride, three
 * toms, rimshot and a percussion pad. Standard General MIDI numbers, because
 * every kit map in this app is keyed to GM.
 */
const CORE_PADS: DrumPad[] = [
  { id: 'kick', name: 'Kick', midi: 36, description: 'Kick drum', shortcut: 'q' },
  { id: 'snare', name: 'Snare', midi: 38, description: 'Snare drum', shortcut: 'w' },
  { id: 'rim', name: 'Rim', midi: 37, description: 'Rimshot', shortcut: 'e' },
  { id: 'hihat-closed', name: 'Hat', midi: 42, description: 'Closed hi-hat', shortcut: 'r' },
  { id: 'hihat-open', name: 'Open Hat', midi: 46, description: 'Open hi-hat', shortcut: 't' },
  { id: 'tom-high', name: 'Tom 1', midi: 50, description: 'High tom', shortcut: 'y' },
  { id: 'tom-mid', name: 'Tom 2', midi: 47, description: 'Mid tom', shortcut: 'u' },
  { id: 'tom-floor', name: 'Floor Tom', midi: 43, description: 'Floor tom', shortcut: 'i' },
  { id: 'crash', name: 'Crash', midi: 49, description: 'Crash cymbal', shortcut: 'o' },
  { id: 'ride', name: 'Ride', midi: 51, description: 'Ride cymbal', shortcut: 'p' },
  { id: 'percussion', name: 'Perc', midi: 54, description: 'Percussion', shortcut: '[' },
];

/**
 * Indian kits keep the hand-drum vocabulary instead of forcing a Western
 * backbeat: a dholak player's pads are Ge, Na, Tin and so on, not "kick" and
 * "snare".
 *
 * The MIDI numbers here are taken from each kit's OWN map in `instruments.ts`
 * rather than from General MIDI, because these kits do not follow GM: the tabla
 * lives at 48-59, not at 36-54. Guessing GM numbers left the tabla with zero
 * playable pads and the dholak with one.
 */
const TABLA_PADS: DrumPad[] = [
  { id: 'bayan-ge', name: 'Ge', midi: 48, description: 'Bayan bass stroke (Ge)', shortcut: 'q' },
  { id: 'bayan-ke', name: 'Ke', midi: 49, description: 'Bayan tight stroke (Ke)', shortcut: 'w' },
  { id: 'bayan-ghe', name: 'Ghe', midi: 50, description: 'Bayan resonant stroke (Ghe)', shortcut: 'e' },
  { id: 'dayan-na', name: 'Na', midi: 53, description: 'Dayan treble stroke (Na)', shortcut: 'r' },
  { id: 'dayan-te', name: 'Te', midi: 54, description: 'Dayan closed stroke (Te)', shortcut: 't' },
  { id: 'dayan-tin', name: 'Tin', midi: 55, description: 'Dayan ringing stroke (Tin)', shortcut: 'y' },
  { id: 'dayan-ta', name: 'Ta', midi: 56, description: 'Dayan rim stroke (Ta)', shortcut: 'u' },
  { id: 'dayan-tun', name: 'Tun', midi: 57, description: 'Dayan tuned stroke (Tun)', shortcut: 'i' },
];

/** Dholak: bass hand on the dagga, treble hand on the tar. */
const DHOLAK_PADS: DrumPad[] = [
  { id: 'dha', name: 'Dha', midi: 48, description: 'Open bass stroke (Dha)', shortcut: 'q' },
  { id: 'ge', name: 'Ge', midi: 49, description: 'Muted bass stroke (Ge)', shortcut: 'w' },
  { id: 'dhin', name: 'Dhin', midi: 50, description: 'Ringing bass stroke (Dhin)', shortcut: 'e' },
  { id: 'na', name: 'Na', midi: 53, description: 'Open treble stroke (Na)', shortcut: 'r' },
  { id: 'te', name: 'Te', midi: 54, description: 'Closed treble stroke (Te)', shortcut: 't' },
  { id: 'tin', name: 'Tin', midi: 55, description: 'Ringing treble stroke (Tin)', shortcut: 'y' },
  { id: 'ta', name: 'Ta', midi: 56, description: 'Rim treble stroke (Ta)', shortcut: 'u' },
];

/** Dhol and tavil: a bass head and a stick head, both at the low end. */
const DOUBLE_HEADED_PADS: DrumPad[] = [
  { id: 'bass-open', name: 'Bass', midi: 36, description: 'Open bass head', shortcut: 'q' },
  { id: 'bass-closed', name: 'Mute', midi: 37, description: 'Muted bass head', shortcut: 'w' },
  { id: 'bass-deep', name: 'Deep', midi: 38, description: 'Deep bass head', shortcut: 'e' },
  { id: 'stick-1', name: 'Stick 1', midi: 40, description: 'Stick head, high', shortcut: 'r' },
  { id: 'stick-2', name: 'Stick 2', midi: 41, description: 'Stick head, mid', shortcut: 't' },
  { id: 'stick-3', name: 'Stick 3', midi: 42, description: 'Stick head, low', shortcut: 'y' },
  { id: 'stick-4', name: 'Stick 4', midi: 43, description: 'Stick head, deepest', shortcut: 'u' },
];

/**
 * The orchestral/folk percussion kit is not a drum kit at all: it holds a clap,
 * a tambourine, a cowbell, a djembe, three congas, a cabasa, a maraca, a guiro,
 * a woodblock and a triangle. It needs its own names, taken from the samples it
 * actually maps, or a player gets one anonymous "Perc" pad.
 */
const PERCUSSION_PADS: DrumPad[] = [
  { id: 'clap', name: 'Clap', midi: 39, description: 'Hand clap', shortcut: 'q' },
  { id: 'tambourine', name: 'Tamb', midi: 54, description: 'Tambourine', shortcut: 'w' },
  { id: 'cowbell', name: 'Cowbell', midi: 56, description: 'Cowbell', shortcut: 'e' },
  { id: 'djembe', name: 'Djembe', midi: 60, description: 'Djembe', shortcut: 'r' },
  { id: 'conga-h', name: 'Conga H', midi: 62, description: 'High conga', shortcut: 't' },
  { id: 'conga-m', name: 'Conga M', midi: 63, description: 'Mid conga', shortcut: 'y' },
  { id: 'conga-l', name: 'Conga L', midi: 64, description: 'Low conga', shortcut: 'u' },
  { id: 'cabasa', name: 'Cabasa', midi: 69, description: 'Cabasa', shortcut: 'i' },
  { id: 'maraca', name: 'Maraca', midi: 70, description: 'Maraca', shortcut: 'o' },
  { id: 'guiro', name: 'Guiro', midi: 73, description: 'Guiro', shortcut: 'p' },
  { id: 'woodblock', name: 'Block', midi: 76, description: 'Woodblock', shortcut: '[' },
  { id: 'triangle', name: 'Triangle', midi: 81, description: 'Triangle', shortcut: ']' },
];

/** Dappu: one hand head and one stick head, like the real Telugu frame drum. */
const DAPPU_PADS: DrumPad[] = [
  { id: 'hand-open', name: 'Hand', midi: 36, description: 'Open hand tone', shortcut: 'q' },
  { id: 'hand-deep', name: 'Deep', midi: 37, description: 'Deep bass head', shortcut: 'w' },
  { id: 'hand-mute', name: 'Mute', midi: 38, description: 'Muted palm stroke', shortcut: 'e' },
  { id: 'stick-1', name: 'Stick 1', midi: 40, description: 'Stick head, high', shortcut: 'r' },
  { id: 'stick-2', name: 'Stick 2', midi: 41, description: 'Stick head, mid', shortcut: 't' },
  { id: 'stick-3', name: 'Stick 3', midi: 42, description: 'Stick head, low', shortcut: 'y' },
  { id: 'stick-4', name: 'Stick 4', midi: 43, description: 'Stick head, deepest', shortcut: 'u' },
  { id: 'rim', name: 'Rim', midi: 45, description: 'Stick on the rim', shortcut: 'i' },
  { id: 'frame', name: 'Frame', midi: 54, description: 'Frame-drum jingle', shortcut: 'o' },
];

/** Latin percussion: congas, cowbell, guiro, maraca, cabasa and friends. */
const LATIN_PADS: DrumPad[] = [
  { id: 'clap', name: 'Clap', midi: 39, description: 'Hand clap', shortcut: 'q' },
  { id: 'tambourine', name: 'Tamb', midi: 54, description: 'Tambourine', shortcut: 'w' },
  { id: 'cowbell', name: 'Cowbell', midi: 56, description: 'Cowbell', shortcut: 'e' },
  { id: 'conga-h', name: 'Conga H', midi: 62, description: 'High conga', shortcut: 'r' },
  { id: 'conga-m', name: 'Conga M', midi: 63, description: 'Mid conga', shortcut: 't' },
  { id: 'conga-l', name: 'Conga L', midi: 64, description: 'Low conga', shortcut: 'y' },
  { id: 'cabasa', name: 'Cabasa', midi: 69, description: 'Cabasa', shortcut: 'u' },
  { id: 'maraca', name: 'Maraca', midi: 70, description: 'Maraca', shortcut: 'i' },
  { id: 'guiro', name: 'Guiro', midi: 73, description: 'Guiro', shortcut: 'o' },
  { id: 'woodblock', name: 'Block', midi: 76, description: 'Woodblock', shortcut: 'p' },
  { id: 'triangle', name: 'Triangle', midi: 81, description: 'Triangle', shortcut: '[' },
];

/** Manjira / Chimta: small metal hand cymbals and the rattling tongued chimta. */
const MANJIRA_PADS: DrumPad[] = [
  { id: 'ring-closed', name: 'Ring', midi: 36, description: 'Manjira closed ring', shortcut: 'q' },
  { id: 'ring-open', name: 'Open', midi: 37, description: 'Manjira open ring', shortcut: 'w' },
  { id: 'splash-1', name: 'Splash', midi: 38, description: 'Manjira splash', shortcut: 'e' },
  { id: 'splash-2', name: 'Bright', midi: 39, description: 'Manjira bright splash', shortcut: 'r' },
  { id: 'chimta', name: 'Chimta', midi: 40, description: 'Chimta jingle', shortcut: 't' },
  { id: 'bell', name: 'Bell', midi: 41, description: 'Chimta bell', shortcut: 'y' },
  { id: 'crash', name: 'Crash', midi: 42, description: 'Manjira crash', shortcut: 'u' },
  { id: 'ride-bell', name: 'Ride Bell', midi: 43, description: 'Ride bell', shortcut: 'i' },
];

/** Which pad set a kit uses, decided by the kit's own instrument id. */
function padsForKit(kitId: string): DrumPad[] {
  switch (kitId) {
    case 'tabla':
      return TABLA_PADS;
    case 'dholak':
      return DHOLAK_PADS;
    case 'dhol':
    case 'tavil':
      return DOUBLE_HEADED_PADS;
    case 'percussion':
      return PERCUSSION_PADS;
    case 'dappu':
      return DAPPU_PADS;
    case 'latin':
      return LATIN_PADS;
    case 'manjira':
      return MANJIRA_PADS;
    default:
      return CORE_PADS;
  }
}

/**
 * Kits offered as drum kits, in a deliberate order: the acoustic kit first
 * because it suits most songs, then the rest by family.
 */
const DRUM_KIT_IDS = [
  'acoustic-kit',
  'jazz-kit',
  'electronic-kit',
  'dj-kit',
  'house-kit',
  'tabla',
  'dholak',
  'dhol',
  'tavil',
  'dappu',
  'manjira',
  'latin',
  'percussion',
] as const;

/**
 * Every kit that can be played with pads: percussive instruments only.
 *
 * A melodic instrument cannot be a drum kit, and offering one would produce
 * pads that all play the same note at different pitches.
 */
export function drumKitOptions(): Array<{ id: string; name: string }> {
  const out: Array<{ id: string; name: string }> = [];
  for (const id of DRUM_KIT_IDS) {
    const kit = getInstrument(id);
    // A kit id that no longer exists must drop out rather than render a blank
    // option the player cannot use.
    if (kit && isDrumInstrument(kit.id)) out.push({ id: kit.id, name: kit.name });
  }
  return out;
}

/**
 * Pads for a kit, filtered to the ones the kit can actually sound.
 *
 * A kit that has no ride cymbal must not show a dead pad: a pad that makes no
 * sound is worse than no pad, because a blind player has no way to tell the
 * difference between a silent pad and a broken app.
 */
export function padsForKitId(kitId: string): DrumPad[] {
  const kit = getInstrument(kitId);
  if (!kit) return [];
  const map = kit.drumMap;
  if (!map) return [];
  return padsForKit(kitId).filter((pad) => map[pad.midi] !== undefined);
}

/** Mixer state for one pad. */
export interface PadMix {
  /** 0-1 linear. */
  volume: number;
  /** -1 (hard left) to 1 (hard right). */
  pan: number;
  muted: boolean;
  soloed: boolean;
}

export const DEFAULT_PAD_MIX: PadMix = { volume: 0.8, pan: 0, muted: false, soloed: false };

/**
 * Final gain for a pad, honouring mute and solo across the whole kit.
 *
 * Solo is a kit-wide mode, not a per-pad flag with no meaning: if ANY pad is
 * soloed, every un-soloed pad is silent. That is what a player expects from a
 * solo button, and doing it per-pad silently would make solo appear broken.
 */
export function effectivePadGain(padId: string, mix: Record<string, PadMix>): number {
  const state = mix[padId] ?? DEFAULT_PAD_MIX;
  if (state.muted) return 0;
  const anySolo = Object.values(mix).some((m) => m.soloed);
  if (anySolo && !state.soloed) return 0;
  return Math.max(0, Math.min(1, state.volume));
}

/**
 * Velocity for a pad hit, from where on the pad it was struck.
 *
 * Upper half is a normal hit, lower half is softer - the same convention as
 * every drum app, and the only one that works on a screen with no pressure
 * sensor. A fixed velocity would make every hit identical, which is what makes
 * a drum pad sound like a machine.
 */
export function velocityFromHit(normalizedY: number): number {
  const y = Math.max(0, Math.min(1, normalizedY));
  // Top of the pad (y=0) is hardest, bottom is softest, floored at 0.35 so a
  // soft hit is still audible on a phone speaker.
  return 0.35 + (1 - y) * 0.65;
}

/** Accessible label for a pad button. */
export function padAriaLabel(pad: DrumPad, mix: PadMix | undefined): string {
  const m = mix ?? DEFAULT_PAD_MIX;
  const parts = [`${pad.description}`];
  parts.push(`volume ${Math.round(m.volume * 100)} percent`);
  if (m.muted) parts.push('muted');
  else if (m.soloed) parts.push('soloed');
  if (Math.abs(m.pan) > 0.01) {
    parts.push(m.pan < 0 ? `panned ${Math.round(-m.pan * 100)} percent left` : `panned ${Math.round(m.pan * 100)} percent right`);
  }
  return parts.join(', ');
}
