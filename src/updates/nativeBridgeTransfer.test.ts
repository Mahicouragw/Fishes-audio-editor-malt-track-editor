import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  downloadExportNative,
  shareExportNative,
  canShareFiles,
} from './nativeBridge';

type Bridge = {
  saveExport: (base64: string, fileName: string, mimeType: string, requestId: string) => void;
  downloadExport: (base64: string, fileName: string, mimeType: string, requestId: string) => void;
};

function installBridge(replyResult: string, capture?: { calls: unknown[][] }) {
  const bridge: Bridge = {
    saveExport: (_b, _n, _m, id) => {
      capture?.calls.push(['saveExport', id]);
      setTimeout(() => {
        window.wishesNativeReply?.(id, JSON.stringify({ type: 'save-export', result: replyResult }));
      }, 0);
    },
    downloadExport: (_b, _n, _m, id) => {
      capture?.calls.push(['downloadExport', id]);
      setTimeout(() => {
        window.wishesNativeReply?.(id, JSON.stringify({ type: 'download-export', result: replyResult }));
      }, 0);
    },
  };
  (window as unknown as { WishesNative: Bridge }).WishesNative = bridge;
  return bridge;
}

const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' });

describe('export download & share bridge (the Download button must DOWNLOAD)', () => {
  beforeEach(() => {
    delete (window as unknown as { WishesNative?: Bridge }).WishesNative;
  });
  afterEach(() => {
    delete (window as unknown as { WishesNative?: Bridge }).WishesNative;
  });

  it('downloadExportNative resolves when the file lands on the device', async () => {
    const capture = { calls: [] as unknown[][] };
    installBridge('ok:song.wav', capture);
    const name = await downloadExportNative(blob, 'song.wav', 'audio/wav');
    expect(name).toBe('song.wav');
    expect(capture.calls[0][0]).toBe('downloadExport');
  });

  it('downloadExportNative accepts the share-sheet fallback (ok-share:) but never a silent failure', async () => {
    installBridge('ok-share:song.wav');
    const name = await downloadExportNative(blob, 'song.wav', 'audio/wav');
    expect(name).toBe('song.wav');
  });

  it('downloadExportNative rejects with the native error message', async () => {
    installBridge('error:the device refused the download');
    await expect(downloadExportNative(blob, 'song.wav', 'audio/wav')).rejects.toThrow(
      /refused the download/,
    );
  });

  it('shareExportNative inside the app goes through the native share sheet', async () => {
    const capture = { calls: [] as unknown[][] };
    installBridge('ok:song.wav', capture);
    await shareExportNative(blob, 'song.wav', 'audio/wav');
    expect(capture.calls[0][0]).toBe('saveExport');
  });

  it('shareExportNative in a browser uses the Web Share API — and never runs automatically', async () => {
    const share = vi.fn(async (_data: { files?: File[] }) => {});
    const original = navigator.share;
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
    try {
      expect(canShareFiles()).toBe(true);
      await shareExportNative(blob, 'song.wav', 'audio/wav');
      expect(share).toHaveBeenCalledTimes(1);
      const data = share.mock.calls[0][0];
      expect(data.files?.[0]?.name).toBe('song.wav');
    } finally {
      Object.defineProperty(navigator, 'share', { value: original, configurable: true, writable: true });
    }
  });
});
