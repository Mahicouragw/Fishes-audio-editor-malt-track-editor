/**
 * Types for `scripts/changelog.mjs`, which the update-manifest script and its
 * test share.
 */

/** Raw key/value pairs from a properties file, comments dropped. */
export type Props = Record<string, string>;

/** Split a properties file into raw key/value pairs, ignoring comments. */
export function parseProps(text: string): Props;

/**
 * Expand `{var:name}` against `props`, and `{git:count}` / `{git:count+N}` /
 * `{git:count-N}` against `code`. Throws on an unknown placeholder.
 */
export function expand(text: string, props: Props, code: number): string;

/**
 * Build the manifest `changelog`: `changelogTemplate` with `{changelog}`
 * replaced by the numbered `changelogN` lines. Throws when the template or the
 * lines are missing, so a release cannot ship empty notes.
 */
export function buildChangelog(props: Props, code: number): string;
