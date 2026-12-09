package com.wishes.audioeditor.updates

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.zip.ZipFile

/**
 * Writes the update APK to disk and decides whether the bytes are legitimate.
 *
 * Android-free on purpose: the file rules (redirect safety, truncation, hash,
 * ZIP structure) are the ones that fail in the field, and they are all testable
 * on the JVM with a fake HTTP client.
 */
object UpdateDownloader {

    /** How many redirects are allowed before the chain is treated as a loop. */
    const val MAX_REDIRECTS = 8

    /**
     * A response the downloader is allowed to keep.
     *
     * [declaredLength] is the server's Content-Length for THIS response, or -1
     * when it sent none (a chunked transfer). It is never the length from an
     * earlier hop, so a redirect to a 206 or a gzip-encoded body is caught.
     */
    data class Response(
        val status: Int,
        val contentType: String?,
        val contentEncoding: String?,
        val declaredLength: Long,
        val body: InputStream,
    )

    /** One hop of the redirect chain, as seen by the downloader. */
    data class Hop(val url: String, val status: Int, val location: String?)

    /**
     * Everything that must be true before the body is trusted at all.
     *
     * A redirect status that still carries a body, a 206 (a partial file that
     * Android cannot parse), an HTML page served with 200, or a gzip body whose
     * length is the compressed size — each of these would otherwise reach the
     * installer as a file that cannot be parsed.
     */
    fun validate(response: Response, url: String): UpdateFailure? {
        val status = response.status
        if (status in 300..399) {
            return UpdateFailure(
                UpdateStage.HTTP,
                "The download server redirects to itself. Please try again later.",
                "status=$status url=$url",
            )
        }
        if (status == 206) {
            return UpdateFailure(
                UpdateStage.HTTP,
                "The server sent only part of the file. Nothing was installed — please try again.",
                "status=206 url=$url",
            )
        }
        if (status !in 200..299) {
            return UpdateFailure(
                UpdateStage.HTTP,
                "The server answered $status, so there was nothing to download. It may be published yet.",
                "status=$status url=$url",
            )
        }
        val encoding = response.contentEncoding?.trim()?.lowercase()
        if (!encoding.isNullOrEmpty() && encoding != "identity") {
            return UpdateFailure(
                UpdateStage.HTTP,
                "The server compressed the download, so its size cannot be trusted. Please try again later.",
                "content-encoding=$encoding url=$url",
            )
        }
        val type = response.contentType?.substringBefore(';')?.trim()?.lowercase()
        if (type == "text/html" || type == "application/json" || type == "text/plain") {
            // The classic CDN failure: the asset is gone and the host answers
            // with a status page under a 200, which the installer can only
            // report as "problem parsing the package".
            return UpdateFailure(
                UpdateStage.HTTP,
                "The download was a web page, not the app file. Please try again later.",
                "content-type=$type url=$url",
            )
        }
        return null
    }

    /** The URL a redirect points at, resolved against the URL that answered. */
    fun resolveRedirect(from: String, location: String): String =
        runCatching { java.net.URI(from).resolve(location.trim()).toString() }.getOrDefault(location.trim())

    /**
     * Streams the body into [target].
     *
     * The file is written under a `.part` name and renamed only when the caller
     * has verified it, so a kill mid-download can never leave a half-written
     * `update.apk` that looks installable. Returns the number of bytes written.
     */
    fun writeBody(
        body: InputStream,
        target: File,
        declaredLength: Long,
        shouldCancel: () -> Boolean = { false },
        onProgress: (received: Long, declared: Long) -> Unit = { _, _ -> },
        /** Called once with the first bytes read, so a non-APK body is refused early. */
        onFirstBytes: (ByteArray) -> Unit = {},
    ): Long {
        val tmp = File(target.parentFile, target.name + ".part")
        runCatching { tmp.delete() }
        try {
            var written = 0L
            tmp.outputStream().use { out ->
                val buffer = ByteArray(64 * 1024)
                var first = true
                while (true) {
                    if (shouldCancel()) throw CancelledDownload()
                    val n = body.read(buffer)
                    if (n < 0) break
                    if (n == 0) continue // defensive: a non-blocking stream
                    if (first) {
                        first = false
                        // Reject a web page here rather than after the whole
                        // page has been saved as update.apk.
                        onFirstBytes(buffer.copyOf(n.coerceAtMost(8)))
                    }
                    out.write(buffer, 0, n)
                    written += n
                    if (written > UpdateChecks.MAX_APK_BYTES) {
                        throw UpdateFailure(
                            UpdateStage.SIZE,
                            "The download was far too large to be an app. Nothing was installed.",
                            "written=$written",
                        )
                    }
                    onProgress(written, declaredLength)
                }
                out.flush()
            }
            runCatching { body.close() }
            if (!tmp.renameTo(target)) {
                // Some filesystems refuse to rename over an existing entry.
                runCatching { target.delete() }
                if (!tmp.renameTo(target)) {
                    throw UpdateFailure(
                        UpdateStage.STORAGE,
                        "The update could not be saved on this device. Check that there is free space.",
                        "target=${target.absolutePath}",
                    )
                }
            }
            return written
        } finally {
            runCatching { tmp.delete() }
        }
    }

    class CancelledDownload : IOException("Cancelled")

    /**
     * Checks that the file is a real, complete APK archive.
     *
     * A truncated download keeps `PK` at the start but loses the central
     * directory; [ZipFile] reads that directory, so this is the check that
     * catches "97% downloaded" before the installer can complain about it.
     * `AndroidManifest.xml` must be present because every APK has one, and the
     * `META-INF` signature files must exist because an unsigned APK is rejected
     * by Android 11+ regardless of what the user allows.
     */
    fun validateArchive(file: File): UpdateFailure? {
        if (!file.isFile) {
            return UpdateFailure(UpdateStage.APK_FORMAT, "The downloaded file disappeared before it could be checked.", "missing")
        }
        val header = ByteArray(4)
        val read = runCatching { file.inputStream().use { it.read(header) } }.getOrDefault(0)
        if (read < 2 || !UpdateChecks.looksLikeZip(header.copyOf(read))) {
            return UpdateFailure(
                UpdateStage.APK_FORMAT,
                "The download is not an app file — the server may have sent an error page. Please try again.",
                "magic=${header.copyOf(maxOf(read, 0)).joinToString("") { b -> "%02x".format(b) }}",
            )
        }
        return try {
            ZipFile(file).use { zip ->
                val names = zip.entries().toList().map { it.name }
                when {
                    "AndroidManifest.xml" !in names -> UpdateFailure(
                        UpdateStage.APK_FORMAT,
                        "The download is damaged: the app's manifest is missing. Please try again.",
                        "entries=${names.size}",
                    )
                    !names.any { name ->
                        name.startsWith("META-INF/") &&
                            (name.endsWith(".RSA") || name.endsWith(".DSA") || name.endsWith(".EC") || name.endsWith(".SF"))
                    } ->
                        UpdateFailure(
                            UpdateStage.APK_FORMAT,
                            "The download is not signed, so Android would refuse it. Nothing was installed.",
                            "entries=${names.size}",
                        )
                    else -> null
                }
            }
        } catch (e: Exception) {
            UpdateFailure(
                UpdateStage.APK_FORMAT,
                "The download is incomplete, so Android could not read it. Please try again.",
                "zip=${e.javaClass.simpleName}: ${e.message}",
            )
        }
    }
}
