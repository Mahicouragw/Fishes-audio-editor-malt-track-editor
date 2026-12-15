import { describe, expect, it } from 'vitest';
import { getInstrument, resolveInstrumentSample, ALL_INSTRUMENTS } from './instruments';

const NEW = ['dhol', 'tavil', 'manjira', 'ektara', 'banjo'];

describe('folk & cinema instruments', () => {
  it('are all registered and selectable', () => {
    for (const id of NEW) {
      const inst = getInstrument(id);
      expect(inst, `${id} is missing`).toBeTruthy();
      expect(inst!.description.length).toBeGreaterThan(20);
      expect(inst!.licensedSource.length).toBeGreaterThan(20);
    }
    // 89 before the mandolin was removed: it pointed at a soundfont set that
    // does not exist in any of the three banks, so it could never sound.
    expect(ALL_INSTRUMENTS.length).toBeGreaterThanOrEqual(88);
  });

  it('states what each is built from, without claiming to be a field recording', () => {
    // The rule the repo already follows for the dholak: a hybrid voicing must
    // say so. Each of these must name a source AND avoid implying it is real.
    for (const id of ['dhol', 'tavil', 'manjira', 'ektara']) {
      const inst = getInstrument(id)!;
      expect(inst.licensedSource).toMatch(/Philharmonia|Pearl|AVL|Tanpura/);
      expect(inst.description.length).toBeGreaterThan(30);
      // These four are built from other recordings, so they must not present
      // themselves as an authentic recording of the named instrument.
      // The honest form is "this is a hybrid, not a field recording", so the
      // check is for a claim of authenticity, not for the phrase appearing.
      expect(inst.licensedSource.toLowerCase()).toMatch(/not a .*field recording|hybrid voicing|not an ektara field recording/);
    }
    // Banjo is a real sampled instrument in a soundfont, and it says exactly
    // that rather than hiding it.
    expect(getInstrument('banjo')!.licensedSource).toMatch(/soundfont/i);
  });

  it('resolves a playable sample for every key in its range', () => {
    for (const id of NEW) {
      const inst = getInstrument(id)!;
      const from = inst.minMidi ?? 36;
      const to = inst.maxMidi ?? 84;
      for (let midi = from; midi <= to; midi += 1) {
        const resolved = resolveInstrumentSample(id, midi);
        expect(resolved, `${id} has no sample at MIDI ${midi}`).toBeTruthy();
        expect(resolved!.url).toMatch(/^(https:\/\/|\.\/audio\/samples\/)/);
      }
    }
  });

  it('never points a drum map at a missing file', () => {
    // A typo in a path is silent until the key is pressed, so every map value
    // must be a well-formed path to a real collection.
    for (const id of ['dhol', 'tavil', 'manjira']) {
      const inst = getInstrument(id)!;
      expect(inst.drumMap).toBeTruthy();
      const paths = Object.values(inst.drumMap!);
      expect(paths.length).toBeGreaterThanOrEqual(12);
      for (const p of paths) {
        expect(p, `${id} has a malformed path`).toMatch(
          /^(ORCHESTRA\/|DRUMS\/|DM\/|https:\/\/|\.\/audio\/samples\/)/,
        );
        expect(p).not.toMatch(/avi-drumkits/); // the typo that slipped in once
      }
    }
  });

  it('only references sample files that are known to exist', () => {
    // A wrong path is silent until the key is pressed, and nothing fails.
    // This caught four invented "djembe__0N" takes: the upstream djembe folder
    // holds exactly ONE undamped hit. The allow-list below is every file these
    // instruments may use, each one confirmed present upstream.
    const VERIFIED = new Set([
      'ORCHESTRA/percussion/samples/djembe/djembe__05_forte_undamped.mp3',
      'DRUMS/pearl-master-studio/samples/kick-01.wav',
      'DRUMS/pearl-master-studio/samples/tom-01.wav',
      'DRUMS/pearl-master-studio/samples/tom-02.wav',
      'DRUMS/pearl-master-studio/samples/tom-03.wav',
      'DRUMS/pearl-master-studio/samples/snare-03.wav',
      'DRUMS/pearl-master-studio/samples/hihat-closed.wav',
      'DRUMS/pearl-master-studio/samples/hihat-open.wav',
      'DRUMS/pearl-master-studio/samples/splash-01.wav',
      'DRUMS/pearl-master-studio/samples/splash-02.wav',
      'DRUMS/pearl-master-studio/samples/crash-01.wav',
      'DRUMS/pearl-master-studio/samples/crash-02.wav',
      'DRUMS/avl-drumkits-1.1/36-Ludwig26Kick-1.wav',
      'DRUMS/avl-drumkits-1.1/41-Ludwig16FloorTom-1.wav',
      'DRUMS/avl-drumkits-1.1/45-Pearl12Tom-1.wav',
      'DRUMS/avl-drumkits-1.1/47-Pearl13Tom2-1.wav',
      'DRUMS/avl-drumkits-1.1/37-SideStick-1.wav',
      'DRUMS/avl-drumkits-1.1/54-Tambourine-1.wav',
      'DRUMS/avl-drumkits-1.1/56-Cowbell-1.wav',
      'DRUMS/avl-drumkits-1.1/53-SabianAAX20RideBell-1.wav',
    ]);
    for (const id of ['dhol', 'tavil', 'manjira']) {
      for (const path of Object.values(getInstrument(id)!.drumMap!)) {
        expect(VERIFIED.has(path), `${id} references an unverified file: ${path}`).toBe(true);
      }
    }
    // The ektara's strings must come from the tanpura set the repo already ships.
    for (const entry of getInstrument('ektara')!.pitchedSamples!) {
      expect(entry.url).toMatch(/\.\/audio\/samples\/tanpura\/Tanpura_/);
    }
  });

  it('gives the ektara pitched samples instead of a drum map', () => {
    const ektara = getInstrument('ektara')!;
    expect(ektara.pitchedSamples?.length).toBeGreaterThanOrEqual(3);
    expect(ektara.drumMap).toBeUndefined();
  });
});
