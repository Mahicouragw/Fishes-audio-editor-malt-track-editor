package com.wishes.audioeditor.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Cleanup must never take the file away from an installer that is still reading
 * it, and must never keep it forever either.
 *
 * The old code deleted the APK 15 seconds after the hand-off no matter what the
 * user did, so a slow OEM installer could lose the file mid-read (another route
 * to a parse failure) and a cancelled install could not be retried.
 */
class UpdateCleanupTest {

    private val day = 24L * 60 * 60 * 1000

    @Test
    fun `a fresh hand-off is never deleted at launch`() {
        val now = 1_000_000_000_000L
        assertFalse(UpdateCleanup.canDeleteAtLaunch(pendingSinceMs = now - 1000, nowMs = now))
    }

    @Test
    fun `a week-old hand-off is treated as a leftover`() {
        val now = 1_000_000_000_000L
        assertTrue(UpdateCleanup.canDeleteAtLaunch(pendingSinceMs = now - 8 * day, nowMs = now))
        assertFalse(UpdateCleanup.canDeleteAtLaunch(pendingSinceMs = now - 6 * day, nowMs = now))
    }

    @Test
    fun `a file with no record at all is kept, not guessed away`() {
        // The record is written before the hand-off, so no record means the file
        // is unexplained - and deleting it on a guess is what broke Retry.
        assertFalse(UpdateCleanup.canDeleteAtLaunch(pendingSinceMs = null, nowMs = 5_000))
    }

    @Test
    fun `a completed install is the signal to clean up`() {
        assertTrue(
            UpdateCleanup.shouldDelete(
                UpdateCleanup.Reason.INSTALLED_CAUGHT_UP,
                pendingSinceMs = 1,
                nowMs = 2,
                installedVersionCode = 145,
                offeredVersionCode = 145,
            ),
        )
        assertFalse(
            UpdateCleanup.shouldDelete(
                UpdateCleanup.Reason.INSTALLED_CAUGHT_UP,
                pendingSinceMs = 1,
                nowMs = 2,
                installedVersionCode = 142,
                offeredVersionCode = 145,
            ),
        )
    }

    @Test
    fun `an explicit dismissal or cancel deletes immediately`() {
        for (reason in listOf(UpdateCleanup.Reason.USER_DISMISSED, UpdateCleanup.Reason.USER_CANCELLED)) {
            assertTrue(UpdateCleanup.shouldDelete(reason, 1, 2, 142, 145))
        }
    }

    @Test
    fun `a clock that jumped backwards does not look like an old hand-off`() {
        val now = 1_000_000_000_000L
        assertFalse(UpdateCleanup.canDeleteAtLaunch(pendingSinceMs = now + 5 * day, nowMs = now))
    }

    @Test
    fun `the pending record round-trips through disk`() {
        val dir = File.createTempFile("updates", "").let { it.delete(); it.mkdirs(); it }
        assertNull("no record yet", UpdateStateSite.read(dir))

        val pending = PendingInstall(versionCode = 145, versionName = "1.5.2", handedOffAtMs = 123456789L)
        assertTrue(UpdateStateSite.write(dir, pending))
        assertEquals(pending, UpdateStateSite.read(dir))

        UpdateStateSite.clear(dir)
        assertNull(UpdateStateSite.read(dir))
    }

    @Test
    fun `a corrupt record is treated as nothing pending`() {
        // Treating it as pending would keep megabytes forever; treating it as
        // nothing can only cost a re-download.
        val dir = File.createTempFile("updates", "").let { it.delete(); it.mkdirs(); it }
        UpdateStateSite.fileIn(dir).writeText("this is not a properties file \u0000\u0001")
        assertNull(UpdateStateSite.read(dir))
    }
}
