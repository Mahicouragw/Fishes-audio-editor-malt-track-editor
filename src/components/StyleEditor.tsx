/**
 * "My Styles" — build your own accompaniment style, the way an arranger
 * keyboard lets you pick a pattern rather than only play presets.
 *
 * A style is a 16-step grid (one 4/4 bar in sixteenth notes). Each column is a
 * step and each row is a part the sampled engine already plays:
 *
 *   Kick / Snare / Hi-hat / Ride / Tabla / Bass / Piano / Strings / Guitar
 *
 * Tapping a cell toggles that part on that step. Turning a part on keeps the
 * harmony automatic: bass, piano, strings and guitar always play the chord you
 * are holding in the left hand, so you never write notes — you write rhythm,
 * exactly like a real keyboard's style, and the melody stays in your right hand.
 *
 * Nothing here is synthesised. A saved style plays through the same
 * AccompanimentEngine and the same genuine recorded samples as the built-ins.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CustomStyle, CustomStyleStep } from '../types';
import type { ProjectStore } from '../store/projectStore';
import { registerCustomStyles } from '../audio/arranger';

type DrumId = 'kick' | 'snare' | 'hihat' | 'crash' | 'ride';
type TablaBol = 'dha' | 'dhin' | 'ge' | 'na' | 'tin' | 'tun' | 'te' | 'ke';

interface RowDef {
  id: string;
  label: string;
  /** Whether this row plays pitched chord tones (harmony is automatic). */
  pitched?: boolean;
}

const DRUM_ROWS: Array<{ id: string; label: string; drum: DrumId }> = [
  { id: 'kick', label: 'Kick', drum: 'kick' },
  { id: 'snare', label: 'Snare', drum: 'snare' },
  { id: 'hihat', label: 'Hi-hat', drum: 'hihat' },
  { id: 'ride', label: 'Ride', drum: 'ride' },
  { id: 'crash', label: 'Crash', drum: 'crash' },
];

const TABLA_ROWS: Array<{ id: string; label: string; bol: TablaBol }> = [
  { id: 'dha', label: 'Dha', bol: 'dha' },
  { id: 'dhin', label: 'Dhin', bol: 'dhin' },
  { id: 'ge', label: 'Ge', bol: 'ge' },
  { id: 'na', label: 'Na', bol: 'na' },
  { id: 'tin', label: 'Tin', bol: 'tin' },
  { id: 'ke', label: 'Ke', bol: 'ke' },
];

const PART_ROWS: RowDef[] = [
  { id: 'bass', label: 'Bass', pitched: true },
  { id: 'piano', label: 'Piano', pitched: true },
  { id: 'strings', label: 'Strings', pitched: true },
  { id: 'guitar', label: 'Guitar', pitched: true },
  { id: 'brass', label: 'Brass', pitched: true },
];

const EMPTY_STEP: CustomStyleStep = {};

function emptySteps(): CustomStyleStep[] {
  return Array.from({ length: 16 }, () => ({ ...EMPTY_STEP }));
}

/** A sensible starting groove so a brand-new style is never silent. */
function starterSteps(): CustomStyleStep[] {
  const steps = emptySteps();
  const put = (index: number, patch: CustomStyleStep) => {
    steps[index] = { ...steps[index], ...patch };
  };
  put(0, { drums: ['kick'], bass: 0, bassHoldSteps: 4 });
  put(4, { drums: ['snare', 'hihat'] });
  put(8, { drums: ['kick'], bass: 1, bassHoldSteps: 4 });
  put(12, { drums: ['snare', 'hihat'] });
  return steps;
}

function newStyleId(): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return `custom:${random}`;
}

function stepHasDrum(step: CustomStyleStep, drum: DrumId): boolean {
  return (step.drums ?? []).includes(drum);
}

function stepHasBol(step: CustomStyleStep, bol: TablaBol): boolean {
  return (step.tabla ?? []).includes(bol);
}

/** The chord-tone index a pitched row uses at this step (0-based) or -1. */
function partIndexAt(step: CustomStyleStep, part: string): number {
  const list = (step as unknown as Record<string, number[] | undefined>)[part];
  if (!Array.isArray(list) || list.length === 0) return -1;
  return list[0];
}

export function StyleEditor({
  store,
  onClose,
  onUseStyle,
  currentStyleId,
}: {
  store: ProjectStore;
  onClose: () => void;
  /** Applies the style to the live arranger and closes the editor. */
  onUseStyle: (styleId: string) => void;
  currentStyleId?: string;
}) {
  const customStyles = store.settings.customStyles ?? [];

  const [editing, setEditing] = useState<CustomStyle>(() => {
    const existing = customStyles.find((style) => style.id === currentStyleId);
    if (existing) return { ...existing, steps: existing.steps.map((step) => ({ ...step })) };
    return {
      id: newStyleId(),
      name: 'My Style',
      description: 'My own accompaniment pattern',
      tempo: 92,
      timeSig: '4/4',
      steps: starterSteps(),
      createdAt: Date.now(),
    };
  });
  const [selectedPart, setSelectedPart] = useState<string>('kick');
  const [status, setStatus] = useState('');

  const editingExisting = customStyles.some((style) => style.id === editing.id);

  // The arranger resolves patterns by id, so the list in settings has to be
  // registered before a style can be auditioned or saved-and-used.
  useEffect(() => {
    registerCustomStyles(customStyles);
  }, [customStyles]);

  // Opening the editor "from" a style must show that style, even when the
  // component was already mounted (the studio keeps it mounted while open).
  useEffect(() => {
    if (!currentStyleId) return;
    const match = (store.settings.customStyles ?? []).find((style) => style.id === currentStyleId);
    if (!match) return;
    setEditing((previous) => {
      if (previous.id === match.id) return previous;
      return { ...match, steps: match.steps.map((step) => ({ ...step })) };
    });
    // Only when the style being edited changes, not on every settings write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStyleId]);

  const toggleCell = useCallback((stepIndex: number, rowId: string) => {
    setEditing((previous) => {
      const steps = previous.steps.map((step) => ({ ...step }));
      const step = { ...(steps[stepIndex] ?? {}) };

      const drumRow = DRUM_ROWS.find((row) => row.id === rowId);
      if (drumRow) {
        const drums = new Set<DrumId>(step.drums ?? []);
        if (drums.has(drumRow.drum)) drums.delete(drumRow.drum);
        else drums.add(drumRow.drum);
        step.drums = [...drums];
        if (step.drums.length === 0) delete step.drums;
        steps[stepIndex] = step;
        return { ...previous, steps };
      }

      const tablaRow = TABLA_ROWS.find((row) => row.id === rowId);
      if (tablaRow) {
        const bols = new Set<TablaBol>(step.tabla ?? []);
        if (bols.has(tablaRow.bol)) bols.delete(tablaRow.bol);
        else bols.add(tablaRow.bol);
        step.tabla = [...bols];
        if (step.tabla.length === 0) delete step.tabla;
        steps[stepIndex] = step;
        return { ...previous, steps };
      }

      const partRow = PART_ROWS.find((row) => row.id === rowId);
      if (partRow) {
        const current = partIndexAt(step, partRow.id);
        const record = step as unknown as Record<string, number[] | number | undefined>;
        if (current >= 0) {
          // Cycle through the chord tones, then off: 0 → 1 → 2 → off.
          const next = current + 1;
          if (next > 3) {
            delete record[partRow.id];
            delete record[`${partRow.id}HoldSteps`];
          } else {
            record[partRow.id] = [next];
            record[`${partRow.id}HoldSteps`] = 4;
          }
        } else {
          record[partRow.id] = [0];
          record[`${partRow.id}HoldSteps`] = 4;
        }
        steps[stepIndex] = step;
        return { ...previous, steps };
      }

      return previous;
    });
    setStatus('');
  }, []);

  const clearBar = useCallback(() => {
    setEditing((previous) => ({ ...previous, steps: emptySteps() }));
    setStatus('Cleared the bar');
  }, []);

  const copyToVariation = useCallback(() => {
    setEditing((previous) => ({
      ...previous,
      variationB: previous.steps.map((step) => ({ ...step })),
    }));
    setStatus('Copied this bar into Main B');
  }, []);

  const save = useCallback(async () => {
    const name = editing.name.trim() || 'My Style';
    if (editing.steps.every((step) => Object.keys(step).length === 0)) {
      setStatus('Add at least one hit before saving.');
      return;
    }
    await store.saveCustomStyle({ ...editing, name, description: editing.description.trim() || 'My own style' });
    onUseStyle(editing.id);
    setStatus(`Saved "${name}" — it is now in the Style list.`);
  }, [editing, onUseStyle, store]);

  const remove = useCallback(async () => {
    if (!editingExisting) return;
    await store.deleteCustomStyle(editing.id);
    setStatus('Deleted. Pick another style.');
  }, [editing.id, editingExisting, store]);

  const startNew = useCallback(() => {
    setEditing({
      id: newStyleId(),
      name: 'My Style',
      description: 'My own accompaniment pattern',
      tempo: 92,
      timeSig: '4/4',
      steps: starterSteps(),
      createdAt: Date.now(),
    });
    setStatus('New style — tap cells to build the groove.');
  }, []);

  const editExisting = useCallback((style: CustomStyle) => {
    setEditing({
      ...style,
      steps: style.steps.map((step) => ({ ...step })),
    });
    setStatus(`Editing "${style.name}"`);
  }, []);

  const filledSteps = useMemo(
    () => editing.steps.filter((step) => Object.keys(step).length > 0).length,
    [editing.steps],
  );

  const pitchedRows = PART_ROWS;

  return (
    <section className="panel style-editor" aria-label="My accompaniment styles">
      <div className="row space-between">
        <h3 className="panel-title">My Styles</h3>
        <button type="button" className="btn btn-xs" aria-label="Close my styles" onClick={onClose}>
          Close
        </button>
      </div>

      <p className="hint">
        Tap a cell to place a part on that sixteenth-note step. Bass, Piano, Strings and Guitar
        follow the chord you hold in your left hand, so you write the <em>rhythm</em> — the harmony is
        automatic, exactly like a real arranger keyboard. Your melody stays in the right hand.
      </p>

      <div className="control-row">
        <label className="field">
          <span>Style name</span>
          <input
            type="text"
            aria-label="My style name"
            value={editing.name}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
          />
        </label>
        <label className="field">
          <span>Description</span>
          <input
            type="text"
            aria-label="My style description"
            value={editing.description}
            onChange={(e) => setEditing({ ...editing, description: e.target.value })}
          />
        </label>
        <label className="field">
          <span>Tempo: {editing.tempo} BPM</span>
          <input
            type="range"
            min={40}
            max={200}
            value={editing.tempo}
            aria-label={`My style tempo ${editing.tempo} beats per minute`}
            onChange={(e) => setEditing({ ...editing, tempo: parseInt(e.target.value, 10) })}
          />
        </label>
      </div>

      <div
        className="style-grid"
        role="grid"
        aria-label={`Style pattern grid, ${filledSteps} of 16 steps filled`}
        aria-rowcount={16}
        aria-colcount={DRUM_ROWS.length + TABLA_ROWS.length + pitchedRows.length}
      >
        <div className="style-grid-scroll">
          <table>
            <caption className="sr-only">
              16 sixteenth-note steps of one bar. Each row is one accompaniment part.
            </caption>
            <thead>
              <tr>
                <th scope="col">Part</th>
                {Array.from({ length: 16 }, (_, step) => (
                  <th key={step} scope="col" aria-label={`Step ${step + 1}`}>
                    {step % 4 === 0 ? step / 4 + 1 : '·'}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DRUM_ROWS.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.label}</th>
                  {Array.from({ length: 16 }, (_, step) => {
                    const on = stepHasDrum(editing.steps[step] ?? EMPTY_STEP, row.drum);
                    return (
                      <td key={step}>
                        <button
                          type="button"
                          className={`style-cell ${on ? 'on' : ''} ${step % 4 === 0 ? 'beat' : ''}`}
                          aria-label={`${row.label}, step ${step + 1}${on ? ', on' : ', off'}`}
                          aria-pressed={on}
                          onClick={() => toggleCell(step, row.id)}
                          onFocus={() => setSelectedPart(row.id)}
                        >
                          <span aria-hidden="true">{on ? '●' : ''}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {TABLA_ROWS.map((row) => (
                <tr key={`tabla-${row.id}`}>
                  <th scope="row">Tabla {row.label}</th>
                  {Array.from({ length: 16 }, (_, step) => {
                    const on = stepHasBol(editing.steps[step] ?? EMPTY_STEP, row.bol);
                    return (
                      <td key={step}>
                        <button
                          type="button"
                          className={`style-cell ${on ? 'on' : ''} ${step % 4 === 0 ? 'beat' : ''}`}
                          aria-label={`Tabla ${row.label}, step ${step + 1}${on ? ', on' : ', off'}`}
                          aria-pressed={on}
                          onClick={() => toggleCell(step, `tabla-${row.id}`)}
                        >
                          <span aria-hidden="true">{on ? '●' : ''}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {pitchedRows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.label}</th>
                  {Array.from({ length: 16 }, (_, step) => {
                    const index = partIndexAt(editing.steps[step] ?? EMPTY_STEP, row.id);
                    const on = index >= 0;
                    return (
                      <td key={step}>
                        <button
                          type="button"
                          className={`style-cell ${on ? 'on' : ''} ${step % 4 === 0 ? 'beat' : ''}`}
                          aria-label={
                            `${row.label}, step ${step + 1}${on ? `, chord tone ${index + 1}` : ', off'}`
                          }
                          aria-pressed={on}
                          onClick={() => toggleCell(step, row.id)}
                        >
                          <span aria-hidden="true">{on ? index + 1 : ''}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="row">
        <button type="button" className="btn" onClick={save} aria-label="Save my style and use it">
          Save &amp; Use Style
        </button>
        <button type="button" className="btn btn-xs" onClick={clearBar} aria-label="Clear all steps">
          Clear
        </button>
        <button type="button" className="btn btn-xs" onClick={copyToVariation} aria-label="Copy this bar into Main B variation">
          Copy → Main B
        </button>
        <button type="button" className="btn btn-xs" onClick={startNew} aria-label="Start a new style">
          New Style
        </button>
        {editingExisting && (
          <button type="button" className="btn btn-xs" onClick={remove} aria-label={`Delete style ${editing.name}`}>
            Delete
          </button>
        )}
      </div>

      {status && (
        <p className="hint" role="status">
          {status}
        </p>
      )}

      {customStyles.length > 0 && (
        <div className="stack" aria-label="My saved styles">
          <span className="muted small">My Styles ({customStyles.length})</span>
          {customStyles.map((style) => (
            <div key={style.id} className="row space-between">
              <span>
                {style.name} · {style.tempo} BPM
              </span>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-xs"
                  aria-label={`Edit ${style.name}`}
                  onClick={() => editExisting(style)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  aria-label={`Use ${style.name}`}
                  onClick={() => onUseStyle(style.id)}
                >
                  Use
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="muted small">
        Selected row: {selectedPart}. Each style plays on the genuine recorded instrument samples —
        no synthesis, no generated audio.
      </p>
    </section>
  );
}

export default StyleEditor;
