/**
 * Changelog expansion for the update manifest.
 *
 * Kept separate from `write-version-manifest.mjs` because that script writes a
 * file as soon as it runs; these functions are pure, so the behaviour that
 * matters — "the notes describe the version being released, not the previous
 * one" — can be asserted by a test instead of discovered by a user reading a
 * stale panel.
 *
 * The notes live in `app-version.properties`, the file every release already
 * has to edit. They used to live in the Android workflow as a hardcoded
 * default, which is why 1.5.4 shipped with 1.5.3's text.
 */

/** Split a properties file into raw key/value pairs, ignoring comments. */
export function parseProps(text) {
  return Object.fromEntries(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const i = line.indexOf('=');
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      }),
  );
}

/**
 * Expand `{var:name}` against the properties, and `{git:count}` /
 * `{git:count+N}` / `{git:count-N}` against the published version code.
 *
 * Placeholders exist so a note like "version code 175 (v1.5.5)" cannot drift
 * out of step with the version it describes.
 */
export function expand(text, props, code) {
  return text.replace(/\{(var|git):([^}]+)\}/g, (whole, kind, spec) => {
    if (kind === 'var') {
      if (!(spec in props)) throw new Error(`changelog refers to unknown variable "${spec}"`);
      return props[spec];
    }
    const m = /^count(?:\s*([+-])\s*(\d+))?$/.exec(spec.trim());
    if (!m) throw new Error(`unknown git placeholder "{git:${spec}}"`);
    const delta = m[1] === '+' ? Number(m[2]) : m[1] === '-' ? -Number(m[2]) : 0;
    return String(code + delta);
  });
}

/**
 * Build the `changelog` string: the template with `{changelog}` replaced by the
 * numbered `changelogN` lines, each expanded.
 *
 * Throws rather than returning empty text: an empty changelog would make the
 * panel fall back to "Bug fixes and improvements", which is precisely the
 * uninformative outcome this is here to prevent.
 */
export function buildChangelog(props, code) {
  const template = props.changelogTemplate;
  if (!template) {
    throw new Error('app-version.properties has no changelogTemplate; the update panel would show stale notes');
  }

  const numbered = Object.keys(props)
    .map((key) => /^changelog(\d+)$/.exec(key))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);

  if (numbered.length === 0) throw new Error('app-version.properties has no changelog lines');

  const bullets = numbered.map((n) => `- ${expand(props[`changelog${n}`], props, code)}`).join('\n');
  return expand(template, props, code).replace('{changelog}', bullets);
}
