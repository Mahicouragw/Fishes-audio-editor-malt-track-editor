import { useEffect, useRef, useState } from 'react';

export interface CreateTrackMenuProps {
  disabled?: boolean;
  onVoiceRecording: () => void;
  onImportFile: (file: File) => void;
  onInstrument: () => void;
}

/**
 * Compact 3-option "Create New Track" selection menu.
 * Does NOT create any track until the user explicitly chooses one of:
 *   1. Voice Recording
 *   2. Import Audio / File
 *   3. Instrument
 */
export function CreateTrackMenu({
  disabled = false,
  onVoiceRecording,
  onImportFile,
  onInstrument,
}: CreateTrackMenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleChooseVoice = () => {
    setOpen(false);
    onVoiceRecording();
  };

  const handleChooseImport = () => {
    setOpen(false);
    fileInputRef.current?.click();
  };

  const handleChooseInstrument = () => {
    setOpen(false);
    onInstrument();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onImportFile(file);
  };

  return (
    <div className="create-track-menu" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-primary"
        aria-label="Create New Track"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="create-track-menu-list"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        + Create New Track
      </button>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,video/*"
        aria-label="Import audio or video file for new track"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />

      {open && (
        <div
          id="create-track-menu-list"
          className="create-track-popover"
          role="menu"
          aria-label="Create New Track options"
        >
          <button
            type="button"
            role="menuitem"
            className="create-track-item"
            aria-label="Voice Recording — create clean dry voice track"
            onClick={handleChooseVoice}
          >
            <span className="create-track-item-title">Voice Recording</span>
            <span className="create-track-item-desc">Dry mic track (Auto-Pitch &amp; effects OFF)</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="create-track-item"
            aria-label="Import Audio or File — import audio onto a new track"
            onClick={handleChooseImport}
          >
            <span className="create-track-item-title">Import Audio / File</span>
            <span className="create-track-item-desc">Load WAV, MP3, M4A, or video audio</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="create-track-item"
            aria-label="Instrument — open sampled instruments and piano keyboard"
            onClick={handleChooseInstrument}
          >
            <span className="create-track-item-title">Instrument</span>
            <span className="create-track-item-desc">Grand Piano, Strings, Tabla &amp; more</span>
          </button>
        </div>
      )}
    </div>
  );
}
