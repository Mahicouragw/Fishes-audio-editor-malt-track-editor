import { useEffect, useRef, useState } from 'react';
import {
  downloadInstrumentSamples,
  downloadStyleSamples,
  isInstrumentDownloaded,
  isStyleDownloaded,
} from '../audio/sampleDownload';

/**
 * The "download it once, play it forever" button the player asked for.
 *
 * Select a style (or an instrument), press Download, and every sample it needs
 * lands in the app's local storage — from then on it plays offline, after
 * close and reopen, with nothing left to fetch. The button shows the truth:
 * "Saved offline" only when EVERY sample is really in the store.
 */

type State = 'checking' | 'ready' | 'busy' | 'done' | 'partial';

function SampleDownloadButton({
  what,
  isDownloaded,
  download,
}: {
  /** e.g. "Christmas Lights" — for the accessible label. */
  what: string;
  isDownloaded: () => Promise<boolean>;
  download: (onProgress: (done: number, total: number) => void) => Promise<{ failed: number }>;
}) {
  const [state, setState] = useState<State>('checking');
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(0);
  const alive = useRef(true);
  // The callbacks are inline arrows; re-running the check on every render
  // would loop. They are read through this ref, and the effect re-checks only
  // when the TARGET changes.
  const fns = useRef({ isDownloaded, download });
  fns.current = { isDownloaded, download };

  useEffect(() => {
    alive.current = true;
    setState('checking');
    fns.current
      .isDownloaded()
      .then((ok) => {
        if (alive.current) setState(ok ? 'done' : 'ready');
      })
      .catch(() => {
        if (alive.current) setState('ready');
      });
    return () => {
      alive.current = false;
    };
  }, [what]);

  const run = async () => {
    setState('busy');
    setDone(0);
    setTotal(0);
    setFailed(0);
    try {
      const report = await fns.current.download((d, t) => {
        if (alive.current) {
          setDone(d);
          setTotal(t);
        }
      });
      if (!alive.current) return;
      setFailed(report.failed);
      setState(report.failed === 0 ? 'done' : 'partial');
    } catch {
      if (alive.current) setState('partial');
    }
  };

  if (state === 'checking') {
    return (
      <button type="button" className="btn btn-xs" disabled aria-label={`Checking samples for ${what}`}>
        …
      </button>
    );
  }

  const label =
    state === 'busy'
      ? `Downloading ${done}/${total || '?'}…`
      : state === 'done'
        ? '✓ Saved offline'
        : state === 'partial'
          ? `⚠ ${failed} failed — retry`
          : '⬇ Download samples';

  return (
    <button
      type="button"
      className={`btn btn-xs ${state === 'done' ? 'btn-saved-offline' : ''}`}
      aria-label={`${label} — ${what}`}
      disabled={state === 'busy'}
      onClick={run}
    >
      {label}
    </button>
  );
}

/** Download button for one accompaniment style's whole sample set. */
export function StyleDownloadButton({ styleId }: { styleId: string }) {
  return (
    <SampleDownloadButton
      what={`style ${styleId}`}
      isDownloaded={() => isStyleDownloaded(styleId)}
      download={(onProgress) =>
        downloadStyleSamples(styleId, {
          onProgress: (p) => onProgress(p.done, p.total),
        })
      }
    />
  );
}

/** Download button for one instrument's samples. */
export function InstrumentDownloadButton({ instrumentId, name }: { instrumentId: string; name: string }) {
  return (
    <SampleDownloadButton
      what={name}
      isDownloaded={() => isInstrumentDownloaded(instrumentId)}
      download={(onProgress) =>
        downloadInstrumentSamples(instrumentId, {
          onProgress: (p) => onProgress(p.done, p.total),
        })
      }
    />
  );
}
