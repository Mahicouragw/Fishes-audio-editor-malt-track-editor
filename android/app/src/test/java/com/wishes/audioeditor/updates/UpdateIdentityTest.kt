package com.wishes.audioeditor.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The rules that stop the installer from being handed an APK that cannot
 * replace the installed app. Android reports all of these as the same
 * "problem parsing the package", so each one is decided here with its own
 * message instead.
 */
class UpdateIdentityTest {

    private val installed = ApkIdentity(
        packageName = "com.wishes.audioeditor",
        versionCode = 142,
        signerSha256 = "70:B7:A8:11:22:33:44:55",
    )

    private fun check(
        apk: ApkIdentity = installed.copy(versionCode = 145),
        installedPackage: String = "com.wishes.audioeditor",
        installedVersionCode: Long = 142,
        installedSigner: String = "70:B7:A8:11:22:33:44:55",
    ) = UpdateIdentity.check(apk, installedPackage, installedVersionCode, installedSigner)

    @Test
    fun `a newer build from the same signer is accepted`() {
        assertNull(check())
    }

    @Test
    fun `a different package is refused`() {
        val failure = check(apk = installed.copy(packageName = "com.example.other", versionCode = 145))
        assertNotNull(failure)
        assertEquals(UpdateStage.APK_IDENTITY, failure!!.stage)
        assertTrue(failure.message.contains("different app"))
    }

    @Test
    fun `the same version or an older one is refused`() {
        assertEquals(UpdateStage.APK_IDENTITY, check(apk = installed.copy(versionCode = 142))!!.stage)
        assertEquals(UpdateStage.APK_IDENTITY, check(apk = installed.copy(versionCode = 100))!!.stage)
    }

    @Test
    fun `a different signing certificate is refused`() {
        val failure = check(apk = installed.copy(versionCode = 145, signerSha256 = "AA:BB"))
        assertNotNull(failure)
        assertEquals(UpdateStage.APK_IDENTITY, failure!!.stage)
        assertTrue(failure.message.contains("different key"))
    }

    @Test
    fun `fingerprints compare regardless of case and separators`() {
        // keytool prints colons, apksigner prints none; both are the same key.
        val a = UpdateIdentity.normaliseFingerprint("70:B7:A8:11")
        val b = UpdateIdentity.normaliseFingerprint("70b7a811")
        assertEquals(a, b)
        assertNull(check(apk = installed.copy(versionCode = 145, signerSha256 = "70b7a81122334455")))
    }

    @Test
    fun `an unreadable installed signer does not block a valid update`() {
        // Better to let the update through than to refuse every update because
        // one device could not report its own fingerprint.
        assertNull(check(installedSigner = ""))
    }

    @Test
    fun `a failure carries a loggable stage and detail`() {
        val failure = check(apk = installed.copy(versionCode = 140))!!
        assertEquals("apk-identity", failure.stage.tag)
        assertTrue(failure.logLine().contains("stage=apk-identity"))
        assertTrue(failure.logLine().contains("detail="))
    }
}
