/**
 * Files shared INTO the app.
 *
 * The Android shell registers Wishes Audio Editor in the system share sheet
 * (AndroidManifest intent-filters). When the user shares an audio file from
 * any app — Files, WhatsApp, a file manager — MainActivity hands it to the
 * page through `window.wishesReceiveSharedFile(name, mime, base64)`, and this
 * module turns it back into a real `File` the editor can decode and import.
 */

/** Shared files above this are refused (the shell says so out loud). */
export const MAX_SHARED_FILE_BYTES = 64 * 1024 * 1024;

/** Base64 → bytes (no padding assumptions, works in every WebView). */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Rebuilds a shared file from the shell's payload. Throws on an oversized
 * payload so the caller can say so instead of freezing the tab.
 */
export function sharedFileFromBase64(
  name: string,
  mime: string,
  base64: string,
  maxBytes: number = MAX_SHARED_FILE_BYTES,
): File {
  const bytes = base64ToBytes(base64);
  if (bytes.length > maxBytes) {
    throw new Error('The shared file is too large (the limit is 64 MB)');
  }
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new File([buffer], name || 'shared audio', { type: mime || 'audio/mpeg' });
}

/**
 * Installs the receiver the native shell calls. Safe to call repeatedly — it
 * only ever replaces its own handler.
 */
export function installSharedFileReceiver(handler: (file: File) => void | Promise<void>): void {
  if (typeof window === 'undefined') return;
  window.wishesReceiveSharedFile = (name: string, mime: string, base64: string) => {
    try {
      void handler(sharedFileFromBase64(name, mime, base64));
    } catch (e) {
      // The handler's own error path announces; nothing to do here.
      void e;
    }
  };
}
