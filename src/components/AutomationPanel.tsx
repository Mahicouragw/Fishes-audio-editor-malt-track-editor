import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatTime,
  parseTime,
  type AutomationPreset,
  type AutomationRegion,
  type AutoPitchPresetId,
  type DelayPresetId,
  type HarmonyVoiceConfig,
  type MusicalKey,
  type MusicalScale,
  type ReverbStyle,
  type Track,
} from '../types';
import type { ProjectStore } from '../store/projectStore';
import { createGrandHallVocalPreset } from '../audio/grandHallVocal';
import {
  AUTO_PITCH_PRESETS,
  BUILT_IN_AUTOMATION_PRESETS,
  DELAY_PRESETS,
  MUSICAL_KEYS,
  VOCAL_EFFECT_PRESETS,
  applyPresetToRegion,
  applyCinematicPreset,
  createCinematicPreset,
  settingsFromEffects,
  type CinematicAmbiencePreset,
  createAutomationRegion,
  harmonyPresetA,
  harmonyPresetB,
  harmonyPresetDoubleTrack,
  harmonyPresetOctaveUp,
  makeHarmonyVoice,
  presetFromRegion,
  type VocalEffectPresetId,
} from '../audio/automationPresets';
import { detectVoiceKey } from '../audio/vocalAutomation';
import { loadAudioData } from '../storage/assets';

export interface TimeRange {
  start: number;
  end: number;
}

export interface AutomationPanelProps {
  store: ProjectStore;
  track: Track | null;
  duration: number;
  selection: TimeRange | null;
  playing: boolean;
  onPlayRange: (start: number, end: number) => void;
  onPlayFull: () => void;
  onPause: () => void;
  onStop: () => void;
  onSelectRange: (range: TimeRange) => void;
  selectedRegionId: string | null;
  onSelectRegion: (regionId: string | null) => void;
}

function formatPanLabel(pan: number): string {
  const rounded = Math.round(pan);
  if (rounded <= -98) return 'Hard Left (-100%)';
  if (rounded >= 98) return 'Hard Right (+100%)';
  if (rounded === 0) return 'Center (0%)';
  if (rounded < 0) return `Left ${Math.abs(rounded)}%`;
  return `Right ${rounded}%`;
}

function formatShortTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  const whole = Math.floor(secs);
  const frac = Math.round((secs - whole) * 1000);
  const base = `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}`;
  return frac > 0 ? `${base}.${String(frac).padStart(3, '0')}` : base;
}

function summarizeRegion(region: AutomationRegion): string {
  const parts: string[] = [];
  if (region.autoPitch.enabled) parts.push(`Auto-Pitch ${region.autoPitch.key} ${region.autoPitch.scale}`);
  if (region.harmony.enabled) {
    const activeVoices = region.harmony.voices.filter((v) => v.enabled).length;
    parts.push(`Harmony (${activeVoices} ${activeVoices === 1 ? 'voice' : 'voices'})`);
  }
  if (region.pan.enabled) {
    parts.push(
      region.pan.mode === 'sweep'
        ? `Pan ${formatPanLabel(region.pan.startPan)} to ${formatPanLabel(region.pan.endPan)}`
        : `Pan ${formatPanLabel(region.pan.startPan)}`,
    );
  }
  if (region.delay.enabled) parts.push(`Delay ${region.delay.wet}% / FB ${region.delay.feedback}%`);
  const fxNames: string[] = [];
  if (region.effects.reverb.enabled) fxNames.push(`${region.effects.reverb.style} reverb`);
  if (region.effects.chorus.enabled) fxNames.push('chorus');
  if (region.effects.doubler.enabled) fxNames.push('doubler');
  if (region.effects.stereoWidener.enabled) fxNames.push('widener');
  if (region.effects.eq.enabled) fxNames.push('EQ');
  if (region.effects.compressor.enabled) fxNames.push('comp');
  if (region.effects.deEsser.enabled) fxNames.push('de-esser');
  if (fxNames.length) parts.push(fxNames.join(', '));
  return parts.length ? parts.join(' • ') : 'No active processors';
}

export function AutomationPanel({
  store,
  track,
  duration,
  selection,
  playing,
  onPlayRange,
  onPlayFull,
  onPause,
  onStop,
  onSelectRange,
  selectedRegionId,
  onSelectRegion,
}: AutomationPanelProps) {
  const regions = useMemo(() => track?.automationRegions ?? [], [track?.automationRegions]);
  const allPresets = useMemo<AutomationPreset[]>(
    () => [...BUILT_IN_AUTOMATION_PRESETS, ...(store.settings.customAutomationPresets ?? [])],
    [store.settings.customAutomationPresets],
  );

  const selectedRegion = useMemo(
    () => regions.find((r) => r.id === selectedRegionId) ?? regions[0] ?? null,
    [regions, selectedRegionId],
  );

  // Sync selectedRegionId when track or regions change
  useEffect(() => {
    if (!selectedRegion && selectedRegionId !== null) {
      onSelectRegion(null);
    } else if (selectedRegion && selectedRegion.id !== selectedRegionId) {
      onSelectRegion(selectedRegion.id);
    }
  }, [selectedRegion, selectedRegionId, onSelectRegion]);

  // Accessible time input buffers
  const [startInput, setStartInput] = useState('00:05');
  const [endInput, setEndInput] = useState('00:20');
  const [timeError, setTimeError] = useState('');
  const [chosenPresetId, setChosenPresetId] = useState<string>(BUILT_IN_AUTOMATION_PRESETS[1].id);
  const [customPresetName, setCustomPresetName] = useState('');
  const [renamePresetId, setRenamePresetId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [activeSection, setActiveSection] = useState<'range' | 'harmony' | 'pan' | 'autopitch' | 'delay' | 'effects'>('range');

  /**
   * Saving a custom preset awaits IndexedDB. If the panel unmounts in the
   * meantime (route change, project switch — or a test finishing) the follow-up
   * setState would run against a torn-down React root. Track the mount instead
   * of assuming it.
   */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (selectedRegion) {
      setStartInput(formatShortTime(selectedRegion.start));
      setEndInput(formatShortTime(selectedRegion.end));
      setTimeError('');
      if (selectedRegion.presetId && allPresets.some((p) => p.id === selectedRegion.presetId)) {
        setChosenPresetId(selectedRegion.presetId);
      }
    }
  }, [selectedRegion?.id, selectedRegion?.start, selectedRegion?.end, selectedRegion?.presetId, allPresets]);

  if (!track) {
    return (
      <section className="panel" aria-label="Vocal Automation">
        <p className="muted">Select or create a vocal track to add time-range vocal automation, harmonization, stereo panning, Auto-Pitch, delay, and effects.</p>
      </section>
    );
  }

  /**
   * TRUE key detection of the singer's voice. Nothing is ever guessed: when
   * the singing does not prove a key, the panel says so and leaves the key
   * selection exactly as it was.
   */
  const [detecting, setDetecting] = useState(false);
  const [detectMsg, setDetectMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const detectKeyOfVoice = async () => {
    if (!track || detecting) return;
    setDetecting(true);
    setDetectMsg(null);
    try {
      const datas = [];
      for (const clip of track.clips) {
        datas.push(await loadAudioData(clip.assetId));
      }
      const result = detectVoiceKey(datas);
      if (result.status === 'detected') {
        updateSelected((r) => ({
          ...r,
          autoPitch: {
            ...r.autoPitch,
            key: result.key,
            scale: result.scale,
            keyMode: 'auto',
            centsOffset: result.centsOffset,
            detectedConfidence: result.confidence,
          },
        }));
        const text = `Your voice is in ${result.key} ${result.scale === 'major' ? 'Major' : 'Minor'} — ${Math.round(result.confidence * 100)}% confidence from ${result.voicedSeconds.toFixed(1)}s of singing. Key set to match YOUR voice.`;
        setDetectMsg({ ok: true, text });
        store.announce(text);
      } else {
        const text = `Key NOT detected: ${result.reason}. Auto-Pitch will not guess a key — set the key by hand, or sing more and detect again.`;
        setDetectMsg({ ok: false, text });
        store.announce(text);
      }
    } catch (e) {
      const text = `Key detection failed: ${(e as Error).message}`;
      setDetectMsg({ ok: false, text });
      store.announce(text);
    } finally {
      setDetecting(false);
    }
  };

  const updateSelected = (updater: (region: AutomationRegion) => AutomationRegion, recordHistory = true) => {
    if (!selectedRegion) return;
    store.updateAutomationRegion(track.id, selectedRegion.id, updater, recordHistory);
  };

  const handleAddRegion = (scope: 'range' | 'whole-track' = 'range', preset?: AutomationPreset) => {
    const defaultStart = selection ? selection.start : (regions.length === 0 ? 5 : Math.min(Math.max(0, duration - 10), (regions[regions.length - 1]?.end ?? 5) + 5));
    const defaultEnd = selection ? selection.end : Math.min(Math.max(defaultStart + 15, 1), Math.max(duration, defaultStart + 15));
    const region = createAutomationRegion({
      name: preset ? preset.name : (scope === 'whole-track' ? 'Whole Track Vocal Chain' : `Automation ${regions.length + 1}`),
      start: scope === 'whole-track' ? 0 : defaultStart,
      end: scope === 'whole-track' ? Math.max(duration, 10) : defaultEnd,
      scope,
      preset,
    });
    const newId = store.addAutomationRegion(track.id, region);
    if (newId) onSelectRegion(newId);
    store.announce(
      scope === 'whole-track'
        ? `Added whole-track automation ${region.name}`
        : `Added automation region ${region.name} from ${formatShortTime(region.start)} to ${formatShortTime(region.end)}`,
    );
  };

  const handleApplyTimeRange = () => {
    if (!selectedRegion) return;
    const parsedStart = parseTime(startInput);
    const parsedEnd = parseTime(endInput);
    if (parsedStart === null || parsedEnd === null) {
      setTimeError('Enter valid times like 00:05 and 00:20 (or seconds like 5 and 20).');
      return;
    }
    if (parsedEnd <= parsedStart) {
      setTimeError('End time must be after start time.');
      return;
    }
    setTimeError('');
    store.moveAutomationRegion(track.id, selectedRegion.id, parsedStart, parsedEnd);
    store.announce(`Automation range set to ${formatShortTime(parsedStart)} through ${formatShortTime(parsedEnd)}`);
  };

  const handleNudgeRange = (deltaSec: number) => {
    if (!selectedRegion) return;
    const length = Math.max(0.5, selectedRegion.end - selectedRegion.start);
    const nextStart = Math.max(0, selectedRegion.start + deltaSec);
    const nextEnd = nextStart + length;
    store.moveAutomationRegion(track.id, selectedRegion.id, nextStart, nextEnd);
    store.announce(`Moved ${selectedRegion.name} to ${formatShortTime(nextStart)} through ${formatShortTime(nextEnd)}`);
  };

  const handleUseTimelineSelection = () => {
    if (!selectedRegion || !selection) return;
    store.moveAutomationRegion(track.id, selectedRegion.id, selection.start, selection.end);
    store.announce(`Applied timeline selection ${formatShortTime(selection.start)} to ${formatShortTime(selection.end)}`);
  };

  const handleApplyPreset = (presetId: string) => {
    if (!selectedRegion) return;
    const preset = allPresets.find((p) => p.id === presetId);
    if (!preset) return;
    updateSelected((r) => applyPresetToRegion(r, preset));
    store.announce(`Applied preset ${preset.name} to ${selectedRegion.name}`);
  };

  const handleSaveCustomPreset = async () => {
    if (!selectedRegion) return;
    const name = customPresetName.trim() || `${selectedRegion.name} Preset`;
    const preset = presetFromRegion(selectedRegion, name);
    await store.saveAutomationPreset(preset);
    if (!mountedRef.current) return;
    setCustomPresetName('');
    setChosenPresetId(preset.id);
  };

  const handlePreviewRegion = () => {
    if (!selectedRegion) return;
    if (selectedRegion.scope === 'whole-track') {
      onPlayFull();
      return;
    }
    onSelectRange({ start: selectedRegion.start, end: selectedRegion.end });
    onPlayRange(selectedRegion.start, selectedRegion.end);
  };

  const updateVoice = (voiceId: string, patch: Partial<HarmonyVoiceConfig>, recordHistory = true) => {
    updateSelected((r) => ({
      ...r,
      harmony: {
        ...r.harmony,
        voices: r.harmony.voices.map((v) => (v.id === voiceId ? { ...v, ...patch } : v)),
      },
    }), recordHistory);
  };

  const removeVoice = (voiceId: string) => {
    updateSelected((r) => ({
      ...r,
      harmony: {
        ...r.harmony,
        voices: r.harmony.voices.filter((v) => v.id !== voiceId),
      },
    }));
    store.announce('Removed harmony voice');
  };

  const addHarmonyVoice = (semitones: number, delayMs = 25, pan = 0, volume = 40) => {
    updateSelected((r) => ({
      ...r,
      harmony: {
        ...r.harmony,
        enabled: true,
        voices: [...r.harmony.voices, makeHarmonyVoice({ semitones, delayMs, pan, volume })],
      },
    }));
    store.announce(`Added ${semitones >= 0 ? '+' : ''}${semitones} semitone harmony voice`);
  };

  const customPresets = store.settings.customAutomationPresets ?? [];

  return (
    <section className="panel stack automation-panel" aria-label={`Vocal Automation for ${track.name}`}>
      <div className="row space-between">
        <div>
          <h3 style={{ margin: 0 }}>Vocal Automation — {track.name}</h3>
          <p className="muted small" style={{ margin: '0.2rem 0 0' }}>
            Assign independent Harmonization, Stereo Panning, Auto-Pitch, Delay &amp; Vocal Effects to exact time ranges. Live preview, full-song playback, and export use the exact same audio engine.
          </p>
        </div>
        <div className="row" role="group" aria-label="Automation playback controls">
          <button
            type="button"
            className="btn primary"
            onClick={handlePreviewRegion}
            disabled={!selectedRegion}
            aria-label={selectedRegion ? `Preview automation region ${selectedRegion.name}` : 'Preview automation region'}
          >
            Preview Region
          </button>
          <button type="button" className="btn" onClick={onPlayFull} aria-label="Play full song with automation">
            Play Full Song
          </button>
          {playing ? (
            <button type="button" className="btn" onClick={onPause} aria-label="Pause playback">Pause</button>
          ) : null}
          <button type="button" className="btn" onClick={onStop} aria-label="Stop playback">Stop</button>
        </div>
      </div>

      {/* Region List & Creation Toolbar */}
      <div className="subpanel stack" aria-label="Automation regions list">
        <div className="row space-between">
          <strong>Automation Regions ({regions.length})</strong>
          <div className="row">
            <button type="button" className="btn primary" onClick={() => handleAddRegion('range')}>
              + Add Time Range
            </button>
            <button type="button" className="btn" onClick={() => handleAddRegion('whole-track')}>
              + Add Whole Track
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => handleAddRegion('range', BUILT_IN_AUTOMATION_PRESETS[1])}
              aria-label="Add Chorus Wide Harmony preset range"
            >
              + Chorus Harmony Range
            </button>
          </div>
        </div>

        {regions.length === 0 ? (
          <p className="muted">
            No automation regions on {track.name} yet. Tap &ldquo;Add Time Range&rdquo; to automate any section (for example 00:05 to 00:20, or 02:35 to 02:45).
          </p>
        ) : (
          <ul className="region-list" role="list" aria-label="Track automation regions">
            {regions.map((region) => {
              const isSelected = selectedRegion?.id === region.id;
              const rangeText = region.scope === 'whole-track'
                ? 'Whole Track'
                : `${formatShortTime(region.start)} – ${formatShortTime(region.end)}`;
              return (
                <li key={region.id} className={isSelected ? 'region-card active' : 'region-card'}>
                  <div className="row space-between">
                    <button
                      type="button"
                      className={isSelected ? 'btn primary' : 'btn'}
                      aria-pressed={isSelected}
                      aria-label={`Select automation region ${region.name}, ${rangeText}, ${region.enabled ? 'enabled' : 'disabled'}`}
                      onClick={() => {
                        onSelectRegion(region.id);
                        store.announce(`Selected automation region ${region.name}, ${rangeText}`);
                      }}
                    >
                      {region.name} ({rangeText})
                    </button>
                    <div className="row">
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={region.enabled}
                          aria-label={`Enable ${region.name}`}
                          onChange={(e) => {
                            store.updateAutomationRegion(track.id, region.id, (r) => ({ ...r, enabled: e.target.checked }));
                            store.announce(`${region.name} ${e.target.checked ? 'enabled' : 'disabled'}`);
                          }}
                        />
                        On
                      </label>
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Duplicate ${region.name}`}
                        onClick={() => {
                          const newId = store.duplicateAutomationRegionOnTrack(track.id, region.id);
                          if (newId) onSelectRegion(newId);
                        }}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        aria-label={`Delete ${region.name}`}
                        onClick={() => store.deleteAutomationRegion(track.id, region.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                  <div className="muted small" style={{ marginTop: '0.25rem' }}>{summarizeRegion(region)}</div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Selected Region Editor */}
      {selectedRegion && (
        <div className="subpanel stack" aria-label={`Edit region ${selectedRegion.name}`}>
          <div className="row space-between">
            <strong>
              Editing: {selectedRegion.name} (
              {selectedRegion.scope === 'whole-track'
                ? 'Whole Track'
                : `${formatShortTime(selectedRegion.start)} – ${formatShortTime(selectedRegion.end)}`}
              )
            </strong>
            <span className="muted small">Changes apply only to this region</span>
          </div>

          {/* Section Sub-Navigation (Accessible linear buttons, no focus trap) */}
          <div className="tabs" role="tablist" aria-label="Automation editor sections">
            {(
              [
                ['range', 'Range & Presets'],
                ['harmony', `Harmony${selectedRegion.harmony.enabled ? ' • On' : ''}`],
                ['pan', `Stereo Pan${selectedRegion.pan.enabled ? ' • On' : ''}`],
                ['autopitch', `Auto-Pitch${selectedRegion.autoPitch.enabled ? ' • On' : ''}`],
                ['delay', `Delay & FB${selectedRegion.delay.enabled ? ' • On' : ''}`],
                ['effects', 'Vocal Effects'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeSection === id}
                className={activeSection === id ? 'tab active' : 'tab'}
                onClick={() => setActiveSection(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {/* 1. RANGE, TIMESTAMPS & PRESETS */}
          {activeSection === 'range' && (
            <div className="stack" role="tabpanel" aria-label="Time range and presets">
              <div className="grid-2">
                <label className="field">
                  Region Name
                  <input
                    type="text"
                    value={selectedRegion.name}
                    aria-label="Automation region name"
                    onChange={(e) => updateSelected((r) => ({ ...r, name: e.target.value }), false)}
                  />
                </label>
                <label className="field">
                  Automation Scope
                  <select
                    value={selectedRegion.scope}
                    aria-label="Automation scope"
                    onChange={(e) => {
                      const scope = e.target.value as 'range' | 'whole-track';
                      updateSelected((r) => ({ ...r, scope }));
                      store.announce(`Scope changed to ${scope === 'whole-track' ? 'Whole Track' : 'Time Range'}`);
                    }}
                  >
                    <option value="range">Selected Time Range (Exact Timestamps)</option>
                    <option value="whole-track">Whole Track</option>
                  </select>
                </label>
              </div>

              {selectedRegion.scope === 'range' && (
                <div className="stack">
                  <div className="grid-3">
                    <label className="field">
                      Start Time (MM:SS)
                      <input
                        type="text"
                        value={startInput}
                        placeholder="00:05"
                        aria-label="Automation start time"
                        onChange={(e) => setStartInput(e.target.value)}
                      />
                    </label>
                    <label className="field">
                      End Time (MM:SS)
                      <input
                        type="text"
                        value={endInput}
                        placeholder="00:20"
                        aria-label="Automation end time"
                        onChange={(e) => setEndInput(e.target.value)}
                      />
                    </label>
                    <label className="field">
                      Smooth Transition ({selectedRegion.transitionMs} ms)
                      <input
                        type="range"
                        min={0}
                        max={300}
                        step={5}
                        value={selectedRegion.transitionMs}
                        aria-label="Boundary transition smoothness in milliseconds"
                        aria-valuetext={`${selectedRegion.transitionMs} milliseconds`}
                        onChange={(e) => updateSelected((r) => ({ ...r, transitionMs: Number(e.target.value) }), false)}
                      />
                    </label>
                  </div>
                  {timeError && <div className="error" role="alert">{timeError}</div>}
                  <div className="row">
                    <button type="button" className="btn primary" onClick={handleApplyTimeRange}>
                      Apply Time Range
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={!selection}
                      onClick={handleUseTimelineSelection}
                      aria-label="Use current timeline selection as automation range"
                    >
                      Use Timeline Selection{selection ? ` (${formatTime(selection.start)}–${formatTime(selection.end)})` : ''}
                    </button>
                    <button type="button" className="btn" onClick={() => handleNudgeRange(-5)} aria-label="Move range 5 seconds earlier">
                      Move -5s
                    </button>
                    <button type="button" className="btn" onClick={() => handleNudgeRange(-1)} aria-label="Move range 1 second earlier">
                      Move -1s
                    </button>
                    <button type="button" className="btn" onClick={() => handleNudgeRange(1)} aria-label="Move range 1 second later">
                      Move +1s
                    </button>
                    <button type="button" className="btn" onClick={() => handleNudgeRange(5)} aria-label="Move range 5 seconds later">
                      Move +5s
                    </button>
                  </div>
                </div>
              )}

              {/* Reusable Automation Presets */}
              <div className="subpanel stack" aria-label="Reusable automation presets">
                <strong>Automation Presets</strong>
                <div className="row">
                  <label className="field" style={{ flex: 1 }}>
                    Select Preset
                    <select
                      value={chosenPresetId}
                      aria-label="Automation preset selection"
                      onChange={(e) => setChosenPresetId(e.target.value)}
                    >
                      <optgroup label="Built-in Presets">
                        {BUILT_IN_AUTOMATION_PRESETS.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </optgroup>
                      {customPresets.length > 0 && (
                        <optgroup label="Saved Custom Presets">
                          {customPresets.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => handleApplyPreset(chosenPresetId)}
                    aria-label="Apply selected preset to current automation region"
                  >
                    Apply Preset to This Region
                  </button>
                </div>
                {(() => {
                  const found = allPresets.find((p) => p.id === chosenPresetId);
                  return found ? <div className="muted small">{found.description}</div> : null;
                })()}

                <div className="row">
                  <label className="field" style={{ flex: 1 }}>
                    Save Current Region as Reusable Preset
                    <input
                      type="text"
                      value={customPresetName}
                      placeholder="e.g. Bridge Wide Harmony"
                      aria-label="New custom preset name"
                      onChange={(e) => setCustomPresetName(e.target.value)}
                    />
                  </label>
                  <button type="button" className="btn" onClick={() => void handleSaveCustomPreset()}>
                    Save Preset
                  </button>
                </div>

                {customPresets.length > 0 && (
                  <div className="stack" aria-label="Manage custom presets">
                    <span className="muted small">Saved Custom Presets ({customPresets.length})</span>
                    {customPresets.map((preset) => (
                      <div key={preset.id} className="row space-between">
                        {renamePresetId === preset.id ? (
                          <div className="row" style={{ flex: 1 }}>
                            <input
                              type="text"
                              value={renameValue}
                              aria-label={`New name for ${preset.name}`}
                              onChange={(e) => setRenameValue(e.target.value)}
                            />
                            <button
                              type="button"
                              className="btn primary"
                              onClick={() => {
                                void store.renameAutomationPreset(preset.id, renameValue);
                                setRenamePresetId(null);
                              }}
                            >
                              Save Name
                            </button>
                            <button type="button" className="btn" onClick={() => setRenamePresetId(null)}>Cancel</button>
                          </div>
                        ) : (
                          <>
                            <span>{preset.name}</span>
                            <div className="row">
                              <button type="button" className="btn" onClick={() => handleApplyPreset(preset.id)}>Apply</button>
                              <button
                                type="button"
                                className="btn"
                                onClick={() => {
                                  setRenamePresetId(preset.id);
                                  setRenameValue(preset.name);
                                }}
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                className="btn danger"
                                onClick={() => void store.deleteAutomationPreset(preset.id)}
                              >
                                Delete
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2. MULTI-VOICE HARMONIZATION */}
          {activeSection === 'harmony' && (
            <div className="stack" role="tabpanel" aria-label="Multi-voice vocal harmonization">
              <div className="row space-between">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.harmony.enabled}
                    aria-label="Enable Multi-Voice Vocal Harmonization"
                    onChange={(e) => updateSelected((r) => ({ ...r, harmony: { ...r.harmony, enabled: e.target.checked } }))}
                  />
                  <strong>Enable Multi-Voice Vocal Harmonization</strong>
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      updateSelected((r) => ({ ...r, harmony: harmonyPresetA() }));
                      store.announce('Loaded Harmony Preset A: +4 semitones at 49 milliseconds, +7 semitones at 33 milliseconds, 30 40 30 mix');
                    }}
                  >
                    Preset A (+4 @ 49ms, +7 @ 33ms)
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      updateSelected((r) => ({ ...r, harmony: harmonyPresetB() }));
                      store.announce('Loaded Harmony Preset B: 0, +3 at 23 milliseconds, +7 at 19 milliseconds');
                    }}
                  >
                    Preset B (0, +3 @ 23ms, +7 @ 19ms)
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      updateSelected((r) => ({ ...r, harmony: harmonyPresetDoubleTrack() }));
                      store.announce('Loaded Left Right double track: the same voice hard left at 12 milliseconds and hard right at 27 milliseconds. Change each delay in the voice sliders below.');
                    }}
                  >
                    Left / Right Double (12ms left, 27ms right)
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      updateSelected((r) => ({ ...r, harmony: harmonyPresetOctaveUp() }));
                      store.announce('Loaded octave up: your voice, 12 semitones higher, with the formants kept so it still sounds like you.');
                    }}
                  >
                    Octave Up (+12 st)
                  </button>
                </div>
              </div>

              <div className="grid-2">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.harmony.preserveLead}
                    aria-label="Keep original lead vocal intact"
                    onChange={(e) => updateSelected((r) => ({ ...r, harmony: { ...r.harmony, preserveLead: e.target.checked } }))}
                  />
                  Keep Original Lead Vocal Intact
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.harmony.preserveFormants}
                    aria-label="Preserve natural human vocal formants"
                    onChange={(e) => updateSelected((r) => ({ ...r, harmony: { ...r.harmony, preserveFormants: e.target.checked } }))}
                  />
                  Preserve Natural Vocal Formants (No Chipmunk Sound)
                </label>
              </div>

              <div className="grid-2">
                <label className="field">
                  Lead Vocal Volume ({selectedRegion.harmony.leadVolume}%)
                  <input
                    type="range"
                    min={0}
                    max={150}
                    step={1}
                    value={selectedRegion.harmony.leadVolume}
                    aria-label="Original lead vocal volume percentage"
                    aria-valuetext={`${selectedRegion.harmony.leadVolume} percent`}
                    onChange={(e) => updateSelected((r) => ({ ...r, harmony: { ...r.harmony, leadVolume: Number(e.target.value) } }), false)}
                  />
                </label>
                <label className="field">
                  Lead Vocal Pan ({formatPanLabel(selectedRegion.harmony.leadPan)})
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    step={5}
                    value={selectedRegion.harmony.leadPan}
                    aria-label="Original lead vocal stereo pan"
                    aria-valuetext={formatPanLabel(selectedRegion.harmony.leadPan)}
                    onChange={(e) => updateSelected((r) => ({ ...r, harmony: { ...r.harmony, leadPan: Number(e.target.value) } }), false)}
                  />
                </label>
              </div>

              <div className="row" role="group" aria-label="Add harmony voice buttons">
                <button type="button" className="btn primary" onClick={() => addHarmonyVoice(4, 49, -70, 40)}>+ Add +4 st Voice</button>
                <button type="button" className="btn" onClick={() => addHarmonyVoice(7, 33, 70, 30)}>+ Add +7 st Voice</button>
                <button type="button" className="btn" onClick={() => addHarmonyVoice(3, 23, -65, 40)}>+ Add +3 st Voice</button>
                <button type="button" className="btn" onClick={() => addHarmonyVoice(0, 0, 0, 45)}>+ Add Unison (0 st)</button>
                <button type="button" className="btn" onClick={() => addHarmonyVoice(-5, 30, 50, 35)}>+ Add Lower (-5 st)</button>
              </div>

              {selectedRegion.harmony.voices.length === 0 ? (
                <p className="muted">No harmony voices yet. Load Preset A, Preset B, or add individual harmony voices above.</p>
              ) : (
                <div className="stack" aria-label="Configured harmony voices">
                  {selectedRegion.harmony.voices.map((voice, idx) => (
                    <div key={voice.id} className="subpanel stack">
                      <div className="row space-between">
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={voice.enabled}
                            aria-label={`Enable ${voice.name}`}
                            onChange={(e) => updateVoice(voice.id, { enabled: e.target.checked })}
                          />
                          <strong>Voice {idx + 1}: {voice.name}</strong>
                        </label>
                        <button
                          type="button"
                          className="btn danger"
                          aria-label={`Remove ${voice.name}`}
                          onClick={() => removeVoice(voice.id)}
                        >
                          Remove Voice
                        </button>
                      </div>

                      <div className="grid-2">
                        <label className="field">
                          Semitones ({voice.semitones >= 0 ? `+${voice.semitones}` : voice.semitones} st)
                          <input
                            type="range"
                            min={-12}
                            max={12}
                            step={1}
                            value={voice.semitones}
                            aria-label={`Voice ${idx + 1} pitch in semitones`}
                            aria-valuetext={`${voice.semitones} semitones`}
                            onChange={(e) => updateVoice(voice.id, { semitones: Number(e.target.value) }, false)}
                          />
                        </label>
                        <label className="field">
                          Timing Delay ({voice.delayMs} ms)
                          <input
                            type="range"
                            min={0}
                            max={200}
                            step={1}
                            value={voice.delayMs}
                            aria-label={`Voice ${idx + 1} delay in milliseconds`}
                            aria-valuetext={`${voice.delayMs} milliseconds`}
                            onChange={(e) => updateVoice(voice.id, { delayMs: Number(e.target.value) }, false)}
                          />
                        </label>
                      </div>

                      <div className="grid-2">
                        <label className="field">
                          Voice Volume ({voice.volume}%)
                          <input
                            type="range"
                            min={0}
                            max={150}
                            step={1}
                            value={voice.volume}
                            aria-label={`Voice ${idx + 1} volume percentage`}
                            aria-valuetext={`${voice.volume} percent`}
                            onChange={(e) => updateVoice(voice.id, { volume: Number(e.target.value) }, false)}
                          />
                        </label>
                        <label className="field">
                          Voice Stereo Pan ({formatPanLabel(voice.pan)})
                          <input
                            type="range"
                            min={-100}
                            max={100}
                            step={5}
                            value={voice.pan}
                            aria-label={`Voice ${idx + 1} stereo pan`}
                            aria-valuetext={formatPanLabel(voice.pan)}
                            onChange={(e) => updateVoice(voice.id, { pan: Number(e.target.value) }, false)}
                          />
                        </label>
                      </div>

                      <div className="row" role="group" aria-label={`Voice ${idx + 1} quick stereo pan buttons`}>
                        <button type="button" className="btn" onClick={() => updateVoice(voice.id, { pan: -100 })}>Hard Left</button>
                        <button type="button" className="btn" onClick={() => updateVoice(voice.id, { pan: -70 })}>Left 70%</button>
                        <button type="button" className="btn" onClick={() => updateVoice(voice.id, { pan: 0 })}>Center</button>
                        <button type="button" className="btn" onClick={() => updateVoice(voice.id, { pan: 70 })}>Right 70%</button>
                        <button type="button" className="btn" onClick={() => updateVoice(voice.id, { pan: 100 })}>Hard Right</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 3. AUTOMATIC STEREO PANNING */}
          {activeSection === 'pan' && (
            <div className="stack" role="tabpanel" aria-label="Automatic stereo panning">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={selectedRegion.pan.enabled}
                  aria-label="Enable Automatic Stereo Panning for this region"
                  onChange={(e) => updateSelected((r) => ({ ...r, pan: { ...r.pan, enabled: e.target.checked } }))}
                />
                <strong>Enable Automatic Stereo Panning in This Time Range</strong>
              </label>

              <div className="grid-2">
                <label className="field">
                  Panning Mode
                  <select
                    value={selectedRegion.pan.mode}
                    aria-label="Stereo panning mode"
                    onChange={(e) => updateSelected((r) => ({ ...r, pan: { ...r.pan, mode: e.target.value as 'static' | 'sweep' } }))}
                  >
                    <option value="static">Fixed Position (e.g. Hard Left / Center / Hard Right)</option>
                    <option value="sweep">Smooth Sweep (Start Pan → End Pan)</option>
                  </select>
                </label>
                <label className="field">
                  Boundary Transition ({selectedRegion.pan.transitionMs} ms)
                  <input
                    type="range"
                    min={0}
                    max={300}
                    step={5}
                    value={selectedRegion.pan.transitionMs}
                    aria-label="Pan transition smoothness in milliseconds"
                    aria-valuetext={`${selectedRegion.pan.transitionMs} milliseconds`}
                    onChange={(e) => updateSelected((r) => ({ ...r, pan: { ...r.pan, transitionMs: Number(e.target.value) } }), false)}
                  />
                </label>
              </div>

              <div className="row" role="group" aria-label="Quick stereo pan positions">
                <button type="button" className="btn" onClick={() => updateSelected((r) => ({ ...r, pan: { ...r.pan, enabled: true, startPan: -100 } }))}>
                  Hard Left (-100%)
                </button>
                <button type="button" className="btn" onClick={() => updateSelected((r) => ({ ...r, pan: { ...r.pan, enabled: true, startPan: -50 } }))}>
                  Left 50%
                </button>
                <button type="button" className="btn" onClick={() => updateSelected((r) => ({ ...r, pan: { ...r.pan, enabled: true, startPan: 0 } }))}>
                  Center (0%)
                </button>
                <button type="button" className="btn" onClick={() => updateSelected((r) => ({ ...r, pan: { ...r.pan, enabled: true, startPan: 50 } }))}>
                  Right 50%
                </button>
                <button type="button" className="btn" onClick={() => updateSelected((r) => ({ ...r, pan: { ...r.pan, enabled: true, startPan: 100 } }))}>
                  Hard Right (+100%)
                </button>
              </div>

              <label className="field">
                {selectedRegion.pan.mode === 'sweep' ? 'Start Pan' : 'Stereo Pan Position'}: {formatPanLabel(selectedRegion.pan.startPan)}
                <input
                  type="range"
                  min={-100}
                  max={100}
                  step={5}
                  value={selectedRegion.pan.startPan}
                  aria-label="Stereo pan start position"
                  aria-valuetext={formatPanLabel(selectedRegion.pan.startPan)}
                  onChange={(e) => updateSelected((r) => ({ ...r, pan: { ...r.pan, startPan: Number(e.target.value) } }), false)}
                />
              </label>

              {selectedRegion.pan.mode === 'sweep' && (
                <label className="field">
                  End Pan Position: {formatPanLabel(selectedRegion.pan.endPan)}
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    step={5}
                    value={selectedRegion.pan.endPan}
                    aria-label="Stereo pan end position"
                    aria-valuetext={formatPanLabel(selectedRegion.pan.endPan)}
                    onChange={(e) => updateSelected((r) => ({ ...r, pan: { ...r.pan, endPan: Number(e.target.value) } }), false)}
                  />
                </label>
              )}
            </div>
          )}

          {/* 4. FUNCTIONAL AUTO-PITCH / VOCAL TUNING */}
          {activeSection === 'autopitch' && (
            <div className="stack" role="tabpanel" aria-label="Auto-Pitch vocal tuning">
              <div className="row space-between">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.autoPitch.enabled}
                    aria-label="Enable Auto-Pitch vocal tuning"
                    onChange={(e) => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, enabled: e.target.checked } }))}
                  />
                  <strong>Enable Auto-Pitch Vocal Tuning</strong>
                </label>
                <div className="row" role="group" aria-label="Auto-Pitch presets">
                  {(Object.keys(AUTO_PITCH_PRESETS) as Exclude<AutoPitchPresetId, 'custom'>[]).map((presetKey) => {
                    const preset = AUTO_PITCH_PRESETS[presetKey];
                    return (
                      <button
                        key={presetKey}
                        type="button"
                        className={selectedRegion.autoPitch.preset === presetKey ? 'btn primary' : 'btn'}
                        onClick={() => {
                          updateSelected((r) => ({
                            ...r,
                            autoPitch: {
                              ...r.autoPitch,
                              enabled: true,
                              preset: presetKey,
                              strength: preset.strength,
                              speed: preset.speed,
                              retuneSpeedMs: preset.retuneSpeedMs,
                              humanize: preset.humanize,
                            },
                          }));
                          store.announce(`Applied ${preset.label} Auto-Pitch preset`);
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="stack" role="group" aria-label="Key of your voice">
                <button
                  type="button"
                  className="btn primary"
                  disabled={detecting || !track || track.clips.length === 0}
                  aria-label="Detect the musical key of my voice"
                  onClick={detectKeyOfVoice}
                >
                  {detecting ? 'Listening to your voice…' : '🔍 Detect key of my voice'}
                </button>
                {detectMsg && (
                  <p role="status" aria-live="polite" style={{ margin: 0, fontSize: '0.9em' }}>
                    {detectMsg.ok ? '✅ ' : '⚠️ '}
                    {detectMsg.text}
                  </p>
                )}
              </div>

              <div className="row" role="group" aria-label="Key source — auto or manual">
                <button
                  type="button"
                  className={(selectedRegion.autoPitch.keyMode ?? 'manual') === 'auto' ? 'btn primary' : 'btn'}
                  aria-pressed={(selectedRegion.autoPitch.keyMode ?? 'manual') === 'auto'}
                  aria-label="Automatic key — follow the key detected from my voice"
                  onClick={() => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, keyMode: 'auto' } }))}
                >
                  Auto — my detected key
                </button>
                <button
                  type="button"
                  className={(selectedRegion.autoPitch.keyMode ?? 'manual') === 'manual' ? 'btn primary' : 'btn'}
                  aria-pressed={(selectedRegion.autoPitch.keyMode ?? 'manual') === 'manual'}
                  aria-label="Manual key — I choose the key myself"
                  onClick={() => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, keyMode: 'manual' } }))}
                >
                  Manual — I choose
                </button>
              </div>

              {(selectedRegion.autoPitch.keyMode ?? 'manual') === 'auto' && (
                <p role="status" aria-live="polite" style={{ margin: 0, fontSize: '0.9em' }}>
                  {selectedRegion.autoPitch.detectedConfidence !== undefined
                    ? `\u2714 Auto key: ${selectedRegion.autoPitch.key} ${selectedRegion.autoPitch.scale}${selectedRegion.autoPitch.centsOffset ? ` ${selectedRegion.autoPitch.centsOffset > 0 ? '+' : ''}${Math.round(selectedRegion.autoPitch.centsOffset)}\u00a2` : ''} \u2014 ${Math.round(selectedRegion.autoPitch.detectedConfidence * 100)}% confidence. Correction follows YOUR voice; choose Manual to override.`
                    : '\u26a0 No key measured yet \u2014 press \u201cDetect key of my voice\u201d above (a few seconds of singing is enough), or switch to Manual.'}
                </p>
              )}

              <div className="grid-2">
                <label className="field">
                  Musical Key
                  <select
                    value={selectedRegion.autoPitch.key}
                    disabled={(selectedRegion.autoPitch.keyMode ?? 'manual') === 'auto'}
                    aria-label="Auto-Pitch musical key"
                    onChange={(e) => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, key: e.target.value as MusicalKey } }))}
                  >
                    {MUSICAL_KEYS.map((k) => (
                      <option key={k} value={k}>{k}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Musical Scale
                  <select
                    value={selectedRegion.autoPitch.scale}
                    disabled={(selectedRegion.autoPitch.keyMode ?? 'manual') === 'auto'}
                    aria-label="Auto-Pitch musical scale"
                    onChange={(e) => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, scale: e.target.value as MusicalScale } }))}
                  >
                    <option value="major">Major Scale</option>
                    <option value="minor">Minor Scale</option>
                    <option value="chromatic">Chromatic (All 12 Notes)</option>
                  </select>
                </label>
              </div>

              <div className="grid-2">
                <label className="field">
                  Correction Strength / Intensity ({selectedRegion.autoPitch.strength}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={selectedRegion.autoPitch.strength}
                    aria-label="Pitch correction strength percentage"
                    aria-valuetext={`${selectedRegion.autoPitch.strength} percent`}
                    onChange={(e) => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, strength: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
                <label className="field">
                  Correction Speed ({selectedRegion.autoPitch.speed}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={selectedRegion.autoPitch.speed}
                    aria-label="Pitch correction speed percentage"
                    aria-valuetext={`${selectedRegion.autoPitch.speed} percent`}
                    onChange={(e) => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, speed: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
              </div>

              <div className="grid-2">
                <label className="field">
                  Retune Speed ({selectedRegion.autoPitch.retuneSpeedMs} ms)
                  <input
                    type="range"
                    min={5}
                    max={200}
                    step={5}
                    value={selectedRegion.autoPitch.retuneSpeedMs}
                    aria-label="Retune speed in milliseconds"
                    aria-valuetext={`${selectedRegion.autoPitch.retuneSpeedMs} milliseconds`}
                    onChange={(e) => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, retuneSpeedMs: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
                <label className="field">
                  Humanize / Natural Vibrato ({selectedRegion.autoPitch.humanize}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={selectedRegion.autoPitch.humanize}
                    aria-label="Vocal humanization percentage"
                    aria-valuetext={`${selectedRegion.autoPitch.humanize} percent`}
                    onChange={(e) => updateSelected((r) => ({ ...r, autoPitch: { ...r.autoPitch, humanize: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
              </div>
            </div>
          )}

          {/* 5. FUNCTIONAL DELAY & FEEDBACK */}
          {activeSection === 'delay' && (
            <div className="stack" role="tabpanel" aria-label="Delay and Feedback controls">
              <div className="row space-between">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.delay.enabled}
                    aria-label="Enable Delay and Feedback"
                    onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, enabled: e.target.checked } }))}
                  />
                  <strong>Enable Delay &amp; Feedback</strong>
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.delay.pingPong === true}
                    aria-label="Enable ping-pong delay, bouncing each repeat between the speakers"
                    onChange={(e) =>
                      updateSelected((r) => ({
                        ...r,
                        delay: { ...r.delay, pingPong: e.target.checked, enabled: e.target.checked ? true : r.delay.enabled },
                      }))
                    }
                  />
                  Ping-Pong (repeat bounces left / right)
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.delay.stereo}
                    disabled={selectedRegion.delay.pingPong === true}
                    aria-label="Enable independent Left and Right Stereo Delay"
                    onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, stereo: e.target.checked } }))}
                  />
                  Independent Stereo Left / Right Delay
                </label>
              </div>

              <div className="row" role="group" aria-label="Delay presets">
                {(Object.keys(DELAY_PRESETS) as Exclude<DelayPresetId, 'custom'>[]).map((presetKey) => {
                  const preset = DELAY_PRESETS[presetKey];
                  return (
                    <button
                      key={presetKey}
                      type="button"
                      className={selectedRegion.delay.preset === presetKey ? 'btn primary' : 'btn'}
                      onClick={() => {
                        updateSelected((r) => ({
                          ...r,
                          delay: { ...preset.config, enabled: true, preset: presetKey },
                        }));
                        store.announce(`Applied ${preset.label} delay preset`);
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {!selectedRegion.delay.stereo ? (
                <label className="field">
                  Delay Time ({selectedRegion.delay.delayMs} ms)
                  <input
                    type="range"
                    min={10}
                    max={1500}
                    step={5}
                    value={selectedRegion.delay.delayMs}
                    aria-label="Delay time in milliseconds"
                    aria-valuetext={`${selectedRegion.delay.delayMs} milliseconds`}
                    onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, delayMs: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
              ) : (
                <div className="grid-2">
                  <label className="field">
                    Left Channel Delay ({selectedRegion.delay.leftDelayMs} ms)
                    <input
                      type="range"
                      min={10}
                      max={1500}
                      step={5}
                      value={selectedRegion.delay.leftDelayMs}
                      aria-label="Left channel delay in milliseconds"
                      aria-valuetext={`${selectedRegion.delay.leftDelayMs} milliseconds`}
                      onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, leftDelayMs: Number(e.target.value), preset: 'custom' } }), false)}
                    />
                  </label>
                  <label className="field">
                    Right Channel Delay ({selectedRegion.delay.rightDelayMs} ms)
                    <input
                      type="range"
                      min={10}
                      max={1500}
                      step={5}
                      value={selectedRegion.delay.rightDelayMs}
                      aria-label="Right channel delay in milliseconds"
                      aria-valuetext={`${selectedRegion.delay.rightDelayMs} milliseconds`}
                      onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, rightDelayMs: Number(e.target.value), preset: 'custom' } }), false)}
                    />
                  </label>
                </div>
              )}

              <div className="grid-3">
                <label className="field">
                  Feedback ({selectedRegion.delay.feedback}% — safe damped)
                  <input
                    type="range"
                    min={0}
                    max={85}
                    step={1}
                    value={selectedRegion.delay.feedback}
                    aria-label="Delay feedback percentage"
                    aria-valuetext={`${selectedRegion.delay.feedback} percent`}
                    onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, feedback: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
                <label className="field">
                  Delay Wet Mix ({selectedRegion.delay.wet}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={selectedRegion.delay.wet}
                    aria-label="Delay wet mix percentage"
                    aria-valuetext={`${selectedRegion.delay.wet} percent`}
                    onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, wet: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
                <label className="field">
                  Dry Signal ({selectedRegion.delay.dry}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={selectedRegion.delay.dry}
                    aria-label="Delay dry signal percentage"
                    aria-valuetext={`${selectedRegion.delay.dry} percent`}
                    onChange={(e) => updateSelected((r) => ({ ...r, delay: { ...r.delay, dry: Number(e.target.value), preset: 'custom' } }), false)}
                  />
                </label>
              </div>
            </div>
          )}

          {/* 6. ADDITIONAL VOCAL EFFECTS & PRESETS */}
          {activeSection === 'effects' && (
            <div className="stack" role="tabpanel" aria-label="Additional vocal effects">
              <div className="row" role="group" aria-label="Quick vocal effect presets">
                {(Object.keys(VOCAL_EFFECT_PRESETS) as VocalEffectPresetId[]).map((presetKey) => {
                  const preset = VOCAL_EFFECT_PRESETS[presetKey];
                  return (
                    <button
                      key={presetKey}
                      type="button"
                      className="btn"
                      onClick={() => {
                        updateSelected((r) => ({
                          ...r,
                          effects: preset.apply(r.effects),
                          // A preset whose sound includes an echo sets the delay
                          // too. Applying only the effects half would leave
                          // Cinematic Ambience sounding like a plain hall.
                          delay: preset.delay ? preset.delay(r.delay) : r.delay,
                        }));
                        store.announce(
                          preset.delay
                            ? `Applied ${preset.label} vocal effect preset with delay`
                            : `Applied ${preset.label} vocal effect preset`,
                        );
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {/* Grand Hall Vocal: a large hall that stays dry-forward, so the
                  lead stays upfront. This is the answer to "pre-delay alone
                  still sounds like a small room" - size and dry/wet do the
                  work, not the delay. */}
              <div className="subpanel stack" role="group" aria-label="Grand Hall Vocal preset">
                <strong>Grand Hall Vocal</strong>
                <p className="hint">
                  A large, wide hall with a long smooth tail, set dry-forward so the lead
                  vocal stays upfront. Large space and a long decay do the work here —
                  pre-delay only keeps consonants out of the wash.
                </p>
                <button
                  type="button"
                  className="btn"
                  aria-label="Apply Grand Hall Vocal preset: compressor, de-esser, 40 millisecond pre-delay and a large hall reverb at 26 percent wet"
                  onClick={() => {
                    const preset = createGrandHallVocalPreset();
                    updateSelected((r) => ({ ...r, effects: preset.effects }));
                    store.announce('Applied Grand Hall Vocal');
                  }}
                >
                  Apply Grand Hall Vocal
                </button>
              </div>

              {/* Cinematic Ambience: the full reusable preset, for vocals and instruments */}
              <div className="subpanel stack" role="group" aria-label="Cinematic Ambience preset">
                <strong>Cinematic Ambience</strong>
                <p className="hint">
                  Wide, warm hall space with no pitch correction. Pick a starting point, then tweak
                  anything below. Spoken keeps words clearest, singing gets the longest tail, and an
                  instrument keeps its own dynamics.
                </p>
                <div className="row" role="group" aria-label="Cinematic Ambience starting points">
                  {(['spoken', 'singing', 'instrument'] as const).map((target) => (
                    <button
                      key={target}
                      type="button"
                      className="btn"
                      aria-label={`Apply Cinematic Ambience for ${target === 'spoken' ? 'spoken cues' : target === 'singing' ? 'sustained singing' : 'melodic instruments'}`}
                      onClick={() => {
                        const preset = createCinematicPreset(target);
                        const { effects: presetEffects, delay: presetDelay } = applyCinematicPreset(preset);
                        updateSelected((r) => ({ ...r, effects: presetEffects, delay: presetDelay }));
                        store.announce(`Applied Cinematic Ambience for ${target}`);
                      }}
                    >
                      {target === 'spoken' ? 'Spoken' : target === 'singing' ? 'Singing' : 'Instrument'}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn"
                    aria-label="Save the current chain as a Cinematic Ambience preset"
                    onClick={() => {
                      // Reads the region's CURRENT values rather than a stock
                      // default, so "save" saves what the user actually hears.
                      const preset: CinematicAmbiencePreset = {
                        ...createCinematicPreset('spoken'),
                        id: `cinematic-ambience-user-${Date.now()}`,
                        name: 'My Cinematic Ambience',
                        builtIn: false,
                        settings: settingsFromEffects(selectedRegion.effects),
                        delay: { ...selectedRegion.delay },
                      };
                      void store.saveCinematicPreset(preset);
                    }}
                  >
                    Save as preset
                  </button>
                </div>
                {(store.settings.customCinematicPresets ?? []).length > 0 && (
                  <div className="row" role="group" aria-label="Saved Cinematic Ambience presets">
                    <span className="row-caption">Saved:</span>
                    {(store.settings.customCinematicPresets ?? []).map((saved) => (
                      <button
                        key={saved.id}
                        type="button"
                        className="btn"
                        aria-label={`Apply saved preset ${saved.name}`}
                        onClick={() => {
                          const { effects: e, delay: d } = applyCinematicPreset(saved);
                          updateSelected((r) => ({ ...r, effects: e, delay: d }));
                          store.announce(`Applied saved preset ${saved.name}`);
                        }}
                      >
                        {saved.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Reverb */}
              <div className="subpanel stack">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.effects.reverb.enabled}
                    aria-label="Enable Reverb"
                    onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, reverb: { ...r.effects.reverb, enabled: e.target.checked } } }))}
                  />
                  <strong>Reverb ({selectedRegion.effects.reverb.style.toUpperCase()})</strong>
                </label>
                <div className="grid-3">
                  <label className="field">
                    Style
                    <select
                      value={selectedRegion.effects.reverb.style}
                      aria-label="Reverb style"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, reverb: { ...r.effects.reverb, style: e.target.value as ReverbStyle } } }))}
                    >
                      <option value="room">Room Reverb</option>
                      <option value="hall">Hall Reverb</option>
                      <option value="plate">Plate Reverb</option>
                    </select>
                  </label>
                  <label className="field">
                    Decay ({selectedRegion.effects.reverb.seconds.toFixed(1)} s)
                    <input
                      type="range"
                      min={0.4}
                      /* 8 s matches the engine's cap. At 4.5 s a large hall
                         could not be dialled in by hand at all. */
                      max={8}
                      step={0.1}
                      value={selectedRegion.effects.reverb.seconds}
                      aria-label="Reverb decay seconds"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, reverb: { ...r.effects.reverb, seconds: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Reverb Wet ({selectedRegion.effects.reverb.wet}%)
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={selectedRegion.effects.reverb.wet}
                      aria-label="Reverb wet mix percentage"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, reverb: { ...r.effects.reverb, wet: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>
                <div className="grid-3">
                  {/* Size is the control that makes a space large or small.
                      Decay alone cannot do it: a long decay on a small size is
                      a small room ringing, which is the complaint this answers. */}
                  <label className="field">
                    Space Size ({selectedRegion.effects.reverb.size ?? 50}%)
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={selectedRegion.effects.reverb.size ?? 50}
                      aria-label={`Reverb space size, ${selectedRegion.effects.reverb.size ?? 50} percent`}
                      aria-valuetext={
                        (selectedRegion.effects.reverb.size ?? 50) < 30
                          ? `small room, ${selectedRegion.effects.reverb.size ?? 50} percent`
                          : (selectedRegion.effects.reverb.size ?? 50) < 65
                            ? `medium room, ${selectedRegion.effects.reverb.size ?? 50} percent`
                            : `large hall, ${selectedRegion.effects.reverb.size ?? 50} percent`
                      }
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, reverb: { ...r.effects.reverb, size: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Pre-Delay ({selectedRegion.effects.reverb.preDelayMs} ms)
                    <input
                      type="range"
                      min={0}
                      max={80}
                      step={1}
                      value={selectedRegion.effects.reverb.preDelayMs}
                      aria-label="Reverb pre-delay milliseconds"
                      aria-valuetext={`${selectedRegion.effects.reverb.preDelayMs} milliseconds`}
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, reverb: { ...r.effects.reverb, preDelayMs: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Tail Low Cut ({selectedRegion.effects.reverb.lowCutHz ?? 0} Hz)
                    <input
                      type="range"
                      min={0}
                      max={300}
                      step={5}
                      value={selectedRegion.effects.reverb.lowCutHz ?? 0}
                      aria-label="Reverb tail low cut, in hertz"
                      aria-valuetext={
                        (selectedRegion.effects.reverb.lowCutHz ?? 0) === 0
                          ? 'off'
                          : `${selectedRegion.effects.reverb.lowCutHz} hertz, removes rumble from the tail`
                      }
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, reverb: { ...r.effects.reverb, lowCutHz: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>
              </div>

              {/* Chorus & Doubler & Stereo Widener */}
              <div className="grid-3">
                <div className="subpanel stack">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={selectedRegion.effects.chorus.enabled}
                      aria-label="Enable Stereo Chorus"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, chorus: { ...r.effects.chorus, enabled: e.target.checked } } }))}
                    />
                    <strong>Chorus</strong>
                  </label>
                  <label className="field">
                    Rate ({selectedRegion.effects.chorus.rateHz.toFixed(1)} Hz)
                    <input
                      type="range"
                      min={0.2}
                      max={4}
                      step={0.1}
                      value={selectedRegion.effects.chorus.rateHz}
                      aria-label="Chorus rate in Hz"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, chorus: { ...r.effects.chorus, rateHz: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Wet ({selectedRegion.effects.chorus.wet}%)
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={selectedRegion.effects.chorus.wet}
                      aria-label="Chorus wet mix percentage"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, chorus: { ...r.effects.chorus, wet: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>

                <div className="subpanel stack">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={selectedRegion.effects.doubler.enabled}
                      aria-label="Enable Vocal Doubler"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, doubler: { ...r.effects.doubler, enabled: e.target.checked } } }))}
                    />
                    <strong>Doubler</strong>
                  </label>
                  <label className="field">
                    Delay ({selectedRegion.effects.doubler.delayMs} ms)
                    <input
                      type="range"
                      min={8}
                      max={45}
                      step={1}
                      value={selectedRegion.effects.doubler.delayMs}
                      aria-label="Doubler delay in milliseconds"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, doubler: { ...r.effects.doubler, delayMs: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Wet ({selectedRegion.effects.doubler.wet}%)
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={selectedRegion.effects.doubler.wet}
                      aria-label="Doubler wet mix percentage"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, doubler: { ...r.effects.doubler, wet: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>

                <div className="subpanel stack">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={selectedRegion.effects.stereoWidener.enabled}
                      aria-label="Enable Stereo Widener"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, stereoWidener: { ...r.effects.stereoWidener, enabled: e.target.checked } } }))}
                    />
                    <strong>Stereo Widener</strong>
                  </label>
                  <label className="field">
                    Width ({selectedRegion.effects.stereoWidener.width}%)
                    <input
                      type="range"
                      min={0}
                      max={200}
                      step={5}
                      value={selectedRegion.effects.stereoWidener.width}
                      aria-label="Stereo widener width percentage"
                      aria-valuetext={`${selectedRegion.effects.stereoWidener.width} percent`}
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, stereoWidener: { ...r.effects.stereoWidener, width: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>
              </div>

              {/* Equalizer */}
              <div className="subpanel stack">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={selectedRegion.effects.eq.enabled}
                    aria-label="Enable 4-Band Vocal Equalizer"
                    onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, eq: { ...r.effects.eq, enabled: e.target.checked } } }))}
                  />
                  <strong>Equalizer (4-Band Vocal EQ)</strong>
                </label>
                <div className="grid-2">
                  <label className="field">
                    Low 180 Hz ({selectedRegion.effects.eq.lowDb > 0 ? '+' : ''}{selectedRegion.effects.eq.lowDb.toFixed(1)} dB)
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={selectedRegion.effects.eq.lowDb}
                      aria-label="Equalizer low band gain in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, eq: { ...r.effects.eq, lowDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Mid 1 kHz ({selectedRegion.effects.eq.midDb > 0 ? '+' : ''}{selectedRegion.effects.eq.midDb.toFixed(1)} dB)
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={selectedRegion.effects.eq.midDb}
                      aria-label="Equalizer mid band gain in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, eq: { ...r.effects.eq, midDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Presence 3.2 kHz ({selectedRegion.effects.eq.presenceDb > 0 ? '+' : ''}{selectedRegion.effects.eq.presenceDb.toFixed(1)} dB)
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={selectedRegion.effects.eq.presenceDb}
                      aria-label="Equalizer vocal presence gain in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, eq: { ...r.effects.eq, presenceDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    High Air 8 kHz ({selectedRegion.effects.eq.highDb > 0 ? '+' : ''}{selectedRegion.effects.eq.highDb.toFixed(1)} dB)
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={selectedRegion.effects.eq.highDb}
                      aria-label="Equalizer high air gain in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, eq: { ...r.effects.eq, highDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>
              </div>

              {/* Compressor & De-Esser */}
              <div className="grid-2">
                <div className="subpanel stack">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={selectedRegion.effects.compressor.enabled}
                      aria-label="Enable Vocal Compressor"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, compressor: { ...r.effects.compressor, enabled: e.target.checked } } }))}
                    />
                    <strong>Compressor</strong>
                  </label>
                  <label className="field">
                    Threshold ({selectedRegion.effects.compressor.thresholdDb} dB)
                    <input
                      type="range"
                      min={-36}
                      max={-4}
                      step={1}
                      value={selectedRegion.effects.compressor.thresholdDb}
                      aria-label="Compressor threshold in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, compressor: { ...r.effects.compressor, thresholdDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Ratio ({selectedRegion.effects.compressor.ratio.toFixed(1)}:1)
                    <input
                      type="range"
                      min={1.5}
                      max={10}
                      step={0.5}
                      value={selectedRegion.effects.compressor.ratio}
                      aria-label="Compressor ratio"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, compressor: { ...r.effects.compressor, ratio: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Makeup Gain ({selectedRegion.effects.compressor.makeupDb.toFixed(1)} dB)
                    <input
                      type="range"
                      min={0}
                      max={12}
                      step={0.5}
                      value={selectedRegion.effects.compressor.makeupDb}
                      aria-label="Compressor makeup gain in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, compressor: { ...r.effects.compressor, makeupDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>

                <div className="subpanel stack">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={selectedRegion.effects.deEsser.enabled}
                      aria-label="Enable De-Esser"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, deEsser: { ...r.effects.deEsser, enabled: e.target.checked } } }))}
                    />
                    <strong>De-Esser</strong>
                  </label>
                  <label className="field">
                    Threshold ({selectedRegion.effects.deEsser.thresholdDb} dB)
                    <input
                      type="range"
                      min={-36}
                      max={-6}
                      step={1}
                      value={selectedRegion.effects.deEsser.thresholdDb}
                      aria-label="De-esser threshold in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, deEsser: { ...r.effects.deEsser, thresholdDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Max Reduction ({selectedRegion.effects.deEsser.reductionDb} dB)
                    <input
                      type="range"
                      min={0}
                      max={15}
                      step={1}
                      value={selectedRegion.effects.deEsser.reductionDb}
                      aria-label="De-esser reduction in dB"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, deEsser: { ...r.effects.deEsser, reductionDb: Number(e.target.value) } } }), false)}
                    />
                  </label>
                  <label className="field">
                    Frequency ({selectedRegion.effects.deEsser.frequencyHz} Hz)
                    <input
                      type="range"
                      min={4500}
                      max={9000}
                      step={250}
                      value={selectedRegion.effects.deEsser.frequencyHz}
                      aria-label="De-esser sibilance frequency in Hz"
                      onChange={(e) => updateSelected((r) => ({ ...r, effects: { ...r.effects, deEsser: { ...r.effects.deEsser, frequencyHz: Number(e.target.value) } } }), false)}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
