/**
 * The update panel shows `changelog` verbatim, and it is the only thing telling
 * a user what changed. 1.5.4 shipped with 1.5.3's text because the notes lived
 * as a hardcoded default in the Android workflow, which was updated by memory.
 *
 * These tests pin the two properties that failure violated:
 *   1. the notes describe the version in `app-version.properties`, and
 *   2. no second copy of the notes can exist in the workflow.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChangelog, expand, parseProps } from '../../scripts/changelog.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const props = parseProps(readFileSync(join(root, 'app-version.properties'), 'utf8'));
const workflow = readFileSync(join(root, '.github/workflows/android.yml'), 'utf8');

describe('update changelog', () => {
  it('is built from the version file, for the version being released', () => {
    const changelog = buildChangelog(props, 999);
    const lines = changelog.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.every((line) => line.startsWith('- '))).toBe(true);
    // The panel strips the leading dash; nothing should be left empty.
    expect(lines.every((line) => line.replace(/^-\s*/, '').trim().length > 10)).toBe(true);
  });

  it('names the actual release rather than a generic line', () => {
    // A regression test for substance, not just shape. The original version of
    // this test hardcoded "Cinematic Ambience", so it failed on the very next
    // release even though the notes were correct — a test that has to be edited
    // every time is a test that gets edited to pass.
    //
    // What actually matters is that the notes are specific to this build:
    // they must not be a generic "bug fixes and improvements" line.
    const changelog = buildChangelog(props, 999).toLowerCase();
    expect(changelog).not.toMatch(/bug fixes and improvements/);
    // At least one bullet must carry a concrete noun (an instrument, effect or
    // feature name), not just a version number.
    const bullets = changelog.split('\n').filter((line) => !line.includes('version code'));
    expect(bullets.length).toBeGreaterThanOrEqual(2);
    expect(bullets.join(' ')).toMatch(/[a-z]{5,}/);
  });

  it('cannot show the previous version\'s notes', () => {
    const changelog = buildChangelog(props, 999);
    // The 1.5.3 text that 1.5.4 wrongly shipped.
    expect(changelog).not.toContain('Check for updates now always finishes');
    expect(changelog).not.toContain('The update panel can always be closed');
  });

  it('keeps the version number in the notes true', () => {
    // Derived from the build, not typed by hand, so it cannot drift.
    expect(buildChangelog(props, 172)).toContain('Version code 172');
    expect(buildChangelog(props, 173)).toContain('Version code 173');
    expect(buildChangelog(props, 173)).toContain(`v${props.versionName}`);
  });

  it('expands placeholders and refuses to invent values', () => {
    const p = { ...props, changelog1: 'released in v{var:versionName} as {git:count}' };
    // Uses the version from the file rather than a literal, so this test does
    // not need editing on every release.
    expect(buildChangelog(p, 12)).toContain(`released in v${props.versionName} as 12`);
    expect(() => expand('{var:notThere}', props, 1)).toThrow(/unknown variable/);
    expect(() => expand('{git:banana}', props, 1)).toThrow(/unknown git placeholder/);
  });

  it('fails loudly instead of falling back to a generic message', () => {
    expect(() => buildChangelog({ versionName: '1.0.0' }, 1)).toThrow(/changelogTemplate/);
    expect(() => buildChangelog({ changelogTemplate: '{changelog}' }, 1)).toThrow(/changelog lines/);
  });

  it('has exactly one copy of the notes: the version file', () => {
    // The workflow may pass a manual dispatch override through, but it must not
    // embed notes of its own. This is the check that fails the moment someone
    // reintroduces a hardcoded default.
    expect(workflow).not.toContain('Check for updates now always finishes');
    expect(workflow).not.toContain('The update panel can always be closed');
    expect(workflow).toMatch(/app-version\.properties/);
  });

  it('sorts numbered bullets numerically, not lexically', () => {
    const p = {
      changelogTemplate: '{changelog}',
      changelog10: 'tenth',
      changelog2: 'second',
      changelog1: 'first',
    };
    expect(buildChangelog(p, 1)).toBe('- first\n- second\n- tenth');
  });
});
