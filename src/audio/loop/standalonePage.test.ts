import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..', '..');
const pagePath = join(root, 'public', 'loop-studio', 'index.html');
const samplePath = join(root, 'public', 'audio', 'loop-sample.m4a');

/**
 * The loop studio is a standalone page. These checks are cheap and they guard
 * the ways a standalone page quietly stops working:
 *  - the file is not where the URL says it is,
 *  - its audio reference no longer resolves,
 *  - or it grows a dependency on the app's build (it must not: the whole point
 *    is that it runs with no bundler, so it can be opened from a WebView).
 */
describe('the standalone loop studio page', () => {
  it('exists where it is served from', () => {
    expect(existsSync(pagePath)).toBe(true);
  });

  it('references its audio with a path that resolves from its own folder', () => {
    const html = readFileSync(pagePath, 'utf8');
    expect(html).toContain('../audio/loop-sample.m4a');
    expect(existsSync(samplePath)).toBe(true);
  });

  it('is genuinely self-contained: no module imports, no CDN', () => {
    const html = readFileSync(pagePath, 'utf8');
    // A classic <script> tag, not <script type="module">, so it runs from
    // file:// and from a WebView asset loader without a bundler.
    expect(html).not.toMatch(/<script[^>]+type="module"/);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toContain('cdn.');
    expect(html).not.toContain('unpkg');
  });

  it('offers all 24 scales and both qualities', () => {
    const html = readFileSync(pagePath, 'utf8');
    const classes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    for (const pc of classes) expect(html).toContain(`${pc}'`); // in PITCH_CLASSES
    expect(html).toContain('MAJOR = [0,2,4,5,7,9,11]');
    expect(html).toContain('MINOR = [0,2,3,5,7,8,10]');
  });

  it('loops gaplessly and fades rather than cutting', () => {
    const html = readFileSync(pagePath, 'utf8');
    const js = html.slice(html.indexOf('<script>'));
    expect(js).toMatch(/\.loop = true/);
    // Stop must ramp before stopping, or it clicks.
    expect(js).toMatch(/linearRampToValueAtTime\(0, now \+ 0\.18\)/);
    expect(js).toMatch(/src\.stop\(now \+ 0\.2\)/);
  });

  it('never schedules a gain CURVE, which throws if one is still running', () => {
    // setValueCurveAtTime() raises InvalidStateError when a curve overlaps
    // another on the same AudioParam. Changing scale twice quickly - the exact
    // behaviour of someone auditioning keys - is therefore enough to break a
    // crossfade built on curves. Linear ramps can be rescheduled at will.
    const html = readFileSync(pagePath, 'utf8');
    const js = html.slice(html.indexOf('<script>'));
    expect(js).not.toMatch(/\.setValueCurveAtTime\(/);
    expect(js).toMatch(/linearRampToValueAtTime/);
  });

  it('declares a viewport for mobile WebView and respects 44px touch targets', () => {
    const html = readFileSync(pagePath, 'utf8');
    expect(html).toContain('width=device-width');
    expect(html).toContain('--tap: 44px');
    expect(html).toContain('viewport-fit=cover');
  });
});
