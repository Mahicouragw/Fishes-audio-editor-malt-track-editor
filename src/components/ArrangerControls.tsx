import { useState } from 'react';
import { STYLES, SECTIONS, STYLE_GROUPS, getCustomStyleOptions } from '../audio/arranger';
import { METERS, meterById } from '../audio/arranger/meter';
import type { StyleName, Section, PartVolumes } from '../audio/arranger';
import { SONGS, type SongId } from '../audio/songs';
import { StyleDownloadButton } from './SampleDownloadButton';

interface Props {
  /** Built-in style id, or `custom:<id>` for a style the user built. */
  style: string;
  section: Section;
  tempo: number;
  timeSig: string;
  transpose: number;
  masterVolume: number;
  accompVolume: number;
  splitPoint: number;
  singleFingerMode: boolean;
  metronome: boolean;
  partVolumes: PartVolumes;
  currentChordName?: string;
  /** Selected song arrangement ("None" falls back to the style patterns). */
  song?: SongId | null;
  onSongChange?: (song: SongId | null) => void;
  /** Play the recorded voice in front of the selected song. */
  voiceIntro?: boolean;
  onVoiceIntroChange?: (on: boolean) => void;
  onStyleChange: (s: string) => void;
  /** Opens the "build your own style" editor. */
  onEditStyles?: () => void;
  onSection: (sec: Section) => void;
  onTempo: (bpm: number) => void;
  onTimeSig: (sig: string) => void;
  onTranspose: (semi: number) => void;
  onMasterVolume: (v: number) => void;
  onAccompVolume: (v: number) => void;
  onSplitPoint: (midi: number) => void;
  onChordMode: (single: boolean) => void;
  onMetronome: (on: boolean) => void;
  onPartVolume: (part: keyof PartVolumes, v: number) => void;
  onTapTempo?: () => void;
  /** 0 = straight time, 1 = full shuffle. */
  swing?: number;
  onSwing?: (value: number) => void;
}

export function ArrangerControls({ style, section, tempo, timeSig, transpose, masterVolume, accompVolume, splitPoint, singleFingerMode, metronome, partVolumes, currentChordName, song = null, onSongChange, voiceIntro = false, onVoiceIntroChange, onStyleChange, onEditStyles, onSection, onTempo, onTimeSig, onTranspose, onMasterVolume, onAccompVolume, onSplitPoint, onChordMode, onMetronome, onPartVolume, onTapTempo, swing = 0, onSwing }: Props) {
  const customStyles = getCustomStyleOptions();
  const [tapTimes, setTapTimes] = useState<number[]>([]);

  const handleTap = () => {
    const now = performance.now();
    const times = [...tapTimes, now].slice(-4);
    setTapTimes(times);
    if (times.length >= 2) {
      const intervals = times.slice(1).map((t, i) => t - times[i]);
      const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      const bpm = Math.round(60000 / avg);
      if (bpm >= 40 && bpm <= 200) onTempo(bpm);
    }
    onTapTempo?.();
    setTimeout(() => setTapTimes([]), 2000);
  };

  return (
    <div className="arranger-controls" role="group" aria-label="Professional arranger controls">
      <div className="control-row">
        <label className="field">
          <span>Style</span>
          <select aria-label="Accompaniment style" value={style} onChange={e => onStyleChange(e.target.value)}>
            {STYLE_GROUPS.map((group) => {
              const styles = group.ids
                .map((id) => STYLES.find((s) => s.id === id))
                .filter((s): s is (typeof STYLES)[number] => Boolean(s));
              if (styles.length === 0) return null;
              return (
                <optgroup key={group.label} label={group.label}>
                  {styles.map(s => <option key={s.id} value={s.id}>{s.name} — {s.description} ({s.tempo}bpm {s.timeSig})</option>)}
                </optgroup>
              );
            })}
            {(() => {
              // Anything not listed in a group still has to be reachable, or
              // adding a style in future would silently disappear from the UI.
              const grouped = new Set(STYLE_GROUPS.flatMap((g) => g.ids));
              const rest = STYLES.filter((s) => !grouped.has(s.id));
              if (rest.length === 0) return null;
              return (
                <optgroup label="More styles">
                  {rest.map(s => <option key={s.id} value={s.id}>{s.name} — {s.description} ({s.tempo}bpm {s.timeSig})</option>)}
                </optgroup>
              );
            })()}
            {customStyles.length > 0 && (
              <optgroup label="My styles">
                {customStyles.map(s => <option key={s.id} value={s.id}>{s.name} — {s.description} ({s.tempo}bpm)</option>)}
              </optgroup>
            )}
          </select>
        </label>
        {/* Download this style's whole sample set once — offline after that. */}
        <StyleDownloadButton styleId={style} />
        {onEditStyles && (
          <button
            type="button"
            className="btn btn-xs"
            aria-label="Create or edit my own accompaniment styles"
            onClick={onEditStyles}
          >
            ✎ My Styles
          </button>
        )}
        <label className="field">
          <span>Song</span>
          <select
            aria-label="Song arrangement"
            value={song ?? ''}
            onChange={e => onSongChange?.((e.target.value || null) as SongId | null)}
          >
            <option value="">No song — use the style patterns</option>
            {SONGS.map(s => <option key={s.id} value={s.id}>{s.name} — {s.description} ({s.tempo}bpm)</option>)}
          </select>
        </label>
        {song && (
          <label className="field checkbox-field">
            <input
              type="checkbox"
              checked={voiceIntro}
              aria-label="Play the recorded voice before the song"
              onChange={e => onVoiceIntroChange?.(e.target.checked)}
            />
            <span>Voice intro</span>
          </label>
        )}
        <label className="field">
          <span>Time Signature</span>
          <select
            aria-label="Time signature"
            value={meterById(timeSig).id}
            onChange={e => onTimeSig(e.target.value)}
          >
            {/*
              Every signature the engine can count, grouped by how it is felt.
              The label carries the grouping ('5/8 (3+2)') because 3+2 and 2+3
              are the same length and a completely different groove, and a player
              choosing 5/8 needs to know which one they are getting.
            */}
            <optgroup label="Simple">
              {METERS.filter(m => m.groups.length === 0).map(m => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </optgroup>
            <optgroup label="Additive (odd metres)">
              {METERS.filter(m => m.groups.length > 0).map(m => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </optgroup>
          </select>
        </label>
      </div>

      <div className="style-sections" role="group" aria-label="Intro, Main, Fill, Break, Ending">
        <div className="section-group" role="group" aria-label="Intro">
          <span className="section-label">Intro</span>
          {SECTIONS.filter(s => s.type === 'intro').map(s => (
            <button key={s.id} type="button" aria-label={s.name} aria-pressed={section === s.id} className={`btn btn-xs ${section === s.id ? 'btn-active' : ''}`} onClick={() => onSection(s.id)}>{s.name}</button>
          ))}
        </div>
        <div className="section-group" role="group" aria-label="Main variations">
          <span className="section-label">Main</span>
          {SECTIONS.filter(s => s.type === 'main').map(s => (
            <button key={s.id} type="button" aria-label={s.name} aria-pressed={section === s.id} className={`btn btn-xs ${section === s.id ? 'btn-active' : ''}`} onClick={() => onSection(s.id)}>{s.name.toUpperCase()}</button>
          ))}
        </div>
        <div className="section-group" role="group" aria-label="Fill In">
          <span className="section-label">Fill In</span>
          {SECTIONS.filter(s => s.type === 'fill').map(s => (
            <button key={s.id} type="button" aria-label={s.name} aria-pressed={section === s.id} className={`btn btn-xs ${section === s.id ? 'btn-active' : ''}`} onClick={() => onSection(s.id)}>{s.name}</button>
          ))}
        </div>
        <div className="section-group" role="group" aria-label="Break and Ending">
          <button type="button" aria-label="Break" aria-pressed={section === 'break'} className={`btn btn-xs ${section === 'break' ? 'btn-active' : ''}`} onClick={() => onSection('break')}>Break</button>
          {SECTIONS.filter(s => s.type === 'ending').map(s => (
            <button key={s.id} type="button" aria-label={s.name} aria-pressed={section === s.id} className={`btn btn-xs ${section === s.id ? 'btn-active' : ''}`} onClick={() => onSection(s.id)}>{s.name}</button>
          ))}
        </div>
      </div>

      <div className="control-grid">
        {onSwing && (
          <label className="field">
            <span>Swing: {Math.round(swing * 100)}%</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(swing * 100)}
              /* Announced as a word, not just a number: "Straight", "Light",
                 "Shuffle" mean more to a listener than "40 percent". */
              aria-label={`Swing amount, ${Math.round(swing * 100)} percent`}
              aria-valuetext={
                swing === 0
                  ? 'straight, no swing'
                  : swing < 0.34
                    ? `light swing, ${Math.round(swing * 100)} percent`
                    : swing < 0.67
                      ? `medium swing, ${Math.round(swing * 100)} percent`
                      : `full shuffle, ${Math.round(swing * 100)} percent`
              }
              onChange={(e) => onSwing(Number(e.target.value) / 100)}
            />
            <button
              type="button"
              className="btn btn-xs"
              aria-label="Swing off, back to straight time"
              onClick={() => onSwing(0)}
            >
              Straight
            </button>
          </label>
        )}

        <label className="field">
          <span>Tempo: {tempo} BPM {metronome && '♪'}</span>
          <input type="range" min={40} max={200} value={tempo} aria-label={`Tempo ${tempo} beats per minute`} onChange={e => onTempo(parseInt(e.target.value))} />
          <div className="row">
            <button type="button" aria-label="Tap tempo, tap 4 times" className="btn btn-xs" onClick={handleTap}>Tap Tempo</button>
            <button type="button" role="switch" aria-checked={metronome} aria-label="Metronome" className={`btn btn-xs ${metronome ? 'btn-active' : ''}`} onClick={() => onMetronome(!metronome)}>{metronome ? '♪ On' : '♪ Off'}</button>
          </div>
        </label>

        <label className="field">
          <span>Transpose: {transpose > 0 ? `+${transpose}` : transpose} semitones</span>
          <input type="range" min={-12} max={12} value={transpose} aria-label={`Transpose ${transpose} semitones`} onChange={e => onTranspose(parseInt(e.target.value))} />
        </label>

        <label className="field">
          <span>Master Volume: {Math.round(masterVolume * 100)}%</span>
          <input type="range" min={0} max={1} step={0.05} value={masterVolume} aria-label={`Master volume ${Math.round(masterVolume * 100)} percent`} onChange={e => onMasterVolume(parseFloat(e.target.value))} />
        </label>

        <label className="field">
          <span>Accomp Volume: {Math.round(accompVolume * 100)}%</span>
          <input type="range" min={0} max={1} step={0.05} value={accompVolume} aria-label={`Accompaniment volume ${Math.round(accompVolume * 100)} percent`} onChange={e => onAccompVolume(parseFloat(e.target.value))} />
        </label>

        <label className="field">
          <span>Split Point: {splitPoint} ({['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'][splitPoint % 12]}{Math.floor(splitPoint / 12) - 1})</span>
          <input type="range" min={48} max={72} value={splitPoint} aria-label={`Split point MIDI ${splitPoint}`} onChange={e => onSplitPoint(parseInt(e.target.value))} />
        </label>

        <label className="field checkbox">
          <input type="checkbox" checked={singleFingerMode} aria-label="Single-finger chord mode, when on press one key for major chord" onChange={e => onChordMode(e.target.checked)} />
          <span>Single-finger chord mode (C→C Major, D→D Major)</span>
        </label>
      </div>

      <div className="part-volumes" role="group" aria-label="Accompaniment part volumes">
        <h4>Part Volumes</h4>
        <div className="volume-grid">
          {(Object.keys(partVolumes) as Array<keyof PartVolumes>).map(part => (
            <label key={part} className="field">
              <span>{part}: {Math.round(partVolumes[part] * 100)}%</span>
              <input type="range" min={0} max={1} step={0.05} value={partVolumes[part]} aria-label={`${part} volume`} aria-valuetext={`${Math.round(partVolumes[part] * 100)} percent`} onChange={e => onPartVolume(part, parseFloat(e.target.value))} />
            </label>
          ))}
        </div>
      </div>

      {currentChordName && <div className="current-chord" aria-live="off">Current chord: <strong>{currentChordName}</strong></div>}
    </div>
  );
}
