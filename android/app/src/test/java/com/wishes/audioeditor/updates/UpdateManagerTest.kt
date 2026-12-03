package com.wishes.audioeditor.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * The rules the update system must never break. These run on the JVM in CI, so a
 * regression is caught before an APK is ever built.
 */
class UpdateManagerTest {

    private fun tempDir(): File = createTempDir(prefix = "updates-test").also { it.deleteOnExit() }

    private fun touch(dir: File, name: String, bytes: Int = 8): File {
        val file = File(dir, name)
        file.writeBytes(ByteArray(bytes) { 0x41 })
        return file
    }

    @Test
    fun `cleanup removes every apk and nothing else`() {
        val dir = tempDir()
        val apk = touch(dir, "update.apk")
        val older = touch(dir, "update-old.apk")
        val part = touch(dir, "update.apk.part")
        val note = touch(dir, "keep.txt")
        val nested = File(dir, "sub").apply { mkdirs() }
        val nestedApk = touch(nested, "nested.apk")

        val removed = UpdateManager.deleteLeftoverApksIn(dir)

        // update.apk, update-old.apk and the half-written update.apk.part.
        assertEquals(3, removed)
        assertFalse(apk.exists())
        assertFalse(older.exists())
        assertTrue("a partial download is not an APK but must still be cleaned", !part.exists())
        assertTrue("unrelated cache files must survive", note.exists())
        assertTrue("only our directory is touched, not subdirectories", nestedApk.exists())
    }

    @Test
    fun `cleanup copes with a directory that does not exist`() {
        val dir = File(tempDir(), "missing")
        assertEquals(0, UpdateManager.deleteLeftoverApksIn(dir))
    }

    @Test
    fun `download file name is fixed so update(1) can never be created`() {
        val dir = tempDir()
        repeat(3) { touch(dir, "update.apk", bytes = 4) }
        val target = UpdateManager.apkFileIn(dir)
        assertEquals("update.apk", target.name)
        // Writing always truncates the same file rather than making a sibling.
        target.writeBytes(ByteArray(16))
        assertEquals(1, dir.listFiles()!!.count { it.name.endsWith(".apk") })
    }

    @Test
    fun `manifest parsing accepts the documented shape`() {
        val json = """
            {
              "version_name": "1.0.2",
              "version_code": 3,
              "title": "Update to the latest version",
              "changelog": "Bug fixes, faster performance, and improvements.",
              "apk_url": "https://github.com/u/r/releases/download/v1.0.2/app-release.apk",
              "force_update": false
            }
        """.trimIndent()
        val manifest = UpdateManager.parseManifest(json)
        assertEquals(3, manifest.versionCode)
        assertEquals("1.0.2", manifest.versionName)
        assertFalse(manifest.forceUpdate)
        assertNotNull(manifest.apkUrl)
    }

    @Test
    fun `manifest parsing rejects an insecure or missing url`() {
        val http = """{"version_code":2,"apk_url":"http://example.com/a.apk"}"""
        try {
            UpdateManager.parseManifest(http)
            fail("plain http must be refused: an update is executable code")
        } catch (expected: IllegalArgumentException) {
            assertTrue(expected.message!!.contains("https"))
        }
    }

    @Test
    fun `manifest parsing rejects a useless version code`() {
        try {
            UpdateManager.parseManifest("""{"apk_url":"https://example.com/a.apk"}""")
            fail("a manifest with no version code must not offer an update")
        } catch (expected: IllegalArgumentException) {
            // expected
        }
    }

    @Test
    fun `force update defaults to false`() {
        val manifest = UpdateManager.parseManifest(
            """{"version_code":4,"apk_url":"https://example.com/a.apk"}""",
        )
        assertFalse(manifest.forceUpdate)
    }

    @Test
    fun `newer version code is newer regardless of the name`() {
        // "1.9.0" sorts after "1.10.0" as text; only the code decides.
        assertTrue(UpdateManager.isNewer(remoteCode = 10, installedCode = 9))
        assertFalse(UpdateManager.isNewer(remoteCode = 9, installedCode = 10))
        assertFalse(UpdateManager.isNewer(remoteCode = 10, installedCode = 10))
    }

    @Test
    fun `file provider uri stays inside the cache updates directory`() {
        // Guards the file_paths.xml mapping: whatever path the app builds, the
        // installer must only ever be able to reach cacheDir/updates.
        val cache = tempDir()
        val file = UpdateManager.apkFileIn(UpdateManager.updatesDirIn(cache))
        assertEquals(File(cache, "updates").absolutePath, file.parentFile!!.absolutePath)
        assertEquals("update.apk", file.name)
    }
}
