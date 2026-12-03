package com.wishes.audioeditor

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The shell refuses to load anything except the app's own assets and the three
 * places the editor legitimately streams from. This is what keeps a backend
 * status page, an admin dashboard or any other host out of the user's face.
 */
class NavigationPolicyTest {

    @Test
    fun `instrument and release hosts are allowed`() {
        assertTrue(MainActivity.isAllowedRemote("https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/piano-mp3/C4.mp3"))
        assertTrue(MainActivity.isAllowedRemote("https://oramics.github.io/sampled/DM/TR-808/samples/BD.wav"))
        assertTrue(MainActivity.isAllowedRemote("https://raw.githubusercontent.com/tidalcycles/Dirt-Samples/master/tabla2/te.wav"))
        assertTrue(MainActivity.isAllowedRemote("https://github.com/o/r/releases/download/v1/app.apk"))
        assertTrue(MainActivity.isAllowedRemote("https://objects.githubusercontent.com/x"))
        assertTrue(MainActivity.isAllowedRemote("https://mahicouragw.github.io/Fishes-audio-editor-malt-track-editor/version.json"))
    }

    @Test
    fun `the separation host is not navigable`() {
        assertFalse(MainActivity.isAllowedRemote("https://fishes-audio-editor-malt-track.onrender.com/health"))
        assertFalse(MainActivity.isAllowedRemote("https://fishes-audio-editor-malt-track.onrender.com/docs"))
        assertFalse(MainActivity.isAllowedRemote("https://dashboard.render.com/"))
    }

    @Test
    fun `plain http is always refused`() {
        // An update is executable code, and samples over http could be tampered
        // with in transit. The allow-list is https-only by construction.
        assertFalse(MainActivity.isAllowedRemote("http://gleitz.github.io/x.mp3"))
        assertFalse(MainActivity.isAllowedRemote("http://github.com/o/r/releases/download/v1/app.apk"))
    }

    @Test
    fun `a lookalike host does not slip through the suffix check`() {
        assertFalse(MainActivity.isAllowedRemote("https://evil-gleitz.github.io.attacker.com/x"))
        assertFalse(MainActivity.isAllowedRemote("https://github.io.evil.com/x"))
        assertFalse(MainActivity.isAllowedRemote("https://notgithub.com/x"))
    }

    @Test
    fun `malformed urls are refused rather than thrown`() {
        assertFalse(MainActivity.isAllowedRemote("not a url"))
        assertFalse(MainActivity.isAllowedRemote(""))
        assertFalse(MainActivity.isAllowedRemote("javascript:alert(1)"))
    }
}
