import { describe, it, expect, vi, afterEach } from 'vitest';
import { base64ToBytes, sharedFileFromBase64, installSharedFileReceiver } from './sharedFile';

function toBase64(text: string): string {
  return btoa(unescape(encodeURIComponent(text)));
}

describe('shared file receiver — share INTO the app', () => {
  afterEach(() => {
    delete (window as unknown as { wishesReceiveSharedFile?: unknown }).wishesReceiveSharedFile;
  });

  it('rebuilds the exact file from the shell payload', () => {
    const original = 'RIFFfakewav';
    const file = sharedFileFromBase64('my loop.wav', 'audio/wav', toBase64(original));
    expect(file.name).toBe('my loop.wav');
    expect(file.type).toBe('audio/wav');
    expect(file.size).toBe(original.length);
  });

  it('gives a shared audio file a usable default name and type', () => {
    const file = sharedFileFromBase64('', '', toBase64('abc'));
    expect(file.name).toBe('shared audio');
    expect(file.type).toBe('audio/mpeg');
  });

  it('refuses an oversized payload instead of freezing the app', () => {
    const big = btoa('x'.repeat(64));
    expect(() => sharedFileFromBase64('big.wav', 'audio/wav', big, 4)).toThrow(/too large/);
  });

  it('base64ToBytes round-trips bytes exactly', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    const back = base64ToBytes(btoa(binary));
    expect(Array.from(back)).toEqual(Array.from(bytes));
  });

  it('installs the window handler the native shell calls', () => {
    const seen: File[] = [];
    installSharedFileReceiver((file) => { seen.push(file); });
    expect(typeof window.wishesReceiveSharedFile).toBe('function');
    window.wishesReceiveSharedFile!('beat.mp3', 'audio/mpeg', toBase64('MP3DATA'));
    expect(seen).toHaveLength(1);
    expect(seen[0].name).toBe('beat.mp3');
    expect(seen[0].type).toBe('audio/mpeg');
  });

  it('a broken payload never crashes the app', () => {
    const handler = vi.fn();
    installSharedFileReceiver(handler);
    expect(() => window.wishesReceiveSharedFile!('x.wav', 'audio/wav', '!!!not base64!!!')).not.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});
