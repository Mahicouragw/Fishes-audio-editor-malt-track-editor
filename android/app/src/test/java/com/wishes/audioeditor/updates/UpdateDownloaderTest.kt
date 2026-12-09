package com.wishes.audioeditor.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * The download and validation rules, tested on the JVM.
 *
 * Each test here corresponds to a way a real download has failed in the field —
 * a redirect that lands on an HTML page, a truncated transfer, a CDN edge that
 * serves a stale file — and would otherwise reach the installer as the generic
 * "There was a problem while parsing the package".
 */
class UpdateDownloaderTest {

    private fun tempFile(): File = File.createTempFile("update", ".apk").also { it.deleteOnExit() }

    private fun apkZip(entries: Map<String, ByteArray> = mapOf(
        "AndroidManifest.xml" to ByteArray(32),
        "META-INF/CERT.RSA" to ByteArray(32),
    )): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            entries.forEach { (name, bytes) ->
                zip.putNextEntry(ZipEntry(name))
                zip.write(bytes)
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    // ---------------------------------------------------------------- redirects

    @Test
    fun `a redirect is recognised and resolved against the redirecting url`() {
        assertTrue(UpdateChecks.isRedirect(301))
        assertTrue(UpdateChecks.isRedirect(302))
        assertTrue(UpdateChecks.isRedirect(307))
        assertTrue(UpdateChecks.isRedirect(308))
        assertFalse(UpdateChecks.isRedirect(200))
        assertFalse(UpdateChecks.isRedirect(206))

        assertEquals(
            "https://objects.githubusercontent.com/x.apk?token=1",
            UpdateDownloader.resolveRedirect(
                "https://github.com/o/r/releases/download/v1/a.apk",
                "https://objects.githubusercontent.com/x.apk?token=1",
            ),
        )
        // A relative Location resolves per RFC 3986: `..` pops one path segment
        // from the *base*, which is /releases/download/v1/ -> /releases/download/.
        assertEquals(
            "https://github.com/o/r/releases/download/token.apk",
            UpdateDownloader.resolveRedirect("https://github.com/o/r/releases/download/v1/a.apk", "../token.apk"),
        )
    }

    @Test
    fun `a redirect that still carries a body is rejected rather than saved`() {
        val failure = UpdateDownloader.validate(
            UpdateDownloader.Response(302, "text/html", null, 0, ByteArrayInputStream(ByteArray(0))),
            "https://example.test/a.apk",
        )
        assertNotNull(failure)
        assertEquals(UpdateStage.HTTP, failure!!.stage)
    }

    // ------------------------------------------------------ partial responses

    @Test
    fun `a partial content response is rejected before anything is written`() {
        // 206 means the server sent a fragment. Android cannot parse a fragment,
        // and the installer reports exactly the message this whole path exists
        // to avoid.
        val failure = UpdateDownloader.validate(
            UpdateDownloader.Response(206, "application/vnd.android.package-archive", null, 1024, ByteArrayInputStream(ByteArray(0))),
            "https://example.test/a.apk",
        )
        assertNotNull(failure)
        assertEquals(UpdateStage.HTTP, failure!!.stage)
        assertTrue(failure.message.contains("part"))
    }

    @Test
    fun `an html or json error page with status 200 is rejected`() {
        for (type in listOf("text/html; charset=utf-8", "application/json", "text/plain")) {
            val failure = UpdateDownloader.validate(
                UpdateDownloader.Response(200, type, null, 512, ByteArrayInputStream(ByteArray(0))),
                "https://example.test/a.apk",
            )
            assertNotNull("$type must be rejected", failure)
            assertEquals(UpdateStage.HTTP, failure!!.stage)
        }
    }

    @Test
    fun `a gzip encoded body is rejected because its length is the compressed size`() {
        val failure = UpdateDownloader.validate(
            UpdateDownloader.Response(200, "application/octet-stream", "gzip", 2048, ByteArrayInputStream(ByteArray(0))),
            "https://example.test/a.apk",
        )
        assertNotNull(failure)
        assertEquals(UpdateStage.HTTP, failure!!.stage)
    }

    @Test
    fun `a normal apk response passes`() {
        assertNull(
            UpdateDownloader.validate(
                UpdateDownloader.Response(200, "application/vnd.android.package-archive", null, 4_000_000, ByteArrayInputStream(ByteArray(0))),
                "https://example.test/a.apk",
            ),
        )
    }

    @Test
    fun `a 404 and a 500 are distinct failures from a bad file`() {
        for (status in listOf(404, 500, 403)) {
            val failure = UpdateDownloader.validate(
                UpdateDownloader.Response(status, null, null, -1, ByteArrayInputStream(ByteArray(0))),
                "https://example.test/a.apk",
            )
            assertNotNull(failure)
            assertEquals(UpdateStage.HTTP, failure!!.stage)
        }
    }

    // ------------------------------------------------------------------- sizes

    @Test
    fun `a body shorter than its content-length is a truncation`() {
        val failure = UpdateChecks.sizeProblem(received = 3_000_000, declared = 4_000_000)
        assertNotNull(failure)
        assertEquals(UpdateStage.SIZE, failure!!.stage)
        assertTrue(failure.message.contains("stopped early"))
    }

    @Test
    fun `a body with no content-length is accepted if it is a plausible size`() {
        // Chunked transfers report -1. That is not evidence of truncation, so it
        // must not be treated as one.
        assertNull(UpdateChecks.sizeProblem(received = 3_000_000, declared = -1))
    }

    @Test
    fun `a tiny or absurd file is refused`() {
        assertEquals(UpdateStage.SIZE, UpdateChecks.sizeProblem(1024, -1)!!.stage)
        assertEquals(UpdateStage.SIZE, UpdateChecks.sizeProblem(UpdateChecks.MAX_APK_BYTES + 1, -1)!!.stage)
    }

    @Test
    fun `writing the body reports progress and finishes on the promised name`() {
        val target = tempFile()
        val body = ByteArrayInputStream(ByteArray(300_000) { 1 })
        var lastReceived = 0L
        val written = UpdateDownloader.writeBody(
            body = body,
            target = target,
            declaredLength = 300_000L,
            onProgress = { received, _ -> lastReceived = received },
        )
        assertEquals(300_000L, written)
        assertEquals(300_000L, target.length())
        assertEquals(300_000L, lastReceived)
        // No .part file is left behind for the next launch to trip over.
        assertFalse(File(target.parentFile, target.name + ".part").exists())
    }

    @Test
    fun `cancelling mid-stream removes the partial file and never renames it`() {
        val dir = File.createTempFile("updates", "").let { it.delete(); it.mkdirs(); it }
        val target = File(dir, "update.apk")
        var read = 0
        val body = object : java.io.InputStream() {
            override fun read(): Int = throw IOException("unused")
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (read > 4) return -1
                read++
                b.fill(7, off, off + len)
                return len
            }
        }
        var calls = 0
        try {
            UpdateDownloader.writeBody(
                body = body,
                target = target,
                declaredLength = -1L,
                shouldCancel = { calls++ > 1 },
            )
            org.junit.Assert.fail("expected CancelledDownload")
        } catch (_: UpdateDownloader.CancelledDownload) {
            // expected
        }
        assertFalse("a cancelled download must not become update.apk", target.exists())
        assertFalse(File(dir, "update.apk.part").exists())
    }

    // -------------------------------------------------------------------- hash

    @Test
    fun `a checksum mismatch is rejected with the expected and actual hashes`() {
        val failure = UpdateChecks.hashProblem(
            actual = "aaaa",
            expected = "bbbb",
        )
        assertNotNull(failure)
        assertEquals(UpdateStage.HASH, failure!!.stage)
        assertTrue("the detail must carry both hashes for a bug report", failure.detail!!.contains("expected=bbbb"))
        assertTrue(failure.detail!!.contains("actual=aaaa"))
    }

    @Test
    fun `a matching checksum passes, and no published checksum is not an error`() {
        assertNull(UpdateChecks.hashProblem("ABCD", "abcd"))
        assertNull(UpdateChecks.hashProblem("abcd", null))
        assertNull(UpdateChecks.hashProblem("abcd", "  "))
    }

    @Test
    fun `the file hash is stable and matches the byte hash`() {
        val file = tempFile()
        file.writeBytes(ByteArray(100_000) { (it % 251).toByte() })
        assertEquals(UpdateChecks.sha256Hex(file.readBytes()), UpdateChecks.sha256OfFile(file))
    }

    // -------------------------------------------------------------- apk format

    @Test
    fun `an html page saved as an apk is caught by the zip magic`() {
        assertFalse(UpdateChecks.looksLikeZip("<!doctype html>".toByteArray()))
        assertTrue(UpdateChecks.looksLikeZip(apkZip().copyOf(2)))
    }

    @Test
    fun `a truncated apk fails the archive check`() {
        val file = tempFile()
        val full = apkZip(mapOf(
            "AndroidManifest.xml" to ByteArray(4096),
            "classes.dex" to ByteArray(65536) { 3 },
            "META-INF/CERT.RSA" to ByteArray(64),
        ))
        // Keep the start of the zip but drop the central directory at the end,
        // which is exactly what a stopped-mid-download file looks like.
        file.writeBytes(full.copyOf(full.size - 30))
        val failure = UpdateDownloader.validateArchive(file)
        assertNotNull(failure)
        assertEquals(UpdateStage.APK_FORMAT, failure!!.stage)
    }

    @Test
    fun `an apk without a manifest is refused`() {
        val file = tempFile()
        file.writeBytes(apkZip(mapOf("classes.dex" to ByteArray(4), "META-INF/CERT.RSA" to ByteArray(4))))
        val failure = UpdateDownloader.validateArchive(file)
        assertNotNull(failure)
        assertEquals(UpdateStage.APK_FORMAT, failure!!.stage)
        assertTrue(failure.message.contains("manifest"))
    }

    @Test
    fun `an unsigned apk is refused before the installer sees it`() {
        val file = tempFile()
        file.writeBytes(apkZip(mapOf("AndroidManifest.xml" to ByteArray(8), "classes.dex" to ByteArray(8))))
        val failure = UpdateDownloader.validateArchive(file)
        assertNotNull(failure)
        assertEquals(UpdateStage.APK_FORMAT, failure!!.stage)
        assertTrue(failure.message.contains("signed"))
    }

    @Test
    fun `a complete signed apk passes every format check`() {
        val file = tempFile()
        file.writeBytes(apkZip())
        assertNull(UpdateDownloader.validateArchive(file))
    }

    @Test
    fun `a missing file is a format failure, not a crash`() {
        val failure = UpdateDownloader.validateArchive(File("/nonexistent/update.apk"))
        assertNotNull(failure)
        assertEquals(UpdateStage.APK_FORMAT, failure!!.stage)
    }
}
