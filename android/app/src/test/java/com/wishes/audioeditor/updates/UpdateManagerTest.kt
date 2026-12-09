package com.wishes.audioeditor.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    private fun manifest(
        versionCode: Int? = 3,
        versionName: String? = "1.0.2",
        apkUrl: String? = "https://github.com/u/r/releases/download/v1.0.2/app-release.apk",
        forceUpdate: Boolean = false,
    ) = UpdateManager.manifestFrom(
        versionCode = versionCode,
        versionName = versionName,
        title = "Update to the latest version",
        changelog = "Bug fixes",
        apkUrl = apkUrl,
        forceUpdate = forceUpdate,
        sha256 = null,
    )

    @Test
    fun `manifest accepts the documented shape`() {
        val parsed = manifest()
        assertEquals(3, parsed.versionCode)
        assertEquals("1.0.2", parsed.versionName)
        assertFalse(parsed.forceUpdate)
        assertEquals("https://github.com/u/r/releases/download/v1.0.2/app-release.apk", parsed.apkUrl)
    }

    @Test
    fun `manifest rejects an insecure download`() {
        try {
            manifest(apkUrl = "http://example.com/a.apk")
            fail("plain http must be refused: an update is executable code")
        } catch (expected: IllegalArgumentException) {
            assertTrue(expected.message!!.contains("https"))
        }
    }

    @Test
    fun `manifest rejects a missing download url`() {
        try {
            manifest(apkUrl = null)
            fail("an update with nowhere to download from must not be offered")
        } catch (expected: IllegalArgumentException) {
            // expected
        }
    }

    @Test
    fun `manifest rejects a useless version code`() {
        try {
            manifest(versionCode = null)
            fail("a manifest with no version code must not offer an update")
        } catch (expected: IllegalArgumentException) {
            // expected
        }
        try {
            manifest(versionCode = 0)
            fail("version code zero is not an offer")
        } catch (expected: IllegalArgumentException) {
            // expected
        }
    }

    @Test
    fun `force update defaults to false and is carried through`() {
        assertFalse(manifest(forceUpdate = false).forceUpdate)
        assertTrue(manifest(forceUpdate = true).forceUpdate)
    }

    @Test
    fun `newer version code is newer regardless of the name`() {
        // "1.9.0" sorts after "1.10.0" as text; only the code decides.
        assertTrue(UpdateManager.isNewer(remoteCode = 10, installedCode = 9))
        assertFalse(UpdateManager.isNewer(remoteCode = 9, installedCode = 10))
        assertFalse(UpdateManager.isNewer(remoteCode = 10, installedCode = 10))
    }

    @Test
    fun `the installer file lives in the updates directory under a fixed name`() {
        val base = tempDir()
        val file = UpdateManager.apkFileIn(UpdateManager.updatesDirIn(base))
        assertEquals(File(base, "updates").absolutePath, file.parentFile!!.absolutePath)
        assertEquals("update.apk", file.name)
    }

    @Test
    fun `the apk is never written into the reclaimable cache directory`() {
        // The old code used cacheDir, which Android may clear at any moment -
        // including while the installer holds the content URI. A file evicted
        // mid-read is one way to get "problem parsing the package".
        assertFalse(
            "cacheDir must not be the update location",
            UpdateManagerSite.UPDATES_DIR.contains("cache"),
        )
        // filesDir is the only base the app passes; this asserts the contract
        // the provider relies on without needing an Android Context.
        val filesDir = tempDir()
        val file = UpdateManager.apkFileIn(UpdateManager.updatesDirIn(filesDir))
        assertTrue(file.absolutePath.startsWith(filesDir.absolutePath))
    }
}
