package com.wishes.audioeditor.updates

import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Fetches the release APK and writes it to disk.
 *
 * OkHttp rather than `HttpURLConnection` on purpose. On a cross-host redirect
 * — which is exactly what a GitHub release download is — `HttpURLConnection`
 * rebuilds the connection for the new host and can drop the entity headers, so
 * `contentLengthLong` silently becomes -1. Every byte-count check this update
 * path needs was therefore weakened by the very redirect the release depends
 * on. OkHttp exposes each response's own status, length and content type, and
 * its redirect handling refuses https→http downgrades by default.
 */
class RealDownloader(
    private val client: OkHttpClient = defaultClient(),
) : UpdateManager.Downloader {

    override fun fetch(
        url: String,
        target: File,
        expectedSha256: String?,
        onProgress: (received: Long, declared: Long) -> Unit,
    ): Long {
        var current = url
        var redirects = 0
        while (true) {
            val request = Request.Builder()
                .url(current)
                .header("Accept", "application/vnd.android.package-archive,application/octet-stream")
                .header("User-Agent", "WishesAudioEditor-Android")
                // Defeat any CDN copy of an older asset, the same way the
                // manifest check does.
                .header("Cache-Control", "no-cache")
                .build()
            client.newCall(request).execute().use { response ->
                val status = response.code
                if (UpdateChecks.isRedirect(status)) {
                    val location = response.header("Location")
                        ?: throw UpdateFailure(UpdateStage.HTTP, "The download server sent a redirect with no destination.", "status=$status")
                    redirects++
                    if (redirects > UpdateDownloader.MAX_REDIRECTS) {
                        throw UpdateFailure(UpdateStage.HTTP, "The download server redirected too many times. Please try again later.", "redirects=$redirects")
                    }
                    if (!location.startsWith("https://", ignoreCase = true)) {
                        throw UpdateFailure(UpdateStage.HTTP, "The download was redirected to an insecure address, so it was refused.", "location=$location")
                    }
                    Log.i("WishesUpdate", "[redirect] $status $current -> $location")
                    current = UpdateDownloader.resolveRedirect(current, location)
                    return@use
                }

                val body = response.body
                    ?: throw UpdateFailure(UpdateStage.HTTP, "The server sent no file at all.", "status=$status")
                val wrapper = UpdateDownloader.Response(
                    status = status,
                    contentType = response.header("Content-Type"),
                    contentEncoding = response.header("Content-Encoding"),
                    declaredLength = body.contentLength(),
                    body = body.byteStream(),
                )
                UpdateDownloader.validate(wrapper, current)?.let { throw it }

                val received = UpdateDownloader.writeBody(
                    body = wrapper.body,
                    target = target,
                    declaredLength = wrapper.declaredLength,
                    onProgress = onProgress,
                    onFirstBytes = { first -> UpdateChecks.bodyProblem(first)?.let { throw it } },
                )

                UpdateChecks.sizeProblem(received, wrapper.declaredLength)?.let { throw it }

                if (!expectedSha256.isNullOrBlank()) {
                    val actual = UpdateChecks.sha256OfFile(target)
                    UpdateChecks.hashProblem(actual, expectedSha256)?.let { throw it }
                    Log.i("WishesUpdate", "[hash] $actual matches the published release hash")
                } else {
                    Log.i("WishesUpdate", "[hash] no published sha256 for this release; size and format are still checked")
                }
                return received
            }
        }
    }

    companion object {
        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .followRedirects(false) // redirected by hand above, so each hop is checked
            .followSslRedirects(false)
            .build()
    }
}
