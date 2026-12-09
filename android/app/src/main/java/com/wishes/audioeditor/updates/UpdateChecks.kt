package com.wishes.audioeditor.updates

import java.security.MessageDigest

/**
 * Rules about a downloaded file that do not need Android, so they are tested on
 * the JVM in CI before any APK is built.
 */
object UpdateChecks {

    /** An APK smaller than this cannot be a real build of this app. */
    const val MIN_APK_BYTES = 256 * 1024L
    const val MAX_APK_BYTES = 300L * 1024 * 1024

    /**
     * A 2xx body that is not a ZIP and is not declared as something else.
     *
     * This is checked as soon as the first chunk lands, so an HTML status page
     * is rejected in milliseconds instead of after a whole page is "downloaded"
     * and the installer has to make sense of it.
     */
    fun bodyProblem(firstBytes: ByteArray): UpdateFailure? {
        if (firstBytes.isEmpty()) return null // decide on the byte count instead
        if (looksLikeZip(firstBytes)) return null
        return UpdateFailure(
            UpdateStage.HTTP,
            "The download was not an app file — the server may have sent an error page. Please try again.",
            "magic=" + firstBytes.take(4).joinToString("") { "%02x".format(it) },
        )
    }

    /**
     * The first bytes of any ZIP, which an APK always is.
     *
     * A CDN error page, a login page, a JSON error and an empty response are all
     * rejected here, before the installer is ever involved. GitHub release
     * downloads redirect, and a failed redirect can land on an HTML page that
     * still arrives with HTTP 200 — the status alone proves nothing.
     */
    private val ZIP_MAGIC = byteArrayOf(0x50, 0x4B) // "PK"

    fun looksLikeZip(firstBytes: ByteArray): Boolean =
        firstBytes.size >= 2 && firstBytes[0] == ZIP_MAGIC[0] && firstBytes[1] == ZIP_MAGIC[1]

    /**
     * Whether the received size is acceptable.
     *
     * [declaredBytes] is the server's Content-Length, or -1 when it sent none.
     * A server that promises a length and then delivers a different one has
     * truncated the file (or answered with something else), and the installer
     * would report only "problem parsing the package".
     */
    fun sizeProblem(received: Long, declared: Long): UpdateFailure? = when {
        received < MIN_APK_BYTES ->
            UpdateFailure(
                UpdateStage.SIZE,
                "The download was only $received bytes, which is not an app. Please try again.",
                "received=$received min=$MIN_APK_BYTES",
            )
        received > MAX_APK_BYTES ->
            UpdateFailure(
                UpdateStage.SIZE,
                "The download was far too large to be an app. Nothing was installed.",
                "received=$received max=$MAX_APK_BYTES",
            )
        declared >= 0 && received != declared ->
            UpdateFailure(
                UpdateStage.SIZE,
                "The download stopped early ($received of $declared bytes). Please try again.",
                "received=$received declared=$declared",
            )
        else -> null
    }

    @JvmStatic
    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(bytes)
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /**
     * Streams the file: an APK is several megabytes and must not be buffered
     * whole. Named differently rather than overloaded, because
     * `sha256Hex(byteArray)` and `sha256Hex(file)` are easy to mix up at a call
     * site that only looks right.
     */
    fun sha256OfFile(file: java.io.File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /**
     * Compares the downloaded file with the hash the release manifest published.
     *
     * No published hash is not an error (and is logged), but a published hash
     * that does not match is: the bytes are not the bytes that were released,
     * so installing them would be installing something else.
     */
    fun hashProblem(actual: String, expected: String?): UpdateFailure? {
        if (expected.isNullOrBlank()) return null
        val want = expected.trim().lowercase()
        val got = actual.trim().lowercase()
        if (want == got) return null
        return UpdateFailure(
            UpdateStage.HASH,
            "The download does not match the released file, so it was not installed. Please try again.",
            "expected=$want actual=$got",
        )
    }

    /**
     * A reply is only ever a redirect status with no body; anything else that
     * claims to be a redirect is not one.
     */
    fun isRedirect(status: Int): Boolean = status in 300..399
}
