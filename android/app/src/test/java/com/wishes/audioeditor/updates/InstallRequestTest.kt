package com.wishes.audioeditor.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The shape of the install request.
 *
 * OEM installer builds differ in where they read the file grant from — some use
 * `Intent.data`, others only the `ClipData` — and a grant one of them cannot see
 * looks exactly like a corrupt file: the generic "There was a problem while
 * parsing the package". Production builds its Intent *from* the spec asserted
 * here, so this test pins the request the device will actually send.
 */
class InstallRequestTest {

    private val authority = "com.wishes.audioeditor.updates"
    private val uri = "content://$authority/update.apk"

    private fun spec() = InstallRequest.spec(uri)

    private fun problems(spec: InstallSpec = spec()) = InstallRequest.problems(spec, authority)

    @Test
    fun `a well formed request has no problems`() {
        assertEquals(emptyList<String>(), problems())
    }

    @Test
    fun `the uri is in both data and clipdata`() {
        assertEquals(uri, spec().uri)
        assertEquals(
            "the clip must carry the same URI, because some installers read only that",
            spec().uri,
            spec().clipUri,
        )
        assertTrue(problems(spec().copy(clipUri = "content://$authority/other.apk")).any { it.contains("same file") })
    }

    @Test
    fun `read permission and new-task are both granted`() {
        assertTrue(spec().flags and InstallRequest.PERMISSION_FLAGS != 0)
        assertTrue(spec().flags and InstallRequest.ACTIVITY_FLAGS != 0)
        // A literal 0, not a named constant: a `const val` of zero folds into
        // `false` at compile time and the lambda would then report no problems.
        assertTrue(problems(spec().copy(flags = 0)).any { it.contains("FLAG_GRANT_READ_URI_PERMISSION") })
    }

    @Test
    fun `the type is the package archive type`() {
        assertEquals("application/vnd.android.package-archive", spec().mime)
        assertTrue(problems(spec().copy(mime = "text/plain")).any { it.contains("typed") })
        assertTrue(problems(spec().copy(mime = "*/*")).any { it.contains("typed") })
    }

    @Test
    fun `only this app's provider may be used`() {
        val evil = "content://com.example.evil/update.apk"
        assertTrue(
            problems(spec().copy(uri = evil, clipUri = evil)).any { it.contains("provider") },
        )
    }

    @Test
    fun `a file uri is refused`() {
        // file:// URIs throw FileUriExposedException on Android 7+ and some
        // installers refuse them outright; the provider exists to avoid that.
        assertTrue(
            problems(spec().copy(uri = "file:///data/update.apk", clipUri = "file:///data/update.apk"))
                .any { it.contains("content://") },
        )
    }

    @Test
    fun `the action is VIEW`() {
        assertEquals("android.intent.action.VIEW", spec().action)
        assertTrue(problems(spec().copy(action = "android.intent.action.SEND")).any { it.contains("VIEW") })
    }

    @Test
    fun `the request asks to be attributed to this app`() {
        assertTrue(
            "an installer's unknown-source sheet needs to know who asked",
            spec().notUnknownSource,
        )
    }
}
